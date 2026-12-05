var DEFAULT_WORKER_URL = 'https://kunal-profile-services.kunalrana1320k.workers.dev/song';
var LISTENBRAINZ_SUBMIT_URL = 'https://api.listenbrainz.org/1/submit-listens';
var QUEUE_KEY = 'pending_lb_scrobbles';

var activeSessionKey = '';
var activeTrackStartedAtMs = 0;
var scrobbledSessionKey = '';
var lastWorkerPingMs = 0;
var lastStatusDetail = 'Waiting for playback';

function getArtistName(track) {
  if (!track) return '';
  if (Array.isArray(track.artists) && track.artists.length > 0) {
    return track.artists.map(function (a) { return String(a || '').trim(); }).filter(Boolean).join(', ');
  }
  return String(track.artist || '').trim();
}

function getWorkerUrl() {
  var u = String(myspoti.settings.get('worker_url') || DEFAULT_WORKER_URL).trim();
  return u || DEFAULT_WORKER_URL;
}

function isWorkerEnabled() {
  return myspoti.settings.get('enable_worker') !== false;
}

function getListenBrainzToken() {
  return String(myspoti.settings.get('listenbrainz_token') || '').trim();
}

function isListenBrainzEnabled() {
  return myspoti.settings.get('enable_listenbrainz') !== false && getListenBrainzToken().length > 0;
}

function postWorker(track, isPlaying, timestampMs, positionMs, durationMs) {
  if (!isWorkerEnabled() || !track) return false;
  var title = String(track.title || '').trim();
  var artist = getArtistName(track);
  if (!title || !artist) return false;

  var payload = {
    title: title,
    artist: artist,
    is_playing: Boolean(isPlaying),
    timestamp: timestampMs || Date.now()
  };
  if (typeof positionMs === 'number' && positionMs >= 0) {
    payload.position_ms = Math.round(positionMs);
  }
  var dur = (typeof durationMs === 'number' && durationMs > 0) ? durationMs : (track.durationMs || 0);
  if (dur > 0) {
    payload.duration_ms = Math.round(dur);
  }

  try {
    var res = myspoti.http.post(getWorkerUrl(), payload, { timeout: 2500 });
    return Boolean(res && res.ok);
  } catch (err) {
    myspoti.log('Worker POST failed: ' + err.message);
    return false;
  }
}

function buildListenEntry(track, listenedAtSec) {
  var meta = {
    track_name: String(track.title || '').trim(),
    artist_name: getArtistName(track)
  };
  var album = String(track.album || '').trim();
  if (album) meta.release_name = album;
  if (track.durationMs && track.durationMs > 0) {
    meta.additional_info = {
      duration_ms: Number(track.durationMs),
      submission_client: 'revera-scrobbler-ext'
    };
    if (track.isrc) meta.additional_info.isrc = String(track.isrc);
    if (track.id) meta.additional_info.spotify_id = 'https://open.spotify.com/track/' + String(track.id);
  }
  var entry = { track_metadata: meta };
  if (listenedAtSec && listenedAtSec > 0) {
    entry.listened_at = Math.floor(listenedAtSec);
  }
  return entry;
}

function submitListenBrainz(listenType, entries) {
  if (!isListenBrainzEnabled() || !entries || entries.length === 0) return false;
  var token = getListenBrainzToken();
  try {
    var res = myspoti.http.post(LISTENBRAINZ_SUBMIT_URL, {
      listen_type: listenType,
      payload: entries
    }, {
      headers: { Authorization: 'Token ' + token },
      timeout: 2500
    });
    return Boolean(res && res.ok);
  } catch (err) {
    myspoti.log('ListenBrainz submit failed: ' + err.message);
    return false;
  }
}

function enqueueListen(entry) {
  var queue = myspoti.storage.get(QUEUE_KEY);
  if (!Array.isArray(queue)) queue = [];
  queue.push(entry);
  if (queue.length > 100) queue = queue.slice(-100);
  myspoti.storage.set(QUEUE_KEY, queue);
  myspoti.work.whenOnline();
}

function flushListenQueue() {
  if (!isListenBrainzEnabled()) return;
  var queue = myspoti.storage.get(QUEUE_KEY);
  if (!Array.isArray(queue) || queue.length === 0) return;

  var ok = submitListenBrainz(queue.length === 1 ? 'single' : 'import', queue);
  if (ok) {
    myspoti.storage.remove(QUEUE_KEY);
    lastStatusDetail = 'Flushed ' + queue.length + ' queued scrobble(s)';
  }
}

function shouldScrobble(playedMs, durationMs) {
  if (playedMs < 30000) return false;
  if (!durationMs || durationMs <= 0) return true;
  var threshold = Math.min(240000, Math.floor(durationMs / 2));
  return playedMs >= Math.max(30000, threshold);
}

myspoti.on('playback', function (e) {
  if (!e || !e.track) return;
  var track = e.track;
  if (track.kind === 'ad') return;

  var title = String(track.title || '').trim();
  var artist = getArtistName(track);
  if (!title || !artist) return;

  var nowMs = e.timestamp || Date.now();
  var sessionKey = String(track.uri || (title + '::' + artist)).toLowerCase();

  if (e.type === 'start') {
    activeSessionKey = sessionKey;
    activeTrackStartedAtMs = nowMs;
    scrobbledSessionKey = '';
    lastWorkerPingMs = nowMs;

    postWorker(track, true, nowMs, e.positionMs, e.durationMs);
    submitListenBrainz('playing_now', [buildListenEntry(track, 0)]);
    lastStatusDetail = 'Playing: ' + title + ' — ' + artist;
    return;
  }

  if (e.type === 'resume') {
    if (!activeSessionKey || activeSessionKey !== sessionKey) {
      activeSessionKey = sessionKey;
      activeTrackStartedAtMs = nowMs;
      scrobbledSessionKey = '';
    }
    lastWorkerPingMs = nowMs;
    postWorker(track, true, nowMs, e.positionMs, e.durationMs);
    submitListenBrainz('playing_now', [buildListenEntry(track, 0)]);
    lastStatusDetail = 'Playing: ' + title + ' — ' + artist;
    return;
  }

  if (e.type === 'seek') {
    lastWorkerPingMs = nowMs;
    postWorker(track, true, nowMs, e.positionMs, e.durationMs);
    return;
  }

  if (e.type === 'progress') {
    if (nowMs - lastWorkerPingMs >= 10000) {
      lastWorkerPingMs = nowMs;
      postWorker(track, true, nowMs, e.positionMs, e.durationMs);
    }
    if (scrobbledSessionKey !== sessionKey && shouldScrobble(e.playedMs || 0, track.durationMs || 0)) {
      scrobbledSessionKey = sessionKey;
      var entry = buildListenEntry(track, (activeTrackStartedAtMs || nowMs) / 1000);
      if (!submitListenBrainz('single', [entry])) {
        enqueueListen(entry);
      }
      flushListenQueue();
    }
    return;
  }

  if (e.type === 'pause') {
    postWorker(track, false, nowMs, e.positionMs, e.durationMs);
    lastStatusDetail = 'Paused: ' + title + ' — ' + artist;
    return;
  }

  if (e.type === 'skip' || e.type === 'end') {
    postWorker(track, false, nowMs, e.positionMs, e.durationMs);
    if (scrobbledSessionKey !== sessionKey && (e.type === 'end' || shouldScrobble(e.playedMs || 0, track.durationMs || 0))) {
      scrobbledSessionKey = sessionKey;
      var finishEntry = buildListenEntry(track, (activeTrackStartedAtMs || nowMs) / 1000);
      if (!submitListenBrainz('single', [finishEntry])) {
        enqueueListen(finishEntry);
      }
      flushListenQueue();
    }
    lastStatusDetail = 'Last played: ' + title + ' — ' + artist;
  }
});

myspoti.on('online', function () {
  flushListenQueue();
});

myspoti.provide('status', function () {
  return {
    live: isWorkerEnabled() || isListenBrainzEnabled(),
    detail: lastStatusDetail
  };
});
