// Local test harness for the ListenBrainz-powered song history Worker (api/worker.js).
// Runs the real worker code in Node with a mocked ListenBrainz API and a virtual
// clock. No network access required.
//
// Usage: node tests/worker.test.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const workerSrc = fs.readFileSync(new URL("../api/worker.js", import.meta.url), "utf8");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "worker-test-"));

// fresh module instance per test section -> isolates the worker's module-level
// warm caches (edgeLastPlayed, edgeSongHistory, ...) between tests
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

// ── mock ListenBrainz state ──────────────────────────────────────────────────
let lbPlayingNowResponse = { payload: { playing_now: false, listens: [] } };
let lbListensResponse = { payload: { listens: [] } };
let lbStatus = 200;
const lbCalls = [];

async function mockFetch(url) {
  const u = new URL(url);
  if (u.origin === "https://api.listenbrainz.org") {
    lbCalls.push({ pathname: u.pathname });
    if (lbStatus !== 200) return new Response("err", { status: lbStatus });
    if (u.pathname.endsWith("/playing-now")) {
      return new Response(JSON.stringify(lbPlayingNowResponse), { status: 200 });
    }
    if (u.pathname.endsWith("/listens")) {
      return new Response(JSON.stringify(lbListensResponse), { status: 200 });
    }
    return new Response("not found", { status: 404 });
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

const TEST_WRITE_TOKEN = "test-write-token-0123456789abcdef";
const PROFILE_ORIGIN = "https://kunal1320k.github.io";

function authHeaders(extra = {}) {
  return { Authorization: `Bearer ${TEST_WRITE_TOKEN}`, ...extra };
}

function makeEnv(overrides = {}) {
  return {
    LISTENBRAINZ_USERNAME: "kunal1320k",
    SONG_WRITE_TOKEN: TEST_WRITE_TOKEN,
    ...overrides
  };
}

function resetAll() {
  lbPlayingNowResponse = { payload: { playing_now: false, listens: [] } };
  lbListensResponse = { payload: { listens: [] } };
  lbStatus = 200;
  lbCalls.length = 0;
}

function lbListen(name, artist, { utsSec } = {}) {
  const tr = { track_metadata: { track_name: name, artist_name: artist } };
  if (utsSec !== undefined) tr.listened_at = utsSec;
  return tr;
}

// ═════════════════════════════════════════════════════════════════════════════
console.log("\n[1] GET /song serves ListenBrainz now-playing + history");
{
  resetAll();
  const worker = await freshWorker();
  const kv = makeKv();
  const env = makeEnv({ SONG_KV: kv, __worker: worker });

  lbPlayingNowResponse = {
    payload: {
      playing_now: true,
      listens: [lbListen("love.", "wave to earth")]
    }
  };
  lbListensResponse = {
    payload: {
      listens: [
        lbListen("Seasons", "wave to earth", { utsSec: Math.floor(virtualNow / 1000) - 300 }),
        lbListen("bad luck", "wave to earth", { utsSec: Math.floor(virtualNow / 1000) - 700 })
      ]
    }
  };

  const res = await worker.fetch(new Request("https://worker.example.com/song"), env, {});
  const j = await res.json();
  check("returns the now-playing track", j.title === "love." && j.artist === "wave to earth", `${j.title} / ${j.artist}`);
  check("marks it playing", j.is_playing === true);
  check("history has no duplicates", j.history.length === 3, `got ${j.history.length}`);
  check("history is newest-first", j.history[0].title === "love." && j.history[2].title === "bad luck");
  check("uses public ListenBrainz API (no secret needed)", lbCalls.length === 2 && lbCalls[0].pathname.includes("/user/kunal1320k/"));
}

// ═════════════════════════════════════════════════════════════════════════════
console.log("\n[2] now-playing preference & stale is_playing expiry");
{
  resetAll();
  const worker = await freshWorker();
  const kv = makeKv();
  const env = makeEnv({ SONG_KV: kv, __worker: worker });

  // seed KV with a "live" song, then serve while Last.fm says nothing is playing
  const seeded = { title: "old live song", artist: "x", timestamp: virtualNow, date_time: "t", is_playing: true };
  kv.store.set("last_played_song", JSON.stringify(seeded));

  lbListensResponse = { payload: { listens: [
    lbListen("finished song", "y", { utsSec: Math.floor(virtualNow / 1000) - 120 })
  ] } };
  let res = await worker.fetch(new Request("https://worker.example.com/song"), env, {});
  let j = await res.json();
  check("recent local live song wins over older Last.fm entry", j.title === "old live song", j.title);

  // 4 minutes later the same local song is stale -> expired, Last.fm takes over
  advance(240000);
  res = await worker.fetch(new Request("https://worker.example.com/song"), env, {});
  j = await res.json();
  check("stale is_playing expires after 3 minutes", j.is_playing === false, `title=${j.title} playing=${j.is_playing}`);
}

// ═════════════════════════════════════════════════════════════════════════════
console.log("\n[3] Write auth, CORS, validation & XSS hardening");
{
  resetAll();
  const kv = makeKv();
  const env = makeEnv({ SONG_KV: kv });
  const worker = await freshWorker();
  const base = "https://worker.example.com";
  const postSong = (body, headers = {}, targetEnv = env) => worker.fetch(new Request(`${base}/song`, {
    method: "POST",
    headers,
    body: JSON.stringify(body)
  }), targetEnv, {});
  const validSong = { title: "secure song", artist: "secure artist", is_playing: true };

  let res = await postSong(validSong);
  check("unauthenticated POST is rejected (401)", res.status === 401, `status ${res.status}`);
  check("rejected POST does not write to KV", !kv.store.has("last_played_song"));

  res = await postSong(validSong, { Authorization: `Bearer wrong-${TEST_WRITE_TOKEN}` });
  check("wrong bearer token is rejected (401)", res.status === 401, `status ${res.status}`);

  res = await postSong({ ...validSong, title: 123 }, authHeaders());
  let j = await res.json();
  check("non-string fields rejected without leaking internals (400)",
    res.status === 400 && !/trim is not a function/i.test(j.error || ""), JSON.stringify(j));

  res = await postSong({ ...validSong, title: "a".repeat(5000) }, authHeaders());
  check("oversized body rejected (413)", res.status === 413, `status ${res.status}`);

  res = await postSong({ ...validSong, title: "a".repeat(201) }, authHeaders());
  check("oversized title rejected (400)", res.status === 400, `status ${res.status}`);

  const envNoToken = makeEnv({ SONG_KV: kv });
  delete envNoToken.SONG_WRITE_TOKEN;
  res = await postSong(validSong, authHeaders(), envNoToken);
  check("missing SONG_WRITE_TOKEN fails closed (503)", res.status === 503, `status ${res.status}`);

  res = await postSong({
    title: "<img src=x onerror=alert(1)>",
    artist: "x",
    date_time: "<script>alert(1)</script>",
    is_playing: true
  }, authHeaders());
  j = await res.json();
  check("valid token accepts the write", res.status === 200 && j.success === true, `status ${res.status}`);
  check("server derives date_time instead of trusting caller input",
    Boolean(j.stored) && j.stored.date_time !== "<script>alert(1)</script>");

  // CORS: only the profile origin may read from a browser; browser POST is not allowed.
  const preflight = await worker.fetch(new Request(`${base}/song`, {
    method: "OPTIONS",
    headers: { Origin: PROFILE_ORIGIN, "Access-Control-Request-Method": "GET" }
  }), env, {});
  check("profile origin gets exact CORS allowlist header",
    preflight.headers.get("Access-Control-Allow-Origin") === PROFILE_ORIGIN,
    String(preflight.headers.get("Access-Control-Allow-Origin")));
  check("CORS preflight does not advertise POST",
    !(preflight.headers.get("Access-Control-Allow-Methods") || "").includes("POST"));

  const evilPreflight = await worker.fetch(new Request(`${base}/song`, {
    method: "OPTIONS",
    headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "GET" }
  }), env, {});
  check("untrusted origin gets no CORS allow header",
    evilPreflight.headers.get("Access-Control-Allow-Origin") === null);

  const allowedGet = await worker.fetch(new Request(`${base}/song`, { headers: { Origin: PROFILE_ORIGIN } }), env, {});
  check("GET allows profile origin and varies on Origin",
    allowedGet.headers.get("Access-Control-Allow-Origin") === PROFILE_ORIGIN &&
    (allowedGet.headers.get("Vary") || "").includes("Origin"));
  const evilGet = await worker.fetch(new Request(`${base}/song`, { headers: { Origin: "https://evil.example" } }), env, {});
  check("GET does not allow untrusted origins", evilGet.headers.get("Access-Control-Allow-Origin") === null);

  const putRes = await worker.fetch(new Request(`${base}/song`, {
    method: "PUT",
    headers: authHeaders(),
    body: "{}"
  }), env, {});
  check("unsupported /song method rejected (405)", putRes.status === 405, `status ${putRes.status}`);
}

// ═════════════════════════════════════════════════════════════════════════════
console.log("\n[4] POST /song stores, dedupes and caps history; survives isolate restart via KV");
{
  resetAll();
  const kv = makeKv();
  const env = makeEnv({ SONG_KV: kv });
  const workerA = await freshWorker();
  const base = "https://worker.example.com";

  for (let i = 0; i < 20; i++) {
    const res = await workerA.fetch(new Request(`${base}/song`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ title: `song ${i}`, artist: `artist ${i}`, is_playing: true })
    }), env, {});
    const j = await res.json();
    if (i === 0) check("POST returns stored entry", j.success === true && j.stored.title === "song 0");
  }
  check("history capped at 15", kv.store.has("song_history") && JSON.parse(kv.store.get("song_history")).length === 15,
    `${kv.store.has("song_history") ? JSON.parse(kv.store.get("song_history")).length : "no kv"}`);

  // a brand-new isolate (cold start) reads the same history from KV
  const workerB = await freshWorker();
  const res = await workerB.fetch(new Request(`${base}/song`), env, {});
  const j = await res.json();
  check("cold isolate serves KV-persisted history", j.history.length === 15, `got ${j.history.length}`);

  // a cold isolate receiving a new POST must preserve prior KV history (not overwrite it with [newSong])
  const workerC = await freshWorker();
  advance(5000);
  await workerC.fetch(new Request(`${base}/song`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ title: "new cold song", artist: "cold artist", is_playing: true, timestamp: virtualNow })
  }), env, {});
  lbListensResponse = {
    payload: {
      listens: [lbListen("older listenbrainz song", "lb artist", { utsSec: Math.floor(virtualNow / 1000) - 600 })]
    }
  };
  const resC = await workerC.fetch(new Request(`${base}/song`), env, {});
  const jC = await resC.json();
  check("cold isolate POST preserves prior history above older ListenBrainz tracks",
    jC.history.length === 15 && jC.history[0].title === "new cold song" && jC.history[1].title === "song 19",
    `got ${jC.history.slice(0, 3).map(x => x.title).join(", ")}`);

  // POST with missing fields is rejected cleanly
  const bad = await workerA.fetch(new Request(`${base}/song`, { method: "POST", headers: authHeaders(), body: JSON.stringify({ title: "x" }) }), env, {});
  check("POST without artist rejected (400)", bad.status === 400);
}

// ═════════════════════════════════════════════════════════════════════════════
console.log("\n[5] KV write quota guard (no per-poll write storm)");
{
  resetAll();
  const kv = makeKv();
  const env = makeEnv({ SONG_KV: kv });
  const worker = await freshWorker();
  const base = "https://worker.example.com";

  // same song POSTed every 15s for 10 minutes (site polling behaviour)
  for (let i = 0; i < 40; i++) {
    await worker.fetch(new Request(`${base}/song`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ title: "same song", artist: "same artist", is_playing: true, timestamp: virtualNow })
    }), env, {});
    advance(15000);
  }
  check("repeated POSTs of the same song stay under ~2 KV writes/min", kv.writes <= 45, `${kv.writes} writes for 40 polls (was 80 before quota guard)`);

  // Last.fm GET /song with an unchanged track must not write either
  const before = kv.writes;
  lbPlayingNowResponse = { payload: { playing_now: true, listens: [
    lbListen("same song", "same artist")
  ] } };
  advance(120000); // clear the 60s throttle window
  for (let i = 0; i < 5; i++) {
    await worker.fetch(new Request(`${base}/song`), env, {});
    advance(10000);
  }
  check("GET /song with unchanged track does not churn KV", kv.writes - before <= 6, `+${kv.writes - before}`);
}

// ═════════════════════════════════════════════════════════════════════════════
console.log("\n[6] ListenBrainz outage: graceful fallback to stored song");
{
  resetAll();
  const kv = makeKv();
  const env = makeEnv({ SONG_KV: kv });
  const worker = await freshWorker();
  const base = "https://worker.example.com";

  await worker.fetch(new Request(`${base}/song`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ title: "cached song", artist: "cached artist", is_playing: false })
  }), env, {});

  lbStatus = 503;
  const res = await worker.fetch(new Request(`${base}/song`), env, {});
  const j = await res.json();
  check("serves cached song when ListenBrainz is down", j.success === true && j.title === "cached song", `${j.title} / ${j.error || "ok"}`);
  lbStatus = 200;
}

// ═════════════════════════════════════════════════════════════════════════════
console.log("\n[7] visitor counter & root endpoint");
{
  resetAll();
  const worker = await freshWorker();
  const env = makeEnv({ __worker: worker });
  const base = "https://worker.example.com";

  const mkReq = (ip, method = "POST") => new Request(`${base}/visitor`, {
    method,
    headers: { "CF-Connecting-IP": ip }
  });
  const a1 = await (await worker.fetch(mkReq("1.1.1.1"), env, {})).json();
  const a2 = await (await worker.fetch(mkReq("1.1.1.1"), env, {})).json();
  const b1 = await (await worker.fetch(mkReq("2.2.2.2"), env, {})).json();
  check("unique visitor increments", a1.counted === true && a1.count === 18, JSON.stringify(a1));
  check("same visitor not double-counted", a2.counted === false && a2.count === 18);
  check("second visitor increments", b1.counted === true && b1.count === 19);

  const root = await (await worker.fetch(new Request(`${base}/`), env, {})).json();
  check("root lists song + visitor endpoints", Boolean(root.endpoints.song && root.endpoints.visitor));
  check("no scrobble/auth endpoints remain", !root.endpoints.scrobble_status && !root.endpoints.auth_lastfm && !root.endpoints.auth_spotify);

  const status = await worker.fetch(new Request(`${base}/scrobble/status`), env, {});
  check("removed /scrobble/status now falls through to root", status.status === 200 && (await status.json()).service === "kunal-profile-services");
}

// ═════════════════════════════════════════════════════════════════════════════
console.log("\n[8] Frontend XSS & write hardening");
{
  const indexSrc = fs.readFileSync(new URL("../index.js", import.meta.url), "utf8");
  const htmlSrc = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");

  check("history is rendered with textContent, never innerHTML",
    !/rawHistoryList\.innerHTML\s*=/.test(indexSrc) &&
    indexSrc.includes("titleSpan.textContent = item.title") &&
    indexSrc.includes("artistSpan.textContent = item.artist"));
  check("public frontend never writes to the shared Worker",
    !/saveSongOnline/.test(indexSrc) &&
    !/fetch\s*\(\s*ONLINE_STORAGE_CONFIG\.endpoint[\s\S]{0,200}?method:\s*["']POST["']/.test(indexSrc));

  const cspMatch = htmlSrc.match(/http-equiv=["']Content-Security-Policy["'][^>]*content="([^"]+)"/i);
  const csp = cspMatch ? cspMatch[1] : "";
  const scriptSrc = (csp.match(/script-src([^;]+)/) || [])[1] || "";
  check("CSP meta tag is present", Boolean(csp));
  check("CSP blocks inline script execution", Boolean(scriptSrc) && !/unsafe-inline/.test(scriptSrc));
  check("CSP blocks objects, base-uri hijacking, and form exfiltration",
    /object-src 'none'/.test(csp) && /base-uri 'none'/.test(csp) && /form-action 'none'/.test(csp));
}

// ── summary ──────────────────────────────────────────────────────────────────
Date.now = realNow;
console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures > 0) {
  console.error(`${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("All checks passed ✔");
