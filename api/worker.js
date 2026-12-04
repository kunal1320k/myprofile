// Cloudflare Worker for Online Song History (Last.fm-powered) & Visitor Counter
// Deployment: Cloudflare Workers (Edge global network)
//
// Scrobbling is handled by Last.fm's official Spotify connection
// (last.fm/settings/applications -> Connect Spotify) — no API secrets or OAuth
// needed anywhere. This Worker only *displays* what Last.fm already knows.
//
// Endpoints:
//   GET  /                    -> Service status & available endpoints
//   GET  /song                -> Current/last played song and online history (from Last.fm + KV)
//   POST /song                -> Save played song to online storage
//   GET  /visitor             -> Visitor counter
//   POST /visitor             -> Visitor counter increment

const LASTFM_API_ROOT = "https://ws.audioscrobbler.com/2.0/";
const DEFAULT_LASTFM_USERNAME = "kunal1320k";
const DEFAULT_LASTFM_API_KEY = "8cb15a1d7dae6195b40a2f403fa6447f";

// In-memory Edge fallback cache (persists in warm worker isolates; bind SONG_KV for durable persistence)
let edgeLastPlayed = null;
let edgeSongHistory = [];
let edgeLastFmFetchedAt = 0;
let inMemoryCount = 17;
const inMemoryVisitors = new Set();

// KV write-quota guard: Cloudflare KV free tier allows ~1000 writes/day —
// never persist when nothing meaningful changed.
let lastSongKvWriteAt = 0;
let lastSongKvSignature = "";

function corsHeaders(extra = {}) {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Content-Type": "application/json",
    "Cache-Control": "public, max-age=5, s-maxage=5",
    ...extra
  };
}

function getCleanArtist(raw) {
  if (!raw) return "";
  return String(raw).split(/\s*•\s*/)[0].trim();
}

function getPrimaryArtist(raw) {
  if (!raw) return "";
  return getCleanArtist(raw).split(/\s*;\s*/)[0].trim();
}

function normalizeTrackKey(title, artist) {
  const normTitle = String(title || "").toLowerCase().replace(/\s*-\s*radio\s*edit/i, "").trim();
  const normArtist = getPrimaryArtist(artist).toLowerCase();
  return `${normTitle}:::${normArtist}`;
}

function isSameTrack(a, b) {
  if (!a || !b) return false;
  return normalizeTrackKey(a.title, a.artist) === normalizeTrackKey(b.title, b.artist);
}

function sanitizeAndDedupeHistory(items) {
  if (!Array.isArray(items)) return [];
  const seen = new Set();
  const result = [];
  for (const item of items) {
    if (!item || !item.title || !item.artist) continue;
    const cleanArtist = getCleanArtist(item.artist);
    const cleanTitle = item.title.trim();
    if (cleanTitle.toLowerCase().includes("angrexxxxi") && cleanArtist.toLowerCase().includes("playlist")) continue;

    const key = normalizeTrackKey(cleanTitle, cleanArtist);
    if (!seen.has(key)) {
      seen.add(key);
      result.push({
        ...item,
        title: cleanTitle,
        artist: cleanArtist
      });
    }
  }
  return result;
}

function formatSongDateTime(dateInput) {
  if (!dateInput) return "";
  let d;
  if (typeof dateInput === "number") {
    d = new Date(dateInput < 1e11 ? dateInput * 1000 : dateInput);
  } else if (typeof dateInput === "string") {
    const num = Number(dateInput);
    if (!isNaN(num) && num > 0) {
      d = new Date(num < 1e11 ? num * 1000 : num);
    } else {
      d = new Date(dateInput);
    }
  } else if (dateInput instanceof Date) {
    d = dateInput;
  } else {
    return "";
  }
  if (isNaN(d.getTime())) return "";

  const datePart = d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  const timePart = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
  return `${datePart}, ${timePart}`;
}

async function fetchOnlineLastFmTracks(env) {
  try {
    const cfg = getLastFmConfig(env);
    const endpoint = `${LASTFM_API_ROOT}?method=user.getrecenttracks&user=${encodeURIComponent(cfg.username)}&api_key=${encodeURIComponent(cfg.apiKey)}&format=json&limit=10&_=${Date.now()}`;
    const res = await fetch(endpoint);
    if (!res.ok) return null;
    const data = await res.json();
    if (data && data.recenttracks && data.recenttracks.track) {
      const tracks = Array.isArray(data.recenttracks.track) ? data.recenttracks.track : [data.recenttracks.track];
      if (tracks.length === 0) return null;

      const history = [];
      let liveSong = null;

      tracks.forEach((tr) => {
        const title = tr.name;
        const rawArtist = (tr.artist && (tr.artist["#text"] || tr.artist.name)) || "";
        if (!title || !rawArtist) return;
        const artist = getCleanArtist(rawArtist);
        if (!artist) return;

        let ts = Date.now();
        if (tr.date && tr.date.uts) {
          ts = parseInt(tr.date.uts, 10) * 1000;
        }

        const isLive = Boolean(tr["@attr"] && tr["@attr"].nowplaying === "true");
        const entry = {
          title: title.trim(),
          artist,
          timestamp: ts,
          date_time: formatSongDateTime(ts),
          is_playing: isLive
        };

        if (isLive && !liveSong) {
          liveSong = entry;
        }
        history.push(entry);
      });

      const cleanHistory = sanitizeAndDedupeHistory(history).slice(0, 15);
      const top = liveSong || cleanHistory[0];
      return {
        latest: top,
        history: cleanHistory
      };
    }
  } catch (e) {
    console.warn("Worker Last.fm fetch error:", e);
  }
  return null;
}

function getLastFmConfig(env) {
  return {
    username: (env && env.LASTFM_USERNAME) || DEFAULT_LASTFM_USERNAME,
    apiKey: (env && env.LASTFM_API_KEY) || DEFAULT_LASTFM_API_KEY
  };
}

async function updateSongStorageCache(entry, env) {
  if (!entry || !entry.title || !entry.artist) return;
  edgeLastPlayed = entry;
  edgeSongHistory = edgeSongHistory.filter((item) => !isSameTrack(item, entry));
  edgeSongHistory.unshift(entry);
  edgeSongHistory = sanitizeAndDedupeHistory(edgeSongHistory).slice(0, 15);

  if (env && env.SONG_KV) {
    try {
      // Persist on track identity/playing-state change, otherwise at most once per
      // minute (the timestamp churns on every poll but display only needs that).
      const identity = JSON.stringify({ t: entry.title, a: entry.artist, p: Boolean(entry.is_playing) });
      const due = Date.now() - lastSongKvWriteAt > 60000;
      if (identity !== lastSongKvSignature || due) {
        lastSongKvSignature = identity;
        lastSongKvWriteAt = Date.now();
        await env.SONG_KV.put("last_played_song", JSON.stringify(edgeLastPlayed));
        await env.SONG_KV.put("song_history", JSON.stringify(edgeSongHistory));
      }
    } catch (_) {}
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.toLowerCase().replace(/\/+$/, "") || "/";

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders() });
    }

    // ── 1. ONLINE SONG STORAGE ENDPOINTS (/song, /last-played, /history) ──────
    if (path === "/song" || path === "/last-played" || path === "/history") {
      if (request.method === "POST") {
        try {
          const body = await request.json();
          if (!body || !body.title || !body.artist) {
            return new Response(
              JSON.stringify({ error: "Missing required fields: title, artist" }),
              { status: 400, headers: corsHeaders() }
            );
          }

          const title = body.title.trim();
          const artist = getCleanArtist(body.artist);
          const ts = typeof body.timestamp === "number" ? body.timestamp : Date.now();
          const dateTime = body.date_time || formatSongDateTime(ts);
          const isPlaying = Boolean(body.is_playing);

          const songEntry = {
            title,
            artist,
            timestamp: ts,
            date_time: dateTime,
            is_playing: isPlaying
          };

          await updateSongStorageCache(songEntry, env);

          return new Response(
            JSON.stringify({
              success: true,
              stored: songEntry,
              history: edgeSongHistory
            }),
            { headers: corsHeaders({ "Cache-Control": "no-store" }) }
          );
        } catch (err) {
          return new Response(
            JSON.stringify({ error: err.message || "Failed to parse JSON body" }),
            { status: 400, headers: corsHeaders() }
          );
        }
      }

      try {
        let storedSong = null;
        let historyList = [];

        if (env && env.SONG_KV) {
          try {
            const rawSong = await env.SONG_KV.get("last_played_song", "json");
            const rawHist = await env.SONG_KV.get("song_history", "json");
            if (rawSong) storedSong = rawSong;
            if (Array.isArray(rawHist)) historyList = rawHist;
          } catch (kvErr) {
            console.warn("KV get error:", kvErr);
          }
        }

        if (!storedSong && edgeLastPlayed) {
          storedSong = edgeLastPlayed;
          historyList = edgeSongHistory;
        }

        // Keep Last.fm data fresh (refresh at most every 15s unless cache is empty)
        const now = Date.now();
        const shouldRefreshLastFm = !storedSong || historyList.length === 0 || (now - edgeLastFmFetchedAt > 15000);
        if (shouldRefreshLastFm) {
          edgeLastFmFetchedAt = now;
          const cloudData = await fetchOnlineLastFmTracks(env);
          if (cloudData && cloudData.latest) {
            const recentLocalLive = storedSong && storedSong.is_playing && (now - (storedSong.timestamp || 0) < 30000);
            if (cloudData.latest.is_playing || !recentLocalLive) {
              storedSong = cloudData.latest;
            }
            historyList = sanitizeAndDedupeHistory([...(cloudData.history || []), ...historyList]).slice(0, 15);
            await updateSongStorageCache(storedSong, env);
          }
        }

        // Expire stale is_playing (> 3 minutes without a live ping)
        if (storedSong && storedSong.is_playing) {
          const age = now - (storedSong.timestamp || 0);
          if (age > 180000) {
            storedSong.is_playing = false;
            if (env && env.SONG_KV) {
              try {
                await env.SONG_KV.put("last_played_song", JSON.stringify(storedSong));
              } catch (_) {}
            }
          }
        }

        if (storedSong && storedSong.title && storedSong.artist) {
          storedSong = {
            ...storedSong,
            artist: getCleanArtist(storedSong.artist)
          };
          historyList = historyList.filter((item) => !isSameTrack(item, storedSong));
          historyList.unshift(storedSong);
        }
        historyList = sanitizeAndDedupeHistory(historyList).slice(0, 15);

        return new Response(
          JSON.stringify({
            success: true,
            title: storedSong ? storedSong.title : "",
            artist: storedSong ? storedSong.artist : "",
            timestamp: storedSong ? storedSong.timestamp : 0,
            date_time: storedSong ? storedSong.date_time : "",
            is_playing: storedSong ? Boolean(storedSong.is_playing) : false,
            history: historyList
          }),
          { headers: corsHeaders() }
        );
      } catch (err) {
        return new Response(
          JSON.stringify({ success: false, error: err.message }),
          { status: 500, headers: corsHeaders() }
        );
      }
    }

    // ── 2. VISITOR COUNTER ENDPOINT (/visitor) ────────────────────────────────
    if (path === "/visitor") {
      if (request.method !== "POST" && request.method !== "GET") {
        return new Response(JSON.stringify({ error: "Method not allowed" }), { status: 405, headers: corsHeaders() });
      }

      try {
        const ip = request.headers.get("CF-Connecting-IP") || "unknown";
        let isNew = false;
        if (!inMemoryVisitors.has(ip)) {
          inMemoryVisitors.add(ip);
          inMemoryCount += 1;
          isNew = true;
        }

        return new Response(
          JSON.stringify({ count: inMemoryCount, counted: isNew }),
          { headers: corsHeaders({ "Cache-Control": "no-store" }) }
        );
      } catch (e) {
        return new Response(JSON.stringify({ count: 17, error: e.message }), { headers: corsHeaders() });
      }
    }

    // ── 3. DEFAULT ROOT RESPONSE ──────────────────────────────────────────────
    return new Response(
      JSON.stringify({
        status: "online",
        service: "kunal-profile-services",
        endpoints: {
          song: "/song",
          last_played: "/last-played",
          history: "/history",
          visitor: "/visitor"
        }
      }),
      { headers: corsHeaders() }
    );
  }
};
