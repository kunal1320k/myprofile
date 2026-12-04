// Cloudflare Worker for Spotify -> Last.fm Scrobbler, Online Song History & Visitor Counter
// Deployment: Cloudflare Workers (Edge global network + 1-minute Cron Trigger)
// Endpoints:
//   GET  /                    -> Service status & available endpoints
//   GET  /song                -> Current/last played song and online history
//   POST /song                -> Save played song to online storage
//   GET  /visitor             -> Visitor counter
//   POST /visitor             -> Visitor counter increment
//   GET  /scrobble/status     -> Scrobbler configuration & state diagnostics (no secrets exposed)
//   GET|POST /scrobble/sync   -> Manually trigger a Spotify -> Last.fm scrobble check
//   GET  /auth/lastfm         -> Start Last.fm auth flow to obtain LASTFM_SESSION_KEY
//   GET  /auth/lastfm/callback-> Exchange Last.fm token for a session key
//   GET  /auth/spotify        -> Start Spotify OAuth flow to obtain SPOTIFY_REFRESH_TOKEN
//   GET  /auth/spotify/callback-> Exchange Spotify auth code for a refresh token

const SPOTIFY_TOKEN_ENDPOINT = "https://accounts.spotify.com/api/token";
const SPOTIFY_NOW_PLAYING_ENDPOINT = "https://api.spotify.com/v1/me/player/currently-playing";
const SPOTIFY_RECENTLY_PLAYED_ENDPOINT = "https://api.spotify.com/v1/me/player/recently-played?limit=5";
const LASTFM_API_ROOT = "https://ws.audioscrobbler.com/2.0/";
const DEFAULT_LASTFM_USERNAME = "kunal1320k";
const DEFAULT_LASTFM_API_KEY = "8cb15a1d7dae6195b40a2f403fa6447f";
const DEFAULT_DISCORD_USER_ID = "1085524274774802515";

// In-memory Edge fallback cache (persists in warm worker isolates; bind SONG_KV for durable persistence)
let edgeLastPlayed = null;
let edgeSongHistory = [];
let edgeLastFmFetchedAt = 0;
let edgeScrobblerState = null;
let inMemoryCount = 17;
const inMemoryVisitors = new Set();

// KV write-quota guards: Cloudflare KV free tier allows ~1000 writes/day, and the
// cron runs every minute — never persist when nothing meaningful changed.
let lastPersistedScrobblerSnapshot = "";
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

function htmlResponse(html, status = 200) {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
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

// ── PURE-JS UTF-8 MD5 (FOR LAST.FM API_SIG) ─────────────────────────────────
function md5Hex(input) {
  const bytes = new TextEncoder().encode(String(input));
  const len = bytes.length;
  const wordCount = (((len + 8) >>> 6) + 1) << 4;
  const words = new Uint32Array(wordCount);

  for (let i = 0; i < len; i++) {
    words[i >>> 2] |= bytes[i] << ((i % 4) * 8);
  }
  words[len >>> 2] |= 0x80 << ((len % 4) * 8);
  words[wordCount - 2] = (len * 8) >>> 0;
  words[wordCount - 1] = Math.floor((len * 8) / 0x100000000) >>> 0;

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  const S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
  ];

  const K = new Uint32Array(64);
  for (let i = 0; i < 64; i++) {
    K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
  }

  for (let i = 0; i < wordCount; i += 16) {
    let A = a0;
    let B = b0;
    let C = c0;
    let D = d0;

    for (let j = 0; j < 64; j++) {
      let f;
      let g;
      if (j < 16) {
        f = (B & C) | (~B & D);
        g = j;
      } else if (j < 32) {
        f = (D & B) | (~D & C);
        g = (5 * j + 1) % 16;
      } else if (j < 48) {
        f = B ^ C ^ D;
        g = (3 * j + 5) % 16;
      } else {
        f = C ^ (B | ~D);
        g = (7 * j) % 16;
      }

      const sum = (A + f + K[j] + words[i + g]) >>> 0;
      const rotated = ((sum << S[j]) | (sum >>> (32 - S[j]))) >>> 0;
      A = D;
      D = C;
      C = B;
      B = (B + rotated) >>> 0;
    }

    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }

  const out = [a0, b0, c0, d0];
  let hex = "";
  for (const w of out) {
    for (let b = 0; b < 4; b++) {
      hex += ((w >>> (b * 8)) & 0xff).toString(16).padStart(2, "0");
    }
  }
  return hex;
}

function getLastFmConfig(env) {
  return {
    username: (env && env.LASTFM_USERNAME) || DEFAULT_LASTFM_USERNAME,
    apiKey: (env && env.LASTFM_API_KEY) || DEFAULT_LASTFM_API_KEY,
    apiSecret: (env && env.LASTFM_API_SECRET) || "",
    sessionKey: (env && env.LASTFM_SESSION_KEY) || ""
  };
}

function buildLastFmSignature(params, apiSecret) {
  const keys = Object.keys(params)
    .filter((k) => k !== "format" && k !== "callback" && params[k] !== undefined && params[k] !== null && params[k] !== "")
    .sort();
  let sigBase = "";
  for (const k of keys) {
    sigBase += `${k}${params[k]}`;
  }
  sigBase += apiSecret;
  return md5Hex(sigBase);
}

async function callLastFmSigned(method, params, env, httpMethod = "POST") {
  const cfg = getLastFmConfig(env);
  if (!cfg.apiKey || !cfg.apiSecret) {
    throw new Error("Missing LASTFM_API_SECRET");
  }

  const cleanParams = {
    method,
    api_key: cfg.apiKey
  };
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null && v !== "") {
      cleanParams[k] = String(v);
    }
  }

  cleanParams.api_sig = buildLastFmSignature(cleanParams, cfg.apiSecret);
  cleanParams.format = "json";

  if (httpMethod === "GET") {
    const query = new URLSearchParams(cleanParams).toString();
    const res = await fetch(`${LASTFM_API_ROOT}?${query}`);
    const data = await res.json();
    if (!res.ok || data.error) {
      throw new Error(`Last.fm ${method} failed (${data.error || res.status}): ${data.message || "Unknown error"}`);
    }
    return data;
  }

  const res = await fetch(LASTFM_API_ROOT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(cleanParams).toString()
  });
  const data = await res.json();
  if (!res.ok || data.error) {
    throw new Error(`Last.fm ${method} failed (${data.error || res.status}): ${data.message || "Unknown error"}`);
  }
  return data;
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

// ── SPOTIFY & LANYARD PLAYBACK READERS (FOR SCROBBLING TO LAST.FM) ───────────
async function getSpotifyAccessToken(env) {
  const refreshToken = env.SPOTIFY_REFRESH_TOKEN || (env.SONG_KV ? await env.SONG_KV.get("spotify_refresh_token") : "");
  if (!env.SPOTIFY_CLIENT_ID || !env.SPOTIFY_CLIENT_SECRET || !refreshToken) {
    return "";
  }

  const credentials = btoa(`${env.SPOTIFY_CLIENT_ID}:${env.SPOTIFY_CLIENT_SECRET}`);
  const response = await fetch(SPOTIFY_TOKEN_ENDPOINT, {
    method: "POST",
    headers: {
      Authorization: `Basic ${credentials}`,
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken
    })
  });

  if (!response.ok) {
    throw new Error(`Spotify token refresh failed (${response.status})`);
  }
  const data = await response.json();
  if (!data.access_token) {
    throw new Error(data.error_description || data.error || "Spotify access_token missing");
  }
  return data.access_token;
}

async function fetchPlaybackFromSpotifyAPI(env) {
  const accessToken = await getSpotifyAccessToken(env);
  if (!accessToken) return null;

  const headers = { Authorization: `Bearer ${accessToken}` };
  const nowRes = await fetch(SPOTIFY_NOW_PLAYING_ENDPOINT, { headers });

  let current = null;
  if (nowRes.status === 200) {
    const song = await nowRes.json();
    if (song && song.item && song.currently_playing_type === "track") {
      const progressMs = Math.max(0, Number(song.progress_ms) || 0);
      const durationMs = Math.max(0, Number(song.item.duration_ms) || 0);
      current = {
        isPlaying: Boolean(song.is_playing),
        title: song.item.name,
        artist: (song.item.artists && song.item.artists[0] && song.item.artists[0].name) || "Unknown Artist",
        album: (song.item.album && song.item.album.name) || "",
        durationMs,
        progressMs,
        startedAt: Date.now() - progressMs,
        source: "spotify_api"
      };
    }
  } else if (nowRes.status !== 204) {
    throw new Error(`Spotify currently-playing failed (${nowRes.status})`);
  }

  let recentTracks = [];
  try {
    const recentRes = await fetch(SPOTIFY_RECENTLY_PLAYED_ENDPOINT, { headers });
    if (recentRes.ok) {
      const recentData = await recentRes.json();
      if (Array.isArray(recentData.items)) {
        recentTracks = recentData.items
          .filter((item) => item && item.track && item.played_at)
          .map((item) => {
            const playedAtMs = Date.parse(item.played_at);
            const durationMs = Math.max(0, Number(item.track.duration_ms) || 0);
            const startedAtMs = Math.max(0, playedAtMs - durationMs);
            return {
              title: item.track.name,
              artist: (item.track.artists && item.track.artists[0] && item.track.artists[0].name) || "Unknown Artist",
              album: (item.track.album && item.track.album.name) || "",
              durationMs,
              playedAtMs,
              startedAtMs
            };
          });
      }
    }
  } catch (err) {
    console.warn("Spotify recently-played warning:", err);
  }

  return {
    configured: true,
    source: "spotify_api",
    current,
    recentTracks
  };
}

async function fetchPlaybackFromLanyard(env) {
  if (env && env.DISABLE_LANYARD_SCROBBLER === "true") return null;
  const discordId = (env && env.DISCORD_USER_ID) || DEFAULT_DISCORD_USER_ID;
  if (!discordId) return null;

  const res = await fetch(`https://api.lanyard.rest/v1/users/${encodeURIComponent(discordId)}`);
  if (!res.ok) {
    throw new Error(`Lanyard request failed (${res.status})`);
  }
  const json = await res.json();
  if (!json || !json.success || !json.data) {
    return { configured: true, source: "lanyard", current: null, recentTracks: [] };
  }

  const d = json.data;
  if (d.listening_to_spotify && d.spotify && d.spotify.song && d.spotify.artist) {
    const s = d.spotify;
    const start = s.timestamps && s.timestamps.start ? Number(s.timestamps.start) : Date.now();
    const end = s.timestamps && s.timestamps.end ? Number(s.timestamps.end) : 0;
    const durationMs = end > start ? end - start : 0;
    const progressMs = Math.max(0, Date.now() - start);
    return {
      configured: true,
      source: "lanyard",
      current: {
        isPlaying: true,
        title: s.song,
        artist: getPrimaryArtist(s.artist),
        album: s.album || "",
        durationMs,
        progressMs: durationMs > 0 ? Math.min(progressMs, durationMs) : progressMs,
        startedAt: start,
        source: "lanyard"
      },
      recentTracks: []
    };
  }

  return { configured: true, source: "lanyard", current: null, recentTracks: [] };
}

async function loadScrobblerState(env) {
  if (env && env.SONG_KV) {
    try {
      const kvState = await env.SONG_KV.get("scrobbler_state", "json");
      if (kvState && typeof kvState === "object") {
        edgeScrobblerState = kvState;
        return kvState;
      }
    } catch (err) {
      console.warn("KV load scrobbler_state error:", err);
    }
  }
  if (!edgeScrobblerState) {
    edgeScrobblerState = {
      current: null,
      recentScrobbles: [],
      lastRecentlyPlayedMs: Date.now(),
      lastRunAt: 0,
      lastSource: "none",
      lastAction: "initialized",
      lastError: ""
    };
  }
  return edgeScrobblerState;
}

async function saveScrobblerState(state, env) {
  edgeScrobblerState = state;
  if (env && env.SONG_KV) {
    try {
      // Only persist when something meaningful changed; lastRunAt churns on every
      // cron tick and would otherwise burn ~1440 KV writes/day on its own.
      const { lastRunAt: _volatile, ...significant } = state;
      const snapshot = JSON.stringify(significant);
      if (snapshot !== lastPersistedScrobblerSnapshot) {
        lastPersistedScrobblerSnapshot = snapshot;
        await env.SONG_KV.put("scrobbler_state", JSON.stringify(state));
      }
    } catch (err) {
      console.warn("KV save scrobbler_state error:", err);
    }
  }
}

function wasRecentlyScrobbled(state, trackKey, timestampSec, windowSec = 30) {
  if (!Array.isArray(state.recentScrobbles)) return false;
  return state.recentScrobbles.some(
    (entry) => entry.key === trackKey && Math.abs(entry.timestampSec - timestampSec) < windowSec
  );
}

function recordScrobble(state, trackKey, timestampSec, title, artist) {
  if (!Array.isArray(state.recentScrobbles)) state.recentScrobbles = [];
  state.recentScrobbles.unshift({
    key: trackKey,
    timestampSec,
    title,
    artist
  });
  state.recentScrobbles = state.recentScrobbles.slice(0, 25);
}

function computeScrobbleThresholdMs(durationMs) {
  if (!durationMs || durationMs <= 0) return 30000;
  return Math.max(30000, Math.min(Math.floor(durationMs * 0.5), 240000));
}

// Scrobble a track we were tracking that never got scrobbled before it disappeared
// (skipped to another song, paused past the threshold, or player closed mid-track).
function pendingScrobbleElapsedMs(prev) {
  // Prefer real playback progress; fall back to wall-clock only when progress is unknown
  return prev.lastProgressMs || Math.max(0, Date.now() - prev.startedAt);
}

async function flushPendingScrobble(prev, state, sessionKey, effectiveEnv) {
  try {
    const key = prev.key || normalizeTrackKey(prev.title, prev.artist);
    const effectiveDuration = prev.durationMs || 0;
    const isLongEnough = effectiveDuration === 0 || effectiveDuration >= 30000;
    const thresholdMs = computeScrobbleThresholdMs(effectiveDuration);
    const elapsedMs = pendingScrobbleElapsedMs(prev);
    if (!isLongEnough || elapsedMs < thresholdMs) return false;

    const timestampSec = Math.floor(prev.startedAt / 1000);
    if (wasRecentlyScrobbled(state, key, timestampSec)) return false;

    await callLastFmSigned("track.scrobble", {
      track: prev.title,
      artist: prev.artist,
      album: prev.album || "",
      duration: effectiveDuration > 0 ? Math.floor(effectiveDuration / 1000) : undefined,
      timestamp: timestampSec,
      chosenByUser: "1",
      sk: sessionKey
    }, effectiveEnv);
    recordScrobble(state, key, timestampSec, prev.title, prev.artist);
    return true;
  } catch (err) {
    console.warn("Pending scrobble flush failed:", err);
    return false;
  }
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

async function runSpotifyToLastFmScrobbler(env) {
  const cfg = getLastFmConfig(env);
  const kvSessionKey = (!cfg.sessionKey && env && env.SONG_KV)
    ? await env.SONG_KV.get("lastfm_session_key")
    : "";
  const sessionKey = cfg.sessionKey || kvSessionKey;
  const effectiveEnv = { ...env, LASTFM_SESSION_KEY: sessionKey };

  const state = await loadScrobblerState(env);
  const now = Date.now();
  state.lastRunAt = now;
  state.lastError = "";

  if (!cfg.apiSecret || !sessionKey) {
    state.lastAction = "missing_lastfm_credentials";
    state.lastError = !cfg.apiSecret ? "LASTFM_API_SECRET is not set" : "LASTFM_SESSION_KEY is not set";
    await saveScrobblerState(state, env);
    return { ok: false, error: state.lastError, state };
  }

  let playback = null;
  const hasSpotifyOAuth = Boolean(
    env && env.SPOTIFY_CLIENT_ID && env.SPOTIFY_CLIENT_SECRET &&
    (env.SPOTIFY_REFRESH_TOKEN || (env.SONG_KV && await env.SONG_KV.get("spotify_refresh_token")))
  );

  try {
    if (hasSpotifyOAuth) {
      playback = await fetchPlaybackFromSpotifyAPI(env);
    } else {
      playback = await fetchPlaybackFromLanyard(env);
    }
  } catch (err) {
    // If Spotify API errored transiently, try Lanyard fallback if enabled
    try {
      const lanyardFallback = await fetchPlaybackFromLanyard(env);
      if (lanyardFallback && lanyardFallback.current) {
        playback = lanyardFallback;
      } else {
        throw err;
      }
    } catch (fallbackErr) {
      state.lastError = err.message || String(err);
      state.lastAction = "playback_fetch_error";
      await saveScrobblerState(state, env);
      return { ok: false, error: state.lastError, state };
    }
  }

  if (!playback) {
    state.lastSource = "none";
    state.lastAction = "no_playback_source";
    await saveScrobblerState(state, env);
    return { ok: false, error: "No playback source configured", state };
  }

  state.lastSource = playback.source;
  const actions = [];

  try {
    // 1. Scrobble any completed Spotify recently-played tracks we haven't scrobbled yet
    if (Array.isArray(playback.recentTracks) && playback.recentTracks.length > 0) {
      const oldestRecentWindow = now - 15 * 60 * 1000;
      const watermark = Math.max(state.lastRecentlyPlayedMs || oldestRecentWindow, oldestRecentWindow);
      const pendingRecent = playback.recentTracks
        .filter((tr) => tr.playedAtMs > watermark && tr.durationMs >= 30000)
        .sort((a, b) => a.playedAtMs - b.playedAtMs);

      for (const tr of pendingRecent) {
        const key = normalizeTrackKey(tr.title, tr.artist);
        const timestampSec = Math.floor(tr.startedAtMs / 1000);
        const dedupWindowSec = Math.max(30, Math.floor((tr.durationMs || 60000) * 0.45 / 1000));
        if (!wasRecentlyScrobbled(state, key, timestampSec, dedupWindowSec)) {
          await callLastFmSigned("track.scrobble", {
            track: tr.title,
            artist: tr.artist,
            album: tr.album,
            duration: tr.durationMs > 0 ? Math.floor(tr.durationMs / 1000) : undefined,
            timestamp: timestampSec,
            chosenByUser: "1",
            sk: sessionKey
          }, effectiveEnv);
          recordScrobble(state, key, timestampSec, tr.title, tr.artist);
          actions.push(`scrobbled_recent:${tr.title}`);
        }
        if (tr.playedAtMs > (state.lastRecentlyPlayedMs || 0)) {
          state.lastRecentlyPlayedMs = tr.playedAtMs;
        }
      }
    }

    // 2. Handle current track (updateNowPlaying + threshold scrobble, incl. pause/skip flush)
    const cur = playback.current;
    if (cur && cur.title && cur.artist) {
      const key = normalizeTrackKey(cur.title, cur.artist);
      const prev = state.current;
      const isSameAsPrev = prev && prev.key === key;

      // Track changed (user skipped ahead or switched songs while paused): flush a
      // pending scrobble for the previous track if it already passed the threshold.
      if (prev && !isSameAsPrev && !prev.scrobbled) {
        if (await flushPendingScrobble(prev, state, sessionKey, effectiveEnv)) {
          actions.push(`scrobbled_flush:${prev.title}`);
        }
      }

      // Detect replay / loop of the same track (progress jumped backwards, or restarted a full cycle later)
      const isRestartedSameTrack = isSameAsPrev && prev.scrobbled && (
        (cur.progressMs + 15000 < (prev.lastProgressMs || 0)) ||
        (prev.durationMs > 0 && (cur.startedAt - prev.startedAt) > Math.max(30000, prev.durationMs * 0.5))
      );

      let trackState;
      if (!isSameAsPrev || isRestartedSameTrack) {
        trackState = {
          key,
          title: cur.title,
          artist: cur.artist,
          album: cur.album || "",
          durationMs: cur.durationMs || 0,
          startedAt: cur.startedAt || now,
          lastSeenAt: now,
          lastProgressMs: cur.progressMs || 0,
          nowPlayingSentAt: 0,
          scrobbled: false
        };
      } else {
        trackState = {
          ...prev,
          album: cur.album || prev.album || "",
          durationMs: cur.durationMs || prev.durationMs || 0,
          lastSeenAt: now,
          lastProgressMs: Math.max(cur.progressMs || 0, prev.lastProgressMs || 0)
        };
      }

      // Send/refresh track.updateNowPlaying (only while actually playing)
      if (cur.isPlaying && (!trackState.nowPlayingSentAt || (now - trackState.nowPlayingSentAt > 90000))) {
        await callLastFmSigned("track.updateNowPlaying", {
          track: trackState.title,
          artist: trackState.artist,
          album: trackState.album,
          duration: trackState.durationMs > 0 ? Math.floor(trackState.durationMs / 1000) : undefined,
          sk: sessionKey
        }, effectiveEnv);
        trackState.nowPlayingSentAt = now;
        actions.push(`now_playing:${trackState.title}`);
      }

      // Scrobble once track passes Last.fm threshold (30s minimum, 50% or 4 min).
      // While paused only real playback progress counts — no wall-clock accrual.
      const effectiveDuration = trackState.durationMs;
      const isLongEnough = effectiveDuration === 0 || effectiveDuration >= 30000;
      const thresholdMs = computeScrobbleThresholdMs(effectiveDuration);
      const elapsedMs = cur.isPlaying
        ? Math.max(cur.progressMs || 0, now - trackState.startedAt)
        : Math.max(cur.progressMs || 0, trackState.lastProgressMs || 0);

      if (!trackState.scrobbled && isLongEnough && elapsedMs >= thresholdMs) {
        const timestampSec = Math.floor(trackState.startedAt / 1000);
        if (!wasRecentlyScrobbled(state, key, timestampSec)) {
          await callLastFmSigned("track.scrobble", {
            track: trackState.title,
            artist: trackState.artist,
            album: trackState.album,
            duration: effectiveDuration > 0 ? Math.floor(effectiveDuration / 1000) : undefined,
            timestamp: timestampSec,
            chosenByUser: "1",
            sk: sessionKey
          }, effectiveEnv);
          recordScrobble(state, key, timestampSec, trackState.title, trackState.artist);
          actions.push(`scrobbled_live:${trackState.title}`);
        }
        trackState.scrobbled = true;
      }

      state.current = trackState;
      if (cur.isPlaying) {
        await updateSongStorageCache({
          title: trackState.title,
          artist: trackState.artist,
          timestamp: now,
          date_time: formatSongDateTime(now),
          is_playing: true
        }, env);
      }
    } else {
      // Player reported nothing (closed / stopped): flush any pending scrobble first
      const prev = state.current;
      if (prev && !prev.scrobbled) {
        if (await flushPendingScrobble(prev, state, sessionKey, effectiveEnv)) {
          actions.push(`scrobbled_flush:${prev.title}`);
        }
      }
      state.current = null;
      actions.push("idle");
    }

    state.lastAction = actions.length > 0 ? actions.join(", ") : "checked";
    await saveScrobblerState(state, env);
    return { ok: true, actions, state };
  } catch (err) {
    state.lastError = err.message || String(err);
    state.lastAction = "lastfm_api_error";
    await saveScrobblerState(state, env);
    return { ok: false, error: state.lastError, state };
  }
}

function isAuthorizedAdmin(request, url, env) {
  const secret = env && env.SCROBBLER_ADMIN_TOKEN;
  if (!secret) return true;
  const authHeader = request.headers.get("Authorization") || "";
  if (authHeader === `Bearer ${secret}`) return true;
  if (url.searchParams.get("token") === secret) return true;
  return false;
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runSpotifyToLastFmScrobbler(env));
  },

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

    // ── 3. SPOTIFY -> LAST.FM SCROBBLER ENDPOINTS ─────────────────────────────
    if (path === "/scrobble/status") {
      const cfg = getLastFmConfig(env);
      const state = await loadScrobblerState(env);
      const hasKvSession = Boolean(!cfg.sessionKey && env && env.SONG_KV && await env.SONG_KV.get("lastfm_session_key"));
      const hasSpotifyRefresh = Boolean(
        (env && env.SPOTIFY_REFRESH_TOKEN) ||
        (env && env.SONG_KV && await env.SONG_KV.get("spotify_refresh_token"))
      );

      return new Response(
        JSON.stringify({
          ok: Boolean(cfg.apiSecret && (cfg.sessionKey || hasKvSession)),
          configured: {
            lastfmUsername: cfg.username,
            lastfmApiKey: Boolean(cfg.apiKey),
            lastfmSecret: Boolean(cfg.apiSecret),
            lastfmSessionKey: Boolean(cfg.sessionKey || hasKvSession),
            spotifyOAuth: Boolean(env && env.SPOTIFY_CLIENT_ID && env.SPOTIFY_CLIENT_SECRET && hasSpotifyRefresh),
            lanyardFallback: !(env && env.DISABLE_LANYARD_SCROBBLER === "true"),
            kvBound: Boolean(env && env.SONG_KV)
          },
          state: {
            lastRunAt: state.lastRunAt,
            lastSource: state.lastSource,
            lastAction: state.lastAction,
            lastError: state.lastError,
            currentTrack: state.current
              ? {
                  title: state.current.title,
                  artist: state.current.artist,
                  scrobbled: state.current.scrobbled,
                  startedAt: state.current.startedAt
                }
              : null,
            recentScrobbles: Array.isArray(state.recentScrobbles) ? state.recentScrobbles.slice(0, 5) : []
          }
        }),
        { headers: corsHeaders({ "Cache-Control": "no-store" }) }
      );
    }

    if (path === "/scrobble/sync") {
      if (!isAuthorizedAdmin(request, url, env)) {
        return new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), {
          status: 401,
          headers: corsHeaders({ "Cache-Control": "no-store" })
        });
      }
      const result = await runSpotifyToLastFmScrobbler(env);
      return new Response(JSON.stringify(result), {
        status: result.ok ? 200 : 500,
        headers: corsHeaders({ "Cache-Control": "no-store" })
      });
    }

    // Helper: Last.fm auth flow to get LASTFM_SESSION_KEY
    if (path === "/auth/lastfm") {
      const cfg = getLastFmConfig(env);
      const callbackUrl = `${url.origin}/auth/lastfm/callback`;
      const authUrl = `https://www.last.fm/api/auth/?api_key=${encodeURIComponent(cfg.apiKey)}&cb=${encodeURIComponent(callbackUrl)}`;
      return Response.redirect(authUrl, 302);
    }

    if (path === "/auth/lastfm/callback") {
      const token = url.searchParams.get("token");
      if (!token) {
        return htmlResponse("<h2>Missing Last.fm token</h2>", 400);
      }
      const cfg = getLastFmConfig(env);
      if (!cfg.apiSecret) {
        return htmlResponse("<h2>LASTFM_API_SECRET is not configured on the Worker.</h2>", 500);
      }
      try {
        const sessionData = await callLastFmSigned("auth.getSession", { token }, env, "GET");
        const session = sessionData && sessionData.session;
        if (!session || !session.key) {
          throw new Error("Last.fm did not return a session key");
        }
        // Auto-store the session key in KV when bound so the scrobbler picks it up
        // on its next cron tick — no manual wrangler secret step needed.
        let storedAutomatically = false;
        if (env && env.SONG_KV) {
          try {
            await env.SONG_KV.put("lastfm_session_key", session.key);
            storedAutomatically = true;
          } catch (_) {}
        }
        const storageNote = storedAutomatically
          ? `<p>✅ Session key saved to KV automatically — the scrobbler will use it on its next run.</p>` +
            `<p>Value (for reference):</p><pre style="background:#f4f4f4;padding:12px;border-radius:6px;user-select:all;">${escapeHtml(session.key)}</pre>`
          : `<p>Save this session key as a Cloudflare Worker secret:</p>` +
            `<pre style="background:#111;color:#eee;padding:12px;border-radius:6px;">npx wrangler secret put LASTFM_SESSION_KEY</pre>` +
            `<p>Value:</p><pre style="background:#f4f4f4;padding:12px;border-radius:6px;user-select:all;">${escapeHtml(session.key)}</pre>`;
        return htmlResponse(
          `<!doctype html><html><body style="font-family:monospace;padding:24px;max-width:680px;">` +
          `<h2>Last.fm Session Ready (${escapeHtml(session.name)})</h2>` +
          storageNote +
          `</body></html>`
        );
      } catch (err) {
        return htmlResponse(`<h2>Last.fm auth failed</h2><pre>${escapeHtml(err.message)}</pre>`, 500);
      }
    }

    // Helper: Spotify OAuth flow to get SPOTIFY_REFRESH_TOKEN
    if (path === "/auth/spotify") {
      if (!env || !env.SPOTIFY_CLIENT_ID) {
        return htmlResponse("<h2>SPOTIFY_CLIENT_ID is not configured on the Worker.</h2>", 500);
      }
      const callbackUrl = `${url.origin}/auth/spotify/callback`;
      const scope = "user-read-currently-playing user-read-recently-played user-read-playback-state";
      const authUrl = `https://accounts.spotify.com/authorize?response_type=code&client_id=${encodeURIComponent(env.SPOTIFY_CLIENT_ID)}&scope=${encodeURIComponent(scope)}&redirect_uri=${encodeURIComponent(callbackUrl)}`;
      return Response.redirect(authUrl, 302);
    }

    if (path === "/auth/spotify/callback") {
      const code = url.searchParams.get("code");
      if (!code) {
        return htmlResponse("<h2>Missing Spotify authorization code</h2>", 400);
      }
      if (!env || !env.SPOTIFY_CLIENT_ID || !env.SPOTIFY_CLIENT_SECRET) {
        return htmlResponse("<h2>SPOTIFY_CLIENT_ID or SPOTIFY_CLIENT_SECRET is not configured.</h2>", 500);
      }
      try {
        const callbackUrl = `${url.origin}/auth/spotify/callback`;
        const credentials = btoa(`${env.SPOTIFY_CLIENT_ID}:${env.SPOTIFY_CLIENT_SECRET}`);
        const tokenRes = await fetch(SPOTIFY_TOKEN_ENDPOINT, {
          method: "POST",
          headers: {
            Authorization: `Basic ${credentials}`,
            "Content-Type": "application/x-www-form-urlencoded"
          },
          body: new URLSearchParams({
            grant_type: "authorization_code",
            code,
            redirect_uri: callbackUrl
          })
        });
        const tokenData = await tokenRes.json();
        if (!tokenRes.ok || !tokenData.refresh_token) {
          throw new Error(tokenData.error_description || tokenData.error || "Failed to obtain refresh_token");
        }
        // Auto-store the refresh token in KV when bound so the scrobbler uses the
        // Spotify API source without any manual wrangler secret step.
        let storedAutomatically = false;
        if (env && env.SONG_KV) {
          try {
            await env.SONG_KV.put("spotify_refresh_token", tokenData.refresh_token);
            storedAutomatically = true;
          } catch (_) {}
        }
        const storageNote = storedAutomatically
          ? `<p>✅ Refresh token saved to KV automatically — the scrobbler will use Spotify OAuth on its next run.</p>` +
            `<p>Value (for reference):</p><pre style="background:#f4f4f4;padding:12px;border-radius:6px;user-select:all;">${escapeHtml(tokenData.refresh_token)}</pre>`
          : `<p>Save this refresh token as a Cloudflare Worker secret:</p>` +
            `<pre style="background:#111;color:#eee;padding:12px;border-radius:6px;">npx wrangler secret put SPOTIFY_REFRESH_TOKEN</pre>` +
            `<p>Value:</p><pre style="background:#f4f4f4;padding:12px;border-radius:6px;user-select:all;">${escapeHtml(tokenData.refresh_token)}</pre>`;
        return htmlResponse(
          `<!doctype html><html><body style="font-family:monospace;padding:24px;max-width:680px;">` +
          `<h2>Spotify Refresh Token Ready</h2>` +
          storageNote +
          `</body></html>`
        );
      } catch (err) {
        return htmlResponse(`<h2>Spotify auth failed</h2><pre>${escapeHtml(err.message)}</pre>`, 500);
      }
    }

    // ── 4. DEFAULT ROOT RESPONSE ──────────────────────────────────────────────
    return new Response(
      JSON.stringify({
        status: "online",
        service: "kunal-profile-services",
        endpoints: {
          song: "/song",
          last_played: "/last-played",
          history: "/history",
          visitor: "/visitor",
          scrobble_status: "/scrobble/status",
          scrobble_sync: "/scrobble/sync",
          auth_lastfm: "/auth/lastfm",
          auth_spotify: "/auth/spotify"
        }
      }),
      { headers: corsHeaders() }
    );
  }
};
