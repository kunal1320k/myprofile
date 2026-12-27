// Cloudflare Worker for Online Song History (ListenBrainz-powered) & Visitor Counter
// Deployment: Cloudflare Workers (Edge global network)
//
// Scrobbling is handled by ListenBrainz (https://listenbrainz.org) — no API
// secrets or paid subscriptions needed. This Worker only *displays* what
// ListenBrainz already knows.
//
// Endpoints:
//   GET  /                    -> Service status & available endpoints
//   GET  /song                -> Current/last played song and online history (ListenBrainz + KV)
//   POST /song                -> Save played song (requires Authorization: Bearer <SONG_WRITE_TOKEN>)
//   GET  /visitor             -> Visitor counter
//   POST /visitor             -> Visitor counter increment
//
// Required secret for writes:
//   SONG_WRITE_TOKEN          -> random secret (>= 16 chars) set with `wrangler secret put`
// Optional vars:
//   ALLOWED_ORIGINS           -> comma-separated browser origins allowed to read the API

const LISTENBRAINZ_API_ROOT = "https://api.listenbrainz.org/1/user/";
const DEFAULT_LISTENBRAINZ_USERNAME = "kunal1320k";
const DEFAULT_ALLOWED_ORIGINS = ["https://kunal1320k.github.io"];
const MAX_SONG_BODY_BYTES = 4096;
const MAX_SONG_FIELD_LENGTH = 200;
const MIN_WRITE_TOKEN_LENGTH = 16;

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

function getAllowedOrigins(env) {
  const configured = env && typeof env.ALLOWED_ORIGINS === "string" ? env.ALLOWED_ORIGINS : "";
  const origins = configured.split(",").map((origin) => origin.trim()).filter(Boolean);
  return origins.length > 0 ? origins : DEFAULT_ALLOWED_ORIGINS;
}

function corsHeaders(request, env, extra = {}) {
  const requestOrigin = request && request.headers ? request.headers.get("Origin") : null;
  const allowedOrigin = requestOrigin && getAllowedOrigins(env).includes(requestOrigin) ? requestOrigin : null;
  const headers = {
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "600",
    "Content-Type": "application/json",
    "Cache-Control": "public, max-age=5, s-maxage=5",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    ...extra
  };
  if (allowedOrigin) {
    headers["Access-Control-Allow-Origin"] = allowedOrigin;
    headers["Vary"] = "Origin";
  }
  return headers;
}

function errorResponse(request, env, status, message, extraHeaders = {}) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: corsHeaders(request, env, { "Cache-Control": "no-store", ...extraHeaders })
  });
}

async function sha256Bytes(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return new Uint8Array(digest);
}

async function timingSafeEqual(a, b) {
  const [hashA, hashB] = await Promise.all([sha256Bytes(a), sha256Bytes(b)]);
  let diff = 0;
  for (let i = 0; i < hashA.length; i++) diff |= hashA[i] ^ hashB[i];
  return diff === 0;
}

async function authorizeSongWrite(request, env) {
  const expected = env && typeof env.SONG_WRITE_TOKEN === "string" ? env.SONG_WRITE_TOKEN.trim() : "";
  if (expected.length < MIN_WRITE_TOKEN_LENGTH) return { ok: false, configured: false };

  const header = (request.headers.get("Authorization") || "").trim();
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) return { ok: false, configured: true };

  const ok = await timingSafeEqual(match[1].trim(), expected);
  return { ok, configured: true };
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
    if (!item || typeof item.title !== "string" || typeof item.artist !== "string") continue;
    const cleanTitle = item.title.trim();
    const cleanArtist = getCleanArtist(item.artist);
    if (!cleanTitle || !cleanArtist) continue;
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
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    // ── 1. ONLINE SONG STORAGE ENDPOINTS (/song, /last-played, /history) ──────
    if (path === "/song" || path === "/last-played" || path === "/history") {
      if (request.method === "POST") {
        const auth = await authorizeSongWrite(request, env);
        if (!auth.configured) {
          return errorResponse(request, env, 503, "Song write endpoint is not configured");
        }
        if (!auth.ok) {
          return errorResponse(request, env, 401, "Unauthorized", { "WWW-Authenticate": "Bearer" });
        }

        const declaredLength = Number(request.headers.get("Content-Length"));
        if (Number.isFinite(declaredLength) && declaredLength > MAX_SONG_BODY_BYTES) {
          return errorResponse(request, env, 413, "Request body too large");
        }

        let rawBody;
        try {
          rawBody = await request.text();
        } catch (_) {
          return errorResponse(request, env, 400, "Unable to read request body");
        }
        if (new TextEncoder().encode(rawBody).byteLength > MAX_SONG_BODY_BYTES) {
          return errorResponse(request, env, 413, "Request body too large");
        }

        let body;
        try {
          body = JSON.parse(rawBody);
        } catch (_) {
          return errorResponse(request, env, 400, "Invalid JSON body");
        }
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          return errorResponse(request, env, 400, "Invalid JSON body");
        }

        const title = typeof body.title === "string" ? body.title.trim() : "";
        const rawArtist = typeof body.artist === "string" ? body.artist.trim() : "";
        if (!title || !rawArtist) {
          return errorResponse(request, env, 400, "Missing required fields: title, artist");
        }
        if (title.length > MAX_SONG_FIELD_LENGTH || rawArtist.length > MAX_SONG_FIELD_LENGTH) {
          return errorResponse(
            request,
            env,
            400,
            `title and artist must be at most ${MAX_SONG_FIELD_LENGTH} characters`
          );
        }

        const artist = getCleanArtist(rawArtist);
        if (!artist) {
          return errorResponse(request, env, 400, "Missing required fields: title, artist");
        }

        const rawTimestamp = typeof body.timestamp === "number" && Number.isFinite(body.timestamp) && body.timestamp > 0
          ? body.timestamp
          : Date.now();
        const ts = rawTimestamp < 1e11 ? rawTimestamp * 1000 : rawTimestamp;

        const songEntry = {
          title,
          artist,
          timestamp: ts,
          date_time: formatSongDateTime(ts),
          is_playing: Boolean(body.is_playing)
        };

        try {
          await updateSongStorageCache(songEntry, env);
          return new Response(
            JSON.stringify({
              success: true,
              stored: songEntry,
              history: edgeSongHistory
            }),
            { headers: corsHeaders(request, env, { "Cache-Control": "no-store" }) }
          );
        } catch (err) {
          console.error("Worker song write error:", err);
          return errorResponse(request, env, 500, "Internal server error");
        }
      }

      if (request.method !== "GET") {
        return new Response(JSON.stringify({ error: "Method not allowed" }), {
          status: 405,
          headers: corsHeaders(request, env, { "Cache-Control": "no-store", Allow: "GET, POST, OPTIONS" })
        });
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
            const cloudIsNewer = !storedSong || (cloudData.latest.timestamp || 0) >= (storedSong.timestamp || 0);
            if (cloudData.latest.is_playing || (!recentLocalLive && cloudIsNewer)) {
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
            history: historyList
          }),
          { headers: corsHeaders(request, env) }
        );
      } catch (err) {
        console.error("Worker /song read error:", err);
        return new Response(
          JSON.stringify({ success: false, error: "Internal server error" }),
          { status: 500, headers: corsHeaders(request, env, { "Cache-Control": "no-store" }) }
        );
      }
    }

    // ── 2. VISITOR COUNTER ENDPOINT (/visitor) ────────────────────────────────
    if (path === "/visitor") {
      if (request.method !== "POST" && request.method !== "GET") {
        return new Response(JSON.stringify({ error: "Method not allowed" }), {
          status: 405,
          headers: corsHeaders(request, env, { "Cache-Control": "no-store", Allow: "GET, POST, OPTIONS" })
        });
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
          { headers: corsHeaders(request, env, { "Cache-Control": "no-store" }) }
        );
      } catch (e) {
        console.error("Worker /visitor error:", e);
        return new Response(
          JSON.stringify({ count: inMemoryCount, error: "Internal server error" }),
          { headers: corsHeaders(request, env, { "Cache-Control": "no-store" }) }
        );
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
      { headers: corsHeaders(request, env) }
    );
  }
};
