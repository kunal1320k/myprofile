# kunal1320k — profile + Spotify→Last.fm scrobbler

Personal profile site (GitHub Pages: `index.html` / `index.js` / `index.css`) plus a
Cloudflare Worker (`api/worker.js`) that powers the "now playing" widget, song history,
visitor counter, and a **Spotify → Last.fm scrobbler** that runs every minute via a
Cron Trigger.

**Live Worker:** https://kunal-profile-services.kunalrana1320k.workers.dev

---

## Why the scrobbler stopped working (and how to fix it)

The scrobbler code lives in this repo but the Worker on Cloudflare was still running an
**older build** (one without the `/scrobble/*` endpoints). Code only scrobbles once it is
deployed. Fix:

```bash
npx wrangler login        # one-time
npx wrangler deploy       # from the repo root — deploys api/worker.js + cron trigger
```

Then finish the one-time setup below and verify with
`https://kunal-profile-services.kunalrana1320k.workers.dev/scrobble/status`.

---

## One-time setup

### 1. Bind KV (required for reliable scrobbling)

KV stores the scrobbler's dedup state and song history. Without it, state lives only in
a warm isolate and can be lost on restarts.

```bash
npx wrangler kv namespace create SONG_KV
```

Put the generated id into `wrangler.toml`:

```toml
[[kv_namespaces]]
binding = "SONG_KV"
id = "<your_kv_namespace_id>"
```

### 2. Last.fm API secret (required)

The Worker signs scrobble requests with your Last.fm shared secret:

1. Create an API account at https://www.last.fm/api/account/create
   (or open your existing API account page) — you need the **Shared Secret** that
   matches the API key already used in `api/worker.js`.
2. `npx wrangler secret put LASTFM_API_SECRET`

### 3. Authorize the accounts (browser, ~1 minute)

With KV bound, the auth flows store tokens automatically — no manual secret copying:

- **Spotify (primary source):** visit
  `https://kunal-profile-services.kunalrana1320k.workers.dev/auth/spotify`
  → log in → token is saved to KV.
  *(Add `https://kunal-profile-services.kunalrana1320k.workers.dev/auth/spotify/callback`
  as a Redirect URI in your Spotify app dashboard first.)*
- **Last.fm (scrobble target):** visit
  `https://kunal-profile-services.kunalrana1320k.workers.dev/auth/lastfm`
  → allow access → session key is saved to KV.

**Fallback source (no setup):** if Spotify OAuth isn't configured, the scrobbler reads
what you're playing from Discord via [Lanyard](https://github.com/Phineas/lanyard)
(Discord ID `1085524274774802515`). This only works while Discord reports your Spotify
status — join the [Lanyard Discord server](https://discord.gg/lanyard) for it to be active.

### 4. Optional secrets

| Secret | Purpose |
| --- | --- |
| `LASTFM_USERNAME` | override Last.fm user (default `kunal1320k`) |
| `LASTFM_API_KEY` | override API key (default baked into `api/worker.js`) |
| `LASTFM_SESSION_KEY` / `SPOTIFY_REFRESH_TOKEN` | set directly instead of using the auth flows |
| `DISABLE_LANYARD_SCROBBLER` | set `"true"` to disable the Discord fallback |
| `SCROBBLER_ADMIN_TOKEN` | require `Authorization: Bearer <token>` (or `?token=`) on `/scrobble/sync` |

---

## Verify it's working

1. `GET /scrobble/status` → should return `"ok": true`.
2. `POST`/`GET /scrobble/sync` → run one manual scrobble check.
3. Play a track on Spotify for **at least half its length** (Last.fm's rule, minimum 30s),
   wait a minute, then check https://www.last.fm/user/kunal1320k.

Diagnostics live in `/scrobble/status` → `state.lastAction` / `state.lastError`.

---

## Endpoints

| Endpoint | Description |
| --- | --- |
| `GET /song` `/last-played` `/history` | current/last played song + history (used by the site) |
| `POST /song` | save a played song to storage |
| `GET/POST /visitor` | visitor counter |
| `GET /scrobble/status` | scrobbler configuration & state diagnostics |
| `GET/POST /scrobble/sync` | manually trigger a scrobble check |
| `GET /auth/lastfm` → `/auth/lastfm/callback` | Last.fm session bootstrap |
| `GET /auth/spotify` → `/auth/spotify/callback` | Spotify OAuth bootstrap |

## Scrobbling rules

- Polls Spotify (OAuth) or Discord/Lanyard every minute via Cron Trigger `* * * * *`.
- Sends `track.updateNowPlaying` while a track plays (refreshed every 90s).
- Scrobbles once a track passes **50% played (max 4 min, min 30s)** — Last.fm's policy.
  Paused tracks accrue no listening time.
- Tracks finished between polls are picked up from Spotify's `recently-played` and
  deduped against live scrobbles by track key + start timestamp.
- KV writes are throttled to stay within Cloudflare's free-tier daily quota.

## Local tests

The whole scrobbler runs against mocked Spotify/Last.fm/Lanyard APIs with a virtual
clock — no network needed:

```bash
node tests/scrobbler.test.mjs
```

## Auto-deploy

`.github/workflows/deploy-worker.yml` runs the tests and deploys the Worker on every
push to `main` that touches `api/**` or `wrangler.toml` — add `CLOUDFLARE_API_TOKEN`
as a repository secret to enable it (it skips harmlessly if absent).
