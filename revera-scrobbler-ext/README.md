# Profile & ListenBrainz Scrobbler (Revera Extension)

Real-time scrobbler extension for [Revera](https://github.com/caruno-git/Revera).

## What it does
- **Instant Now Playing on your profile page:** Sends `start`, `resume`, 15s `progress` heartbeats, and `pause`/`skip`/`end` events directly to your Cloudflare Worker (`POST /song`).
- **ListenBrainz scrobbling (optional):** Paste your ListenBrainz User Token from `https://listenbrainz.org/settings/` into the extension settings to also submit `playing_now` and completed listens (`single` / offline queue).

## Install in Revera
1. Open **Revera → Settings → Extensions → Install from an address**.
2. Paste: `https://kunal1320k.github.io/myprofile/revera-scrobbler-ext/extension.zip`
3. Review the permissions and tap **Install**.
4. Open the extension's settings to verify your Worker URL and optionally paste your ListenBrainz User Token.
