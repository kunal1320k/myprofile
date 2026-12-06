// YouTube Music Playback & Download Extension for Revera (Myspoti API v1)
// Search + Innertube resolution & Sonara-inspired TrackMatcher.

var SEARCH_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
var WEB_REMIX_VERSION = '1.20260707.12.00';
var SONGS_SEARCH_PARAMS = 'EgWKAQIIAWoMEAMQBBAJEAoQBRAV';
var VIDEOS_SEARCH_PARAMS = 'EgWKAQIQAWoMEAMQBBAJEAoQBRAV';

var PLAYER_CLIENTS = [
  {
    id: 'VISIONOS',
    url: 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
    clientName: 'VISIONOS',
    clientVersion: '1.02',
    clientIdHeader: '101',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
    extraClient: {}
  },
  {
    id: 'ANDROID_VR',
    url: 'https://youtubei.googleapis.com/youtubei/v1/player?prettyPrint=false',
    clientName: 'ANDROID_VR',
    clientVersion: '1.65.10',
    clientIdHeader: '28',
    userAgent: 'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
    extraClient: {
      deviceMake: 'Oculus',
      deviceModel: 'Quest 3',
      osName: 'Android',
      osVersion: '12L',
      androidSdkVersion: 32
    }
  }
];

var STORAGE_VISITOR = 'ytm_visitor_v1';
var STORAGE_MATCHES = 'ytm_matches_v1';
var VISITOR_TTL_MS = 6 * 60 * 60 * 1000;
var MATCH_TTL_MS = 7 * 24 * 60 * 60 * 1000;
var MATCH_MAX_ENTRIES = 150;
var AUTH_BOUNDARY_BYTES = 1024 * 1024;
var PROBE_BYTES = 16 * 1024;

function hasFeature(name) {
  return Array.isArray(myspoti.features) && myspoti.features.indexOf(name) >= 0;
}

function headerIgnoreCase(headers, name) {
  if (!headers) return null;
  var target = String(name).toLowerCase();
  var keys = Object.keys(headers);
  for (var i = 0; i < keys.length; i++) {
    if (String(keys[i]).toLowerCase() === target) return headers[keys[i]];
  }
  return null;
}

function outcomeOrNull(obj) {
  return hasFeature('results') ? obj : null;
}

// ── TrackMatcher (Sonara-inspired) ──────────────────────────────────────────

var VERSION_WORDS = toSet([
  'remix', 'remixes', 'rmx', 'refix', 'flip', 'bootleg', 'mashup', 'medley',
  'live', 'concert', 'unplugged', 'acoustic', 'instrumental', 'karaoke',
  'vocals', 'vocal', 'acapella', 'acappella', 'backing', 'stems', 'stem',
  'cover', 'demo', 'reprise', 'remake', 'rework', 'extended', 'edit',
  'version', 'mix', 'dub', 'vip', 'session', 'sessions',
  'sped', 'slowed', 'reverb', 'nightcore', 'lofi', 'orchestral', 'symphonic',
  'part', 'pt', 'chapter',
  'カバー', 'カラオケ', 'リミックス', 'ライブ', 'アコースティック',
  'インスト', 'バージョン', '歌ってみた', '踊ってみた', '弾いてみた',
  '翻唱', '现场', '混音', '커버', '라이브', '리믹스'
]);

var TRAILING_TAKES = toSet([
  'instrumental', 'karaoke', 'acapella', 'acappella', 'remix', 'rmx', 'nightcore'
]);

var NOVOCAL_TAKES = toSet([
  'instrumental', 'karaoke', 'acapella', 'acappella', 'backing', 'stems', 'stem'
]);

var NEUTRAL_SEGMENTS = toSet([
  'albumversion', 'originalversion', 'originalmix', 'singleversion',
  'radioversion', 'radioedit', 'stereoversion', 'monoversion',
  'studioversion', 'fullversion', 'standardversion', 'explicitversion',
  'deluxeversion', 'originaltrack'
]);

var NOISE_WORDS = toSet([
  'official', 'video', 'audio', 'lyrics', 'lyric', 'lyrical', 'visualizer',
  'song', 'songs', 'full', 'music', 'the', 'and', 'from', 'feat', 'ft',
  'featuring', 'with', 'new', 'latest', 'free', 'download', 'remaster',
  'remastered', 'explicit', 'clean', 'bonus', 'track', 'deluxe', 'original',
  'album', 'single', 'hd', 'hq', '4k', 'mp3'
]);

var ALBUM_NOISE_WORDS = toSet([
  'album', 'deluxe', 'edition', 'expanded', 'remaster', 'remastered',
  'version', 'explicit', 'clean', 'bonus', 'anniversary'
]);

var TRAILING_NOISE = toSet([
  'song', 'songs', 'video', 'audio', 'lyrics', 'lyric', 'lyrical',
  'official', 'full', 'hd', 'hq', '4k', 'mp3', 'ost', 'soundtrack'
]);

var YOUTUBE_TYPE_LABELS = toSet([
  'música', 'musica', 'vídeo', 'video', 'song', 'album', 'álbum', 'artista', 'artist'
]);

var JOINING_WORDS = toSet(['and']);

var KANA_ROMAJI = buildKanaMap();
var SMALL_Y = { 'ゃ': 'ya', 'ゅ': 'yu', 'ょ': 'yo' };
var SMALL_V = { 'ぁ': 'a', 'ぃ': 'i', 'ぅ': 'u', 'ぇ': 'e', 'ぉ': 'o' };
var CONS_OVERRIDES = { shi: 'sh', chi: 'ch', tsu: 'ts', fu: 'f', ji: 'j', zu: 'z' };

function toSet(arr) {
  var map = {};
  for (var i = 0; i < arr.length; i++) map[arr[i]] = true;
  return map;
}

function setKeys(map) {
  return Object.keys(map);
}

function setsEqual(a, b) {
  var ka = setKeys(a);
  var kb = setKeys(b);
  if (ka.length !== kb.length) return false;
  for (var i = 0; i < ka.length; i++) {
    if (!b[ka[i]]) return false;
  }
  return true;
}

function buildKanaMap() {
  var m = {};
  function row(cons, kana) {
    var v = 'aiueo';
    for (var i = 0; i < kana.length && i < 5; i++) m[kana.charAt(i)] = cons + v.charAt(i);
  }
  row('', 'あいうえお');
  row('k', 'かきくけこ'); row('g', 'がぎぐげご');
  row('s', 'さしすせそ'); m['し'] = 'shi';
  row('z', 'ざじずぜぞ'); m['じ'] = 'ji';
  row('t', 'たちつてと'); m['ち'] = 'chi'; m['つ'] = 'tsu';
  row('d', 'だぢづでど'); m['ぢ'] = 'ji'; m['づ'] = 'zu';
  row('n', 'なにぬねの');
  row('h', 'はひふへほ'); m['ふ'] = 'fu';
  row('b', 'ばびぶべぼ'); row('p', 'ぱぴぷぺぽ');
  row('m', 'まみむめも');
  m['や'] = 'ya'; m['ゆ'] = 'yu'; m['よ'] = 'yo';
  row('r', 'らりるれろ');
  m['わ'] = 'wa'; m['を'] = 'wo'; m['ん'] = 'n'; m['ゔ'] = 'vu';
  m['ぁ'] = 'a'; m['ぃ'] = 'i'; m['ぅ'] = 'u'; m['ぇ'] = 'e'; m['ぉ'] = 'o';
  m['ゃ'] = 'ya'; m['ゅ'] = 'yu'; m['ょ'] = 'yo'; m['ゎ'] = 'wa';
  m['ゕ'] = 'ka'; m['ゖ'] = 'ke';
  return m;
}

function romajiOf(text) {
  var out = '';
  var i = 0;
  var geminate = false;
  var lastVowel = '';
  function emit(roma) {
    var r = roma;
    if (geminate) {
      geminate = false;
      if (r.indexOf('ch') === 0) r = 't' + r;
      else if (r.indexOf('sh') === 0) r = 's' + r;
      else if (r.indexOf('ts') === 0) r = 't' + r;
      else r = r.charAt(0) + r;
    }
    out += r;
    for (var j = r.length - 1; j >= 0; j--) {
      if ('aeiou'.indexOf(r.charAt(j)) >= 0) { lastVowel = r.charAt(j); break; }
    }
  }
  function kataToHira(ch) {
    var code = ch.charCodeAt(0);
    return (code >= 0x30A1 && code <= 0x30F6) ? String.fromCharCode(code - 0x60) : ch;
  }
  while (i < text.length) {
    var c = kataToHira(text.charAt(i));
    if (c === 'っ') {
      geminate = true;
      i++;
    } else if (c === 'ー') {
      if (lastVowel) out += lastVowel;
      i++;
    } else if (c === 'ん') {
      var peekCh = i + 1 < text.length ? kataToHira(text.charAt(i + 1)) : '';
      var peekBase = peekCh ? KANA_ROMAJI[peekCh] : '';
      var first = peekBase ? peekBase.charAt(0) : '';
      emit((first === 'b' || first === 'm' || first === 'p') ? 'm' : 'n');
      i++;
    } else {
      var base = KANA_ROMAJI[c];
      if (!base) {
        out += c;
        lastVowel = '';
        geminate = false;
        i++;
      } else {
        var n1 = i + 1 < text.length ? kataToHira(text.charAt(i + 1)) : '';
        var small = n1 ? (SMALL_Y[n1] || SMALL_V[n1]) : '';
        if (small) {
          var cons = '';
          var overrideKeys = Object.keys(CONS_OVERRIDES);
          for (var k = 0; k < overrideKeys.length; k++) {
            if (base.indexOf(overrideKeys[k]) === 0) { cons = CONS_OVERRIDES[overrideKeys[k]]; break; }
          }
          if (!cons) cons = base.slice(0, -1);
          var glide = (cons === 'sh' || cons === 'ch' || cons === 'j') && small.indexOf('y') === 0
            ? small.slice(1) : small;
          emit(cons + glide);
          i += 2;
        } else {
          emit(base);
          i++;
        }
      }
    }
  }
  return out;
}

function isWordChar(code) {
  if (code >= 48 && code <= 57) return true;   // 0-9
  if (code >= 65 && code <= 90) return true;   // A-Z
  if (code >= 97 && code <= 122) return true;  // a-z
  if (code >= 0x00C0 && code <= 0x02AF) return true; // Latin extended
  if (code >= 0x0370 && code <= 0x052F) return true; // Greek + Cyrillic
  if (code >= 0x0590 && code <= 0x06FF) return true; // Hebrew + Arabic
  if (code >= 0x0900 && code <= 0x0D7F) return true; // Indic (Devanagari, Bengali, Tamil, etc.)
  if (code >= 0x0E00 && code <= 0x0E7F) return true; // Thai
  if (code >= 0x1100 && code <= 0x11FF) return true; // Hangul Jamo
  if (code >= 0x3040 && code <= 0x30FF) return true; // Hiragana + Katakana
  if (code >= 0x3130 && code <= 0x318F) return true; // Hangul Compat Jamo
  if (code >= 0x4E00 && code <= 0x9FFF) return true; // CJK Unified Ideographs
  if (code >= 0xAC00 && code <= 0xD7AF) return true; // Hangul Syllables
  return false;
}

function stripNonAlnum(s) {
  var out = '';
  for (var i = 0; i < s.length; i++) {
    if (isWordChar(s.charCodeAt(i))) out += s.charAt(i);
  }
  return out;
}

function containsCJKChar(s) {
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if ((c >= 0x3040 && c <= 0x30FF) || (c >= 0x4E00 && c <= 0x9FFF) || (c >= 0xAC00 && c <= 0xD7AF)) {
      return true;
    }
  }
  return false;
}

function normalizeText(raw) {
  var s = String(raw || '');
  try {
    if (typeof s.normalize === 'function') s = s.normalize('NFKC');
  } catch (_) {}
  s = s.toLowerCase();
  s = s.replace(/ş/g, 's').replace(/ğ/g, 'g').replace(/ö/g, 'o')
       .replace(/ü/g, 'u').replace(/ç/g, 'c').replace(/ı/g, 'i');
  s = s.replace(/&/g, ' and ');
  s = s.replace(/[「『【〈《〔［｛]/g, '(').replace(/[」』】〉》〕］｝]/g, ')');
  return s;
}

function foldLatin(raw) {
  var s = String(raw || '').replace(/ı/g, 'i');
  try {
    if (typeof s.normalize === 'function') {
      s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    }
  } catch (_) {}
  return s;
}

function splitWordsClean(s) {
  var raw = s.split(/[\s.·~〜]+/);
  var out = [];
  for (var i = 0; i < raw.length; i++) {
    var w = stripNonAlnum(raw[i]);
    if (w.length > 0) out.push(w);
  }
  return out;
}

function hasFilingLatin(text) {
  var words = splitWordsClean(text);
  for (var i = 0; i < words.length; i++) {
    var w = words[i];
    if (/[a-z0-9]/.test(w) && !VERSION_WORDS[w] && !NOISE_WORDS[w] && !TRAILING_NOISE[w] && !JOINING_WORDS[w]) {
      return true;
    }
  }
  return false;
}

function isArtistName(text, artist) {
  if (!artist || !String(artist).trim()) return false;
  var words = splitWordsClean(text);
  if (words.length === 0) return false;
  var creditedList = splitWordsClean(normalizeText(artist));
  var credited = toSet(creditedList);
  for (var i = 0; i < words.length; i++) {
    if (!credited[words[i]]) return false;
  }
  return true;
}

function classifySegment(segment, versions, context) {
  var words = splitWordsClean(segment);
  if (words.length === 0) return;
  if (NEUTRAL_SEGMENTS[words.join('')]) return;
  var marks = [];
  for (var i = 0; i < words.length; i++) {
    if (VERSION_WORDS[words[i]]) marks.push(words[i]);
  }
  if (marks.length > 0) {
    for (var j = 0; j < marks.length; j++) versions[marks[j]] = true;
    return;
  }
  for (var k = 0; k < words.length; k++) {
    var w = words[k];
    if ((w.length > 2 || containsCJKChar(w)) && !NOISE_WORDS[w]) {
      context[w] = true;
    }
  }
}

function parseTitle(raw, artist) {
  var versions = {};
  var context = {};
  var text = normalizeText(raw);

  // Portuguese feat credits
  text = text.replace(/\bpart\.\s+(?!(?:\d|[ivx]+\b))[^)\]]*[)\]]?|\bpart\s+(?:esp\.?|especial)\b[^)\]]*[)\]]?/gi, ' ');

  // Bracketed asides, up to 3 passes
  var bracketedRe = /[(\[]([^()\[\]]*)[)\]]/g;
  for (var b = 0; b < 3; b++) {
    if (!bracketedRe.test(text)) break;
    bracketedRe.lastIndex = 0;
    text = text.replace(bracketedRe, function (_, inner) {
      classifySegment(inner, versions, context);
      return ' ';
    });
  }

  // Unbalanced opening bracket
  var openIdx = -1;
  var p1 = text.indexOf('(');
  var p2 = text.indexOf('[');
  if (p1 >= 0 && p2 >= 0) openIdx = Math.min(p1, p2);
  else openIdx = Math.max(p1, p2);
  if (openIdx >= 0) {
    classifySegment(text.slice(openIdx), versions, context);
    text = text.slice(0, openIdx);
  }

  // Dash / pipe tails
  var dashRe = /\s+[-–—|]+\s+/;
  for (var d = 0; d < 3; d++) {
    var m = dashRe.exec(text);
    if (!m) break;
    var head = text.slice(0, m.index);
    var tail = text.slice(m.index + m[0].length);
    if (isArtistName(head, artist)) {
      classifySegment(head, versions, context);
      text = tail;
    } else if (!hasFilingLatin(head) && hasFilingLatin(tail) && !isArtistName(tail, artist)) {
      classifySegment(head, versions, context);
      text = tail;
    } else {
      classifySegment(tail, versions, context);
      text = head;
    }
  }

  text = text.replace(/\b(feat|ft|featuring|with)\b.*/g, ' ');
  var isCJK = containsCJKChar(text);

  var rawWords = splitWordsClean(text);
  var words = [];
  for (var wi = 0; wi < rawWords.length; wi++) {
    if (!JOINING_WORDS[rawWords[wi]]) words.push(rawWords[wi]);
  }

  while (words.length > 1) {
    var last = words[words.length - 1];
    if (TRAILING_NOISE[last]) {
      words.pop();
    } else if (TRAILING_TAKES[last]) {
      versions[last] = true;
      words.pop();
    } else {
      break;
    }
  }

  if (words.length === 0 && setKeys(context).length > 0) {
    words = setKeys(context);
  }

  var core = isCJK
    ? stripNonAlnum(text.replace(/[\s・～〜ー\-]+/g, ''))
    : foldLatin(words.join(''));

  return { words: words, core: core, versions: versions, context: context };
}

function primaryArtist(artist) {
  var norm = normalizeText(artist);
  var parts = norm.split(/\s*(?:[,&/;·|、，×]|\band\b|\bx\b|\bvs\.?\b|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bwith\b)\s*/);
  var first = parts.length > 0 ? parts[0].trim() : '';
  return YOUTUBE_TYPE_LABELS[first] ? '' : first;
}

function buildSearchQueries(track) {
  var parts = parseTitle(track.title, track.artist);
  var searchTitle = parts.words.concat(setKeys(parts.versions)).join(' ').trim();
  if (!searchTitle) searchTitle = String(track.title || '').trim();
  if (!searchTitle) return [];

  var pArtist = primaryArtist(track.artist);
  var out = [];
  if (pArtist) out.push(searchTitle + ' ' + pArtist);
  out.push(searchTitle);

  var roma = romajiOf(searchTitle).trim();
  if (roma && roma !== searchTitle && /^[a-z0-9 ]+$/.test(roma)) {
    out.push(roma);
  }

  // Deduplicate
  var unique = [];
  var seen = {};
  for (var i = 0; i < out.length; i++) {
    var q = out[i].trim();
    if (q && !seen[q]) { seen[q] = true; unique.push(q); }
  }
  return unique;
}

function artistNamesSet(value) {
  var norm = foldLatin(normalizeText(value));
  var parts = norm.split(/\s*(?:[,&/;·|、，×]|\band\b|\bx\b|\bvs\.?\b|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bwith\b)\s*/);
  var list = [];
  var seen = {};
  for (var i = 0; i < parts.length; i++) {
    var tokens = splitWordsClean(parts[i]).filter(function (t) { return t.length > 1; });
    if (tokens.length > 0) {
      var key = tokens.join('\u0001');
      if (!seen[key]) { seen[key] = true; list.push(tokens); }
    }
  }
  return list;
}

function runOfWords(outer, inner) {
  if (inner.length === 0 || inner.length > outer.length) return false;
  for (var at = 0; at <= outer.length - inner.length; at++) {
    var ok = true;
    for (var j = 0; j < inner.length; j++) {
      if (outer[at + j] !== inner[j]) { ok = false; break; }
    }
    if (ok) return true;
  }
  return false;
}

function artistScore(wanted, got) {
  var want = artistNamesSet(wanted);
  var have = artistNamesSet(got);
  if (want.length === 0 || have.length === 0) return 0;
  var shared = false;
  for (var i = 0; i < want.length; i++) {
    for (var j = 0; j < have.length; j++) {
      if (runOfWords(want[i], have[j]) || runOfWords(have[j], want[i])) {
        shared = true;
        break;
      }
    }
    if (shared) break;
  }
  if (!shared) return null;
  if (want.length === have.length) {
    var exact = true;
    var haveKeys = {};
    for (var h = 0; h < have.length; h++) haveKeys[have[h].join('\u0001')] = true;
    for (var w = 0; w < want.length; w++) {
      if (!haveKeys[want[w].join('\u0001')]) { exact = false; break; }
    }
    if (exact) return 25;
  }
  return 10;
}

function albumKey(value) {
  var text = normalizeText(value).trim();
  if (!text) return '';
  for (var b = 0; b < 3; b++) text = text.replace(/[(\[]([^()\[\]]*)[)\]]/g, ' ');
  var words = splitWordsClean(text).filter(function (w) { return !ALBUM_NOISE_WORDS[w]; });
  return words.join('');
}

function isTranslationMatch(wanted, got) {
  var wantedCJK = containsCJKChar(wanted.core) && !hasFilingLatin(wanted.core);
  var gotCJK = containsCJKChar(got.core) && !hasFilingLatin(got.core);
  var wantedLatin = hasFilingLatin(wanted.core);
  var gotLatin = hasFilingLatin(got.core);
  if ((wantedCJK && gotLatin) || (gotCJK && wantedLatin)) {
    if (foldLatin(setKeys(wanted.context).join('')) === got.core) return true;
    if (foldLatin(setKeys(got.context).join('')) === wanted.core) return true;
  }
  return false;
}

function scoreCandidate(candidate, target, opts) {
  var wanted = parseTitle(target.title, target.artist);
  var got = parseTitle(candidate.title, candidate.artist);
  if (!wanted.core || !got.core) return null;

  var titleOk = (wanted.core === got.core) ||
    (romajiOf(wanted.core) === romajiOf(got.core)) ||
    isTranslationMatch(wanted, got) ||
    (wanted.core.length > 3 && got.core.length > 3 &&
      (wanted.core.indexOf(got.core) >= 0 || got.core.indexOf(wanted.core) >= 0));
  if (!titleOk) return null;

  var albumMarks = candidate.album ? parseTitle(candidate.album, '').versions : {};
  var effectiveVersions = {};
  var gotKeys = setKeys(got.versions);
  for (var i = 0; i < gotKeys.length; i++) effectiveVersions[gotKeys[i]] = true;
  var albKeys = setKeys(albumMarks);
  for (var j = 0; j < albKeys.length; j++) {
    var k = albKeys[j];
    if (NOVOCAL_TAKES[k] || wanted.versions[k]) effectiveVersions[k] = true;
  }
  if (!setsEqual(wanted.versions, effectiveVersions)) return null;

  var creditedArtist = artistScore(target.artist, candidate.artist);
  var durationLimit = opts.strictDuration ? 15 : 30;
  var allowVideoDrift = Boolean(candidate.isVideo && opts.allowVideoDrift && creditedArtist !== null);
  var durPts = 0;
  if (target.durationSec > 0 && candidate.durationSec > 0) {
    var drift = Math.abs(target.durationSec - candidate.durationSec);
    if (opts.downloadWindow) {
      var diff = candidate.durationSec - target.durationSec;
      if (diff < -5 || diff > 15) return null;
      durPts = drift <= 3 ? 40 : 15;
    } else if (drift > durationLimit && !(allowVideoDrift && drift <= 90)) {
      return null;
    } else if (drift > durationLimit) {
      durPts = 0;
    } else {
      durPts = drift <= 3 ? 40 : 15;
    }
  }

  var artistPts = creditedArtist;
  if (artistPts === null) {
    var exactDur = (target.durationSec > 0 && candidate.durationSec > 0 &&
      Math.abs(target.durationSec - candidate.durationSec) <= 2);
    var sameAlb = target.album && candidate.album && albumKey(target.album) === albumKey(candidate.album);
    if (exactDur && sameAlb) artistPts = -30;
    else return null;
  }

  var albumPts = (target.album && candidate.album && albumKey(target.album) === albumKey(candidate.album)) ? 35 : 0;
  var ctxPts = 0;
  var wCtx = setKeys(wanted.context);
  for (var c = 0; c < wCtx.length; c++) {
    if (got.context[wCtx[c]]) { ctxPts = 20; break; }
  }
  // Prefer official Song rows over Video rows when scores tie
  var kindPts = candidate.isVideo ? 0 : 10;

  return 100 + artistPts + durPts + albumPts + ctxPts + kindPts;
}

function rankCandidates(candidates, target, opts) {
  var scored = [];
  for (var i = 0; i < candidates.length; i++) {
    var s = scoreCandidate(candidates[i], target, opts);
    if (s !== null) scored.push({ item: candidates[i], score: s });
  }
  var credited = scored.filter(function (x) {
    return artistScore(target.artist, x.item.artist) !== null;
  });
  var pool = credited.length > 0 ? credited : scored;
  pool.sort(function (a, b) { return b.score - a.score; });
  return pool.map(function (x) { return x.item; });
}

// ── Innertube Search & VisitorData ──────────────────────────────────────────

function getVisitorData(forceRefresh) {
  if (!forceRefresh) {
    var cached = myspoti.storage.get(STORAGE_VISITOR);
    if (cached && cached.value && cached.atMs && (Date.now() - cached.atMs) < VISITOR_TTL_MS) {
      return cached.value;
    }
  }
  try {
    var res = myspoti.http.get('https://www.youtube.com/sw.js_data', {
      headers: { 'User-Agent': SEARCH_UA },
      timeout: 5000
    });
    if (res && res.ok && res.body) {
      var m = /Cg[A-Za-z0-9_%-]{40,}/.exec(res.body);
      if (m && m[0]) {
        myspoti.storage.set(STORAGE_VISITOR, { value: m[0], atMs: Date.now() });
        return m[0];
      }
    }
  } catch (e) {
    myspoti.log('visitorData fetch error: ' + e.message);
  }
  return null;
}

function parseLengthSec(text) {
  if (!text) return 0;
  var m = /^\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*$/.exec(String(text));
  if (!m) return 0;
  if (m[3]) return parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60 + parseInt(m[3], 10);
  return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
}

function collectRenderers(node, out) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (var i = 0; i < node.length; i++) collectRenderers(node[i], out);
    return;
  }
  if (node.musicResponsiveListItemRenderer) {
    out.push(node.musicResponsiveListItemRenderer);
    return;
  }
  var keys = Object.keys(node);
  for (var k = 0; k < keys.length; k++) {
    var v = node[keys[k]];
    if (v && typeof v === 'object') collectRenderers(v, out);
  }
}

function parseSearchRows(jsonObj, isVideoShelf) {
  var renderers = [];
  collectRenderers(jsonObj, renderers);
  var out = [];
  var seenIds = {};

  for (var i = 0; i < renderers.length; i++) {
    var r = renderers[i];
    var videoId = (r.playlistItemData && r.playlistItemData.videoId) || null;
    var flex = r.flexColumns || [];
    var col0Runs = flex[0] && flex[0].musicResponsiveListItemFlexColumnRenderer &&
      flex[0].musicResponsiveListItemFlexColumnRenderer.text &&
      flex[0].musicResponsiveListItemFlexColumnRenderer.text.runs;
    if (!col0Runs || !col0Runs.length) continue;

    if (!videoId && col0Runs[0].navigationEndpoint && col0Runs[0].navigationEndpoint.watchEndpoint) {
      videoId = col0Runs[0].navigationEndpoint.watchEndpoint.videoId;
    }
    if (!videoId && r.overlay && r.overlay.musicItemThumbnailOverlayRenderer &&
        r.overlay.musicItemThumbnailOverlayRenderer.content &&
        r.overlay.musicItemThumbnailOverlayRenderer.content.musicPlayButtonRenderer &&
        r.overlay.musicItemThumbnailOverlayRenderer.content.musicPlayButtonRenderer.playNavigationEndpoint &&
        r.overlay.musicItemThumbnailOverlayRenderer.content.musicPlayButtonRenderer.playNavigationEndpoint.watchEndpoint) {
      videoId = r.overlay.musicItemThumbnailOverlayRenderer.content.musicPlayButtonRenderer.playNavigationEndpoint.watchEndpoint.videoId;
    }
    if (!videoId || !/^[A-Za-z0-9_-]{11}$/.test(videoId) || seenIds[videoId]) continue;

    var title = '';
    for (var t = 0; t < col0Runs.length; t++) title += (col0Runs[t].text || '');
    title = title.trim();
    if (!title) continue;

    var artists = [];
    var album = '';
    var durationSec = 0;
    var fallbackTexts = [];

    for (var fc = 1; fc < flex.length; fc++) {
      var runs = flex[fc] && flex[fc].musicResponsiveListItemFlexColumnRenderer &&
        flex[fc].musicResponsiveListItemFlexColumnRenderer.text &&
        flex[fc].musicResponsiveListItemFlexColumnRenderer.text.runs;
      if (!runs) continue;
      for (var ri = 0; ri < runs.length; ri++) {
        var run = runs[ri];
        var txt = String(run.text || '').trim();
        if (!txt || txt === '•' || txt === '&' || txt === ',') continue;
        var len = parseLengthSec(txt);
        if (len > 0) { durationSec = len; continue; }

        var browse = run.navigationEndpoint && run.navigationEndpoint.browseEndpoint;
        var pageType = browse && browse.browseEndpointContextSupportedConfigs &&
          browse.browseEndpointContextSupportedConfigs.browseEndpointContextMusicConfig &&
          browse.browseEndpointContextSupportedConfigs.browseEndpointContextMusicConfig.pageType;

        if (pageType === 'MUSIC_PAGE_TYPE_ARTIST' || pageType === 'MUSIC_PAGE_TYPE_USER_CHANNEL') {
          artists.push(txt);
        } else if (pageType === 'MUSIC_PAGE_TYPE_ALBUM') {
          if (!album) album = txt;
        } else if (!YOUTUBE_TYPE_LABELS[txt.toLowerCase()] && !/\bviews\b|\bplays\b/i.test(txt)) {
          fallbackTexts.push(txt);
        }
      }
    }

    if (artists.length === 0 && fallbackTexts.length > 0) {
      artists.push(fallbackTexts[0]);
    }

    seenIds[videoId] = true;
    out.push({
      videoId: videoId,
      title: title,
      artist: artists.join(', '),
      album: album,
      durationSec: durationSec,
      isVideo: Boolean(isVideoShelf)
    });
  }
  return out;
}

function searchYtm(query, params, visitorData) {
  var headers = {
    'User-Agent': SEARCH_UA,
    'Origin': 'https://music.youtube.com',
    'Referer': 'https://music.youtube.com/',
    'X-Origin': 'https://music.youtube.com',
    'X-YouTube-Client-Name': '67',
    'X-YouTube-Client-Version': WEB_REMIX_VERSION
  };
  if (visitorData) headers['X-Goog-Visitor-Id'] = visitorData;

  var body = {
    context: {
      client: {
        clientName: 'WEB_REMIX',
        clientVersion: WEB_REMIX_VERSION,
        hl: 'en',
        gl: 'US'
      }
    },
    query: query
  };
  if (visitorData) body.context.client.visitorData = visitorData;
  if (params) body.params = params;

  var res = myspoti.http.post('https://music.youtube.com/youtubei/v1/search?prettyPrint=false', body, {
    headers: headers,
    timeout: 6000
  });
  if (!res) return { error: 'network', rows: [] };
  if (res.status === 429) return { error: 'rate-limited', retryAfter: headerIgnoreCase(res.headers, 'retry-after'), rows: [] };
  if (!res.ok) return { error: 'http-' + res.status, rows: [] };

  var data = res.json();
  return { error: null, rows: parseSearchRows(data, params === VIDEOS_SEARCH_PARAMS) };
}

// ── Match Cache ─────────────────────────────────────────────────────────────

function makeCacheKey(track) {
  if (track.id) return 'sp:' + track.id;
  if (track.uri) return 'uri:' + track.uri;
  return (String(track.title || '').toLowerCase() + '|' + String(track.artist || '').toLowerCase() + '|' + Math.round((track.durationMs || 0) / 1000));
}

function getCachedVideoId(key) {
  var cache = myspoti.storage.get(STORAGE_MATCHES);
  if (!cache || typeof cache !== 'object') return null;
  var entry = cache[key];
  if (!entry || !entry.videoId) return null;
  if (entry.atMs && (Date.now() - entry.atMs) > MATCH_TTL_MS) return null;
  return entry;
}

function putCachedVideoId(key, videoId, durationSec) {
  if (!key || !videoId) return;
  var cache = myspoti.storage.get(STORAGE_MATCHES);
  if (!cache || typeof cache !== 'object') cache = {};
  cache[key] = { videoId: videoId, durationSec: durationSec || 0, atMs: Date.now() };
  var keys = Object.keys(cache);
  if (keys.length > MATCH_MAX_ENTRIES) {
    keys.sort(function (a, b) { return (cache[a].atMs || 0) - (cache[b].atMs || 0); });
    for (var i = 0; i < keys.length - MATCH_MAX_ENTRIES; i++) {
      delete cache[keys[i]];
    }
  }
  myspoti.storage.set(STORAGE_MATCHES, cache);
}

// ── Innertube Player & Stream Selection ─────────────────────────────────────

function buildPlayerRequest(client, videoId, visitorData) {
  var clientObj = {
    clientName: client.clientName,
    clientVersion: client.clientVersion,
    hl: 'en',
    gl: 'US'
  };
  if (visitorData) clientObj.visitorData = visitorData;
  var extraKeys = Object.keys(client.extraClient || {});
  for (var i = 0; i < extraKeys.length; i++) {
    clientObj[extraKeys[i]] = client.extraClient[extraKeys[i]];
  }

  var headers = {
    'User-Agent': client.userAgent,
    'Content-Type': 'application/json',
    'X-YouTube-Client-Name': client.clientIdHeader,
    'X-YouTube-Client-Version': client.clientVersion
  };
  if (visitorData) headers['X-Goog-Visitor-Id'] = visitorData;

  return {
    url: client.url,
    method: 'POST',
    headers: headers,
    body: JSON.stringify({
      context: { client: clientObj },
      videoId: videoId,
      contentCheckOk: true,
      racyCheckOk: true
    }),
    timeout: 5000
  };
}

function parsePlayerResponse(res) {
  if (!res || res.error) return { error: 'network' };
  if (res.status === 429) return { error: 'rate-limited', retryAfter: headerIgnoreCase(res.headers, 'retry-after') };
  if (!res.ok) return { error: 'http-' + res.status };

  var json = res.json();
  var ps = json && json.playabilityStatus;
  if (!ps || ps.status !== 'OK') {
    return { error: 'unplayable', reason: ps && ps.reason };
  }
  var sd = json.streamingData;
  var adaptive = (sd && sd.adaptiveFormats) || [];
  var formats = [];
  for (var f = 0; f < adaptive.length; f++) {
    var fmt = adaptive[f];
    if (!fmt || !fmt.url || !fmt.mimeType) continue;
    if (String(fmt.mimeType).indexOf('audio/') !== 0) continue;
    formats.push(fmt);
  }
  if (formats.length === 0) return { error: 'no-formats' };

  return {
    error: null,
    expiresInSeconds: Number(sd && sd.expiresInSeconds) || 21540,
    formats: formats
  };
}

function fetchAllPlayers(videoId, visitorData) {
  if (hasFeature('http.all')) {
    var reqs = [];
    for (var i = 0; i < PLAYER_CLIENTS.length; i++) {
      reqs.push(buildPlayerRequest(PLAYER_CLIENTS[i], videoId, visitorData));
    }
    var responses = myspoti.http.all(reqs);
    var out = [];
    for (var j = 0; j < PLAYER_CLIENTS.length; j++) {
      out.push({ client: PLAYER_CLIENTS[j], parsed: parsePlayerResponse(responses[j]) });
    }
    return out;
  }
  var seq = [];
  for (var c = 0; c < PLAYER_CLIENTS.length; c++) {
    var req = buildPlayerRequest(PLAYER_CLIENTS[c], videoId, visitorData);
    var res = myspoti.http.request(req);
    seq.push({ client: PLAYER_CLIENTS[c], parsed: parsePlayerResponse(res) });
  }
  return seq;
}

function parseFormatMeta(fmt) {
  var mimeFull = String(fmt.mimeType || '');
  var baseMime = mimeFull.split(';')[0].trim();
  var isOpus = mimeFull.indexOf('opus') >= 0 || baseMime === 'audio/webm';
  var isM4a = baseMime === 'audio/mp4';
  var codec = isOpus ? 'opus' : (isM4a ? 'aac' : 'audio');
  var bitrate = Number(fmt.averageBitrate || fmt.bitrate || 0);
  var sampleRate = Number(fmt.audioSampleRate || 0);
  var durationMs = Number(fmt.approxDurationMs || 0);
  var contentLength = Number(fmt.contentLength || 0);
  return {
    itag: Number(fmt.itag || 0),
    url: fmt.url,
    baseMime: baseMime,
    mimeFull: mimeFull,
    isOpus: isOpus,
    isM4a: isM4a,
    codec: codec,
    bitrate: bitrate,
    sampleRate: sampleRate > 0 ? sampleRate : null,
    durationMs: durationMs > 0 ? durationMs : null,
    contentLength: contentLength > 0 ? contentLength : null
  };
}

function orderedAudioFormats(formats, qualityPref) {
  var parsed = formats.map(parseFormatMeta);
  var opus = parsed.filter(function (x) { return x.isOpus; }).sort(function (a, b) { return b.bitrate - a.bitrate; });
  var m4a = parsed.filter(function (x) { return x.isM4a; }).sort(function (a, b) { return b.bitrate - a.bitrate; });

  if (qualityPref === 'Data Saver (Low)') {
    return parsed.slice().sort(function (a, b) { return a.bitrate - b.bitrate; });
  }
  if (qualityPref === 'AAC (M4A)') {
    return m4a.concat(opus);
  }
  if (qualityPref === 'Opus Medium') {
    var mid = opus.filter(function (x) { return x.bitrate <= 96000; });
    var restOpus = opus.filter(function (x) { return x.bitrate > 96000; });
    return mid.concat(restOpus).concat(m4a);
  }
  return opus.concat(m4a);
}

function probeCdnUrl(url, userAgent, contentLength) {
  var start = (contentLength && contentLength > AUTH_BOUNDARY_BYTES + PROBE_BYTES) ? AUTH_BOUNDARY_BYTES : 0;
  var end = start + PROBE_BYTES - 1;
  if (contentLength && end >= contentLength) end = contentLength - 1;

  try {
    var res = myspoti.http.request({
      url: url,
      method: 'GET',
      headers: {
        'User-Agent': userAgent,
        'Range': 'bytes=' + start + '-' + end
      },
      timeout: 3000
    });
    if (!res) return false;
    if (res.status !== 200 && res.status !== 206) return false;
    var ct = headerIgnoreCase(res.headers, 'content-type');
    if (ct && String(ct).indexOf('audio/') !== 0) return false;
    return Boolean(res.body && res.body.length > 0);
  } catch (e) {
    myspoti.log('CDN probe failed: ' + e.message);
    return false;
  }
}

function resolveCandidateStream(videoId, qualityPref, doProbe, visitorData) {
  var results = fetchAllPlayers(videoId, visitorData);
  var rateLimited = null;
  for (var c = 0; c < results.length; c++) {
    var client = results[c].client;
    var p = results[c].parsed;
    if (p.error === 'rate-limited') { rateLimited = p; continue; }
    if (p.error) continue;

    var candidates = orderedAudioFormats(p.formats, qualityPref);
    for (var f = 0; f < candidates.length && f < 2; f++) {
      var chosen = candidates[f];
      if (doProbe && !probeCdnUrl(chosen.url, client.userAgent, chosen.contentLength)) {
        myspoti.log(client.id + ' itag ' + chosen.itag + ' probe refused for ' + videoId);
        continue;
      }
      return {
        client: client,
        format: chosen,
        expiresInMs: Math.min(600000, Math.max(60000, (p.expiresInSeconds - 30) * 1000))
      };
    }
  }
  if (rateLimited) return { rateLimited: rateLimited };
  return null;
}

function resolveDownloadFiles(videoId, askQuality, doProbe, visitorData) {
  var results = fetchAllPlayers(videoId, visitorData);
  var rateLimited = null;
  for (var c = 0; c < results.length; c++) {
    var client = results[c].client;
    var p = results[c].parsed;
    if (p.error === 'rate-limited') { rateLimited = p; continue; }
    if (p.error) continue;

    var m4a = p.formats.map(parseFormatMeta).filter(function (x) { return x.isM4a; });
    if (m4a.length === 0) continue;

    if (askQuality === 'small') {
      m4a.sort(function (a, b) { return a.bitrate - b.bitrate; });
    } else {
      m4a.sort(function (a, b) { return b.bitrate - a.bitrate; });
    }

    var files = [];
    for (var i = 0; i < m4a.length; i++) {
      var f = m4a[i];
      if (doProbe && i === 0 && !probeCdnUrl(f.url, client.userAgent, f.contentLength)) {
        myspoti.log(client.id + ' download probe refused for ' + videoId);
        files = [];
        break;
      }
      var out = {
        url: f.url,
        format: 'm4a',
        headers: { 'User-Agent': client.userAgent },
        provider: 'YouTube Music'
      };
      if (f.sampleRate) out.sampleRate = f.sampleRate;
      if (f.contentLength) out.sizeHint = f.contentLength;
      out._durationMs = f.durationMs;
      files.push(out);
    }
    if (files.length > 0) return { files: files };
  }
  if (rateLimited) return { rateLimited: rateLimited };
  return null;
}

// ── Candidate Discovery ─────────────────────────────────────────────────────

function extractYtmVideoId(track) {
  if (track && track.uri && String(track.uri).indexOf('ytmusic:track:') === 0) {
    var id = String(track.uri).slice('ytmusic:track:'.length);
    if (/^[A-Za-z0-9_-]{11}$/.test(id)) return id;
  }
  return null;
}

function findMatchingCandidates(track, opts, visitorData) {
  var target = {
    title: String(track.title || ''),
    artist: String(track.artist || (Array.isArray(track.artists) ? track.artists.join(', ') : '')),
    album: track.album ? String(track.album) : '',
    durationSec: track.durationMs > 0 ? Math.round(track.durationMs / 1000) : 0
  };
  var queries = buildSearchQueries(target);
  if (queries.length === 0) return { candidates: [] };

  // 1. Primary Songs search ("title artist")
  var s1 = searchYtm(queries[0], SONGS_SEARCH_PARAMS, visitorData);
  if (s1.error === 'rate-limited') return { rateLimited: s1 };
  var ranked = rankCandidates(s1.rows, target, opts);
  if (ranked.length > 0) return { candidates: ranked };

  // 2. Fallback Songs search without artist (for soundtrack/composer differences)
  if (queries.length > 1) {
    var s2 = searchYtm(queries[1], SONGS_SEARCH_PARAMS, visitorData);
    if (s2.error === 'rate-limited') return { rateLimited: s2 };
    ranked = rankCandidates(s2.rows, target, opts);
    if (ranked.length > 0) return { candidates: ranked };
  }

  // 3. Videos fallback (if allowed)
  if (opts.allowVideoFallback) {
    var s3 = searchYtm(queries[0], VIDEOS_SEARCH_PARAMS, visitorData);
    if (s3.error === 'rate-limited') return { rateLimited: s3 };
    ranked = rankCandidates(s3.rows, target, opts);
    if (ranked.length > 0) return { candidates: ranked };
  }

  return { candidates: [] };
}

// ── Hooks & Events ──────────────────────────────────────────────────────────

myspoti.on('setting', function (e) {
  if (e && e.key === 'clear_cache' && e.pressed) {
    myspoti.storage.remove(STORAGE_MATCHES);
    myspoti.storage.remove(STORAGE_VISITOR);
    myspoti.log('Cleared YouTube Music match and visitor cache');
  }
});

myspoti.provide('status', function () {
  try {
    var r = myspoti.http.get('https://www.youtube.com/sw.js_data', {
      headers: { 'User-Agent': SEARCH_UA },
      timeout: 3500
    });
    if (r && r.ok) {
      var m = /Cg[A-Za-z0-9_%-]{40,}/.exec(r.body || '');
      if (m && m[0]) myspoti.storage.set(STORAGE_VISITOR, { value: m[0], atMs: Date.now() });
      return { live: true };
    }
    return { live: false, detail: 'YouTube returned HTTP ' + (r ? r.status : 'error') };
  } catch (e) {
    return { live: false, detail: 'Cannot reach YouTube Music' };
  }
});

myspoti.provide('audio-source', function (track) {
  if (!track || !track.title) return null;
  if (track.kind && track.kind !== 'track') return null;

  var qualityPref = myspoti.settings.get('quality') || 'Auto (Best Opus)';
  var allowVideos = myspoti.settings.get('include_videos') !== false;
  var strictDuration = myspoti.settings.get('strict_duration') === true;
  var doProbe = myspoti.settings.get('probe_stream') !== false;
  var visitorData = getVisitorData(false);

  var directId = extractYtmVideoId(track);
  var cacheKey = makeCacheKey(track);
  var candidateIds = [];

  if (directId) {
    candidateIds.push(directId);
  } else {
    var cached = getCachedVideoId(cacheKey);
    if (cached) candidateIds.push(cached.videoId);
  }

  // Try cached / direct videoId first
  for (var i = 0; i < candidateIds.length; i++) {
    var fast = resolveCandidateStream(candidateIds[i], qualityPref, doProbe, visitorData);
    if (fast && fast.rateLimited) {
      return outcomeOrNull({
        outcome: 'rate-limited',
        retryAfterMs: 1000 * Number(fast.rateLimited.retryAfter || 60)
      });
    }
    if (fast && fast.format) {
      return buildAudioResponse(fast, track);
    }
  }

  // Search YouTube Music
  var matchOpts = {
    strictDuration: strictDuration,
    allowVideoDrift: allowVideos,
    allowVideoFallback: allowVideos,
    downloadWindow: false
  };
  var found = findMatchingCandidates(track, matchOpts, visitorData);
  if (found.rateLimited) {
    return outcomeOrNull({
      outcome: 'rate-limited',
      retryAfterMs: 1000 * Number(found.rateLimited.retryAfter || 60)
    });
  }

  var list = found.candidates || [];
  var tried = {};
  if (candidateIds.length > 0) tried[candidateIds[0]] = true;

  for (var c = 0; c < list.length && c < 3; c++) {
    var cand = list[c];
    if (tried[cand.videoId]) continue;
    tried[cand.videoId] = true;

    var resolved = resolveCandidateStream(cand.videoId, qualityPref, doProbe, visitorData);
    if (resolved && resolved.rateLimited) {
      return outcomeOrNull({
        outcome: 'rate-limited',
        retryAfterMs: 1000 * Number(resolved.rateLimited.retryAfter || 60)
      });
    }
    if (resolved && resolved.format) {
      putCachedVideoId(cacheKey, cand.videoId, cand.durationSec);
      return buildAudioResponse(resolved, track);
    }
  }

  return outcomeOrNull({ outcome: 'not-found' });
});

function buildAudioResponse(resolved, track) {
  var f = resolved.format;
  var kbps = f.bitrate > 0 ? Math.round(f.bitrate / 1000) : 0;
  var out = {
    url: f.url,
    headers: { 'User-Agent': resolved.client.userAgent },
    mimeType: f.baseMime,
    expiresInMs: resolved.expiresInMs,
    source: 'YouTube Music' + (kbps > 0 ? ' · ' + kbps + ' kbps' : '')
  };
  if (f.durationMs) out.durationMs = f.durationMs;
  else if (track.durationMs) out.durationMs = track.durationMs;

  if (hasFeature('audio.quality')) {
    out.codec = f.codec;
    if (f.sampleRate) out.sampleRate = f.sampleRate;
  }
  return out;
}

myspoti.provide('download-source', function (track) {
  if (!track || !track.title) return null;

  var visitorData = getVisitorData(false);
  var strictDuration = myspoti.settings.get('strict_duration') === true;
  var doProbe = myspoti.settings.get('probe_stream') !== false;
  var directId = extractYtmVideoId(track);
  var cacheKey = makeCacheKey(track);
  var candidates = [];

  if (directId) {
    candidates.push({ videoId: directId, durationSec: 0 });
  } else {
    var cached = getCachedVideoId(cacheKey);
    if (cached) {
      var diffOk = !track.durationMs || !cached.durationSec ||
        ((cached.durationSec - Math.round(track.durationMs / 1000)) >= -5 &&
         (cached.durationSec - Math.round(track.durationMs / 1000)) <= 15);
      if (diffOk) candidates.push({ videoId: cached.videoId, durationSec: cached.durationSec });
    }
    if (candidates.length === 0) {
      var found = findMatchingCandidates(track, {
        strictDuration: strictDuration,
        allowVideoDrift: false,
        allowVideoFallback: false,
        downloadWindow: true
      }, visitorData);
      if (found.rateLimited) {
        return outcomeOrNull({
          outcome: 'rate-limited',
          retryAfterMs: 1000 * Number(found.rateLimited.retryAfter || 60)
        });
      }
      candidates = found.candidates || [];
    }
  }

  for (var i = 0; i < candidates.length && i < 3; i++) {
    var res = resolveDownloadFiles(candidates[i].videoId, track.quality || 'cd', doProbe, visitorData);
    if (res && res.rateLimited) {
      return outcomeOrNull({
        outcome: 'rate-limited',
        retryAfterMs: 1000 * Number(res.rateLimited.retryAfter || 60)
      });
    }
    if (res && res.files && res.files.length > 0) {
      var valid = [];
      for (var k = 0; k < res.files.length; k++) {
        var f = res.files[k];
        if (track.durationMs && f._durationMs) {
          var deltaSec = (f._durationMs - track.durationMs) / 1000;
          if (deltaSec < -5 || deltaSec > 15) continue;
        }
        delete f._durationMs;
        valid.push(f);
      }
      if (valid.length > 0) {
        if (!directId) putCachedVideoId(cacheKey, candidates[i].videoId, candidates[i].durationSec);
        return valid;
      }
    }
  }

  return outcomeOrNull({ outcome: 'not-found' });
});
