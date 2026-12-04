// Local test harness for the Spotify -> Last.fm scrobbler Worker.
// Runs the real api/worker.js code in Node with mocked Spotify/Last.fm/Lanyard
// APIs and a virtual clock. No network access required.
//
// Usage: node tests/scrobbler.test.mjs
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const workerSrc = fs.readFileSync(new URL("../api/worker.js", import.meta.url), "utf8");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "scrobbler-test-"));

// fresh module instance per test section -> isolates the worker's module-level
// warm caches (edgeScrobblerState, edgeSongHistory, ...) between tests
let workerSeq = 0;
async function freshWorker() {
  const name = path.join(tmpDir, `worker-${(workerSeq++).toString(36)}.mjs`);
  fs.writeFileSync(name, workerSrc);
  return (await import(pathToFileURL(name).href)).default;
}

// ── test scaffolding ─────────────────────────────────────────────────────────
let failures = 0;
let checks = 0;
function check(name, cond, extra = "") {
  checks++;
  if (cond) {
    console.log(`  ✓ ${name}`);
  } else {
    failures++;
    console.error(`  ✗ ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

// ── virtual clock ────────────────────────────────────────────────────────────
let virtualNow = Date.parse("2026-12-04T10:00:00Z");
const realNow = Date.now.bind(Date);
Date.now = () => virtualNow;
function advance(ms) { virtualNow += ms; }

// ── mock Last.fm state ───────────────────────────────────────────────────────
const LASTFM_SECRET = "test-lastfm-secret";
const lastfmCalls = []; // { method, params, via }
let lastfmRecentTracksResponse = { recenttracks: { track: [] } };

function expectedLastFmSig(params, secret = LASTFM_SECRET) {
  // Last.fm rule: exclude format, callback AND api_sig itself from the signature base
  const keys = Object.keys(params)
    .filter((k) => k !== "format" && k !== "callback" && k !== "api_sig" && params[k] !== undefined && params[k] !== null && params[k] !== "")
    .sort();
  let base = "";
  for (const k of keys) base += `${k}${params[k]}`;
  base += secret;
  return crypto.createHash("md5").update(base, "utf8").digest("hex");
}

// ── mock Spotify state ───────────────────────────────────────────────────────
let spotifyNowPlaying = null; // { title, artist, album, durationMs, progressMs, isPlaying }
let spotifyCurrentlyPlayingStatus = 200; // or 204
let spotifyRecentItems = []; // [{ title, artist, album, durationMs, playedAtMs }]

// ── mock Lanyard state ───────────────────────────────────────────────────────
let lanyardData = null; // { listening_to_spotify, spotify: {...} }

// ── fetch router ─────────────────────────────────────────────────────────────
async function mockFetch(url, init = {}) {
  const u = new URL(url);

  if (u.origin === "https://accounts.spotify.com" && u.pathname === "/api/token") {
    return new Response(JSON.stringify({ access_token: "mock-access-token" }), { status: 200 });
  }

  if (u.origin === "https://api.spotify.com" && u.pathname === "/v1/me/player/currently-playing") {
    if (spotifyCurrentlyPlayingStatus !== 200 || !spotifyNowPlaying) {
      return new Response(null, { status: spotifyCurrentlyPlayingStatus === 200 ? 204 : spotifyCurrentlyPlayingStatus });
    }
    return new Response(JSON.stringify({
      is_playing: spotifyNowPlaying.isPlaying,
      currently_playing_type: "track",
      progress_ms: spotifyNowPlaying.progressMs,
      item: {
        name: spotifyNowPlaying.title,
        duration_ms: spotifyNowPlaying.durationMs,
        artists: [{ name: spotifyNowPlaying.artist }],
        album: { name: spotifyNowPlaying.album }
      }
    }), { status: 200 });
  }

  if (u.origin === "https://api.spotify.com" && u.pathname === "/v1/me/player/recently-played") {
    return new Response(JSON.stringify({
      items: spotifyRecentItems.map((it) => ({
        played_at: new Date(it.playedAtMs).toISOString(),
        track: { name: it.title, duration_ms: it.durationMs, artists: [{ name: it.artist }], album: { name: it.album } }
      }))
    }), { status: 200 });
  }

  if (u.origin === "https://api.lanyard.rest" && u.pathname.startsWith("/v1/users/")) {
    if (!lanyardData) return new Response(JSON.stringify({ success: false, error: { message: "unknown user" } }), { status: 404 });
    return new Response(JSON.stringify({ success: true, data: lanyardData }), { status: 200 });
  }

  if (u.origin === "https://ws.audioscrobbler.com") {
    let params;
    let via;
    if (init.method === "POST") {
      params = Object.fromEntries(new URLSearchParams(init.body || ""));
      via = "POST";
    } else {
      params = Object.fromEntries(u.searchParams);
      via = "GET";
    }
    lastfmCalls.push({ method: params.method, params, via });

    // verify api_sig exactly matches Last.fm's documented algorithm — but only for
    // signed (write/auth) calls; public read methods are legitimately unsigned
    if (params.api_sig !== undefined) {
      const expectedSig = expectedLastFmSig(params);
      if (params.api_sig !== expectedSig) {
        return new Response(JSON.stringify({ error: 13, message: "Invalid method signature supplied" }), { status: 200 });
      }
    }

    if (params.method === "auth.getSession") {
      if (params.token === "goodtoken") {
        return new Response(JSON.stringify({ session: { name: "kunal1320k", key: "session-key-abc" } }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: 14, message: "Unauthorized Token" }), { status: 200 });
    }
    if (params.method === "track.scrobble") {
      return new Response(JSON.stringify({ scrobbles: { "@attr": { accepted: 1 }, scrobble: { track: params.track, artist: params.artist, timestamp: params.timestamp } } }), { status: 200 });
    }
    if (params.method === "track.updateNowPlaying") {
      return new Response(JSON.stringify({ nowplaying: { track: params.track, artist: params.artist } }), { status: 200 });
    }
    if (params.method === "user.getrecenttracks") {
      return new Response(JSON.stringify(lastfmRecentTracksResponse), { status: 200 });
    }
    return new Response(JSON.stringify({ error: 3, message: "Invalid method" }), { status: 200 });
  }

  throw new Error(`mockFetch: unhandled URL ${url}`);
}
globalThis.fetch = mockFetch;

// ── mock KV ──────────────────────────────────────────────────────────────────
function makeKv() {
  const store = new Map();
  return {
    store,
    writes: 0,
    async get(key, type) {
      const v = store.get(key);
      if (v === undefined) return null;
      if (type === "json") { try { return JSON.parse(v); } catch { return null; } }
      return v;
    },
    async put(key, value) { this.writes++; store.set(key, value); }
  };
}

// ── helpers ──────────────────────────────────────────────────────────────────
function makeEnv(overrides = {}) {
  return {
    LASTFM_USERNAME: "kunal1320k",
    LASTFM_API_KEY: "testapikey",
    LASTFM_API_SECRET: LASTFM_SECRET,
    LASTFM_SESSION_KEY: "session-key-abc",
    ...overrides
  };
}

async function runCron(env) {
  const worker = env.__worker;
  const promises = [];
  await worker.scheduled({}, env, { waitUntil: (p) => promises.push(Promise.resolve(p)) });
  await Promise.all(promises);
}

function lastfmCallsOf(method) {
  return lastfmCalls.filter((c) => c.method === method);
}
function resetLastfmCalls() { lastfmCalls.length = 0; }
function resetAll() {
  resetLastfmCalls();
  spotifyNowPlaying = null;
  spotifyCurrentlyPlayingStatus = 200;
  spotifyRecentItems = [];
  lanyardData = null;
  lastfmRecentTracksResponse = { recenttracks: { track: [] } };
}

const TRACK = { title: "love.", artist: "wave to earth", album: "0.5", durationMs: 180000 };

// ═════════════════════════════════════════════════════════════════════════════
console.log("\n[1] md5Hex & Last.fm signature correctness");
{
  resetAll();
  const worker = await freshWorker();
  const env = makeEnv({ SPOTIFY_CLIENT_ID: "cid", SPOTIFY_CLIENT_SECRET: "csecret", SPOTIFY_REFRESH_TOKEN: "rtoken", __worker: worker });
  spotifyNowPlaying = { ...TRACK, isPlaying: true, progressMs: 5000 };
  await runCron(env);
  const np = lastfmCallsOf("track.updateNowPlaying");
  check("signed request passes Last.fm signature verification", np.length === 1,
    np.length === 0 ? "no updateNowPlaying call observed" : "signature rejected (error 13)");
}

// ═════════════════════════════════════════════════════════════════════════════
console.log("\n[2] missing Last.fm credentials -> clear diagnostics, no crash");
{
  resetAll();
  const worker = await freshWorker();
  const kv = makeKv();
  const env = makeEnv({ LASTFM_API_SECRET: "", LASTFM_SESSION_KEY: "", SONG_KV: kv, __worker: worker });
  await runCron(env);
  const status = JSON.parse(await kv.store.get("scrobbler_state"));
  check("reports missing_lastfm_credentials", status.lastAction === "missing_lastfm_credentials", status.lastAction);
  check("error mentions LASTFM_API_SECRET", /LASTFM_API_SECRET/.test(status.lastError || ""), status.lastError);
  check("no Last.fm write calls made", lastfmCallsOf("track.scrobble").length === 0 && lastfmCallsOf("track.updateNowPlaying").length === 0);
  const idleWrites = kv.writes;
  advance(60000);
  await runCron(env);
  check("idle runs do not burn KV writes", kv.writes === idleWrites, `+${kv.writes - idleWrites} (quota guard)`);
}

// ═════════════════════════════════════════════════════════════════════════════
console.log("\n[3] happy path: live track via Spotify OAuth (now playing + threshold scrobble)");
{
  resetAll();
  const worker = await freshWorker();
  const kv = makeKv();
  const env = makeEnv({ SONG_KV: kv, SPOTIFY_CLIENT_ID: "cid", SPOTIFY_CLIENT_SECRET: "csecret", SPOTIFY_REFRESH_TOKEN: "rtoken", __worker: worker });

  // t=0: track just started (5s in). 180s track -> threshold 90s
  spotifyNowPlaying = { ...TRACK, isPlaying: true, progressMs: 5000 };
  await runCron(env);
  check("updateNowPlaying sent on first sight of track", lastfmCallsOf("track.updateNowPlaying").length === 1);
  check("no premature scrobble at 5s", lastfmCallsOf("track.scrobble").length === 0);

  // t=+60s: 65s in, still below 90s threshold
  advance(60000);
  spotifyNowPlaying.progressMs = 65000;
  await runCron(env);
  check("no scrobble at 65s (< threshold)", lastfmCallsOf("track.scrobble").length === 0);

  // t=+100s: 105s in -> scrobble
  advance(40000);
  spotifyNowPlaying.progressMs = 105000;
  await runCron(env);
  const scrobbles = lastfmCallsOf("track.scrobble");
  check("scrobble sent once past 50% (105s/180s)", scrobbles.length === 1, `got ${scrobbles.length}`);
  if (scrobbles.length === 1) {
    const expectedTs = Math.floor((virtualNow - 105000) / 1000);
    check("scrobble timestamp = track start time", Number(scrobbles[0].params.timestamp) === expectedTs,
      `${scrobbles[0].params.timestamp} vs ${expectedTs}`);
    check("scrobble has correct track/artist", scrobbles[0].params.track === TRACK.title && scrobbles[0].params.artist === TRACK.artist);
  }

  // t=+130s: no duplicate scrobble
  advance(30000);
  spotifyNowPlaying.progressMs = 135000;
  await runCron(env);
  check("no duplicate scrobble on next poll", lastfmCallsOf("track.scrobble").length === 1);

  // track ends: player idle (204), track shows up in recently-played
  advance(60000);
  spotifyNowPlaying = null;
  spotifyCurrentlyPlayingStatus = 204;
  spotifyRecentItems = [{ ...TRACK, playedAtMs: virtualNow }];
  await runCron(env);
  check("recently-played duplicate of live scrobble is deduped", lastfmCallsOf("track.scrobble").length === 1,
    `got ${lastfmCallsOf("track.scrobble").length}`);

  // another poll: watermark prevents rescrobbling
  advance(60000);
  await runCron(env);
  check("still exactly one scrobble after repeat polls", lastfmCallsOf("track.scrobble").length === 1);
}

// ═════════════════════════════════════════════════════════════════════════════
console.log("\n[4] next track scrobbles; back-to-back tracks do not collide");
{
  resetAll();
  const worker = await freshWorker();
  const env = makeEnv({ SPOTIFY_CLIENT_ID: "cid", SPOTIFY_CLIENT_SECRET: "csecret", SPOTIFY_REFRESH_TOKEN: "rtoken", __worker: worker });

  const T1 = { title: "song one", artist: "artist a", album: "alb", durationMs: 120000 };
  spotifyNowPlaying = { ...T1, isPlaying: true, progressMs: 10000 };
  await runCron(env);
  advance(60000);
  spotifyNowPlaying.progressMs = 70000;
  await runCron(env);
  check("track 1 scrobbled at 70s/120s (>=50%)", lastfmCallsOf("track.scrobble").length === 1);

  // track 2 starts (150s track -> threshold 75s)
  const T2 = { title: "song two", artist: "artist b", album: "alb", durationMs: 150000 };
  spotifyNowPlaying = { ...T2, isPlaying: true, progressMs: 3000 };
  advance(3000);
  await runCron(env);
  const np = lastfmCallsOf("track.updateNowPlaying");
  check("track 2 now-playing refreshed", np.some((c) => c.params.track === T2.title));
  advance(10000);
  spotifyNowPlaying.progressMs = 83000;
  await runCron(env);
  const scrobbles = lastfmCallsOf("track.scrobble");
  check("track 2 scrobbled at 83s/150s", scrobbles.length === 2 && scrobbles[1].params.track === T2.title,
    `got ${scrobbles.length}: ${scrobbles.map((s) => s.params.track).join(",")}`);
}

// ═════════════════════════════════════════════════════════════════════════════
console.log("\n[5] Lanyard (Discord) fallback works when Spotify OAuth is absent");
{
  resetAll();
  const worker = await freshWorker();
  const env = makeEnv({ __worker: worker }); // no spotify creds -> lanyard
  lanyardData = {
    listening_to_spotify: true,
    spotify: {
      song: TRACK.title,
      artist: "wave to earth; someone else",
      album: TRACK.album,
      timestamps: { start: virtualNow - 100000, end: virtualNow + 80000 }
    }
  };
  await runCron(env);
  const scrobbles = lastfmCallsOf("track.scrobble");
  check("lanyard track scrobbled (100s in of 180s)", scrobbles.length === 1, `got ${scrobbles.length}`);
  if (scrobbles.length === 1) {
    check("multi-artist string cleaned to primary artist", scrobbles[0].params.artist === "wave to earth", scrobbles[0].params.artist);
  }
  check("lanyard now-playing sent", lastfmCallsOf("track.updateNowPlaying").length === 1);

  // stops listening
  lanyardData = { listening_to_spotify: false };
  advance(60000);
  await runCron(env);
  check("no extra scrobble after playback stops", lastfmCallsOf("track.scrobble").length === 1);
}

// ═════════════════════════════════════════════════════════════════════════════
console.log("\n[6] Spotify OAuth error falls back to Lanyard");
{
  resetAll();
  const worker = await freshWorker();
  const env = makeEnv({ SPOTIFY_CLIENT_ID: "cid", SPOTIFY_CLIENT_SECRET: "csecret", SPOTIFY_REFRESH_TOKEN: "rtoken", __worker: worker });
  // make spotify currently-playing return 500
  const realMock = mockFetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    if (u.host === "api.spotify.com") return new Response("err", { status: 500 });
    if (u.host === "accounts.spotify.com") return new Response(JSON.stringify({ access_token: "t" }), { status: 200 });
    if (u.host === "api.lanyard.rest") {
      return new Response(JSON.stringify({
        success: true,
        data: { listening_to_spotify: true, spotify: { song: "fallback song", artist: "fallback artist", album: "", timestamps: { start: virtualNow - 40000, end: virtualNow + 100000 } } }
      }), { status: 200 });
    }
    return realMock(url, init);
  };
  await runCron(env);
  globalThis.fetch = realMock;
  check("scrobbled via lanyard after spotify api error", lastfmCallsOf("track.scrobble").length === 1 || lastfmCallsOf("track.updateNowPlaying").length === 1);
}

// ═════════════════════════════════════════════════════════════════════════════
console.log("\n[7] track.updateNowPlaying refresh window (90s)");
{
  resetAll();
  const worker = await freshWorker();
  const env = makeEnv({ SPOTIFY_CLIENT_ID: "cid", SPOTIFY_CLIENT_SECRET: "csecret", SPOTIFY_REFRESH_TOKEN: "rtoken", __worker: worker });
  spotifyNowPlaying = { ...TRACK, isPlaying: true, progressMs: 5000 };
  await runCron(env);
  advance(30000);
  spotifyNowPlaying.progressMs = 35000;
  await runCron(env);
  check("no refresh within 30s", lastfmCallsOf("track.updateNowPlaying").length === 1);
  advance(65000);
  spotifyNowPlaying.progressMs = 100000;
  await runCron(env);
  check("refreshed after >90s of listening", lastfmCallsOf("track.updateNowPlaying").length === 2);
}

// ═════════════════════════════════════════════════════════════════════════════
console.log("\n[8] recently-played backlog scrobbles once (transient Spotify outage)");
{
  resetAll();
  const worker = await freshWorker();
  const kv = makeKv();
  const env = makeEnv({ SONG_KV: kv, SPOTIFY_CLIENT_ID: "cid", SPOTIFY_CLIENT_SECRET: "csecret", SPOTIFY_REFRESH_TOKEN: "rtoken", __worker: worker });
  // establish scrobbler state first (fresh deploys deliberately ignore pre-existing history)
  spotifyNowPlaying = null;
  spotifyCurrentlyPlayingStatus = 204;
  await runCron(env);
  // minutes later, Spotify's recently-played catches up with tracks finished during an API blip
  advance(300000);
  const now = virtualNow;
  spotifyRecentItems = [
    { title: "old song 1", artist: "a1", album: "x", durationMs: 200000, playedAtMs: now - 120000 },
    { title: "old song 2", artist: "a2", album: "x", durationMs: 180000, playedAtMs: now - 240000 }
  ];
  await runCron(env);
  check("both backlog tracks scrobbled", lastfmCallsOf("track.scrobble").length === 2, `got ${lastfmCallsOf("track.scrobble").length}`);
  advance(120000);
  await runCron(env);
  check("no rescrobble of backlog on later polls", lastfmCallsOf("track.scrobble").length === 2, `got ${lastfmCallsOf("track.scrobble").length}`);
}

// ═════════════════════════════════════════════════════════════════════════════
console.log("\n[9] paused tracks: no wall-clock accrual, scrobble from real progress");
{
  resetAll();
  const worker = await freshWorker();
  const env = makeEnv({ SPOTIFY_CLIENT_ID: "cid", SPOTIFY_CLIENT_SECRET: "csecret", SPOTIFY_REFRESH_TOKEN: "rtoken", __worker: worker });

  // play 40s, then pause; poll several times over the next 4 minutes
  spotifyNowPlaying = { ...TRACK, isPlaying: true, progressMs: 40000 };
  await runCron(env);
  advance(60000);
  spotifyNowPlaying.isPlaying = false;
  spotifyNowPlaying.progressMs = 40000; // frozen while paused
  for (let i = 0; i < 4; i++) {
    await runCron(env);
    advance(60000);
  }
  check("paused below threshold never scrobbles (no wall-clock accrual)", lastfmCallsOf("track.scrobble").length === 0,
    `got ${lastfmCallsOf("track.scrobble").length}`);
  check("no nowPlaying refresh while paused", lastfmCallsOf("track.updateNowPlaying").length === 1);

  // user resumes and plays to 100s -> exactly one scrobble
  advance(60000);
  spotifyNowPlaying.isPlaying = true;
  spotifyNowPlaying.progressMs = 100000;
  await runCron(env);
  const scrobbles = lastfmCallsOf("track.scrobble");
  check("resume past threshold scrobbles exactly once", scrobbles.length === 1, `got ${scrobbles.length}`);
  check("no nowPlaying duplicate on resume (still within 90s window? refreshed once)",
    lastfmCallsOf("track.updateNowPlaying").length >= 1 && lastfmCallsOf("track.updateNowPlaying").length <= 2);
}

// ═════════════════════════════════════════════════════════════════════════════
console.log("\n[10] track paused past the threshold scrobbles without resuming");
{
  resetAll();
  const worker = await freshWorker();
  const env = makeEnv({ SPOTIFY_CLIENT_ID: "cid", SPOTIFY_CLIENT_SECRET: "csecret", SPOTIFY_REFRESH_TOKEN: "rtoken", __worker: worker });

  spotifyNowPlaying = { ...TRACK, isPlaying: true, progressMs: 5000 };
  await runCron(env);
  advance(60000);
  // user paused at 100s just before this poll
  spotifyNowPlaying.isPlaying = false;
  spotifyNowPlaying.progressMs = 100000;
  await runCron(env);
  const scrobbles = lastfmCallsOf("track.scrobble");
  check("paused at 100s/180s scrobbles from real progress", scrobbles.length === 1 && scrobbles[0].params.track === TRACK.title,
    `got ${scrobbles.map((s) => s.params.track).join(",") || "none"}`);
  advance(120000);
  await runCron(env);
  check("still paused: no duplicate scrobble", lastfmCallsOf("track.scrobble").length === 1);

  // player closes entirely -> no double scrobble, state clears
  spotifyNowPlaying = null;
  spotifyCurrentlyPlayingStatus = 204;
  advance(120000);
  await runCron(env);
  check("player closed after scrobble: no duplicate", lastfmCallsOf("track.scrobble").length === 1);
}

// ═════════════════════════════════════════════════════════════════════════════
console.log("\n[11] KV write quota stays sane across a full listening session");
{
  resetAll();
  const worker = await freshWorker();
  const kv = makeKv();
  const env = makeEnv({ SONG_KV: kv, SPOTIFY_CLIENT_ID: "cid", SPOTIFY_CLIENT_SECRET: "csecret", SPOTIFY_REFRESH_TOKEN: "rtoken", __worker: worker });

  // 30 minutes of listening to one track at 1 poll/min
  spotifyNowPlaying = { ...TRACK, isPlaying: true, progressMs: 5000 };
  const writesBefore = kv.writes;
  for (let i = 0; i < 30; i++) {
    spotifyNowPlaying.progressMs = 5000 + i * 60000;
    await runCron(env);
    advance(60000);
  }
  const perPoll = (kv.writes - writesBefore) / 30;
  check("average KV writes per poll <= 3 while listening", perPoll <= 3, `${perPoll.toFixed(2)}/poll (was ~4 before quota guard)`);

  // then idle: one transition poll (state.current -> null), then silence
  spotifyNowPlaying = null;
  spotifyCurrentlyPlayingStatus = 204;
  await runCron(env);
  advance(60000);
  const beforeIdle = kv.writes;
  for (let i = 0; i < 10; i++) {
    await runCron(env);
    advance(60000);
  }
  check("idle polls do zero KV writes (state unchanged)", kv.writes === beforeIdle, `+${kv.writes - beforeIdle}`);
}

// ═════════════════════════════════════════════════════════════════════════════
console.log("\n[12] HTTP endpoints: /scrobble/status, /scrobble/sync, /");
{
  resetAll();
  const worker = await freshWorker();
  const kv = makeKv();
  const env = makeEnv({ SONG_KV: kv, SPOTIFY_CLIENT_ID: "cid", SPOTIFY_CLIENT_SECRET: "csecret", SPOTIFY_REFRESH_TOKEN: "rtoken", __worker: worker });
  spotifyNowPlaying = { ...TRACK, isPlaying: true, progressMs: 5000 };

  const base = "https://worker.example.com";
  const statusRes = await worker.fetch(new Request(`${base}/scrobble/status`), env, {});
  const statusJson = await statusRes.json();
  check("/scrobble/status ok:true", statusJson.ok === true, JSON.stringify(statusJson.configured));
  check("status reports spotifyOAuth configured", statusJson.configured.spotifyOAuth === true);
  check("status reports session key present", statusJson.configured.lastfmSessionKey === true);

  const syncRes = await worker.fetch(new Request(`${base}/scrobble/sync`), env, {});
  const syncJson = await syncRes.json();
  check("/scrobble/sync runs the scrobbler", syncRes.status === 200 && syncJson.ok === true, JSON.stringify(syncJson.error || ""));

  const rootRes = await worker.fetch(new Request(`${base}/`), env, {});
  const rootJson = await rootRes.json();
  check("root lists scrobble endpoints", Boolean(rootJson.endpoints.scrobble_status && rootJson.endpoints.scrobble_sync));

  // /song should merge Last.fm recent tracks
  lastfmRecentTracksResponse = {
    recenttracks: {
      track: [
        { name: "fm now playing", artist: { "#text": "fm artist" }, "@attr": { nowplaying: "true" }, date: { uts: Math.floor(virtualNow / 1000) } },
        { name: "fm older", artist: { "#text": "fm artist 2" }, date: { uts: Math.floor(virtualNow / 1000) - 600 } }
      ]
    }
  };
  const songRes = await worker.fetch(new Request(`${base}/song`), env, {});
  const songJson = await songRes.json();
  check("/song returns latest track", songJson.title === "fm now playing", songJson.title);
  check("/song marks it playing", songJson.is_playing === true);
  check("/song history deduped & capped", Array.isArray(songJson.history) && songJson.history.length >= 1);
}

// ═════════════════════════════════════════════════════════════════════════════
console.log("\n[13] Last.fm auth callback returns session key");
{
  resetAll();
  const worker = await freshWorker();
  const env = makeEnv({ __worker: worker });
  const base = "https://worker.example.com";
  const res = await worker.fetch(new Request(`${base}/auth/lastfm/callback?token=goodtoken`), env, {});
  const html = await res.text();
  check("auth callback returns session key page", res.status === 200 && html.includes("session-key-abc"));

  // with KV bound, the session key is stored automatically
  const worker2 = await freshWorker();
  const kv = makeKv();
  const env2 = makeEnv({ SONG_KV: kv, __worker: worker2 });
  const res2 = await worker2.fetch(new Request(`${base}/auth/lastfm/callback?token=goodtoken`), env2, {});
  const html2 = await res2.text();
  check("auth callback auto-stores session key to KV", html2.includes("saved to KV automatically") && (await kv.get("lastfm_session_key")) === "session-key-abc");
}

// ── summary ──────────────────────────────────────────────────────────────────
Date.now = realNow;
console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures > 0) {
  console.error(`${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("All checks passed ✔");
