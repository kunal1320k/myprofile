# kunal1320k — profile + song-history Worker

Personal profile site (GitHub Pages: `index.html` / `index.js` / `index.css`) plus a
Cloudflare Worker (`api/worker.js`) that powers the "now playing" widget, song history,
and visitor counter.

**Live Worker:** https://kunal-profile-services.kunalrana1320k.workers.dev

---

## How scrobbling works (no API keys needed!)

Scrobbling is handled by **Last.fm's official Spotify connection** — not by this repo:

1. Go to **https://www.last.fm/settings/applications**
2. Click **Connect** next to Spotify and approve it.

That's it. From then on, everything you play on Spotify — desktop app, mobile app,
web player, even Spotify Connect devices — is scrobbled to Last.fm automatically.

Notes:

- If scrobbles ever silently stop, reconnect Spotify on that same page (Last.fm
  re-imports your last ~50 tracks; older gap is lost).
- Do **not** also enable any old in-app "Scrobble to Last.fm" setting inside Spotify —
  two scrobblers to one account cause duplicate scrobbles.
- Last.fm only counts a track once you've played half of it (or 4 minutes, whichever
  comes first); tracks ≤ 30 seconds never scrobble.

The Worker only **displays** what Last.fm already knows: `GET /song` reads the public
`user.getrecenttracks` API (unsigned, uses the API key baked into `api/worker.js` —
no secret, no OAuth, no KV required to function).

## Deploy

```bash
npx wrangler deploy
```

Zero secrets, zero cron, zero KV needed. Optionally bind a KV namespace
(`wrangler.toml` comments) so song history survives worker restarts.

## Endpoints

| Endpoint | Description |
| --- | --- |
| `GET /song` `/last-played` `/history` | current/last played song + history (Last.fm + KV merge) |
| `POST /song` | save a played song to storage (used by the site) |
| `GET/POST /visitor` | visitor counter |

## Local tests

The worker runs against a mocked Last.fm API with a virtual clock — no network needed:

```bash
node tests/worker.test.mjs
```

## Auto-deploy

`.github/workflows/deploy-worker.yml` runs the tests and deploys the Worker on every
push to `main` that touches `api/**` or `wrangler.toml` — add `CLOUDFLARE_API_TOKEN`
as a repository secret to enable it (it skips harmlessly if absent).

---

### History: the removed DIY scrobbler

Earlier versions of this Worker contained a Spotify OAuth → Last.fm scrobbler
(cron polled `currently-playing` + `recently-played` every minute and signed
`track.scrobble` calls with MD5 api_sig). It was removed in favour of Last.fm's
official Spotify connection, which needs no Spotify app, client id/secret, session
keys or cron. If you ever want it back, see git history before commit
"refactor(scrobbler): remove Discord/Lanyard fallback — Spotify OAuth only" and
the Last.fm-only commit that followed it.
