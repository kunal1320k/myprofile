# YouTube Music Playback (Revera Extension)

YouTube Music `audio-source` and `download-source` extension for [Revera](https://github.com/caruno-git/Revera), inspired by [Sonara](https://github.com/Inventor365/Sonara)'s `TrackMatcher` and Innertube stream resolver.

## What it does
- **Plays songs from YouTube Music instead of Spotify:** Even when signed into Spotify, Revera routes track playback through `audio-source` first, resolving matching tracks on YouTube Music and playing them in Revera's native player.
- **Sonara-style recording matching:** Strips packaging tags (`Official Audio`, `From "..."`, `Remastered`), enforces version alignment (`Live`, `Remix`, `Acoustic`, `Instrumental`, `Slowed`, etc.), checks artist credits and duration tolerance, and supports Japanese kana-to-romaji & CJK script matching.
- **Direct Innertube streaming (`ANDROID_VR` + `VISIONOS`):** Resolves direct `googlevideo.com` audio URLs (Opus up to ~160 kbps or AAC M4A ~128 kbps) with a 16 KB CDN byte-range probe past 1 MiB to catch throttled/403 streams before playback.
- **Downloads (`download-source`):** Supplies length-verified AAC (`.m4a`) streams for Revera's offline downloader.
- **Playback settings integration:** Exposes per-network Wi-Fi / Mobile Data audio quality directly in **Settings → Playback**.

## Install in Revera
1. Open **Revera → Settings → Extensions → Install from an address**.
2. Paste: `https://kunal1320k.github.io/myprofile/revera-ytmusic-ext/extension.zip` (or copy `extension.zip` to your device and install from file).
3. Review the permissions and tap **Install**.
4. In **Settings → Playback**, make sure **YouTube Music Playback** is ordered above Spotify.
