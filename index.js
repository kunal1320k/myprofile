const LINKS = [
  { name: "github", handle: "/ kunal1320k", url: "https://github.com/kunal1320k" },
  { name: "reddit", handle: "/ Juicy-Jam-987", url: "https://www.reddit.com/user/Juicy-Jam-987/" },
  { name: "myanimelist", handle: "/ kunal1320k", url: "https://myanimelist.net/profile/kunal1320k" },
  { name: "telegram", handle: "/ kunal1320k", url: "https://t.me/kunal1320k" },
  { name: "youtube", handle: "/ @kunal1320k", url: "https://www.youtube.com/@kunal1320k" },
  { name: "steam", handle: "/ kunal1320k", url: "https://steamcommunity.com/id/kunal1320k/" },
  { name: "spotify", handle: "/ kunal1320k", url: "https://open.spotify.com/user/kunal1320k" },
];
// ── SPOTIFY & USER CONFIGURATION ──────────────────────────────────────────
const SPOTIFY_CONFIG = {
  // Option 1: ListenBrainz 24/7 Cloud Tracker (100% Free, No Subscription/API Key Needed)
  listenbrainz: {
    username: "kunal1320k",
    pollIntervalMs: 5000
  },

  // Option 2: Discord ID for Lanyard real-time WebSocket / REST
  discordId: "1085524274774802515",

  // kunal1320k's Spotify Playlist
  playlist: {
    id: "14d7SJJHjhwEerGgKaUa4J",
    title: "angrexxxxi",
    artist: "kunal1320k • playlist",
    albumArt: "https://mosaic.scdn.co/640/ab67616d00001e028324db1ae37be249aed887e7ab67616d00001e02b1f8da74f225fa1225cdfaceab67616d00001e02c8e97cafeb2acb85b21a777eab67616d00001e02ef694f8a1e178963cf25c2b5",
    url: "https://open.spotify.com/playlist/14d7SJJHjhwEerGgKaUa4J?si=xpg45s19Ty6RTb1aWdBUdQ"
  }
};


let revealed = false;
let isRevealing = false;
const rawRoot = document.getElementById('raw-root');
const aestheticRoot = document.getElementById('aesthetic-root');
const dropBtn = document.getElementById('drop');
const upperPlayBtn = document.getElementById('upper-play-btn');
const albumArtWrap = document.getElementById('album-art-wrap');
const waveRing = document.getElementById('wave-ring');
const treeCanvas = document.getElementById('tree-canvas');
const canvas = document.getElementById('leaves-canvas');
const treeCtx = treeCanvas.getContext('2d', { alpha: true });
const ctx = canvas.getContext('2d', { alpha: true });
const linksGrid = document.getElementById('links-grid');
const themeAudio = document.getElementById('theme-audio');
const muteBtn = document.getElementById('mute-btn');
const muteText = document.getElementById('mute-text');
const shuffleBtn = document.getElementById('shuffle-btn');

// Spotify & Visitor UI elements
const trackArt = document.getElementById('track-art');
const trackTitle = document.getElementById('track-title');
const trackArtist = document.getElementById('track-artist');
const statusMsg = document.getElementById('status-msg');
const statusDot = document.getElementById('status-indicator-dot');
const livePill = document.getElementById('spotify-live-pill');
const liveStatusText = document.getElementById('live-status-text');
const equalizer = document.getElementById('equalizer');
const progressBarFill = document.getElementById('progress-bar-fill');
const timeCurrent = document.getElementById('time-current');
const timeTotal = document.getElementById('time-total');
const spotifyListenLink = document.getElementById('spotify-listen-link');
const ytmusicListenLink = document.getElementById('ytmusic-listen-link');
const youtubeListenLink = document.getElementById('youtube-listen-link');
const youtubeListenText = document.getElementById('youtube-listen-text');
const toggleLyricsBtn = document.getElementById('toggle-lyrics-btn');
const toggleLyricsText = document.getElementById('toggle-lyrics-text');
const toggleEmbedBtn = document.getElementById('toggle-embed-btn');
const toggleEmbedText = document.getElementById('toggle-embed-text');
const mediaPanelContainer = document.getElementById('media-panel-container');
const lyricsView = document.getElementById('lyrics-view');
const embedView = document.getElementById('embed-view');
const lyricsScroll = document.getElementById('lyrics-scroll');
const rawSpotifyText = document.getElementById('raw-spotify-text');
const rawLastPlayedText = document.getElementById('raw-last-played-text');
const rawHistoryDetails = document.getElementById('raw-history-details');
const rawHistoryList = document.getElementById('raw-history-list');
const rawLyricsPanel = document.getElementById('raw-lyrics-panel');
const rawLyricsScroll = document.getElementById('raw-lyrics-scroll');

// ── ONLINE SONG STORAGE & HISTORY TRACKER ─────────────────────────────────
const ONLINE_STORAGE_CONFIG = {
  endpoint: "https://kunal-profile-services.kunalrana1320k.workers.dev/song",
  pollIntervalMs: 5000
};

const STORAGE_KEYS = {
  LAST_PLAYED: 'kunal_last_played_song',
  HISTORY: 'kunal_song_history'
};

function getCleanArtist(raw) {
  if (!raw) return "";
  return raw.split(/\s*•\s*/)[0].trim();
}

function isSameTrack(a, b) {
  if (!a || !b) return false;
  const tA = (a.title || "").toLowerCase().replace(/\s*-\s*radio\s*edit/i, '').trim();
  const tB = (b.title || "").toLowerCase().replace(/\s*-\s*radio\s*edit/i, '').trim();
  const aA = getCleanArtist(a.artist).toLowerCase();
  const aB = getCleanArtist(b.artist).toLowerCase();
  return (tA === tB && aA === aB);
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

    const normTitle = cleanTitle.toLowerCase().replace(/\s*-\s*radio\s*edit/i, '').trim();
    const key = `${normTitle}:::${cleanArtist.toLowerCase()}`;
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
  if (typeof dateInput === 'number') {
    d = new Date(dateInput < 1e11 ? dateInput * 1000 : dateInput);
  } else if (typeof dateInput === 'string') {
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

  const datePart = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const timePart = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
  return `${datePart}, ${timePart}`;
}

function getStoredSongHistory() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.HISTORY);
    return raw ? JSON.parse(raw) : [];
  } catch (_) {
    return [];
  }
}

function getStoredLastPlayed() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.LAST_PLAYED);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function getUnifiedHistory(incomingItems = null, activeSong = null) {
  const currentSong = activeSong || getStoredLastPlayed();
  const existingStored = getStoredSongHistory();
  const pool = [];

  // 1. Current / last played song is ALWAYS at the top of history
  if (currentSong && currentSong.title && currentSong.artist) {
    const cleanArtist = getCleanArtist(currentSong.artist);
    const ts = currentSong.timestamp || Date.now();
    pool.push({
      title: currentSong.title.trim(),
      artist: cleanArtist,
      timestamp: ts,
      dateTime: currentSong.dateTime || currentSong.date_time || formatSongDateTime(ts),
      date_time: currentSong.dateTime || currentSong.date_time || formatSongDateTime(ts),
      is_playing: Boolean(currentSong.is_playing)
    });
  }

  // 2. Incoming items (from ListenBrainz or Worker storage)
  if (Array.isArray(incomingItems)) {
    for (const item of incomingItems) {
      if (item && item.title && item.artist) {
        const ts = item.timestamp || Date.now();
        pool.push({
          title: item.title.trim(),
          artist: getCleanArtist(item.artist),
          timestamp: ts,
          dateTime: item.dateTime || item.date_time || formatSongDateTime(ts),
          date_time: item.dateTime || item.date_time || formatSongDateTime(ts),
          is_playing: Boolean(item.is_playing)
        });
      }
    }
  }

  // 3. Existing local storage history
  if (Array.isArray(existingStored)) {
    for (const item of existingStored) {
      if (item && item.title && item.artist) {
        pool.push({ ...item, is_playing: false });
      }
    }
  }

  // 4. Sort newest-first (live track first, then by timestamp descending) and deduplicate
  pool.sort((a, b) => {
    const aLive = Boolean(a && a.is_playing);
    const bLive = Boolean(b && b.is_playing);
    if (aLive !== bLive) return aLive ? -1 : 1;
    return (b.timestamp || 0) - (a.timestamp || 0);
  });
  return sanitizeAndDedupeHistory(pool).slice(0, 10);
}

function renderSongStorageUI(latestSong, isCurrentlyLive = false, historyItems = null) {
  const song = latestSong || getStoredLastPlayed();
  const history = getUnifiedHistory(historyItems, song);

  if (rawLastPlayedText) {
    const lastPlayedSong = (isCurrentlyLive && song && song.title && song.artist)
      ? (history.find(item => !isSameTrack(item, song)) || null)
      : (song || history[0] || null);
    let nextText = "[ no history recorded yet ]";
    if (lastPlayedSong && lastPlayedSong.title && lastPlayedSong.artist) {
      const cleanArtist = getCleanArtist(lastPlayedSong.artist);
      nextText = `${lastPlayedSong.title} — ${cleanArtist}`;
    }
    if (rawLastPlayedText.dataset.currentText !== nextText) {
      rawLastPlayedText.dataset.currentText = nextText;
      rawLastPlayedText.textContent = nextText;
    }
  }

  if (rawSpotifyText) {
    const nextLiveText = (isCurrentlyLive && song && song.title && song.artist)
      ? `${song.title} — ${getCleanArtist(song.artist)}`
      : "[ playing nothing ]";
    if (rawSpotifyText.dataset.currentText !== nextLiveText) {
      rawSpotifyText.dataset.currentText = nextLiveText;
      rawSpotifyText.textContent = nextLiveText;
    }
  }

  syncRawLyrics(song, isCurrentlyLive);

  if (rawHistoryList) {
    if (history.length > 0) {
      const historyKey = history.map(item => `${item.title}:::${item.artist}`).join('|||');
      if (rawHistoryList.dataset.currentKey !== historyKey) {
        rawHistoryList.dataset.currentKey = historyKey;
        rawHistoryList.innerHTML = history.map(item => `<li><span style="font-weight:500;">${item.title}</span> — <span>${item.artist}</span></li>`).join('');
      }
      if (rawHistoryDetails && rawHistoryDetails.style.display !== "block") {
        rawHistoryDetails.style.display = "block";
      }
    } else {
      if (rawHistoryDetails && rawHistoryDetails.style.display !== "none") {
        rawHistoryDetails.style.display = "none";
      }
    }
  }
}

function syncListenBrainzHistory(listens, nowPlayingListen = null) {
  const history = [];
  if (nowPlayingListen && nowPlayingListen.track_metadata) {
    const meta = nowPlayingListen.track_metadata;
    if (meta.track_name && meta.artist_name) {
      const ts = Date.now();
      history.push({
        title: meta.track_name.trim(),
        artist: getCleanArtist(meta.artist_name),
        timestamp: ts,
        dateTime: formatSongDateTime(ts),
        date_time: formatSongDateTime(ts),
        is_playing: true
      });
    }
  }
  if (Array.isArray(listens)) {
    listens.forEach(listen => {
      const meta = listen && listen.track_metadata;
      if (!meta || !meta.track_name || !meta.artist_name) return;
      const ts = listen.listened_at ? parseInt(listen.listened_at, 10) * 1000 : Date.now();
      history.push({
        title: meta.track_name.trim(),
        artist: getCleanArtist(meta.artist_name),
        timestamp: ts,
        dateTime: formatSongDateTime(ts),
        date_time: formatSongDateTime(ts),
        is_playing: false
      });
    });
  }
  if (history.length === 0) return;

  const currentSong = getStoredLastPlayed();
  const unified = getUnifiedHistory(history, currentSong);
  if (unified.length > 0) {
    try {
      localStorage.setItem(STORAGE_KEYS.HISTORY, JSON.stringify(unified));
    } catch (_) {}
    renderSongStorageUI(currentSong, currentPlaybackState.isPlaying, unified);
  }
}

// Save song to online storage (and local cache fallback)
let lastSavedOnlineKey = "";

async function saveSongOnline(title, rawArtist, timestamp, isCurrentlyLive = false) {
  if (!title || !rawArtist) return;
  const cleanTitle = title.trim();
  const cleanArtist = getCleanArtist(rawArtist);
  if (cleanTitle.toLowerCase().includes("angrexxxxi") && cleanArtist.toLowerCase().includes("playlist")) return;

  const ts = typeof timestamp === 'number' ? (timestamp < 1e11 ? timestamp * 1000 : timestamp) : Date.now();
  const formatted = formatSongDateTime(ts);

  const songEntry = {
    title: cleanTitle,
    artist: cleanArtist,
    timestamp: ts,
    dateTime: formatted,
    date_time: formatted,
    is_playing: isCurrentlyLive
  };

  // Immediate UI update with unified history
  const unified = getUnifiedHistory([songEntry], songEntry);
  renderSongStorageUI(songEntry, isCurrentlyLive, unified);

  // Update local cache
  try {
    localStorage.setItem(STORAGE_KEYS.LAST_PLAYED, JSON.stringify(songEntry));
    localStorage.setItem(STORAGE_KEYS.HISTORY, JSON.stringify(unified));
  } catch (_) {}

  // Deduplicate network POST requests: don't POST repeatedly if same song & live state
  const saveKey = `${cleanTitle}:::${cleanArtist}:::${isCurrentlyLive}:::${Math.floor(ts / 120000)}`;
  if (saveKey === lastSavedOnlineKey) {
    return;
  }
  lastSavedOnlineKey = saveKey;

  // Post to Cloudflare Worker online storage
  try {
    fetch(ONLINE_STORAGE_CONFIG.endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: cleanTitle,
        artist: cleanArtist,
        timestamp: ts,
        date_time: formatted,
        is_playing: isCurrentlyLive
      })
    }).then(res => res.json()).then(data => {
      if (data && data.history && Array.isArray(data.history)) {
        const unifiedOnline = getUnifiedHistory(data.history, songEntry);
        renderSongStorageUI(songEntry, isCurrentlyLive, unifiedOnline);
        try {
          localStorage.setItem(STORAGE_KEYS.HISTORY, JSON.stringify(unifiedOnline));
        } catch (_) {}
      }
    }).catch(err => {
      console.warn("Online storage Worker POST warning:", err);
    });
  } catch (err) {
    console.warn("Online storage POST error:", err);
  }
}

// Fetch from online storage
async function fetchOnlineSongHistory() {
  try {
    // 1. Try Cloudflare Worker online endpoint
    const res = await fetch(`${ONLINE_STORAGE_CONFIG.endpoint}?_=${Date.now()}`);
    if (res.ok) {
      const data = await res.json();
      if (data && data.title && data.artist) {
        const cleanArtist = getCleanArtist(data.artist);
        const onlineSong = {
          title: data.title,
          artist: cleanArtist,
          timestamp: data.timestamp || Date.now(),
          dateTime: data.date_time || formatSongDateTime(data.timestamp),
          date_time: data.date_time || formatSongDateTime(data.timestamp)
        };
        const rawOnlineHistory = Array.isArray(data.history) ? data.history : [];
        const unifiedOnline = getUnifiedHistory(rawOnlineHistory, onlineSong);
        workerNowPlayingActive = Boolean(data.is_playing);
        const isLive = Boolean(currentPlaybackState.isPlaying || workerNowPlayingActive);

        if (typeof data.position_ms === "number" && data.position_updated_at > 0) {
          workerPlaybackClock = {
            trackKey: `${onlineSong.title}_${cleanArtist}`.toLowerCase(),
            positionMs: data.position_ms,
            durationMs: data.duration_ms || 0,
            updatedAt: data.position_updated_at,
            isPlaying: Boolean(data.is_playing)
          };
        }

        if (workerNowPlayingActive && !isSpotifyEmbedPlaying && !listenBrainzNowPlayingActive && !lanyardSocketActive) {
          const trackKey = `${onlineSong.title}_${cleanArtist}`.toLowerCase();
          const isSameTrack = trackKey === workerCurrentTrackKey;
          if (!isSameTrack) {
            workerCurrentTrackKey = trackKey;
            workerTrackStartTime = Date.now();
          }
          const hasWorkerPos = typeof data.position_ms === "number" && data.position_updated_at > 0;
          const syncedProgressMs = hasWorkerPos
            ? Math.max(0, data.position_ms + (Date.now() - data.position_updated_at))
            : Math.max(0, Date.now() - workerTrackStartTime);
          const syncedDurationMs = (typeof data.duration_ms === "number" && data.duration_ms > 0)
            ? data.duration_ms
            : (isSameTrack ? currentPlaybackState.durationMs : 0);

          const workerState = {
            isPlaying: true,
            title: onlineSong.title,
            artist: cleanArtist,
            albumArt: isSameTrack && currentPlaybackState.albumArt ? currentPlaybackState.albumArt : SPOTIFY_CONFIG.playlist.albumArt,
            songUrl: `https://open.spotify.com/search/${encodeURIComponent(onlineSong.title + ' ' + cleanArtist)}`,
            progressMs: syncedProgressMs,
            durationMs: syncedDurationMs,
            source: "spotify",
            updatedAt: Date.now(),
            timingSource: "worker"
          };
          currentPlaybackState = preservePreciseTiming(workerState);
          renderSpotifyUI(currentPlaybackState);
          if (!currentPlaybackState.durationMs || currentPlaybackState.albumArt === SPOTIFY_CONFIG.playlist.albumArt) {
            const expectedTrack = playbackKey(currentPlaybackState);
            fetchArtworkAndDuration(onlineSong.title, cleanArtist).then(metaRes => {
              if (playbackKey(currentPlaybackState) !== expectedTrack) return;
              if (metaRes.artwork && trackArt) {
                trackArt.src = metaRes.artwork;
                currentPlaybackState.albumArt = metaRes.artwork;
              }
              if (metaRes.durationMs) {
                currentPlaybackState.durationMs = metaRes.durationMs;
                updateProgressBar();
                if (currentLyrics.length === 0 && !lyricsNegativeCache.has(trackKey)) {
                  fetchSyncedLyrics(onlineSong.title, cleanArtist, metaRes.durationMs);
                }
              }
            });
          }
        } else if (!workerNowPlayingActive && currentPlaybackState.isPlaying && currentPlaybackState.timingSource === "worker" && !listenBrainzNowPlayingActive && !lanyardSocketActive && !isSpotifyEmbedPlaying) {
          workerCurrentTrackKey = "";
          currentPlaybackState = {
            isPlaying: false,
            title: SPOTIFY_CONFIG.playlist.title,
            artist: SPOTIFY_CONFIG.playlist.artist,
            albumArt: SPOTIFY_CONFIG.playlist.albumArt,
            songUrl: SPOTIFY_CONFIG.playlist.url,
            progressMs: 0,
            durationMs: 0,
            updatedAt: Date.now()
          };
          renderSpotifyUI(currentPlaybackState);
        }

        const displaySong = currentPlaybackState.isPlaying ? {
          title: currentPlaybackState.title,
          artist: getCleanArtist(currentPlaybackState.artist),
          timestamp: currentPlaybackState.updatedAt || Date.now()
        } : onlineSong;

        if (rawSpotifyText) {
          const liveText = (isLive && displaySong.title && displaySong.artist)
            ? `${displaySong.title} — ${displaySong.artist}`
            : "[ playing nothing ]";
          if (rawSpotifyText.dataset.currentText !== liveText) {
            rawSpotifyText.dataset.currentText = liveText;
            rawSpotifyText.textContent = liveText;
          }
        }
        renderSongStorageUI(displaySong, isLive, unifiedOnline);

        // Update local cache
        try {
          localStorage.setItem(STORAGE_KEYS.LAST_PLAYED, JSON.stringify(onlineSong));
          if (unifiedOnline.length > 0) {
            localStorage.setItem(STORAGE_KEYS.HISTORY, JSON.stringify(unifiedOnline));
          }
        } catch (_) {}
        return;
      }
    }
  } catch (err) {
    console.warn("Worker online storage fetch error, falling back to ListenBrainz cloud:", err);
  }

  // 2. Fallback to ListenBrainz 24/7 Cloud Tracker directly
  try {
    if (!SPOTIFY_CONFIG.listenbrainz || !SPOTIFY_CONFIG.listenbrainz.username) return;
    const user = encodeURIComponent(SPOTIFY_CONFIG.listenbrainz.username);
    const [nowRes, listensRes] = await Promise.allSettled([
      fetch(`https://api.listenbrainz.org/1/user/${user}/playing-now`),
      fetch(`https://api.listenbrainz.org/1/user/${user}/listens?count=10`)
    ]);

    let liveSong = null;
    if (nowRes.status === "fulfilled" && nowRes.value && nowRes.value.ok) {
      const nowData = await nowRes.value.json();
      const payload = nowData && nowData.payload;
      const nowListen = payload && payload.playing_now && Array.isArray(payload.listens) ? payload.listens[0] : null;
      const meta = nowListen && nowListen.track_metadata;
      if (meta && meta.track_name && meta.artist_name) {
        const ts = Date.now();
        liveSong = {
          title: meta.track_name.trim(),
          artist: getCleanArtist(meta.artist_name),
          timestamp: ts,
          dateTime: formatSongDateTime(ts),
          date_time: formatSongDateTime(ts),
          is_playing: true
        };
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
        const title = meta.track_name.trim();
        const artist = getCleanArtist(meta.artist_name);
        if (!title || !artist) return;
        if (title.toLowerCase().includes("angrexxxxi") && artist.toLowerCase().includes("playlist")) return;
        const ts = listen.listened_at ? parseInt(listen.listened_at, 10) * 1000 : Date.now();
        history.push({
          title,
          artist,
          timestamp: ts,
          dateTime: formatSongDateTime(ts),
          date_time: formatSongDateTime(ts),
          is_playing: false
        });
      });
    }

    const top = liveSong || history[0];
    if (top) {
      const unified = getUnifiedHistory(history, top);
      renderSongStorageUI(top, Boolean(top.is_playing), unified);
      try {
        localStorage.setItem(STORAGE_KEYS.LAST_PLAYED, JSON.stringify(top));
        localStorage.setItem(STORAGE_KEYS.HISTORY, JSON.stringify(unified));
      } catch (_) {}
    }
  } catch (e) {
    console.warn("ListenBrainz online cloud fetch error:", e);
  }
}

// ── SEEDED RANDOM GENERATOR FOR TREE RESIZING ──────────────────────────────
let randomSource = Math.random;
const treeSeed = Math.random() * 0xffffffff;

function mulberry32(a) {
  return function() {
    let t = a += 0x6D2B79F5;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
}

// render links
LINKS.forEach(l => {
  const a = document.createElement('a');
  a.href = l.url; a.target = "_blank"; a.rel = "noopener noreferrer"; a.className = "link-row";
  a.dataset.key = l.name;
  a.innerHTML = `<span class="name">${l.name}</span><span class="handle">${l.handle}</span><span class="arrow">↗</span>`;
  linksGrid.appendChild(a);
});

// LEAVES - ADAPTIVE RENDERING, SMOOTH MOTION
const leafImgs = [];
const leafSrcs = ["data:image/webp;base64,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", "data:image/webp;base64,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", "data:image/webp;base64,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"];
let imagesLoaded = 0;
leafSrcs.forEach((src, i) => {
  const im = new Image();
  im.src = src;
  im.decoding = "async";
  im.onload = () => {
    imagesLoaded++;
    if (imagesLoaded === leafSrcs.length) {
      buildFoliageBuffer();
      if (treeStarted) drawTree(treeProgress, true);
    }
  };
  leafImgs[i] = im;
});

// Canvas work is deliberately paused until the autumn scene is visible.
// The tree is resolution-aware, so its root stays anchored to the viewport's
// lower-right corner while its canopy reaches toward the upper-left.
let W = 0, H = 0, DPR = 1;
let leaves = [];
let treeBranches = [];
let treeLeafSites = [];
let foliageBuffer = null;
let treeFoliageRadius = 0;
let treeProgress = 0;
let treeDuration = 0;
let treeStarted = false;
let treeStartTime = 0;
let treeLastDrawn = -1;
let lastW = innerWidth;
let resizeTimeout;
let rafId = 0;
let sceneRunning = false;
let lastT = 0;
let lastLeafRender = 0;
let lastTreeRender = 0;

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function isMobile() {
  return W < 768;
}

function getViewportHeight() {
  return window.visualViewport ? window.visualViewport.height : innerHeight;
}

function resizeCanvas() {
  const newW = innerWidth;
  let newH = innerHeight;
  if (newW < 768) {
    // On mobile, lock canvas height to initial viewport height.
    // If width hasn't changed, address bar expand/collapse must NEVER resize or rebuild tree!
    if (H && Math.abs(newW - W) < 4) {
      return false;
    }
    newH = innerHeight;
  }
  const newDPR = newW < 768 ? 1 : Math.min(devicePixelRatio || 1, 2);

  if (W === newW && H === newH && DPR === newDPR) return false;

  W = newW;
  H = newH;
  DPR = newDPR;

  [canvas, treeCanvas].forEach((surface) => {
    surface.width = Math.round(W * DPR);
    surface.height = Math.round(H * DPR);
    surface.style.width = '100%';
    surface.style.height = '100%';
  });
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  treeCtx.setTransform(DPR, 0, 0, DPR, 0, 0);
  // FIX: don't rebuild tree while clip-path is animating - this was causing the 1-frame full-leaf flash
  if (isRevealing) {
    return true;
  }
  buildTree();
  drawTree(treeProgress, true);
  return true;
}

function randomBetween(min, max) {
  return min + randomSource() * (max - min);
}

function jitterPoint(x, y, xAmount, yAmount) {
  return {
    x: x + randomBetween(-xAmount, xAmount),
    y: y + randomBetween(-yAmount, yAmount)
  };
}

function pointOnBranch(branch, progress) {
  const t = clamp(progress, 0, 1);
  const inverse = 1 - t;
  return {
    x: inverse * inverse * branch.start.x + 2 * inverse * t * branch.control.x + t * t * branch.end.x,
    y: inverse * inverse * branch.start.y + 2 * inverse * t * branch.control.y + t * t * branch.end.y
  };
}

function addBranchPath(context, branch, progress) {
  const amount = clamp(progress, 0, 1);
  const steps = Math.max(2, Math.ceil(18 * amount));
  const first = pointOnBranch(branch, 0);
  context.moveTo(first.x, first.y);
  for (let i = 1; i <= steps; i++) {
    const point = pointOnBranch(branch, amount * i / steps);
    context.lineTo(point.x, point.y);
  }
}

function createBranch(start, end, width, revealStart, revealEnd) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.hypot(dx, dy);
  const curve = randomBetween(-0.16, 0.16) * length;
  const branch = {
    start,
    end,
    width,
    revealStart,
    revealEnd,
    control: {
      x: (start.x + end.x) / 2 - dy / length * curve,
      y: (start.y + end.y) / 2 + dx / length * curve
    }
  };
  treeBranches.push(branch);
  return branch;
}

function branchProgress(branch, sceneProgress) {
  return clamp(
    (sceneProgress - branch.revealStart) / (branch.revealEnd - branch.revealStart),
    0,
    1
  );
}

function buildTree() {
  randomSource = mulberry32(treeSeed);
  treeBranches = [];
  treeLeafSites = [];
  foliageBuffer = null;

  const minSide = Math.min(W, H);
  const xJitter = W * 0.022;
  const yJitter = H * 0.026;
  const point = (x, y) => jitterPoint(x, y, xJitter, yJitter);
  const trunkWidth = clamp(minSide * (isMobile() ? 0.082 : 0.075), 28, 68);
  treeFoliageRadius = clamp(minSide * (isMobile() ? 0.115 : 0.085), isMobile() ? 34 : 27, 72);

  const root = { x: W * 1.055, y: H + 32 };
  const trunkOne = point(W * 0.87, H * 0.82);
  const trunkTwo = point(W * 0.70, H * 0.64);
  const trunkThree = point(W * 0.58, H * 0.45);
  const trunkFour = point(W * 0.47, H * 0.25);
  const trunkTip = point(W * 0.34, H * 0.055);

  const trunk = [
    createBranch(root, trunkOne, trunkWidth, 0.00, 0.16),
    createBranch(trunkOne, trunkTwo, trunkWidth * 0.78, 0.13, 0.32),
    createBranch(trunkTwo, trunkThree, trunkWidth * 0.59, 0.30, 0.51),
    createBranch(trunkThree, trunkFour, trunkWidth * 0.43, 0.49, 0.70),
    createBranch(trunkFour, trunkTip, trunkWidth * 0.27, 0.68, 0.90)
  ];

  const majorBranches = [
    createBranch(trunkOne, point(W * 0.49, H * 0.74), trunkWidth * 0.38, 0.16, 0.42),
    createBranch(trunkTwo, point(W * 0.34, H * 0.49), trunkWidth * 0.31, 0.32, 0.60),
    createBranch(trunkTwo, point(W * 0.83, H * 0.35), trunkWidth * 0.30, 0.33, 0.60),
    createBranch(trunkThree, point(W * 0.24, H * 0.24), trunkWidth * 0.25, 0.51, 0.78),
    createBranch(trunkThree, point(W * 0.72, H * 0.15), trunkWidth * 0.24, 0.52, 0.78),
    createBranch(trunkFour, point(W * 0.17, H * 0.075), trunkWidth * 0.18, 0.70, 0.96),
    createBranch(trunkFour, point(W * 0.60, H * 0.05), trunkWidth * 0.17, 0.70, 0.96)
  ];

  const sprout = (source, sourceProgress, angleOffset, lengthScale, widthScale) => {
    const start = pointOnBranch(source, sourceProgress);
    const direction = Math.atan2(source.end.y - source.start.y, source.end.x - source.start.x) + angleOffset;
    const length = minSide * lengthScale;
    const end = {
      x: clamp(start.x + Math.cos(direction) * length, W * 0.04, W * 0.96),
      y: clamp(start.y + Math.sin(direction) * length, H * 0.025, H * 0.92)
    };
    const revealStart = clamp(
      source.revealStart + (source.revealEnd - source.revealStart) * sourceProgress,
      0.08,
      0.92
    );
    return createBranch(
      start,
      end,
      Math.max(2.5, source.width * widthScale),
      revealStart,
      clamp(revealStart + randomBetween(0.13, 0.24), revealStart + 0.08, 0.99)
    );
  };

  const twigs = [];
  const twigSources = majorBranches.concat(trunk.slice(2));
  twigSources.forEach((source, index) => {
    const amount = index % 3 === 0 ? 2 : 1;
    for (let i = 0; i < amount; i++) {
      twigs.push(sprout(
        source,
        randomBetween(0.52, 0.88),
        randomBetween(-0.82, 0.82),
        randomBetween(0.075, 0.16),
        randomBetween(0.40, 0.58)
      ));
    }
  });

  const fineTwigs = [];
  twigs.forEach((source, index) => {
    if (index % 2 === 0) {
      fineTwigs.push(sprout(
        source,
        randomBetween(0.56, 0.92),
        randomBetween(-0.68, 0.68),
        randomBetween(0.045, 0.10),
        randomBetween(0.42, 0.56)
      ));
    }
  });

  const foliageBranches = majorBranches.concat(twigs, fineTwigs, trunk.slice(2));
  const leafCount = isMobile() ? 380 : 900;
  // Scale mobile tree leaves to prominent 15-32px to match falling leaves
  const sizeBase = isMobile() ? clamp(minSide * 0.054, 18, 28) : clamp(minSide * 0.017, 6, 16);
  for (let i = 0; i < leafCount; i++) {
    const branch = foliageBranches[Math.floor(randomSource() * foliageBranches.length)];
    const branchPosition = randomBetween(0.28, 0.98);
    const anchor = pointOnBranch(branch, branchPosition);
    const angle = randomBetween(0, Math.PI * 2);
    const distance = treeFoliageRadius * (0.12 + Math.pow(randomSource(), 0.62) * 0.82);
    treeLeafSites.push({
      x: anchor.x + Math.cos(angle) * distance,
      y: anchor.y + Math.sin(angle) * distance * 0.62,
      size: sizeBase * randomBetween(isMobile() ? 0.75 : 0.46, isMobile() ? 1.45 : 1.62),
      rot: randomBetween(-Math.PI, Math.PI),
      flip: randomSource() > 0.5 ? 1 : -1,
      imgIdx: Math.floor(randomSource() * leafImgs.length),
      opacity: randomBetween(isMobile() ? 0.62 : 0.46, 0.92),
      reveal: clamp(
        branch.revealStart + (branch.revealEnd - branch.revealStart) * branchPosition + randomBetween(0.01, 0.07),
        0,
        1
      )
    });
  }

  treeDuration = clamp(Math.round(Math.hypot(W, H) * 27), 18000, 34000);
  treeLastDrawn = -1;
  if (imagesLoaded === leafSrcs.length) buildFoliageBuffer();
  randomSource = Math.random;
}

function buildFoliageBuffer() {
  if (!treeLeafSites.length || imagesLoaded !== leafSrcs.length) return;

  const bufferScale = isMobile() ? 1 : Math.min(DPR, 1.5);
  const surface = document.createElement('canvas');
  surface.width = Math.round(W * bufferScale);
  surface.height = Math.round(H * bufferScale);
  const bufferCtx = surface.getContext('2d', { alpha: true });
  bufferCtx.setTransform(bufferScale, 0, 0, bufferScale, 0, 0);

  for (let i = 0; i < treeLeafSites.length; i++) {
    const leaf = treeLeafSites[i];
    const image = leafImgs[leaf.imgIdx];
    if (!image || !image.complete) continue;
    const h = leaf.size * (image.height / image.width || 1);
    bufferCtx.save();
    bufferCtx.globalAlpha = leaf.opacity;
    bufferCtx.translate(leaf.x, leaf.y);
    bufferCtx.rotate(leaf.rot);
    bufferCtx.scale(leaf.flip, 1);
    bufferCtx.drawImage(image, -leaf.size / 2, -h / 2, leaf.size, h);
    bufferCtx.restore();
  }

  foliageBuffer = surface;
}

function drawFoliageMask(progress) {
  let drew = false;
  treeCtx.beginPath();
  for (let i = 0; i < treeBranches.length; i++) {
    const branch = treeBranches[i];
    const local = branchProgress(branch, progress);
    if (local > 0.001) {
      addBranchPath(treeCtx, branch, local);
      drew = true;
    }
  }
  if (!drew) return false;
  treeCtx.globalAlpha = 1;
  treeCtx.lineCap = 'round';
  treeCtx.lineJoin = 'round';
  treeCtx.lineWidth = treeFoliageRadius * 2;
  treeCtx.strokeStyle = '#000';
  treeCtx.stroke();
  return true;
}

function drawOrganicBranch(branch, progress) {
  const local = branchProgress(branch, progress);
  if (!local) return;

  treeCtx.beginPath();
  addBranchPath(treeCtx, branch, local);
  treeCtx.lineCap = 'round';
  treeCtx.lineJoin = 'round';
  treeCtx.globalAlpha = 0.96;
  treeCtx.strokeStyle = '#633a25';
  treeCtx.lineWidth = branch.width;
  treeCtx.stroke();

  treeCtx.beginPath();
  addBranchPath(treeCtx, branch, local);
  treeCtx.globalAlpha = 0.35;
  treeCtx.strokeStyle = '#bd7950';
  treeCtx.lineWidth = Math.max(1.25, branch.width * 0.18);
  treeCtx.stroke();
}

function drawTree(progress, force) {
  if (!force && Math.abs(progress - treeLastDrawn) < 0.001) return;
  treeCtx.clearRect(0, 0, W, H);
  if (!treeBranches.length) return;

  // FIX: prevent full-foliage flash at progress ~0
  // The old code did destination-in with empty mask, which left full foliage visible for 1 frame
  if (foliageBuffer && progress > 0.02) {
    treeCtx.save();
    treeCtx.globalAlpha = 1;
    treeCtx.globalCompositeOperation = 'source-over';
    treeCtx.drawImage(foliageBuffer, 0, 0, W, H);
    treeCtx.globalCompositeOperation = 'destination-in';
    const hasMask = drawFoliageMask(progress);
    if (!hasMask) {
      treeCtx.clearRect(0, 0, W, H);
    }
    treeCtx.restore();
  }

  for (let i = 0; i < treeBranches.length; i++) {
    drawOrganicBranch(treeBranches[i], progress);
  }

  treeCtx.globalAlpha = 1;
  treeLastDrawn = progress;
}

function resetLeaf(leaf, initial) {
  let source = null;
  if (!initial && treeProgress > 0.22 && treeLeafSites.length && Math.random() < 0.56) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const candidate = treeLeafSites[Math.floor(Math.random() * treeLeafSites.length)];
      if (candidate.reveal <= treeProgress) {
        source = candidate;
        break;
      }
    }
  }

  if (source) {
    leaf.x = source.x + (Math.random() - 0.5) * 22;
    leaf.y = source.y + (Math.random() - 0.5) * 12;
  } else {
    leaf.x = Math.random() * W;
    leaf.y = initial ? Math.random() * H - H : -90 - Math.random() * 200;
  }
  leaf.vx = (Math.random() - 0.5) * 0.7;
}

function initLeaves() {
  const count = isMobile() ? 22 : 38;
  leaves = [];
  for (let i = 0; i < count; i++) {
    const leaf = {
      x: 0,
      y: 0,
      size: (isMobile() ? 14 : 19) + Math.random() * (isMobile() ? 20 : 30),
      vx: 0,
      vy: 0.38 + Math.random() * 0.95,
      rot: Math.random() * Math.PI * 2,
      rotSpeed: (Math.random() - 0.5) * 0.032,
      wobble: Math.random() * Math.PI * 2,
      wobbleSpeed: 0.006 + Math.random() * 0.014,
      wobbleAmp: 0.7 + Math.random() * 1.7,
      depth: 0.55 + Math.random() * 0.9,
      imgIdx: Math.floor(Math.random() * 3),
      flip: Math.random() > 0.5 ? 1 : -1,
      opacity: 0.72 + Math.random() * 0.28
    };
    resetLeaf(leaf, true);
    leaves.push(leaf);
  }
}

function drawLeaves(dt, t) {
  const wind = Math.sin(t * 0.00032) * 1.1 + Math.sin(t * 0.00078) * 0.55 + Math.cos(t * 0.00019) * 0.35;

  ctx.clearRect(0, 0, W, H);
  for (let i = 0; i < leaves.length; i++) {
    const leaf = leaves[i];
    leaf.wobble += leaf.wobbleSpeed * dt;
    leaf.vx += (wind * 0.0065 + Math.sin(leaf.wobble) * 0.007) * dt;
    leaf.vx *= Math.pow(0.9965, dt);
    leaf.x += (leaf.vx + Math.cos(leaf.wobble) * leaf.wobbleAmp * 0.46 + wind * 0.38) * dt;
    leaf.y += leaf.vy * (0.7 + leaf.depth * 0.6) * dt;
    leaf.rot += (leaf.rotSpeed + Math.sin(leaf.wobble * 0.6) * 0.006) * dt;

    if (leaf.y > H + 90) resetLeaf(leaf, false);
    if (leaf.x < -120) leaf.x = W + 80;
    if (leaf.x > W + 120) leaf.x = -80;

    const image = leafImgs[leaf.imgIdx];
    if (!image || !image.complete) continue;
    ctx.save();
    ctx.globalAlpha = Math.min(leaf.opacity * leaf.depth, 1);
    ctx.translate(leaf.x, leaf.y);
    ctx.rotate(leaf.rot);
    ctx.scale(leaf.flip, 1);
    if (!isMobile()) {
      ctx.shadowColor = 'rgba(0,0,0,0.18)';
      ctx.shadowBlur = 8 * leaf.depth;
      ctx.shadowOffsetY = 4 * leaf.depth;
    }
    const h = leaf.size * (image.height / image.width || 1);
    ctx.drawImage(image, -leaf.size * 0.5, -h * 0.5, leaf.size, h);
    ctx.restore();
  }
}

function frame(t) {
  if (!sceneRunning) return;

  // Keep the original 60 fps feel, while avoiding duplicate paints on 90/120 Hz phones.
  const leafInterval = 1000 / 60;
  if (!lastLeafRender || t - lastLeafRender >= leafInterval) {
    const dt = Math.min((t - lastT) / 16.666, 3);
    lastT = t;
    lastLeafRender = t;
    drawLeaves(dt, t);
  }

  if (treeStarted && treeProgress < 1 && (!lastTreeRender || t - lastTreeRender >= 1000 / 30)) {
    treeProgress = clamp((t - treeStartTime) / treeDuration, 0, 1);
    lastTreeRender = t;
    drawTree(treeProgress, false);
  }
  rafId = requestAnimationFrame(frame);
}

function startScene() {
  if (sceneRunning || document.hidden) return;
  sceneRunning = true;
  lastT = performance.now();
  lastLeafRender = 0;
  lastTreeRender = 0;
  rafId = requestAnimationFrame(frame);
}

function stopScene() {
  sceneRunning = false;
  if (rafId) cancelAnimationFrame(rafId);
  rafId = 0;
}

function startTree() {
  if (!treeStarted) {
    treeStarted = true;
    treeStartTime = performance.now();
    treeProgress = 0;
    drawTree(treeProgress, true);
  }
  startScene();
}

function scheduleCanvasResize() {
  if (isRevealing) return;
  const newW = innerWidth;
  // If mobile width hasn't changed, address bar hide/show must be completely ignored
  if (isMobile() && Math.abs(newW - lastW) < 4) return;

  clearTimeout(resizeTimeout);
  resizeTimeout = setTimeout(() => {
    if (isRevealing) return;
    if (isMobile() && Math.abs(innerWidth - lastW) < 4) return;
    const widthChanged = Math.abs(innerWidth - lastW) >= 4;
    lastW = innerWidth;
    const didResize = resizeCanvas();
    if (didResize && widthChanged) {
      initLeaves();
    }
  }, 140);
}

resizeCanvas();
initLeaves();
addEventListener('resize', scheduleCanvasResize, { passive: true });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopScene();
  } else if (revealed) {
    startScene();
  }
});
addEventListener('pagehide', stopScene, { passive: true });

// ── SPOTIFY REAL-TIME TRACKING & VISITOR COUNTER ───────────────────────────

function formatMs(ms) {
  if (!ms || isNaN(ms) || ms < 0) return "0:00";
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds < 10 ? '0' : ''}${seconds}`;
}

function trackSearchQuery(state = currentPlaybackState) {
  const title = (state.title || "").replace(/\s*\((?:feat\.|with|from).*?\)/gi, "").trim();
  const artist = (state.artist || "").split(/[\u2022;,\-|]/)[0].trim();
  return `${title} ${artist}`.trim();
}

function spotifyTrackUrl(state) {
  if (state.songUrl && /open\.spotify\.com\/track/i.test(state.songUrl)) return state.songUrl;
  return `https://open.spotify.com/search/${encodeURIComponent(trackSearchQuery(state))}`;
}

function liveElapsedSeconds() {
  if (!currentPlaybackState.isPlaying) return 0;
  return Math.max(0, Math.floor(getLiveProgress() / 1000));
}

function updateYouTubeLaunchUrl() {
  if (!youtubeListenLink || !currentPlaybackState.isPlaying) return;
  const query = `${trackSearchQuery()} official audio`;
  youtubeListenLink.href = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
}

let currentPlaybackState = {
  isPlaying: false,
  title: SPOTIFY_CONFIG.playlist.title,
  artist: SPOTIFY_CONFIG.playlist.artist,
  albumArt: SPOTIFY_CONFIG.playlist.albumArt,
  songUrl: SPOTIFY_CONFIG.playlist.url,
  progressMs: 0,
  durationMs: 0,
  updatedAt: Date.now(),
  timingSource: "none"
};

function playbackKey(state) {
  const title = (state.title || "").trim().toLowerCase();
  const artist = (state.artist || "").split(/[\u2022;,\-|]/)[0].trim().toLowerCase();
  return `${title}::${artist}`;
}

function getLiveProgress(state = currentPlaybackState) {
  const base = Math.max(0, Number(state.progressMs) || 0);
  if (!state.isPlaying) return base;
  const elapsed = Math.max(0, Date.now() - (Number(state.updatedAt) || Date.now()));
  const progress = base + elapsed;
  return state.durationMs > 0 ? Math.min(progress, state.durationMs) : progress;
}

function preservePreciseTiming(nextState) {
  const sameTrack = currentPlaybackState.isPlaying && playbackKey(currentPlaybackState) === playbackKey(nextState);
  const hasPreciseClock = currentPlaybackState.timingSource === "lanyard" || currentPlaybackState.timingSource === "api";

  // ListenBrainz establishes that a track is active, but does not expose its start
  // timestamp. Keep Lanyard/API timing when both services refer to this song.
  if (sameTrack && nextState.timingSource === "listenbrainz" && hasPreciseClock) {
    return {
      ...nextState,
      progressMs: getLiveProgress(currentPlaybackState),
      durationMs: currentPlaybackState.durationMs || nextState.durationMs,
      updatedAt: Date.now(),
      timingSource: currentPlaybackState.timingSource
    };
  }
  return nextState;
}

function renderSpotifyUI(state) {
  const isLive = state.isPlaying;
  const ytmusicListenLink = document.getElementById('ytmusic-listen-link');
  const spotifyHeading = document.getElementById('spotify-heading');

  if (isLive) {
    if (trackTitle) {
      trackTitle.textContent = state.title || "Playing Live";
      if (state.songUrl) trackTitle.href = state.songUrl;
    }
    if (trackArtist) trackArtist.textContent = state.artist || "Music";
    if (trackArt) {
      const isPlaceholder = !state.albumArt || state.albumArt.includes("2a96cbd8b46e442fc41c2b86b821562f") || state.albumArt.includes("default_album");
      if (!isPlaceholder) {
        trackArt.src = state.albumArt;
      } else {
        const expectedTrack = playbackKey(state);
        fetchArtworkAndDuration(state.title, state.artist).then(meta => {
          if (playbackKey(currentPlaybackState) !== expectedTrack) return;
          if (meta.artwork && trackArt) {
            trackArt.src = meta.artwork;
            currentPlaybackState.albumArt = meta.artwork;
          }
          if (meta.durationMs) {
            currentPlaybackState.durationMs = meta.durationMs;
            updateProgressBar();
          }
        });
      }
    }

    if (spotifyListenLink) {
      spotifyListenLink.href = spotifyTrackUrl(state);
      const listenText = document.getElementById('spotify-listen-text');
      if (listenText) listenText.textContent = "spotify";
    }

    if (ytmusicListenLink) {
      ytmusicListenLink.href = `https://music.youtube.com/search?q=${encodeURIComponent(trackSearchQuery(state))}`;
      ytmusicListenLink.style.display = "inline-flex";
    }

    if (youtubeListenLink) {
      updateYouTubeLaunchUrl();
      youtubeListenLink.style.display = "inline-flex";
    }

    if (livePill) {
      livePill.className = "live-pill";
      if (liveStatusText) liveStatusText.textContent = "live";
    }

    // Dynamic Platform Differentiation (Spotify vs YouTube Music vs General Music)
    const platform = state.source || (state.songUrl && state.songUrl.includes("spotify.com/track") ? "spotify" : "music");
    if (statusMsg) {
      if (platform === "spotify") {
        statusMsg.textContent = "Listening on Spotify";
      } else if (platform === "ytmusic") {
        statusMsg.textContent = "Listening on YouTube Music";
      } else {
        statusMsg.textContent = "Now Playing • Live Music";
      }
    }

    if (spotifyHeading) {
      if (platform === "spotify") {
        spotifyHeading.textContent = "now playing — spotify";
      } else if (platform === "ytmusic") {
        spotifyHeading.textContent = "now playing — youtube music";
      } else {
        spotifyHeading.textContent = "now playing — live music";
      }
    }

    if (statusDot && statusDot.parentElement) {
      statusDot.parentElement.className = `track-status-line ${platform}`;
    }
    if (equalizer) equalizer.classList.add("active");
    const cleanArtist = getCleanArtist(state.artist);
    if (rawSpotifyText) {
      const liveText = `${state.title} — ${cleanArtist}`;
      if (rawSpotifyText.dataset.currentText !== liveText) {
        rawSpotifyText.dataset.currentText = liveText;
        rawSpotifyText.textContent = liveText;
      }
    }
    saveSongOnline(state.title, cleanArtist, Date.now(), true);

    // Fetch live lyrics for currently playing track
    if (state.title) {
      fetchSyncedLyrics(state.title, state.artist, state.durationMs);
    }
  } else {
    // NOT PLAYING LIVE - SHOW YOUR PLAYLIST
    if (trackTitle) {
      trackTitle.textContent = SPOTIFY_CONFIG.playlist.title;
      trackTitle.href = SPOTIFY_CONFIG.playlist.url;
    }
    if (trackArtist) trackArtist.textContent = SPOTIFY_CONFIG.playlist.artist;
    if (trackArt) trackArt.src = SPOTIFY_CONFIG.playlist.albumArt;
    if (spotifyListenLink) {
      spotifyListenLink.href = SPOTIFY_CONFIG.playlist.url;
      const listenText = document.getElementById('spotify-listen-text');
      if (listenText) listenText.textContent = "open playlist";
    }
    if (ytmusicListenLink) {
      ytmusicListenLink.style.display = "none";
    }
    if (youtubeListenLink) {
      youtubeListenLink.style.display = "none";
    }

    if (spotifyHeading) spotifyHeading.textContent = "now playing — spotify";
    if (livePill) {
      livePill.className = "live-pill offline";
      if (liveStatusText) liveStatusText.textContent = "offline";
    }
    if (statusMsg) statusMsg.textContent = "Offline • Playlist";
    if (statusDot && statusDot.parentElement) statusDot.parentElement.className = "track-status-line offline";
    if (equalizer) equalizer.classList.remove("active");
    if (rawSpotifyText) {
      if (rawSpotifyText.dataset.currentText !== "[ playing nothing ]") {
        rawSpotifyText.dataset.currentText = "[ playing nothing ]";
        rawSpotifyText.textContent = "[ playing nothing ]";
      }
    }
    renderSongStorageUI(null, false);

    if (lyricsScroll) {
      if (themeAudio && !themeAudio.paused && themeAudio.currentTime > 0) {
        syncThemeAudioLyrics();
      } else {
        lyricsScroll.innerHTML = '<p class="lyric-line-placeholder">no track playing right now — start listening on spotify or yt music</p>';
      }
    }
  }

  updateProgressBar();
  updateUpperPlayButtonIcons(state.isPlaying);
}

function updateProgressBar() {
  if (!currentPlaybackState.isPlaying) {
    if (progressBarFill) progressBarFill.style.width = "0%";
    if (timeCurrent) timeCurrent.textContent = "0:00";
    if (timeTotal) timeTotal.textContent = "--:--";
    return;
  }

  const progress = getLiveProgress();

  if (!currentPlaybackState.durationMs || currentPlaybackState.durationMs <= 0) {
    if (progressBarFill) progressBarFill.style.width = "0%";
    if (timeCurrent) timeCurrent.textContent = formatMs(progress);
    if (timeTotal) timeTotal.textContent = "--:--";
    syncActiveLyric(progress);
    return;
  }

  const percent = Math.min(Math.max((progress / currentPlaybackState.durationMs) * 100, 0), 100);
  if (progressBarFill) progressBarFill.style.width = `${percent}%`;
  if (timeCurrent) timeCurrent.textContent = formatMs(progress);
  if (timeTotal) timeTotal.textContent = formatMs(currentPlaybackState.durationMs);

  // Sync active lyric line in real-time
  syncActiveLyric(progress);
}

// ── LIVE SYNCED LYRICS ENGINE (LRCLIB + LOCAL THEME SYNC) ─────────────────
let currentLyrics = [];
let currentLyricsTrackKey = "";
let currentActiveLyricIndex = -1;
let currentLyricsRequestId = 0;
const lyricsCache = new Map();
const lyricsNegativeCache = new Set();
let isUserScrollingLyrics = false;
let userLyricsScrollTimer = null;

// Embedded synced LRC for site theme audio ("love." by wave to earth)
const WAVE_TO_EARTH_LOVE_LRC = `
[00:33.55] 사람 사이 사람
[00:37.66] 바람 사이 바람
[00:41.46] 각자의 염원이 바래고
[00:51.15] 덧칠되어
[00:57.06] 오, 발이 닿을 만큼 굳어지면
[01:11.32] 아, 비로소 내 세상이 되어줘, 아
[01:35.79] 나의 작은 마음도
[01:42.73] 그 안에 자란 나음도
[01:50.65] 부서지고 굳어지고
[01:58.14] 녹아내리고나면 그제서야 보이는 나의 영원
[02:45.28] 사람 사이 사랑
[02:49.33] 모두 함께 모여서, 오오 (아아)
[03:00.82] 영원을 바라고
[03:04.54] 몸 마음 묻어내면, 오오
[03:20.10] 비로소 우리의
[03:27.98] 세상이 완벽해, 오
[03:39.37] 사랑으로
[03:43.22] 사랑으로
[03:47.33] 나의 작은 마음도
[03:54.32] 그 안에 작은 파도처럼
[04:02.11] 부서지고 밀려와선
[04:10.19] 네게 녹아내리고 그제서야 보이는 나의 영원
[04:31.02] 오오오
[04:38.84] 우우우
`;

// Attach manual scroll detection to lyrics box
if (lyricsScroll) {
  const onUserScrollAction = () => {
    isUserScrollingLyrics = true;
    if (userLyricsScrollTimer) clearTimeout(userLyricsScrollTimer);
    userLyricsScrollTimer = setTimeout(() => {
      isUserScrollingLyrics = false;
    }, 2800);
  };
  lyricsScroll.addEventListener('wheel', onUserScrollAction, { passive: true });
  lyricsScroll.addEventListener('touchmove', onUserScrollAction, { passive: true });
}

function parseLRC(lrc) {
  if (!lrc) return [];
  const lines = lrc.split('\n');
  const result = [];
  const timeRegex = /\[(\d{2}):(\d{2})(?:\.(\d{2,3}))?\](.*)/;

  for (const line of lines) {
    const match = line.match(timeRegex);
    if (match) {
      const minutes = parseInt(match[1], 10);
      const seconds = parseInt(match[2], 10);
      const millis = match[3] ? parseInt(match[3].padEnd(3, '0').slice(0, 3), 10) : 0;
      const timeMs = (minutes * 60 + seconds) * 1000 + millis;
      const text = match[4].trim();
      if (text) {
        result.push({ timeMs, text });
      }
    }
  }
  return result.sort((a, b) => a.timeMs - b.timeMs);
}

function syncThemeAudioLyrics() {
  if (!themeAudio || themeAudio.paused || currentPlaybackState.isPlaying) return;
  const themeKey = "wave_to_earth_love";
  if (currentLyricsTrackKey !== themeKey) {
    currentLyricsTrackKey = themeKey;
    currentLyrics = parseLRC(WAVE_TO_EARTH_LOVE_LRC);
    renderLyricsLines(currentLyrics);
  }
  const currentMs = Math.max(0, (themeAudio.currentTime || 0) * 1000);
  syncActiveLyric(currentMs);
}

async function fetchSyncedLyrics(title, artist, durationMs) {
  if (!title) return;
  const trackKey = `${title}_${artist}`.toLowerCase();
  
  // If we already have loaded lyrics for this track, re-sync immediately
  if (currentLyricsTrackKey === trackKey && currentLyrics.length > 0) {
    syncActiveLyric(getLiveProgress(), true);
    return;
  }

  // Check in-memory cache
  if (lyricsCache.has(trackKey)) {
    const cached = lyricsCache.get(trackKey);
    currentLyricsTrackKey = trackKey;
    currentLyrics = cached.lyrics;
    renderLyricsLines(currentLyrics);
    syncActiveLyric(getLiveProgress(), true);
    if (rawLyricsActiveKey === trackKey) renderRawLyricsLines(currentLyrics);
    return;
  }

  // Prevent spamming LRCLIB repeatedly if this track is known to have no lyrics
  if (lyricsNegativeCache.has(trackKey)) {
    if (currentLyricsTrackKey !== trackKey) {
      currentLyricsTrackKey = trackKey;
      currentLyrics = [];
      if (lyricsScroll) {
        lyricsScroll.innerHTML = '<p class="lyric-line-placeholder">no lyrics found for this track</p>';
      }
    }
    return;
  }

  const requestId = ++currentLyricsRequestId;
  currentLyricsTrackKey = trackKey;
  currentLyrics = [];
  currentActiveLyricIndex = -1;

  if (lyricsScroll) {
    lyricsScroll.innerHTML = '<p class="lyric-line-placeholder">searching for live lyrics...</p>';
  }

  // Robust cleaning for title to maximize LRCLIB match rate
  const cleanTitle = title
    .replace(/\s*\(with.*?\)/gi, '')
    .replace(/\s*\[with.*?\]/gi, '')
    .replace(/\s*\((?:feat\.|feat|ft\.|ft).*?\)/gi, '')
    .replace(/\s*\[(?:feat\.|feat|ft\.|ft).*?\]/gi, '')
    .replace(/\s*\(from.*?\)/gi, '')
    .replace(/\s*\[from.*?\]/gi, '')
    .replace(/\s*-\s*from\s+.*$/gi, '')
    .replace(/\s*\(movie.*?\)/gi, '')
    .replace(/\s*\(official\s*(?:video|music\s*video|audio|visualizer|lyric\s*video).*?\)/gi, '')
    .replace(/\s*\[official\s*(?:video|music\s*video|audio|visualizer|lyric\s*video).*?\]/gi, '')
    .replace(/\s*-\s*(?:official\s*video|official\s*audio|remastered|remaster|radio\s*edit|single\s*version|album\s*version|live).*$/gi, '')
    .replace(/\s*-\s*.*version.*/gi, '')
    .replace(/\s*-\s*.*remaster.*/gi, '')
    .replace(/\s*\(original.*?\)/gi, '')
    .trim();
  
  // Extract primary artist (split only on bullet, semicolon, pipe, slash, or spaced hyphen)
  const cleanArtist = artist ? artist.split(/[\u2022;\|\/]|\s+-\s+/)[0].trim() : "";

  // Helper to pick closest duration result
  function pickBestResult(items, targetDurationMs) {
    if (!items || items.length === 0) return null;
    const syncedItems = items.filter(i => i.syncedLyrics);
    const pool = syncedItems.length > 0 ? syncedItems : items;
    if (targetDurationMs && targetDurationMs > 0) {
      const targetSec = targetDurationMs / 1000;
      let best = pool[0];
      let bestDiff = Math.abs((best.duration || targetSec) - targetSec);
      for (let i = 1; i < pool.length; i++) {
        const diff = Math.abs((pool[i].duration || targetSec) - targetSec);
        if (diff < bestDiff) {
          best = pool[i];
          bestDiff = diff;
        }
      }
      return best;
    }
    return pool[0];
  }

  try {
    let data = null;

    // 1. Structured search with track_name and artist_name on /api/search
    if (cleanArtist && cleanTitle) {
      try {
        const searchRes = await fetch(`https://lrclib.net/api/search?track_name=${encodeURIComponent(cleanTitle)}&artist_name=${encodeURIComponent(cleanArtist)}`);
        if (searchRes.ok) {
          const list = await searchRes.json();
          data = pickBestResult(list, durationMs);
        }
      } catch (_) {}
    }

    // 2. Exact match get via /api/get if structured search yielded nothing
    if (!data || (!data.syncedLyrics && !data.plainLyrics)) {
      if (cleanArtist && cleanTitle) {
        try {
          let url = `https://lrclib.net/api/get?track_name=${encodeURIComponent(cleanTitle)}&artist_name=${encodeURIComponent(cleanArtist)}`;
          const res = await fetch(url);
          if (res.ok) {
            const getRes = await res.json();
            if (getRes && (getRes.syncedLyrics || getRes.plainLyrics)) {
              data = getRes;
            }
          }
        } catch (_) {}
      }
    }

    // 3. Fallback: query search
    if (!data || (!data.syncedLyrics && !data.plainLyrics)) {
      try {
        const query = cleanArtist ? `${cleanTitle} ${cleanArtist}` : cleanTitle;
        const searchRes = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(query)}`);
        if (searchRes.ok) {
          const list = await searchRes.json();
          data = pickBestResult(list, durationMs);
        }
      } catch (_) {}
    }

    // 4. Raw title search fallback
    if (!data || (!data.syncedLyrics && !data.plainLyrics)) {
      try {
        const titleSearchRes = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(cleanTitle)}`);
        if (titleSearchRes.ok) {
          const list = await titleSearchRes.json();
          data = pickBestResult(list, durationMs);
        }
      } catch (_) {}
    }

    // Guard against stale asynchronous responses when songs change
    if (requestId !== currentLyricsRequestId) return;

    if (data && data.duration && (!currentPlaybackState.durationMs || currentPlaybackState.durationMs === 210000)) {
      currentPlaybackState.durationMs = data.duration * 1000;
      if (timeTotal) timeTotal.textContent = formatMs(currentPlaybackState.durationMs);
    }

    if (data && data.syncedLyrics) {
      currentLyrics = parseLRC(data.syncedLyrics);
      lyricsCache.set(trackKey, { lyrics: currentLyrics, type: "synced" });
      renderLyricsLines(currentLyrics);
      syncActiveLyric(getLiveProgress(), true);
      if (rawLyricsActiveKey === trackKey) renderRawLyricsLines(currentLyrics);
    } else if (data && data.plainLyrics) {
      currentLyrics = data.plainLyrics.split('\n').filter(t => t.trim()).map(t => ({ timeMs: 0, text: t.trim() }));
      lyricsCache.set(trackKey, { lyrics: currentLyrics, type: "plain text" });
      renderLyricsLines(currentLyrics);
      if (rawLyricsActiveKey === trackKey) renderRawLyricsLines(currentLyrics);
    } else {
      lyricsNegativeCache.add(trackKey);
      if (lyricsScroll) {
        lyricsScroll.innerHTML = '<p class="lyric-line-placeholder">no lyrics found for this track</p>';
      }
      if (rawLyricsActiveKey === trackKey) renderRawLyricsLines([]);
    }
  } catch (err) {
    if (requestId !== currentLyricsRequestId) return;
    if (lyricsScroll) {
      lyricsScroll.innerHTML = '<p class="lyric-line-placeholder">lyrics temporarily unavailable</p>';
    }
    if (rawLyricsActiveKey === trackKey) renderRawLyricsLines([]);
  }
}

function renderLyricsLines(lyrics) {
  if (!lyricsScroll) return;
  lyricsScroll.innerHTML = "";
  if (lyrics.length === 0) {
    lyricsScroll.innerHTML = '<p class="lyric-line-placeholder">no lyrics available</p>';
    return;
  }

  lyrics.forEach((line, idx) => {
    const p = document.createElement('p');
    p.className = 'lyric-line';
    p.dataset.index = idx;
    p.dataset.time = line.timeMs;
    p.textContent = line.text;
    p.addEventListener('click', () => {
      highlightLyricIndex(idx, true);
    });
    lyricsScroll.appendChild(p);
  });
}

// ── RAW VIEW BORDERLESS APPLE-STYLE SYNCED & SCROLLABLE LYRICS ───────────────
let rawLyricsActiveKey = "";
let rawLyricsRenderedKey = "";
let rawLyricsRafId = 0;
let rawLyricsLinesData = [];
let rawLyricsIsSynced = false;
let rawLyricsActiveIdx = -1;
let isUserScrollingRawLyrics = false;
let rawLyricsUserScrollTimer = null;
let workerPlaybackClock = null;

function getRawLivePositionMs() {
  if (workerPlaybackClock && workerPlaybackClock.trackKey === rawLyricsActiveKey) {
    if (!workerPlaybackClock.isPlaying) return workerPlaybackClock.positionMs;
    const elapsed = Math.max(0, Date.now() - workerPlaybackClock.updatedAt);
    const pos = workerPlaybackClock.positionMs + elapsed;
    return workerPlaybackClock.durationMs > 0 ? Math.min(pos, workerPlaybackClock.durationMs) : pos;
  }
  return getLiveProgress(currentPlaybackState);
}

function updateRawLyricsFocus() {
  rawLyricsRafId = 0;
  if (!rawLyricsScroll) return;
  const lines = rawLyricsScroll.querySelectorAll('.raw-lyric-line');
  if (!lines.length) return;

  // When synced auto-scroll is active and user isn't manually scrolling, highlight active line in black
  if (rawLyricsIsSynced && !isUserScrollingRawLyrics && rawLyricsActiveIdx >= 0) {
    lines.forEach((el, i) => {
      const dist = Math.abs(i - rawLyricsActiveIdx);
      const opacity = i === rawLyricsActiveIdx ? "1" : (dist === 1 ? "0.40" : "0.22");
      const scale = i === rawLyricsActiveIdx ? "1" : "0.96";
      el.style.opacity = opacity;
      el.style.filter = 'none';
      el.style.transform = `scale(${scale})`;
    });
    return;
  }

  const viewTop = rawLyricsScroll.scrollTop;
  const viewH = rawLyricsScroll.clientHeight || 235;
  const focusY = viewTop + viewH * 0.5;
  const maxDist = viewH * 0.52;

  lines.forEach((el) => {
    const elCenter = el.offsetTop + (el.offsetHeight / 2);
    const dist = Math.abs(elCenter - focusY);
    const ratio = Math.min(1, dist / maxDist);
    const opacity = (1 - Math.pow(ratio, 1.35) * 0.72).toFixed(3);
    const scale = (1 - ratio * 0.05).toFixed(3);

    el.style.opacity = opacity;
    el.style.filter = 'none';
    el.style.transform = `scale(${scale})`;
  });
}

function syncRawActiveLyric(forceScroll = false) {
  if (!rawLyricsScroll || !rawLyricsIsSynced || rawLyricsLinesData.length === 0) return;
  const liveMs = getRawLivePositionMs();
  let nextIdx = 0;
  for (let i = 0; i < rawLyricsLinesData.length; i++) {
    if (rawLyricsLinesData[i].timeMs <= liveMs + 250) {
      nextIdx = i;
    } else {
      break;
    }
  }

  if (nextIdx !== rawLyricsActiveIdx || forceScroll) {
    rawLyricsActiveIdx = nextIdx;
    const lines = rawLyricsScroll.querySelectorAll('.raw-lyric-line');
    const targetEl = lines[nextIdx];
    if (targetEl && !isUserScrollingRawLyrics) {
      const viewH = rawLyricsScroll.clientHeight || 235;
      const targetTop = Math.max(0, targetEl.offsetTop - (viewH / 2) + (targetEl.offsetHeight / 2));
      rawLyricsScroll.scrollTo({ top: targetTop, behavior: forceScroll ? 'auto' : 'smooth' });
    }
    updateRawLyricsFocus();
  }
}

setInterval(() => {
  if (document.body.classList.contains('raw') && rawLyricsActiveKey && rawLyricsIsSynced) {
    syncRawActiveLyric(false);
  }
}, 250);

if (rawLyricsScroll) {
  const markRawManualScroll = () => {
    isUserScrollingRawLyrics = true;
    clearTimeout(rawLyricsUserScrollTimer);
    rawLyricsUserScrollTimer = setTimeout(() => {
      isUserScrollingRawLyrics = false;
      syncRawActiveLyric(true);
    }, 4000);
  };
  rawLyricsScroll.addEventListener('wheel', markRawManualScroll, { passive: true });
  rawLyricsScroll.addEventListener('touchmove', markRawManualScroll, { passive: true });
  rawLyricsScroll.addEventListener('pointerdown', markRawManualScroll, { passive: true });
  rawLyricsScroll.addEventListener('scroll', () => {
    if (!rawLyricsRafId) {
      rawLyricsRafId = requestAnimationFrame(updateRawLyricsFocus);
    }
  }, { passive: true });
}

function renderRawLyricsLines(lyrics) {
  if (!rawLyricsScroll || !rawLyricsPanel) return;
  rawLyricsScroll.innerHTML = "";
  rawLyricsLinesData = [];
  rawLyricsActiveIdx = -1;
  rawLyricsIsSynced = false;

  if (!Array.isArray(lyrics) || lyrics.length === 0) {
    rawLyricsScroll.innerHTML = '<p class="raw-lyric-empty">no lyrics found for this track</p>';
    return;
  }

  lyrics.forEach((line) => {
    const text = String(line && line.text ? line.text : "").trim();
    if (!text) return;
    const timeMs = Number(line && line.timeMs ? line.timeMs : 0);
    if (timeMs > 0) rawLyricsIsSynced = true;
    rawLyricsLinesData.push({ timeMs, text });

    const p = document.createElement('p');
    p.className = 'raw-lyric-line';
    p.dataset.time = timeMs;
    p.textContent = text;
    p.addEventListener('click', () => {
      isUserScrollingRawLyrics = true;
      clearTimeout(rawLyricsUserScrollTimer);
      rawLyricsUserScrollTimer = setTimeout(() => {
        isUserScrollingRawLyrics = false;
        syncRawActiveLyric(true);
      }, 4000);
      const viewH = rawLyricsScroll.clientHeight || 235;
      const target = Math.max(0, p.offsetTop - (viewH / 2) + (p.offsetHeight / 2));
      rawLyricsScroll.scrollTo({ top: target, behavior: 'smooth' });
    });
    rawLyricsScroll.appendChild(p);
  });

  if (rawLyricsIsSynced) {
    syncRawActiveLyric(true);
  } else {
    rawLyricsScroll.scrollTop = 0;
    requestAnimationFrame(updateRawLyricsFocus);
  }
}

function syncRawLyrics(song, isCurrentlyLive) {
  if (!rawLyricsPanel || !rawLyricsScroll) return;
  if (!isCurrentlyLive || !song || !song.title || !song.artist) {
    rawLyricsPanel.classList.remove('visible');
    rawLyricsActiveKey = "";
    rawLyricsRenderedKey = "";
    rawLyricsLinesData = [];
    rawLyricsIsSynced = false;
    rawLyricsActiveIdx = -1;
    return;
  }

  rawLyricsPanel.classList.add('visible');
  const cleanArtist = getCleanArtist(song.artist);
  const trackKey = `${song.title}_${cleanArtist}`.toLowerCase();
  rawLyricsActiveKey = trackKey;

  if (rawLyricsRenderedKey === trackKey) return;

  if (lyricsCache.has(trackKey)) {
    rawLyricsRenderedKey = trackKey;
    renderRawLyricsLines(lyricsCache.get(trackKey).lyrics);
    return;
  }

  if (lyricsNegativeCache.has(trackKey)) {
    rawLyricsRenderedKey = trackKey;
    renderRawLyricsLines([]);
    return;
  }

  rawLyricsRenderedKey = trackKey;
  rawLyricsScroll.innerHTML = '<p class="raw-lyric-empty">loading lyrics...</p>';
  if (currentLyricsTrackKey !== trackKey) {
    fetchSyncedLyrics(song.title, cleanArtist, currentPlaybackState.durationMs || 0);
  }
}

function highlightLyricIndex(idx, forceScroll = false) {
  if (!lyricsScroll) return;
  currentActiveLyricIndex = idx;
  const lines = lyricsScroll.querySelectorAll('.lyric-line');
  lines.forEach((l, i) => {
    if (i === idx) {
      l.className = 'lyric-line active';
      // Deterministic centering using offsetTop, respecting manual reading scroll
      if (!isUserScrollingLyrics || forceScroll) {
        const targetScrollTop = l.offsetTop - (lyricsScroll.clientHeight / 2) + (l.offsetHeight / 2);
        lyricsScroll.scrollTo({ top: Math.max(0, targetScrollTop), behavior: 'smooth' });
      }
    } else if (i < idx) {
      l.className = 'lyric-line past';
    } else {
      l.className = 'lyric-line';
    }
  });
}

const LYRICS_ADVANCE_OFFSET_MS = 300; // Offset for internet latency and buffering delays

function syncActiveLyric(progressMs, forceScroll = false) {
  if (!currentLyrics || currentLyrics.length === 0 || !lyricsScroll) return;

  // Start / scroll lyrics 300ms ahead to compensate for streaming and audio buffering delay
  const effectiveProgressMs = progressMs + LYRICS_ADVANCE_OFFSET_MS;

  let activeIdx = -1;
  for (let i = 0; i < currentLyrics.length; i++) {
    if (currentLyrics[i].timeMs <= effectiveProgressMs) {
      activeIdx = i;
    } else {
      break;
    }
  }

  if (activeIdx !== currentActiveLyricIndex || forceScroll) {
    if (activeIdx === -1) {
      currentActiveLyricIndex = -1;
      const lines = lyricsScroll.querySelectorAll('.lyric-line');
      lines.forEach(l => l.className = 'lyric-line');
      if (!isUserScrollingLyrics || forceScroll) {
        lyricsScroll.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } else {
      highlightLyricIndex(activeIdx, forceScroll);
    }
  }
}

// Fast 100ms real-time sync when lyrics view is active for responsive vocal tracking
setInterval(() => {
  if (currentActiveMediaView === "lyrics") {
    if (currentPlaybackState.isPlaying) {
      syncActiveLyric(getLiveProgress());
    } else if (themeAudio && !themeAudio.paused && themeAudio.currentTime > 0) {
      syncThemeAudioLyrics();
    }
  }
}, 100);

// Update progress bar every second when live
setInterval(() => {
  if (currentPlaybackState.isPlaying) {
    updateProgressBar();
    updateYouTubeLaunchUrl();
  }
}, 1000);

if (youtubeListenLink) {
  // The timestamp is refreshed at the instant the visitor launches the video.
  youtubeListenLink.addEventListener('click', updateYouTubeLaunchUrl);
}

let lanyardSocket = null;
let heartbeatTimer = null;

function connectLanyard() {
  if (!SPOTIFY_CONFIG.discordId || SPOTIFY_CONFIG.discordId === "YOUR_DISCORD_USER_ID") {
    renderSpotifyUI(currentPlaybackState);
    return;
  }

  try {
    lanyardSocket = new WebSocket("wss://api.lanyard.rest/socket");

    lanyardSocket.onopen = () => {
      lanyardSocket.send(JSON.stringify({
        op: 2,
        d: { subscribe_to_id: SPOTIFY_CONFIG.discordId }
      }));
    };

    lanyardSocket.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data);
        const { op, t, d } = payload;

        if (op === 1) {
          if (heartbeatTimer) clearInterval(heartbeatTimer);
          heartbeatTimer = setInterval(() => {
            if (lanyardSocket && lanyardSocket.readyState === WebSocket.OPEN) {
              lanyardSocket.send(JSON.stringify({ op: 3 }));
            }
          }, d.heartbeat_interval);
        }

        if (t === "INIT_STATE" || t === "PRESENCE_UPDATE") {
          handleLanyardData(d);
        }
      } catch (err) {
        console.warn("Lanyard message error:", err);
      }
    };

    lanyardSocket.onerror = () => {
      fetchLanyardRest();
    };

    lanyardSocket.onclose = () => {
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      setTimeout(connectLanyard, 5000);
    };
  } catch (e) {
    fetchLanyardRest();
  }
}

function handleLanyardData(data) {
  if (isSpotifyEmbedPlaying) return;
  if (data && data.listening_to_spotify && data.spotify) {
    lanyardSocketActive = true;
    const s = data.spotify;
    const duration = s.timestamps ? (s.timestamps.end - s.timestamps.start) : 0;
    const progress = s.timestamps ? Math.max(0, Date.now() - s.timestamps.start) : 0;

    currentPlaybackState = {
      isPlaying: true,
      title: s.song,
      artist: `${s.artist} • ${s.album || "Spotify"}`,
      albumArt: s.album_art_url || SPOTIFY_CONFIG.playlist.albumArt,
      songUrl: s.track_id ? `https://open.spotify.com/track/${s.track_id}` : `https://open.spotify.com/search/${encodeURIComponent(s.song + ' ' + s.artist)}`,
      progressMs: progress,
      durationMs: duration,
      source: "spotify",
      updatedAt: Date.now(),
      timingSource: "lanyard"
    };
    renderSpotifyUI(currentPlaybackState);
  } else {
    const wasLanyardActive = lanyardSocketActive;
    lanyardSocketActive = false;
    // If Lanyard was not previously active, or if embed playing or ListenBrainz is currently active, do NOT override with offline
    if (!wasLanyardActive || isSpotifyEmbedPlaying || listenBrainzNowPlayingActive || (Date.now() - listenBrainzLastSeenPlaying < 25000)) {
      return;
    }

    currentPlaybackState = {
      isPlaying: false,
      title: SPOTIFY_CONFIG.playlist.title,
      artist: SPOTIFY_CONFIG.playlist.artist,
      albumArt: SPOTIFY_CONFIG.playlist.albumArt,
      songUrl: SPOTIFY_CONFIG.playlist.url,
      progressMs: 0,
      durationMs: 0,
      updatedAt: Date.now()
    };
    renderSpotifyUI(currentPlaybackState);
  }
}

async function fetchLanyardRest() {
  if (!SPOTIFY_CONFIG.discordId) return;
  try {
    const res = await fetch(`https://api.lanyard.rest/v1/users/${SPOTIFY_CONFIG.discordId}`);
    if (res.ok) {
      const json = await res.json();
      if (json.success && json.data) {
        handleLanyardData(json.data);
      }
    }
  } catch (err) {
    console.warn("Lanyard REST error:", err);
  }
}


// ── SWITCHABLE MEDIA ACCORDION PANEL (Lyrics / Playlist Embed) ────
let currentActiveMediaView = ""; // "lyrics" | "playlist" | ""

function switchMediaView(viewName) {
  if (!mediaPanelContainer) return;

  // If clicking the active view, collapse the panel
  if (currentActiveMediaView === viewName && !mediaPanelContainer.classList.contains('collapsed')) {
    mediaPanelContainer.classList.add('collapsed');
    currentActiveMediaView = "";
    updateMediaButtonStates();
    return;
  }

  // Activate the selected view
  currentActiveMediaView = viewName;
  mediaPanelContainer.classList.remove('collapsed');

  // Hide all views first
  if (lyricsView) lyricsView.classList.add('hidden');
  if (embedView) embedView.classList.add('hidden');

  if (viewName === "lyrics") {
    if (lyricsView) lyricsView.classList.remove('hidden');
    if (currentPlaybackState.isPlaying && currentPlaybackState.title) {
      if (currentLyrics.length === 0) {
        fetchSyncedLyrics(currentPlaybackState.title, currentPlaybackState.artist, currentPlaybackState.durationMs);
      }
      setTimeout(() => syncActiveLyric(getLiveProgress(), true), 80);
      setTimeout(() => syncActiveLyric(getLiveProgress(), true), 380);
    } else if (themeAudio && !themeAudio.paused) {
      syncThemeAudioLyrics();
      setTimeout(() => syncThemeAudioLyrics(), 80);
      setTimeout(() => syncThemeAudioLyrics(), 380);
    }
  } else if (viewName === "playlist") {
    if (embedView) embedView.classList.remove('hidden');
  }

  updateMediaButtonStates();
}

function updateMediaButtonStates() {
  const isCollapsed = !mediaPanelContainer || mediaPanelContainer.classList.contains('collapsed');
  if (toggleLyricsText) toggleLyricsText.textContent = (!isCollapsed && currentActiveMediaView === "lyrics") ? "hide lyrics" : "lyrics";
  if (toggleEmbedText) toggleEmbedText.textContent = (!isCollapsed && currentActiveMediaView === "playlist") ? "hide playlist" : "playlist";
}

if (toggleLyricsBtn) {
  toggleLyricsBtn.addEventListener('click', () => switchMediaView('lyrics'));
}

if (toggleEmbedBtn) {
  toggleEmbedBtn.addEventListener('click', () => switchMediaView('playlist'));
}

// ── SPOTIFY EMBED CONTROLLER & UPPER PLAY SYNC ──────────────────────────
const SPOTIFY_TRACK_MAP = new Map();
const spotifyArtworkCache = new Map();
let spotifyEmbedController = null;
let isSpotifyEmbedPlaying = false;
let currentEmbedPlayingUri = "";

async function loadSpotifyTrackCatalog() {
  try {
    const res = await fetch('data/spotify.json');
    if (!res.ok) return;
    const data = await res.json();
    if (data.playlists && Array.isArray(data.playlists)) {
      data.playlists.forEach(pl => {
        (pl.songs || []).forEach(song => {
          let trackId = "";
          if (song.url) {
            const m = song.url.match(/track\/([a-zA-Z0-9]+)/);
            if (m) trackId = m[1];
          }
          let durationMs = 0;
          if (song.duration) {
            const parts = song.duration.split(':').map(Number);
            if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
              durationMs = (parts[0] * 60 + parts[1]) * 1000;
            }
          }
          const item = {
            title: song.title,
            artist: song.artist,
            url: song.url,
            durationMs: durationMs
          };
          if (trackId) SPOTIFY_TRACK_MAP.set(trackId, item);
          if (song.title) SPOTIFY_TRACK_MAP.set(song.title.toLowerCase().trim(), item);
        });
      });
    }
  } catch (err) {
    console.warn("Could not load spotify.json catalog:", err);
  }
}
loadSpotifyTrackCatalog();

function updateUpperPlayButtonIcons(isPlaying) {
  const upperPlaySvg = upperPlayBtn ? upperPlayBtn.querySelector('.play-svg') : null;
  const upperPauseSvg = upperPlayBtn ? upperPlayBtn.querySelector('.pause-svg') : null;

  if (isPlaying) {
    if (upperPlaySvg) upperPlaySvg.style.display = 'none';
    if (upperPauseSvg) upperPauseSvg.style.display = 'block';
    if (albumArtWrap) albumArtWrap.classList.add('is-playing');
  } else {
    if (upperPlaySvg) upperPlaySvg.style.display = 'block';
    if (upperPauseSvg) upperPauseSvg.style.display = 'none';
    if (albumArtWrap) albumArtWrap.classList.remove('is-playing');
  }
}

async function fetchSpotifyArtwork(trackId, title, artist) {
  if (!trackId) return;
  if (spotifyArtworkCache.has(trackId)) {
    const art = spotifyArtworkCache.get(trackId);
    if (art && trackArt && currentPlaybackState.isPlaying) {
      trackArt.src = art;
      currentPlaybackState.albumArt = art;
    }
    return;
  }

  try {
    const oembedUrl = `https://open.spotify.com/oembed?url=https://open.spotify.com/track/${encodeURIComponent(trackId)}`;
    const res = await fetch(oembedUrl);
    if (res.ok) {
      const data = await res.json();
      if (data.thumbnail_url) {
        spotifyArtworkCache.set(trackId, data.thumbnail_url);
        if (trackArt && currentPlaybackState.isPlaying) {
          trackArt.src = data.thumbnail_url;
          currentPlaybackState.albumArt = data.thumbnail_url;
        }
        return;
      }
    }
  } catch (_) {}

  if (title) {
    const meta = await fetchArtworkAndDuration(title, artist);
    if (meta && meta.artwork) {
      spotifyArtworkCache.set(trackId, meta.artwork);
      if (trackArt && currentPlaybackState.isPlaying) {
        trackArt.src = meta.artwork;
        currentPlaybackState.albumArt = meta.artwork;
      }
    }
  }
}

function onSpotifyEmbedEvent(data) {
  if (!data) return;
  const isPaused = Boolean(data.isPaused);
  const isPlaying = !isPaused;
  isSpotifyEmbedPlaying = isPlaying;

  const rawUri = data.playingURI || currentEmbedPlayingUri || "";
  if (data.playingURI) currentEmbedPlayingUri = data.playingURI;
  const trackId = rawUri ? rawUri.split(':').pop() : "";

  let matched = trackId ? SPOTIFY_TRACK_MAP.get(trackId) : null;
  const title = (matched && matched.title) || (isPlaying ? currentPlaybackState.title : SPOTIFY_CONFIG.playlist.title);
  const artist = (matched && matched.artist) || (isPlaying ? currentPlaybackState.artist : SPOTIFY_CONFIG.playlist.artist);
  const songUrl = (matched && matched.url) || (trackId ? `https://open.spotify.com/track/${trackId}` : SPOTIFY_CONFIG.playlist.url);
  const durationMs = (data.duration > 0) ? data.duration : ((matched && matched.durationMs) || currentPlaybackState.durationMs);
  const positionMs = typeof data.position === 'number' ? data.position : 0;

  if (isPlaying) {
    saveSongOnline(title, artist, Date.now(), true);
    if (themeAudio && !themeAudio.paused) {
      themeAudio.pause();
    }

    currentPlaybackState = {
      isPlaying: true,
      title: title,
      artist: artist,
      albumArt: currentPlaybackState.albumArt || SPOTIFY_CONFIG.playlist.albumArt,
      songUrl: songUrl,
      progressMs: positionMs,
      durationMs: durationMs,
      updatedAt: Date.now(),
      timingSource: "embed",
      source: "spotify"
    };

    renderSpotifyUI(currentPlaybackState);
    updateUpperPlayButtonIcons(true);

    if (trackId) {
      fetchSpotifyArtwork(trackId, title, artist);
    }
  } else {
    updateUpperPlayButtonIcons(false);
    if (currentPlaybackState.timingSource === "embed") {
      currentPlaybackState.isPlaying = false;
      currentPlaybackState.progressMs = positionMs;
      renderSpotifyUI(currentPlaybackState);
    }
  }
}

function toggleUpperPlayback() {
  if (spotifyEmbedController) {
    try {
      spotifyEmbedController.togglePlay();
      return;
    } catch (e) {
      console.warn("togglePlay error:", e);
    }
  }

  if (currentActiveMediaView !== "playlist") {
    switchMediaView("playlist");
  }
}

if (upperPlayBtn) {
  upperPlayBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    toggleUpperPlayback();
  });
}

if (albumArtWrap) {
  albumArtWrap.addEventListener('click', (e) => {
    if (e.target !== upperPlayBtn && !upperPlayBtn?.contains(e.target)) {
      toggleUpperPlayback();
    }
  });
}

window.onSpotifyIframeApiReady = (IFrameAPI) => {
  const element = document.getElementById('spotify-embed-slot') || document.getElementById('spotify-frame');
  if (!element) return;

  const options = {
    width: '100%',
    height: '152',
    uri: 'spotify:playlist:14d7SJJHjhwEerGgKaUa4J'
  };

  IFrameAPI.createController(element, options, (EmbedController) => {
    spotifyEmbedController = EmbedController;

    EmbedController.addListener('ready', () => {
      // Controller initialized and ready
    });

    EmbedController.addListener('playback_started', (e) => {
      onSpotifyEmbedEvent(e.data);
    });

    EmbedController.addListener('playback_update', (e) => {
      onSpotifyEmbedEvent(e.data);
    });
  });
};

// ── LISTENBRAINZ REAL-TIME 24/7 SPOTIFY CLOUD TRACKER ────────────────────
let listenBrainzCurrentTrackKey = "";
let listenBrainzNowPlayingActive = false;
let listenBrainzLastSeenPlaying = 0;
let listenBrainzTrackStartTime = 0;
let workerNowPlayingActive = false;
let workerCurrentTrackKey = "";
let workerTrackStartTime = 0;
let lanyardSocketActive = false;
const artworkCache = new Map();

async function fetchArtworkAndDuration(title, artist) {
  const cacheKey = `${title}_${artist}`.toLowerCase();
  if (artworkCache.has(cacheKey)) return artworkCache.get(cacheKey);

  const cleanTitle = title
    .replace(/\s*\(feat\..*?\)/i, '')
    .replace(/\s*\[feat\..*?\]/i, '')
    .replace(/\s*\(from.*?\)/i, '')
    .replace(/\s*-\s*.*from.*/i, '')
    .replace(/\s*-\s*.*version.*/i, '')
    .replace(/\s*-\s*.*remaster.*/i, '')
    .trim();
  const cleanArtist = artist ? artist.split(/[;•,]/)[0].trim() : "";

  try {
    // 1. Try search with title + artist
    const term = `${cleanTitle} ${cleanArtist}`;
    let res = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=song&limit=1`);
    let data = res.ok ? await res.json() : null;

    // 2. If no result, try search with title only
    if (!data || data.resultCount === 0) {
      res = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(cleanTitle)}&entity=song&limit=1`);
      data = res.ok ? await res.json() : null;
    }

    if (data && data.resultCount > 0 && data.results[0]) {
      const item = data.results[0];
      let artwork = item.artworkUrl100 ? item.artworkUrl100.replace('100x100bb', '600x600bb') : "";
      const durationMs = item.trackTimeMillis || 0;
      const result = { artwork, durationMs };
      artworkCache.set(cacheKey, result);
      return result;
    }
  } catch (e) {
    console.warn("iTunes artwork search error:", e);
  }

  return { artwork: "", durationMs: 0 };
}

async function fetchListenBrainzNowPlaying() {
  if (isSpotifyEmbedPlaying) return;
  if (!SPOTIFY_CONFIG.listenbrainz || !SPOTIFY_CONFIG.listenbrainz.username) return;
  try {
    const user = encodeURIComponent(SPOTIFY_CONFIG.listenbrainz.username);
    const [nowRes, listensRes] = await Promise.allSettled([
      fetch(`https://api.listenbrainz.org/1/user/${user}/playing-now`),
      fetch(`https://api.listenbrainz.org/1/user/${user}/listens?count=6`)
    ]);

    let nowListen = null;
    if (nowRes.status === "fulfilled" && nowRes.value && nowRes.value.ok) {
      const nowData = await nowRes.value.json();
      const payload = nowData && nowData.payload;
      if (payload && payload.playing_now && Array.isArray(payload.listens) && payload.listens[0]) {
        nowListen = payload.listens[0];
      }
    }

    let listens = [];
    if (listensRes.status === "fulfilled" && listensRes.value && listensRes.value.ok) {
      const listensData = await listensRes.value.json();
      if (listensData && listensData.payload && Array.isArray(listensData.payload.listens)) {
        listens = listensData.payload.listens;
      }
    }

    if (nowListen && nowListen.track_metadata && nowListen.track_metadata.track_name && nowListen.track_metadata.artist_name) {
      const meta = nowListen.track_metadata;
      listenBrainzLastSeenPlaying = Date.now();
      listenBrainzNowPlayingActive = true;

      const title = meta.track_name.trim();
      const artist = meta.artist_name.trim();
      const album = (meta.release_name || "").trim();

      const trackKey = `${title}_${artist}`.toLowerCase();
      const isSameTrack = trackKey === listenBrainzCurrentTrackKey;
      if (!isSameTrack) {
        listenBrainzCurrentTrackKey = trackKey;
        listenBrainzTrackStartTime = Date.now();
      }

      const songUrl = `https://open.spotify.com/search/${encodeURIComponent(title + ' ' + artist)}`;
      const elapsedMs = Math.max(0, Date.now() - listenBrainzTrackStartTime);
      const durationMsFromMeta = meta.additional_info && meta.additional_info.duration_ms
        ? Number(meta.additional_info.duration_ms)
        : 0;

      const lbState = {
        isPlaying: true,
        title: title,
        artist: album ? `${artist} • ${album}` : artist,
        albumArt: SPOTIFY_CONFIG.playlist.albumArt,
        songUrl: songUrl,
        progressMs: elapsedMs,
        durationMs: isSameTrack && currentPlaybackState.durationMs ? currentPlaybackState.durationMs : durationMsFromMeta,
        source: "spotify",
        updatedAt: Date.now(),
        timingSource: "listenbrainz"
      };
      currentPlaybackState = preservePreciseTiming(lbState);

      renderSpotifyUI(currentPlaybackState);
      syncListenBrainzHistory(listens, nowListen);

      if (!currentPlaybackState.durationMs || currentPlaybackState.albumArt === SPOTIFY_CONFIG.playlist.albumArt) {
        const expectedTrack = playbackKey(currentPlaybackState);
        fetchArtworkAndDuration(title, artist).then(metaRes => {
          if (playbackKey(currentPlaybackState) !== expectedTrack) return;
          if (metaRes.artwork && trackArt) {
            trackArt.src = metaRes.artwork;
            currentPlaybackState.albumArt = metaRes.artwork;
          }
          if (metaRes.durationMs) {
            currentPlaybackState.durationMs = metaRes.durationMs;
            updateProgressBar();
            if (currentLyrics.length === 0 && !lyricsNegativeCache.has(trackKey)) {
              fetchSyncedLyrics(title, artist, metaRes.durationMs);
            }
          }
        });
      }
      return;
    }

    listenBrainzNowPlayingActive = false;

    const latestListen = listens[0];
    if (latestListen && latestListen.track_metadata && latestListen.track_metadata.track_name && latestListen.track_metadata.artist_name) {
      const meta = latestListen.track_metadata;
      const title = meta.track_name.trim();
      const cleanArtist = getCleanArtist(meta.artist_name);
      const trackTime = latestListen.listened_at ? parseInt(latestListen.listened_at, 10) * 1000 : Date.now();
      const stored = getStoredLastPlayed();
      if (!stored || !stored.timestamp || trackTime > stored.timestamp) {
        saveSongOnline(title, cleanArtist, trackTime, false);
      } else {
        renderSongStorageUI(stored, Boolean(workerNowPlayingActive));
      }
      syncListenBrainzHistory(listens, null);
    }

    if (currentPlaybackState.isPlaying && !lanyardSocketActive && !workerNowPlayingActive) {
      currentPlaybackState = {
        isPlaying: false,
        title: SPOTIFY_CONFIG.playlist.title,
        artist: SPOTIFY_CONFIG.playlist.artist,
        albumArt: SPOTIFY_CONFIG.playlist.albumArt,
        songUrl: SPOTIFY_CONFIG.playlist.url,
        progressMs: 0,
        durationMs: 0,
        updatedAt: Date.now()
      };
      listenBrainzCurrentTrackKey = "";
      renderSpotifyUI(currentPlaybackState);
    }
  } catch (err) {
    console.warn("ListenBrainz tracker error:", err);
  }
}

// Sync button
if (shuffleBtn) {
  shuffleBtn.addEventListener('click', () => {
    const syncText = document.getElementById('sync-text');
    const syncIcon = document.getElementById('sync-icon');
    if (syncText) syncText.textContent = "syncing...";
    if (syncIcon) syncIcon.style.animation = "spin 0.7s linear";
    fetchListenBrainzNowPlaying();
    fetchLanyardRest();
    setTimeout(() => {
      if (syncText) syncText.textContent = "sync";
      if (syncIcon) syncIcon.style.animation = "";
    }, 700);
  });
}

// Mute/Unmute Theme Audio (Desktop & Mobile Touch)
let isThemeMuted = false;

function updateMuteButtonUI(muted) {
  isThemeMuted = muted;
  if (muteBtn) {
    muteBtn.setAttribute('title', muted ? "Unmute background audio" : "Mute background audio");
    muteBtn.setAttribute('aria-label', muted ? "Unmute background audio" : "Mute background audio");
  }
  if (muteText) {
    muteText.textContent = muted ? "unmute" : "mute theme";
  }
  const muteIcon = document.getElementById('mute-icon');
  if (muteIcon) {
    muteIcon.innerHTML = muted
      ? `<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><line x1="23" y1="9" x2="17" y2="15"></line><line x1="17" y1="9" x2="23" y2="15"></line>`
      : `<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"></path>`;
  }
}

function toggleThemeAudioMute(e) {
  if (e) {
    e.preventDefault();
    e.stopPropagation();
  }
  if (!themeAudio) return;

  // If audio is currently playing and not muted -> Mute and Pause
  if (!isThemeMuted && !themeAudio.paused) {
    themeAudio.muted = true;
    themeAudio.pause();
    updateMuteButtonUI(true);
  } else {
    // Audio is paused or muted -> Unmute and Play
    themeAudio.muted = false;
    const playPromise = themeAudio.play();
    if (playPromise && typeof playPromise.then === 'function') {
      playPromise.then(() => {
        updateMuteButtonUI(false);
        if (!currentPlaybackState.isPlaying && currentActiveMediaView === "lyrics") {
          syncThemeAudioLyrics();
        }
      }).catch((err) => {
        console.warn("themeAudio play failed:", err);
        updateMuteButtonUI(true);
      });
    } else {
      updateMuteButtonUI(false);
    }
  }
}

if (muteBtn) {
  muteBtn.addEventListener('click', toggleThemeAudioMute);
  muteBtn.addEventListener('touchend', toggleThemeAudioMute, { passive: false });
}

// Initialize on page load
fetchListenBrainzNowPlaying();
setInterval(fetchListenBrainzNowPlaying, SPOTIFY_CONFIG.listenbrainz.pollIntervalMs);
connectLanyard();
renderSpotifyUI(currentPlaybackState);
renderSongStorageUI();
fetchOnlineSongHistory();
setInterval(fetchOnlineSongHistory, ONLINE_STORAGE_CONFIG.pollIntervalMs);

// DROP - FIXED: circle MUST originate from button center
function getDropCenter() {
  // use the actual button, not wrapper (wrapper can shift due to leaf-hints)
  const rect = dropBtn.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  return { cx, cy };
}

let dropStarted = false;
function doDrop(e) {
  if (revealed || dropStarted) return;
  dropStarted = true;
  isRevealing = true;
  if (e) {
    e.preventDefault();
    e.stopPropagation();
  }
  const { cx, cy } = getDropCenter();

  // ensure aesthetic is at top (scroll 0) before measuring clip
  aestheticRoot.scrollTop = 0;
  const contentScrollWrap = document.getElementById('content-scroll-wrap');
  if (contentScrollWrap) contentScrollWrap.scrollTop = 0;

  const playPromise = themeAudio.play();

  if (playPromise && typeof playPromise.then === 'function') {
    playPromise.then(() => {
      updateMuteButtonUI(false);
      if (!currentPlaybackState.isPlaying && currentActiveMediaView === "lyrics") {
        syncThemeAudioLyrics();
      }
    }).catch((err) => {
      console.warn("themeAudio playback blocked or failed:", err);
    });
  }

  // 1. RESET to 0 circle EXACTLY at button - no transition
  aestheticRoot.style.transition = 'none';
  aestheticRoot.style.webkitTransition = 'none';
  // force to be visible layer
  aestheticRoot.style.display = 'block';
  aestheticRoot.style.clipPath = `circle(0px at ${cx}px ${cy}px)`;
  aestheticRoot.style.webkitClipPath = `circle(0px at ${cx}px ${cy}px)`;
  // double reflow to ensure browser registers start pos
  void aestheticRoot.offsetWidth;
  void aestheticRoot.offsetHeight;

  // 2. Animate to huge circle from SAME point
  requestAnimationFrame(() => {
    aestheticRoot.style.transition = 'clip-path 1.65s cubic-bezier(0.85,0,0.15,1), -webkit-clip-path 1.65s cubic-bezier(0.85,0,0.15,1)';
    aestheticRoot.style.webkitTransition = 'clip-path 1.65s cubic-bezier(0.85,0,0.15,1), -webkit-clip-path 1.65s cubic-bezier(0.85,0,0.15,1)';
    requestAnimationFrame(() => {
      // FIX: 150% is cheaper than 200vmax on Chrome mobile GPU
      aestheticRoot.style.clipPath = `circle(150% at ${cx}px ${cy}px)`;
      aestheticRoot.style.webkitClipPath = `circle(150% at ${cx}px ${cy}px)`;
    });
  });

  // wave ring from button center
  waveRing.style.left = cx + 'px';
  waveRing.style.top = cy + 'px';
  waveRing.style.transition = 'none';
  waveRing.style.webkitTransition = 'none';
  waveRing.style.transform = 'translate(-50%,-50%) scale(0)';
  waveRing.style.opacity = '1';
  void waveRing.offsetWidth;
  requestAnimationFrame(() => {
    waveRing.style.transition = 'transform 1.25s cubic-bezier(.22,1,.36,1), opacity 1.25s';
    waveRing.style.webkitTransition = 'transform 1.25s cubic-bezier(.22,1,.36,1), opacity 1.25s';
    requestAnimationFrame(() => {
      waveRing.style.transform = 'translate(-50%,-50%) scale(2.8)';
      waveRing.style.opacity = '0';
    });
  });

  dropBtn.style.pointerEvents = 'none';

  let ended = false;
  const finishReveal = () => {
    if (ended) return;
    ended = true;
    aestheticRoot.removeEventListener('transitionend', onEnd);
    rawRoot.style.display = 'none';
    aestheticRoot.classList.add('revealed');
    // FIX: keep fixed positioning to avoid layout shift flicker
    aestheticRoot.style.clipPath = 'none';
    aestheticRoot.style.webkitClipPath = 'none';
    aestheticRoot.style.transition = 'none';
    aestheticRoot.style.webkitTransition = 'none';
    aestheticRoot.style.willChange = 'auto';
    document.body.classList.remove('raw');
    document.body.classList.add('aesthetic');
    // FIX: keep body fixed and let aesthetic-root scroll internally - prevents resize-triggered leaf pop
    document.body.style.position = 'fixed';
    document.body.style.inset = '0';
    document.body.style.width = '100%';
    document.body.style.height = '100vh';
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    isRevealing = false;
    revealed = true;
    // FIX: fade canvases in after clip is done, prevents 1-frame flash
    requestAnimationFrame(() => {
      treeCanvas.classList.add('ready');
      canvas.classList.add('ready');
      startTree();
    });
  };

  const onEnd = (ev) => {
    if (ev.target !== aestheticRoot) return;
    if (ev.propertyName !== 'clip-path' && ev.propertyName !== '-webkit-clip-path' && ev.propertyName !== 'clipPath' && ev.propertyName !== 'clip-path') return;
    finishReveal();
  };
  aestheticRoot.addEventListener('transitionend', onEnd);
  // safety fallback if transitionend doesn't fire (iOS)
  setTimeout(finishReveal, 1800);
}

// FIX: use pointerdown which is more reliable on Chrome mobile, prevent double fire
dropBtn.addEventListener('click', doDrop);
dropBtn.addEventListener('touchend', (e) => {
  e.preventDefault();
  e.stopPropagation();
  doDrop(e);
}, { passive: false });
// Prevent context menu / double-tap zoom flicker
dropBtn.addEventListener('touchstart', (e) => { e.stopPropagation(); }, { passive: true });

// allow Enter key
addEventListener('keydown', (e) => { if (e.key === 'Enter' && !revealed) doDrop() });

// prevent scroll jank on mobile - ensure aesthetic scrollable after reveal
