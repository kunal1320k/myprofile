// Cloudflare Worker for Online Song History (ListenBrainz-powered) & Visitor Counter
// Deployment: Cloudflare Workers (Edge global network)
//
// Scrobbling is handled by ListenBrainz (https://listenbrainz.org) — no API
// secrets or paid subscriptions needed. This Worker only *displays* what
// ListenBrainz already knows.
//
// Endpoints:
//   GET  /                    -> Service status & available endpoints
//   GET  /song                -> Current/last played song and online history (from Last.fm + KV)
//   POST /song                -> Save played song to online storage
//   GET  /visitor             -> Visitor counter
//   POST /visitor             -> Visitor counter increment

const LISTENBRAINZ_API_ROOT = "https://api.listenbrainz.org/1/user/";
const DEFAULT_LISTENBRAINZ_USERNAME = "kunal1320k";

// In-memory Edge fallback cache (persists in warm worker isolates; bind SONG_KV for durable persistence)
let edgeLastPlayed = null;
let edgeSongHistory = [];
let edgeListenBrainzFetchedAt = 0;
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

async function fetchOnlineListenBrainzTracks(env) {
  try {
    const cfg = getListenBrainzConfig(env);
    const user = encodeURIComponent(cfg.username);
    const playingNowUrl = `${LISTENBRAINZ_API_ROOT}${user}/playing-now`;
    const listensUrl = `${LISTENBRAINZ_API_ROOT}${user}/listens?count=10`;

    const [nowRes, listensRes] = await Promise.allSettled([
      fetch(playingNowUrl),
      fetch(listensUrl)
    ]);

    let liveSong = null;
    if (nowRes.status === "fulfilled" && nowRes.value && nowRes.value.ok) {
      const nowData = await nowRes.value.json();
      const payload = nowData && nowData.payload;
      const nowListen = payload && payload.playing_now && Array.isArray(payload.listens) ? payload.listens[0] : null;
      const meta = nowListen && nowListen.track_metadata;
      if (meta && meta.track_name && meta.artist_name) {
        const artist = getCleanArtist(meta.artist_name);
        if (artist) {
          const ts = Date.now();
          liveSong = {
            title: meta.track_name.trim(),
            artist,
            timestamp: ts,
            date_time: formatSongDateTime(ts),
            is_playing: true
          };
        }
      }
    }

    const history = [];
    if (liveSong) history.push(liveSong);

    if (listensRes.status === "fulfilled" && listensRes.value && listensRes.value.ok) {
      const listensData = await listensRes.value.json();
      const listens = listensData && listensData.payload && Array.isArray(listensData.payload.listens)
        ? listensData.payload.listens
        : [];
      listens.forEach((listen) => {
        const meta = listen && listen.track_metadata;
        if (!meta || !meta.track_name || !meta.artist_name) return;
        const artist = getCleanArtist(meta.artist_name);
        if (!artist) return;
        const ts = listen.listened_at ? parseInt(listen.listened_at, 10) * 1000 : Date.now();
        history.push({
          title: meta.track_name.trim(),
          artist,
          timestamp: ts,
          date_time: formatSongDateTime(ts),
          is_playing: false
        });
      });
    }

    if (history.length === 0) return null;
    const cleanHistory = sanitizeAndDedupeHistory(history).slice(0, 15);
    const top = liveSong || cleanHistory[0];
    return {
      latest: top,
      history: cleanHistory
    };
  } catch (e) {
    console.warn("Worker ListenBrainz fetch error:", e);
  }
  return null;
}

function getListenBrainzConfig(env) {
  return {
    username: (env && env.LISTENBRAINZ_USERNAME) || DEFAULT_LISTENBRAINZ_USERNAME
  };
}

function sortHistoryNewestFirst(items) {
  return [...items].sort((a, b) => {
    const aLive = Boolean(a && a.is_playing);
    const bLive = Boolean(b && b.is_playing);
    if (aLive !== bLive) return aLive ? -1 : 1;
    return (b.timestamp || 0) - (a.timestamp || 0);
  });
}

async function updateSongStorageCache(entry, env, extraHistory = null) {
  if (!entry || !entry.title || !entry.artist) return;

  // On a cold/different isolate, hydrate existing KV history first so a POST never wipes prior songs.
  if (env && env.SONG_KV && edgeSongHistory.length === 0) {
    try {
      const kvHist = await env.SONG_KV.get("song_history", "json");
      if (Array.isArray(kvHist)) {
        edgeSongHistory = kvHist;
      }
    } catch (_) {}
  }

  edgeLastPlayed = entry;
  const combined = [
    entry,
    ...(Array.isArray(extraHistory) ? extraHistory : []),
    ...edgeSongHistory.map((item) => ({ ...item, is_playing: false }))
  ];
  edgeSongHistory = sortHistoryNewestFirst(sanitizeAndDedupeHistory(combined)).slice(0, 15);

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
          const positionMs = (typeof body.position_ms === "number" && Number.isFinite(body.position_ms) && body.position_ms >= 0)
            ? Math.round(body.position_ms)
            : null;
          const durationMs = (typeof body.duration_ms === "number" && Number.isFinite(body.duration_ms) && body.duration_ms > 0)
            ? Math.round(body.duration_ms)
            : null;

          const songEntry = {
            title,
            artist,
            timestamp: ts,
            date_time: dateTime,
            is_playing: isPlaying,
            ...(positionMs !== null ? { position_ms: positionMs, position_updated_at: Date.now() } : {}),
            ...(durationMs !== null ? { duration_ms: durationMs } : {})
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

        // Keep ListenBrainz data fresh (refresh at most every 15s unless cache is empty)
        const now = Date.now();
        const shouldRefreshListenBrainz = !storedSong || historyList.length === 0 || (now - edgeListenBrainzFetchedAt > 15000);
        if (shouldRefreshListenBrainz) {
          edgeListenBrainzFetchedAt = now;
          const cloudData = await fetchOnlineListenBrainzTracks(env);
          if (cloudData && cloudData.latest) {
            const recentLocalLive = storedSong && storedSong.is_playing && (now - (storedSong.timestamp || 0) < 30000);
            if (cloudData.latest.is_playing || !recentLocalLive) {
              storedSong = cloudData.latest;
            }
            historyList = sortHistoryNewestFirst(
              sanitizeAndDedupeHistory([...(storedSong ? [storedSong] : []), ...historyList, ...(cloudData.history || [])])
            ).slice(0, 15);
            await updateSongStorageCache(storedSong, env, historyList);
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
        historyList = sortHistoryNewestFirst(sanitizeAndDedupeHistory(historyList)).slice(0, 15);

        return new Response(
          JSON.stringify({
            success: true,
            title: storedSong ? storedSong.title : "",
            artist: storedSong ? storedSong.artist : "",
            timestamp: storedSong ? storedSong.timestamp : 0,
            date_time: storedSong ? storedSong.date_time : "",
            is_playing: storedSong ? Boolean(storedSong.is_playing) : false,
            position_ms: storedSong && typeof storedSong.position_ms === "number" ? storedSong.position_ms : 0,
            duration_ms: storedSong && typeof storedSong.duration_ms === "number" ? storedSong.duration_ms : 0,
            position_updated_at: storedSong && typeof storedSong.position_updated_at === "number" ? storedSong.position_updated_at : 0,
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
