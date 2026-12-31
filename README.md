# kunal1320k — profile + song-history Worker

Personal profile site (GitHub Pages: `index.html` / `index.js` / `index.css`) plus a
Cloudflare Worker (`api/worker.js`) that powers the "now playing" widget, song history,
and visitor counter.

- **Live site:** https://kunal1320k.github.io/myprofile/
- **Live Worker:** https://kunal-profile-services.kunalrana1320k.workers.dev

## Koi pond

The raw view embeds a pixel-art koi pond beside the links. `koi/` is a vendored copy of
[sloemo01/koi-no-yume](https://github.com/sloemo01/koi-no-yume) (MIT, see `koi/LICENSE`).
`koi/embed.html?embed=1` is a minimal HUD-less shell used by the iframe, and
`koi/embed-config.js` picks a compact profile for the narrow phone panel and a wider
profile for desktop, and sets the embed's default mood to the midnight night-water
theme. A small theme picker in the pond's corner (`koi/embed-ui.js`) lets visitors
switch between Sunny, Deep clear, Mist, Sunset, Moonlight, Midnight, and Rain, and
remembers the choice locally. In embed mode the rowboat and cloud-shadow field are
disabled so the small pond stays readable, and touch gestures allow vertical page
scrolling over the pond. On desktop (width ≥ 960px) links, pond, and live lyrics sit
in one row, with the links centred in the space beside the pond.
The site CSP allows the same-origin frame via `frame-src 'self'`.

---

## How playback sync works

- The Worker reads public **ListenBrainz** data for the profile's `now playing` and
  recent-listens list. No API key is required for reads.
- Trusted sync clients can push a track to the Worker with an authenticated
  `POST /song`. This is used by:
  - `scripts/spotify-sync.ps1` (Spotify Desktop on Windows via SMTC)
  - the separate Revera extension (must send the same bearer token)
- The public profile page only **reads** from the Worker and caches playback locally in
  the visitor's browser. It never writes to the shared Worker.

## Security model

- **Read endpoints** (`GET /song`, `/last-played`, `/history`) are public. Browser CORS
  is restricted to `https://kunal1320k.github.io` by default. Override with a
  comma-separated `ALLOWED_ORIGINS` Worker variable if the site moves to another origin.
- **Write endpoints** (`POST /song`, `/last-played`, `/history`) require
  `Authorization: Bearer <SONG_WRITE_TOKEN>`. If `SONG_WRITE_TOKEN` is missing or
  shorter than 16 characters, writes fail closed with `503`.
- **Input limits:** JSON body max 4 KB, `title` and `artist` max 200 characters each.
  `date_time` is always computed by the Worker and never taken from the request.
- **Frontend:** listening history is built with DOM APIs and `textContent` (never raw
  `innerHTML`). A Content-Security-Policy meta tag blocks inline script execution,
  plugins, base-URL hijacking, and form exfiltration. The policy allows `'unsafe-eval'`
  only because Spotify's own IFrame API bundle needs it.
- `POST /visitor` remains mock/unauthenticated in-memory state; the current site does
  not use it for anything sensitive.

## First-time setup

1. Generate a random token (32 bytes hex).

   Linux/macOS/Git Bash:

   ```bash
   openssl rand -hex 32
   ```

   Windows PowerShell 5.1+:

   ```powershell
   $b = New-Object byte[] 32
   [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
   ($b | ForEach-Object { $_.ToString('x2') }) -join ''
   ```

2. Store it as a Worker secret and deploy:

   ```bash
   npx wrangler secret put SONG_WRITE_TOKEN
   npx wrangler deploy
   ```

   The secret persists across later `wrangler deploy` runs. Keep a copy in your
   password manager; it cannot be read back from Cloudflare.

3. Configure trusted writers with the same token:

   - **Desktop sync:** set a user environment variable and reopen your apps/terminal,
     or pass `-WorkerToken` directly:

     ```powershell
     setx SONG_WRITE_TOKEN "your-token-here"
     ```

     Then launch Spotify from the shortcut created by
     `scripts/setup-spotify-launcher.ps1`.

   - **Revera extension:** update the standalone extension to send
     `Authorization: Bearer <token>` on `POST /song`, then enter the token in its
     settings. Older builds that do not send the header will receive `401`.

4. Optional KV persistence: create a KV namespace and uncomment/add the binding in
   `wrangler.toml`:

   ```toml
   [[kv_namespaces]]
   binding = "SONG_KV"
   id = "<your-kv-namespace-id>"
   ```

## Endpoints

| Endpoint | Auth | Description |
| --- | --- | --- |
| `GET /song` `/last-played` `/history` | Public (site-origin CORS) | Current/last played song + history |
| `POST /song` `/last-played` `/history` | Bearer `SONG_WRITE_TOKEN` | Save a played track (trusted sync clients only) |
| `GET/POST /visitor` | Public | Legacy in-memory visitor counter |

## Local tests

```bash
node tests/worker.test.mjs
```

The suite covers ListenBrainz reads, write authentication, CORS allowlisting, input
validation, frontend XSS/write regressions, KV persistence, and fallback behavior. It
runs offline with mocked ListenBrainz/KV state.

## Auto-deploy

- `.github/workflows/static.yml` publishes the repository to GitHub Pages on pushes to
  `main`.
- `.github/workflows/deploy-worker.yml` runs the tests and deploys the Worker when
  `CLOUDFLARE_API_TOKEN` is configured as a repository secret.
