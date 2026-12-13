import { NativeBridge } from './native-bridge.js';
import { DEFAULT_COVER, state, deduplicateTracks } from './state.js';
import { translitRuToLat, hasCyrillic } from './catalog.js';

const WEB_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const IOS_UA = 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)';
const ANDROID_UA = 'com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip';

function parseDurationText(txt) {
  if (!txt) return 0;
  const parts = String(txt).trim().split(':').map(Number);
  if (parts.some(isNaN)) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function extractText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.simpleText) return node.simpleText;
  if (Array.isArray(node.runs)) return node.runs.map(r => r.text || '').join('');
  return '';
}

function bestThumb(thumbs, fallbackVid) {
  if (Array.isArray(thumbs) && thumbs.length) {
    const sorted = [...thumbs].sort((a, b) => (b.width || 0) - (a.width || 0));
    if (sorted[0]?.url) return sorted[0].url;
  }
  return fallbackVid ? `https://i.ytimg.com/vi/${fallbackVid}/hqdefault.jpg` : DEFAULT_COVER;
}

const CLEAN_VERSION_RE = /\b(clean(\s+version|\s+edit)?|radio\s*edit|censored|edited\s+version|без\s*мата|цензур\w*)\b/i;
const ALT_VERSION_RE = /\b(remix|live|cover|karaoke|slowed|reverb|sped\s*up|nightcore|8d|instrumental|concert|bass\s*boost\w*|ремикс|кавер|концерт)\b/i;
const SC_CLIENT_ID_KEY = 'hait1_sc_client_id_v1';

function hasExplicitBadge(node) {
  if (!node || typeof node !== 'object') return false;
  if (Array.isArray(node.badges)) {
    for (const b of node.badges) {
      if (b?.musicInlineBadgeRenderer?.icon?.iconType === 'MUSIC_EXPLICIT_BADGE') return true;
    }
  }
  return false;
}

function extractMusicVideoType(node) {
  if (!node || typeof node !== 'object') return '';
  const direct =
    node.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig?.musicVideoType ||
    node.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[0]?.navigationEndpoint?.watchEndpoint?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig?.musicVideoType ||
    node.navigationEndpoint?.watchEndpoint?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig?.musicVideoType;
  if (direct) return direct;
  return '';
}

export function normalizeTrackKey(title, artist) {
  const t = String(title || '')
    .toLowerCase()
    .replace(/\(.*?(clean|radio\s*edit|censored|edited|explicit|official|video|audio|lyric|clip|hd|4k|без\s*мата).*?\)/gi, '')
    .replace(/\[.*?\]/g, '')
    .replace(/\b(clean|radio\s*edit|censored|explicit|official\s*(music\s*)?(video|audio))\b/gi, '')
    .replace(/[^a-zа-яё0-9]+/gi, ' ')
    .trim();
  const a = String(artist || '')
    .toLowerCase()
    .replace(/\s*-\s*topic$/i, '')
    .replace(/vevo|official/gi, '')
    .split(/,|&|feat\.|ft\./i)[0]
    .replace(/[^a-zа-яё0-9]+/gi, ' ')
    .trim();
  return `${a}::${t}`;
}

export function rankYtmTracks(tracks, query = '') {
  if (!Array.isArray(tracks) || !tracks.length) return [];
  const queryWantsClean = CLEAN_VERSION_RE.test(query);
  const queryWantsAlt = ALT_VERSION_RE.test(query);

  // Collect canonical keys that have an Explicit version in this result set
  const explicitKeys = new Set();
  const keyGroups = new Map();

  tracks.forEach((tr) => {
    const key = normalizeTrackKey(tr.title, tr.artist);
    if (tr.isExplicit && !CLEAN_VERSION_RE.test(tr.title)) {
      explicitKeys.add(key);
    }
    if (!keyGroups.has(key)) keyGroups.set(key, []);
    keyGroups.get(key).push(tr);
  });

  const scored = tracks.map((tr, idx) => {
    const key = normalizeTrackKey(tr.title, tr.artist);
    const title = String(tr.title || '');
    const isAtv = tr.videoType === 'MUSIC_VIDEO_TYPE_ATV' || !!tr.isTopic;
    const isOmv = tr.videoType === 'MUSIC_VIDEO_TYPE_OMV';
    const isUgc = tr.videoType === 'MUSIC_VIDEO_TYPE_UGC' || tr.videoType === 'MUSIC_VIDEO_TYPE_PODCAST_EPISODE';
    const isCleanLabeled = CLEAN_VERSION_RE.test(title);
    const isAltLabeled = ALT_VERSION_RE.test(title);

    // Preserve general YouTube Music relevance while strongly prioritizing Explicit ATV
    let score = Math.max(0, 35 - idx * 1.4);

    if (isAtv) score += 50;
    if (tr.isExplicit && !isCleanLabeled) {
      score += isAtv ? 65 : 35;
    }

    // Demote non-explicit duplicate if an Explicit version of the exact same song+artist exists
    if (!tr.isExplicit && explicitKeys.has(key) && !queryWantsClean) {
      score -= 75;
    }

    // Demote Clean / Radio Edit / Censored versions
    if (isCleanLabeled && !queryWantsClean) {
      score -= 95;
    }

    // Demote official music videos (often censored / have intros) & UGC/podcasts
    if (isOmv) score -= 35;
    if (isUgc) score -= 45;

    // Demote remixes/live/covers unless the user specifically searched for them
    if (isAltLabeled && !queryWantsAlt) {
      score -= 25;
    }

    return { tr, score, key, idx };
  });

  scored.sort((a, b) => (b.score - a.score) || (a.idx - b.idx));

  // Attach ordered alternate videoIds for the same track (for instant 101/150 fallback)
  const rankedByKey = new Map();
  for (const item of scored) {
    if (!rankedByKey.has(item.key)) rankedByKey.set(item.key, []);
    if (item.tr.videoId) rankedByKey.get(item.key).push(item.tr.videoId);
  }

  return scored.map(({ tr, key }) => {
    const alts = (rankedByKey.get(key) || []).filter(v => v !== tr.videoId);
    if (alts.length) tr._altVideoIds = alts;
    return tr;
  });
}

function parseYtmListItems(obj, out = []) {
  if (!obj || typeof obj !== 'object') return out;
  if (Array.isArray(obj)) {
    for (const item of obj) parseYtmListItems(item, out);
    return out;
  }

  // YouTube Music song / video row
  const mrlir = obj.musicResponsiveListItemRenderer;
  if (mrlir) {
    const vid =
      mrlir.playlistItemData?.videoId ||
      mrlir.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.videoId ||
      mrlir.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[0]?.navigationEndpoint?.watchEndpoint?.videoId;

    if (vid) {
      const col0 = extractText(mrlir.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text);
      const col1Runs = mrlir.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
      let artist = '';
      let rawArtist = '';
      let duration = 0;

      for (const r of col1Runs) {
        const t = (r.text || '').trim();
        if (!t || t === '•' || t === '·' || /^(Трек|Песня|Видео|Song|Video|Альбом|Album)$/i.test(t)) continue;
        if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(t)) {
          duration = parseDurationText(t);
        } else if (!artist && !/просмотр|views|млн|тыс/i.test(t)) {
          rawArtist = t;
          artist = t.replace(/\s*-\s*Topic$/i, '');
        }
      }

      const thumbs = mrlir.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails;
      const videoType = extractMusicVideoType(mrlir);
      const isExplicit = hasExplicitBadge(mrlir);
      const isTopic = /\s*-\s*Topic$/i.test(rawArtist) || videoType === 'MUSIC_VIDEO_TYPE_ATV';

      out.push({
        id: 'yt:' + vid,
        videoId: vid,
        source: 'youtube',
        title: col0 || 'Без названия',
        artist: artist || 'Исполнитель',
        cover: bestThumb(thumbs, vid),
        duration,
        isExplicit,
        videoType,
        isTopic
      });
    }
    return out;
  }

  // YouTube Music Up Next / Radio panel renderer
  const ppvr = obj.playlistPanelVideoRenderer;
  if (ppvr && ppvr.videoId) {
    const vid = ppvr.videoId;
    const title = extractText(ppvr.title);
    const rawArtist = extractText(ppvr.shortBylineText) || extractText(ppvr.longBylineText);
    const duration = parseDurationText(extractText(ppvr.lengthText));
    const thumbs = ppvr.thumbnail?.thumbnails;
    const videoType = extractMusicVideoType(ppvr);
    const isExplicit = hasExplicitBadge(ppvr);
    const isTopic = /\s*-\s*Topic$/i.test(rawArtist) || videoType === 'MUSIC_VIDEO_TYPE_ATV';

    out.push({
      id: 'yt:' + vid,
      videoId: vid,
      source: 'youtube',
      title: title || 'Без названия',
      artist: (rawArtist || 'Исполнитель').split('•')[0].replace(/\s*-\s*Topic$/i, '').trim(),
      cover: bestThumb(thumbs, vid),
      duration,
      isExplicit,
      videoType,
      isTopic
    });
    return out;
  }

  // YouTube Playlist Video Renderer (for playlist import)
  const pvr = obj.playlistVideoRenderer;
  if (pvr && pvr.videoId) {
    const vid = pvr.videoId;
    out.push({
      id: 'yt:' + vid,
      videoId: vid,
      source: 'youtube',
      title: extractText(pvr.title) || 'Без названия',
      artist: extractText(pvr.shortBylineText) || 'YouTube',
      cover: bestThumb(pvr.thumbnail?.thumbnails, vid),
      duration: Number(pvr.lengthSeconds || parseDurationText(extractText(pvr.lengthText)) || 0)
    });
    return out;
  }

  // YouTube General Search Video Renderer (underground, remixes, bootlegs)
  const vr = obj.videoRenderer;
  if (vr && vr.videoId) {
    const vid = vr.videoId;
    const title = extractText(vr.title);
    const artist = extractText(vr.ownerText) || extractText(vr.longBylineText) || 'YouTube';
    const duration = parseDurationText(extractText(vr.lengthText));
    if (duration > 0) {
      out.push({
        id: 'yt:' + vid,
        videoId: vid,
        source: 'youtube',
        subSource: 'yt-video',
        title: title || 'Без названия',
        artist: artist.replace(/\s*-\s*Topic$/i, '').trim() || 'YouTube',
        cover: bestThumb(vr.thumbnail?.thumbnails, vid),
        duration
      });
    }
    return out;
  }

  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object') parseYtmListItems(val, out);
  }
  return out;
}

export function parseLrc(lrc) {
  if (!lrc) return [];
  const lines = [];
  for (const raw of lrc.split('\n')) {
    const m = raw.match(/^\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)$/);
    if (m) {
      const sec = parseInt(m[1], 10) * 60 + parseFloat(m[2]);
      const text = m[3].trim();
      if (text) lines.push({ time: sec, text });
    }
  }
  return lines;
}

function cleanTrackMetaForLyrics(title, artist) {
  let t = String(title || '')
    .replace(/\(.*?(official|video|audio|lyric|clip|prod\.?|feat\.?|ft\.?|remix|slowed|reverb).*?\)/gi, '')
    .replace(/\[.*?\]/g, '')
    .replace(/official\s+(music\s+)?(video|audio)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  let a = String(artist || '')
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/VEVO|Official/gi, '')
    .split(/,|&|feat\.|ft\.|x\s/i)[0]
    .trim();

  // If YouTube title is "Artist - Track", split it
  const dash = t.match(/^(.+?)\s[-–—]\s(.+)$/);
  if (dash && (!a || a === 'Исполнитель' || a === 'YouTube' || t.toLowerCase().startsWith(a.toLowerCase()))) {
    a = dash[1].trim();
    t = dash[2].trim();
  }
  return { cleanTitle: t, cleanArtist: a };
}

export const Engine = {
  visitorData: '',
  audiusHost: null,
  scClientId: '',
  scClientIdPromise: null,
  lastScError: '',
  streamCache: new Map(),
  scStreamCache: new Map(),
  prefetchInFlight: new Set(),
  lastWorkingLabel: NativeBridge.hasNativeHttp() ? 'Multi-Engine • Готов' : 'Audius • Web',

  setBadge(label) {
    this.lastWorkingLabel = label;
    const chip = document.getElementById('topMirrorChip');
    if (chip) chip.textContent = label;
  },

  async ensureVisitorData() {
    if (this.visitorData || !NativeBridge.hasNativeHttp()) return this.visitorData;
    try {
      const data = await NativeBridge.requestJson('https://music.youtube.com/youtubei/v1/search?prettyPrint=false', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': WEB_UA },
        body: {
          context: { client: { clientName: 'WEB_REMIX', clientVersion: '1.20250101.01.00', hl: 'ru', gl: 'RU' } },
          query: 'music'
        },
        timeoutMs: 6000
      });
      if (data?.responseContext?.visitorData) {
        this.visitorData = data.responseContext.visitorData;
      }
    } catch (_) {}
    return this.visitorData;
  },

  async searchYouTubeMusic(query) {
    if (!NativeBridge.hasNativeHttp()) return [];
    try {
      const data = await NativeBridge.requestJson('https://music.youtube.com/youtubei/v1/search?prettyPrint=false', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': WEB_UA },
        body: {
          context: { client: { clientName: 'WEB_REMIX', clientVersion: '1.20250101.01.00', hl: 'ru', gl: 'RU' } },
          query,
          params: 'EgWKAQIIAWoMEAMQBBAJEAoQBRAV' // Songs filter
        },
        timeoutMs: 7500
      });
      if (data?.responseContext?.visitorData) this.visitorData = data.responseContext.visitorData;
      let items = deduplicateTracks(parseYtmListItems(data));

      // Fallback without strict song filter if nothing found
      if (!items.length) {
        const data2 = await NativeBridge.requestJson('https://music.youtube.com/youtubei/v1/search?prettyPrint=false', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'User-Agent': WEB_UA },
          body: {
            context: { client: { clientName: 'WEB_REMIX', clientVersion: '1.20250101.01.00', hl: 'ru', gl: 'RU' } },
            query
          },
          timeoutMs: 7500
        });
        items = deduplicateTracks(parseYtmListItems(data2));
      }

      items = rankYtmTracks(items, query);

      if (items.length) {
        this.setBadge('YouTube Music • Native');
      }
      return items.slice(0, 30);
    } catch (e) {
      console.warn('YTM search error:', e);
      return [];
    }
  },

  async searchYouTubeVideos(query) {
    if (!NativeBridge.hasNativeHttp()) return [];
    const wantsLong = /\b(mix|hour|full\s*album|concert|live|set|микс|час|концерт|альбом)\b/i.test(query);
    try {
      const data = await NativeBridge.requestJson('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': WEB_UA },
        body: {
          context: { client: { clientName: 'WEB', clientVersion: '2.20250101.00.00', hl: 'ru', gl: 'RU' } },
          query
        },
        timeoutMs: 7500
      });
      const items = deduplicateTracks(parseYtmListItems(data))
        .filter(t => t.duration >= 30 && (wantsLong || t.duration <= 900));
      if (items.length) this.setBadge('YouTube • Видео');
      return items.slice(0, 25);
    } catch (e) {
      console.warn('YT Video search error:', e);
      return [];
    }
  },

  async searchSoundCloud(query) {
    if (!NativeBridge.hasNativeHttp()) {
      this.lastScError = 'no-native';
      return [];
    }
    this.lastScError = '';
    const mapCollection = (col) => {
      const out = [];
      for (const sc of (col || [])) {
        if (!sc || !sc.id || sc.snipped === true || sc.policy === 'SNIP' || sc.policy === 'BLOCK') continue;
        const durSec = Math.round(Number(sc.duration || 0) / 1000);
        if (durSec < 35) continue;
        const picked = this.pickSoundCloudTranscoding(sc);
        if (!picked) continue;
        const art = sc.artwork_url
          ? sc.artwork_url.replace('-large.', '-t500x500.')
          : (sc.user?.avatar_url ? sc.user.avatar_url.replace('-large.', '-t500x500.') : DEFAULT_COVER);
        out.push({
          id: 'sc:' + sc.id,
          source: 'soundcloud',
          title: sc.title || 'SoundCloud Track',
          artist: sc.user?.username || 'SoundCloud',
          cover: art || DEFAULT_COVER,
          duration: durSec,
          scTranscodingUrl: picked.transcoding.url,
          scIsHls: picked.isHls
        });
      }
      return out;
    };

    try {
      const data = await this.scRequestJson(
        (cid) => `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(query)}&client_id=${cid}&limit=25`,
        7500
      );
      let tracks = mapCollection(data?.collection);

      // If Cyrillic query returned few SoundCloud results, also search transliterated Latin
      if (tracks.length < 5 && hasCyrillic(query)) {
        const latQ = translitRuToLat(query);
        if (latQ && latQ !== query.toLowerCase()) {
          const dataLat = await this.scRequestJson(
            (cid) => `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(latQ)}&client_id=${cid}&limit=15`,
            7000
          ).catch(() => null);
          tracks = deduplicateTracks([...tracks, ...mapCollection(dataLat?.collection)]);
        }
      }

      if (tracks.length) this.setBadge('SoundCloud • Direct');
      else this.lastScError = 'empty';
      return tracks.slice(0, 25);
    } catch (e) {
      console.warn('SoundCloud direct search error:', e);
      this.lastScError = 'blocked';
      return [];
    }
  },

  async findNextYouTubeCandidate(track, failedVids = new Set()) {
    if (!track) return null;
    const isExcluded = (v) => !v || failedVids.has(v);

    if (Array.isArray(track._altVideoIds)) {
      const nextLocal = track._altVideoIds.find(v => !isExcluded(v));
      if (nextLocal) return nextLocal;
    }

    if (track._altSearched || !NativeBridge.hasNativeHttp()) return null;
    track._altSearched = true;

    const cleanArtist = (track.artist && !/^(Исполнитель|YouTube)$/i.test(track.artist)) ? track.artist : '';
    const query = `${cleanArtist} ${track.title || ''}`.trim();
    if (!query) return null;

    try {
      const [songsData, generalData] = await Promise.all([
        NativeBridge.requestJson('https://music.youtube.com/youtubei/v1/search?prettyPrint=false', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'User-Agent': WEB_UA },
          body: {
            context: { client: { clientName: 'WEB_REMIX', clientVersion: '1.20250101.01.00', hl: 'ru', gl: 'RU' } },
            query,
            params: 'EgWKAQIIAWoMEAMQBBAJEAoQBRAV'
          },
          timeoutMs: 7000
        }).catch(() => null),
        NativeBridge.requestJson('https://music.youtube.com/youtubei/v1/search?prettyPrint=false', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'User-Agent': WEB_UA },
          body: {
            context: { client: { clientName: 'WEB_REMIX', clientVersion: '1.20250101.01.00', hl: 'ru', gl: 'RU' } },
            query
          },
          timeoutMs: 7000
        }).catch(() => null)
      ]);

      const raw = [
        ...(songsData ? parseYtmListItems(songsData) : []),
        ...(generalData ? parseYtmListItems(generalData) : [])
      ];
      const ranked = rankYtmTracks(deduplicateTracks(raw), query);

      const targetKey = normalizeTrackKey(track.title, track.artist);
      const targetTitleNorm = targetKey.split('::')[1] || '';

      let matchingVids = ranked
        .filter((c) => {
          if (!c.videoId || isExcluded(c.videoId)) return false;
          const cKey = normalizeTrackKey(c.title, c.artist);
          const cTitleNorm = cKey.split('::')[1] || '';
          const titleMatches = cKey === targetKey ||
            (targetTitleNorm.length >= 3 && (cTitleNorm.includes(targetTitleNorm) || targetTitleNorm.includes(cTitleNorm)));
          if (!titleMatches) return false;
          if (track.duration > 0 && c.duration > 0 && Math.abs(track.duration - c.duration) > 50) return false;
          return true;
        })
        .map(c => c.videoId);

      // Transliteration-safe fallback (e.g. "Ямакаси" vs "Yamakasi"): if strict title match is empty,
      // pick top candidates from general search with matching duration (within ±25s)
      if (!matchingVids.length && track.duration > 0) {
        matchingVids = ranked
          .filter(c => c.videoId && !isExcluded(c.videoId) && c.duration > 0 && Math.abs(track.duration - c.duration) <= 25)
          .slice(0, 3)
          .map(c => c.videoId);
      }

      const merged = [...new Set([...(track._altVideoIds || []), ...matchingVids])];
      track._altVideoIds = merged;
      return merged.find(v => !isExcluded(v)) || null;
    } catch (e) {
      console.warn('findNextYouTubeCandidate error:', e);
      return null;
    }
  },

  async fetchYouTubePlaylist(playlistId) {
    if (!NativeBridge.hasNativeHttp() || !playlistId) return [];
    try {
      const browseId = playlistId.startsWith('VL') ? playlistId : 'VL' + playlistId;
      const data = await NativeBridge.requestJson('https://www.youtube.com/youtubei/v1/browse?prettyPrint=false', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': WEB_UA },
        body: {
          context: { client: { clientName: 'WEB', clientVersion: '2.20250101.00.00', hl: 'ru', gl: 'RU' } },
          browseId
        },
        timeoutMs: 9000
      });
      const tracks = deduplicateTracks(parseYtmListItems(data));
      if (tracks.length) this.setBadge('YouTube Playlist • Native');
      return tracks;
    } catch (e) {
      console.warn('YT playlist fetch error:', e);
      return [];
    }
  },

  async fetchYouTubeTrackInfo(vid) {
    if (!NativeBridge.hasNativeHttp()) return null;

    const profiles = [
      {
        ua: IOS_UA,
        client: {
          clientName: 'IOS',
          clientVersion: '20.10.4',
          deviceMake: 'Apple',
          deviceModel: 'iPhone16,2',
          osName: 'iPhone',
          osVersion: '18.3.2.22D82',
          hl: 'ru',
          gl: 'RU'
        }
      },
      {
        ua: ANDROID_UA,
        client: {
          clientName: 'ANDROID',
          clientVersion: '20.10.38',
          androidSdkVersion: 34,
          osName: 'Android',
          osVersion: '14',
          hl: 'ru',
          gl: 'RU'
        }
      }
    ];

    let details = null;
    const testAudio = document.createElement('audio');
    const supportsOpus = !!testAudio.canPlayType('audio/webm; codecs="opus"');
    const supportsAac = !!testAudio.canPlayType('audio/mp4; codecs="mp4a.40.2"');

    for (const prof of profiles) {
      try {
        const data = await NativeBridge.requestJson('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': prof.ua
          },
          body: {
            context: { client: prof.client },
            videoId: vid,
            contentCheckOk: true,
            racyCheckOk: true
          },
          timeoutMs: 8000
        });

        if (data?.videoDetails) details = data.videoDetails;
        const formats = (data?.streamingData?.adaptiveFormats || [])
          .filter(f => (f.mimeType || '').startsWith('audio/') && f.url);
        if (!formats.length) continue;

        const opus = formats.filter(f => /webm|opus/i.test(f.mimeType || ''));
        const mp4 = formats.filter(f => /mp4|m4a/i.test(f.mimeType || ''));

        let bestUrl = null;
        let needTranscode = false;
        let badge = 'YouTube Music • Direct Opus';

        if (supportsOpus && opus.length) {
          opus.sort((a, b) => Number(b.bitrate || 0) - Number(a.bitrate || 0));
          bestUrl = opus[0].url;
          badge = 'YouTube Music • Direct Opus';
        } else if (mp4.length) {
          mp4.sort((a, b) => Number(b.bitrate || 0) - Number(a.bitrate || 0));
          bestUrl = mp4[0].url;
          needTranscode = !supportsAac && NativeBridge.isElectron();
          badge = needTranscode ? 'YouTube Music • HQ MP3' : 'YouTube Music • Direct AAC';
        } else {
          formats.sort((a, b) => Number(b.bitrate || 0) - Number(a.bitrate || 0));
          bestUrl = formats[0].url;
        }

        if (bestUrl) {
          const playable = NativeBridge.getPlayableStreamUrl(bestUrl, prof.ua, needTranscode);
          this.streamCache.set('yt:' + vid, { url: playable, rawUrl: bestUrl, ua: prof.ua, ts: Date.now() });
          this.setBadge(badge);
          break;
        }
      } catch (e) {
        console.warn('YTM player profile error:', prof.client.clientName, e);
      }
    }

    if (details) {
      return {
        id: 'yt:' + vid,
        videoId: vid,
        source: 'youtube',
        title: details.title || 'Без названия',
        artist: (details.author || 'YouTube').replace(/\s*-\s*Topic$/i, ''),
        cover: bestThumb(details.thumbnail?.thumbnails, vid),
        duration: Number(details.lengthSeconds || 0)
      };
    }
    return this.streamCache.has('yt:' + vid)
      ? { id: 'yt:' + vid, videoId: vid, source: 'youtube', title: 'YouTube Track', artist: 'YouTube', cover: bestThumb([], vid), duration: 0 }
      : null;
  },

  async fetchYtmRadio(vid) {
    if (!NativeBridge.hasNativeHttp() || !vid) return [];
    try {
      const data = await NativeBridge.requestJson('https://music.youtube.com/youtubei/v1/next?prettyPrint=false', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': WEB_UA },
        body: {
          context: { client: { clientName: 'WEB_REMIX', clientVersion: '1.20250101.01.00', hl: 'ru', gl: 'RU' } },
          videoId: vid,
          playlistId: 'RDAMVM' + vid
        },
        timeoutMs: 7500
      });
      return deduplicateTracks(parseYtmListItems(data)).filter(t => t.videoId !== vid);
    } catch (e) {
      console.warn('YTM radio error:', e);
      return [];
    }
  },

  async getSoundCloudClientId(forceRefresh = false) {
    if (!forceRefresh && this.scClientId) return this.scClientId;
    if (!forceRefresh) {
      try {
        const cached = JSON.parse(localStorage.getItem(SC_CLIENT_ID_KEY) || 'null');
        if (cached?.id && (Date.now() - (cached.ts || 0) < 12 * 3600 * 1000)) {
          this.scClientId = cached.id;
          return this.scClientId;
        }
      } catch (_) {}
    } else {
      this.scClientId = '';
      try { localStorage.removeItem(SC_CLIENT_ID_KEY); } catch (_) {}
    }

    if (this.scClientIdPromise) return this.scClientIdPromise;

    this.scClientIdPromise = (async () => {
      try {
        const html = await NativeBridge.requestText('https://soundcloud.com', {
          headers: { 'User-Agent': WEB_UA },
          timeoutMs: 8000
        });
        const scriptUrls = [...html.matchAll(/https:\/\/a-v2\.sndcdn\.com\/assets\/[^"'\s]+\.js/g)].map(m => m[0]);
        for (const url of scriptUrls.slice().reverse()) {
          try {
            const js = await NativeBridge.requestText(url, {
              headers: { 'User-Agent': WEB_UA },
              timeoutMs: 8000
            });
            const m = js.match(/client_id\s*:\s*["']([a-zA-Z0-9]{32})["']/);
            if (m && m[1]) {
              this.scClientId = m[1];
              try {
                localStorage.setItem(SC_CLIENT_ID_KEY, JSON.stringify({ id: m[1], ts: Date.now() }));
              } catch (_) {}
              return m[1];
            }
          } catch (_) {}
        }
      } catch (e) {
        console.warn('SoundCloud client_id fetch error:', e);
      }
      return '';
    })().finally(() => {
      this.scClientIdPromise = null;
    });

    return this.scClientIdPromise;
  },

  async scRequestJson(urlBuilder, timeoutMs = 8000) {
    let cid = await this.getSoundCloudClientId(false);
    if (!cid) throw new Error('No SoundCloud client_id');
    try {
      return await NativeBridge.requestJson(urlBuilder(cid), {
        headers: { 'User-Agent': WEB_UA },
        timeoutMs
      });
    } catch (err) {
      if (/HTTP\s+(401|403)\b/i.test(String(err?.message || ''))) {
        cid = await this.getSoundCloudClientId(true);
        if (!cid) throw err;
        return await NativeBridge.requestJson(urlBuilder(cid), {
          headers: { 'User-Agent': WEB_UA },
          timeoutMs
        });
      }
      throw err;
    }
  },

  pickSoundCloudTranscoding(scTrack) {
    const list = (scTrack?.media?.transcodings || []).filter(tr => tr && tr.url && !tr.snipped);
    if (!list.length) return null;

    // 1. Always prefer progressive MP3/audio (direct stream, 0% CPU)
    const prog = list.find(tr => tr.format?.protocol === 'progressive');
    if (prog) return { transcoding: prog, isHls: false };

    // 2. Fallback to unencrypted HLS (not cbc/ctr-encrypted-hls) on Electron where ffmpeg-static caches seekable MP3
    if (NativeBridge.isElectron()) {
      const unencHls = list.filter(tr => tr.format?.protocol === 'hls');
      const bestHls =
        unencHls.find(tr => /mpeg/i.test(tr.format?.mime_type || '') && !/mpegurl/i.test(tr.format?.mime_type || '')) ||
        unencHls.find(tr => tr.quality === 'sq' && /mp4|aac/i.test(tr.format?.mime_type || '')) ||
        unencHls.find(tr => !/mpegurl/i.test(tr.format?.mime_type || ''));
      if (bestHls) return { transcoding: bestHls, isHls: true };
    }
    return null;
  },

  async resolveSoundCloudStream(track, forceRefresh = false) {
    if (!track || !NativeBridge.hasNativeHttp()) {
      this.lastScError = 'no-native';
      return null;
    }
    this.lastScError = '';
    const cached = this.scStreamCache.get(track.id);
    if (!forceRefresh && cached && (Date.now() - cached.ts < 25 * 60 * 1000)) {
      return cached;
    }

    // Fast path: direct SoundCloud track from search already has transcoding URL
    if (track.source === 'soundcloud' && track.scTranscodingUrl) {
      try {
        const tUrl = track.scTranscodingUrl;
        const sep = tUrl.includes('?') ? '&' : '?';
        const streamData = await this.scRequestJson((cid) => `${tUrl}${sep}client_id=${cid}`, 8000);
        if (streamData?.url) {
          const playableUrl = NativeBridge.getPlayableStreamUrl(streamData.url, WEB_UA, false, !!track.scIsHls);
          const result = {
            url: playableUrl,
            rawUrl: streamData.url,
            isHls: !!track.scIsHls,
            duration: track.duration || 0,
            scTitle: track.title,
            scArtist: track.artist,
            ts: Date.now()
          };
          this.scStreamCache.set(track.id, result);
          return result;
        }
      } catch (e) {
        console.warn('Direct SC resolve error:', e);
        this.lastScError = 'blocked';
        return null;
      }
    }

    const { cleanTitle, cleanArtist } = cleanTrackMetaForLyrics(track.title, track.artist);
    const artistPart = cleanArtist && !/^(Исполнитель|YouTube|Audius Artist)$/i.test(cleanArtist) ? cleanArtist : '';
    const query = `${artistPart} ${cleanTitle || track.title || ''}`.trim();
    if (!query) return null;

    const queryWantsAlt = ALT_VERSION_RE.test(`${track.title || ''} ${query}`);
    const queryWantsClean = CLEAN_VERSION_RE.test(`${track.title || ''} ${query}`);
    const targetDur = Number(track.duration || 0);
    const targetTitleNorm = normalizeTrackKey(cleanTitle || track.title, '').split('::')[1] || '';
    const targetTitleLat = translitRuToLat(targetTitleNorm);
    const targetArtistNorm = normalizeTrackKey('', artistPart).split('::')[0] || '';
    const targetArtistLat = translitRuToLat(targetArtistNorm);

    const scoreCollection = (collection) => {
      const candidates = [];
      for (const sc of collection) {
        if (!sc || sc.snipped === true || sc.policy === 'SNIP' || sc.policy === 'BLOCK') continue;
        const durSec = Math.round(Number(sc.duration || 0) / 1000);
        if (durSec < 35) continue;

        const picked = this.pickSoundCloudTranscoding(sc);
        if (!picked) continue;

        const scTitle = String(sc.title || '');
        const scArtist = String(sc.user?.username || '');
        if (!queryWantsAlt && ALT_VERSION_RE.test(scTitle)) continue;
        if (!queryWantsClean && CLEAN_VERSION_RE.test(scTitle)) continue;

        const scTitleNorm = normalizeTrackKey(scTitle, '').split('::')[1] || '';
        const scFullLat = translitRuToLat(`${normalizeTrackKey('', scArtist).split('::')[0]} ${scTitleNorm}`).trim();

        // Compare both original and transliterated Latin words (fixes Cyrillic <-> Latin mismatch!)
        const wordsOrig = targetTitleNorm.split(' ').filter(w => w.length >= 2);
        const wordsLat = targetTitleLat.split(' ').filter(w => w.length >= 2);
        const ratioOrig = wordsOrig.length ? wordsOrig.filter(w => scTitleNorm.includes(w)).length / wordsOrig.length : 0;
        const ratioLat = wordsLat.length ? wordsLat.filter(w => scFullLat.includes(w)).length / wordsLat.length : 0;
        const titleRatio = Math.max(ratioOrig, ratioLat);

        if (wordsOrig.length && titleRatio < 0.35) continue;

        const durDiff = targetDur > 0 ? Math.abs(durSec - targetDur) : 0;
        if (targetDur > 0 && durDiff > 55) continue;

        let score = 0;
        if (!picked.isHls) score += 35;
        if (targetDur > 0 && durDiff <= 20) score += 45 - durDiff;
        score += titleRatio * 45;
        if (targetArtistLat && scFullLat.includes(targetArtistLat)) score += 22;
        if (sc.playback_count > 5000) score += 10;

        candidates.push({ sc, picked, durSec, score });
      }
      candidates.sort((a, b) => b.score - a.score);
      return candidates;
    };

    try {
      const queries = [query];
      if (hasCyrillic(query)) {
        const latQ = translitRuToLat(query);
        if (latQ && latQ !== query.toLowerCase()) queries.push(latQ);
      }

      let allCollections = [];
      for (const q of queries) {
        const data = await this.scRequestJson(
          (cid) => `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(q)}&client_id=${cid}&limit=15`,
          7500
        );
        if (Array.isArray(data?.collection)) allCollections.push(...data.collection);
        if (scoreCollection(allCollections).length > 0) break;
      }

      const candidates = scoreCollection(allCollections);
      if (!candidates.length) {
        this.lastScError = 'empty';
        return null;
      }

      for (const cand of candidates.slice(0, 3)) {
        try {
          const tUrl = cand.picked.transcoding.url;
          const sep = tUrl.includes('?') ? '&' : '?';
          const streamData = await this.scRequestJson((cid) => `${tUrl}${sep}client_id=${cid}`, 8000);
          if (streamData?.url) {
            const playableUrl = NativeBridge.getPlayableStreamUrl(streamData.url, WEB_UA, false, cand.picked.isHls);
            const result = {
              url: playableUrl,
              rawUrl: streamData.url,
              isHls: cand.picked.isHls,
              duration: cand.durSec,
              scTitle: cand.sc.title || track.title,
              scArtist: cand.sc.user?.username || track.artist,
              ts: Date.now()
            };
            this.scStreamCache.set(track.id, result);
            return result;
          }
        } catch (e) {
          console.warn('SoundCloud transcoding resolve error:', e);
        }
      }
    } catch (e) {
      console.warn('SoundCloud search error:', e);
      this.lastScError = 'blocked';
    }
    return null;
  },

  async getAudiusHost() {
    if (this.audiusHost) return this.audiusHost;
    try {
      const data = await NativeBridge.requestJson('https://api.audius.co', { timeoutMs: 5000 });
      if (data && Array.isArray(data.data) && data.data.length) {
        this.audiusHost = data.data[Math.floor(Math.random() * Math.min(5, data.data.length))].replace(/\/+$/, '');
        return this.audiusHost;
      }
    } catch (_) {}
    this.audiusHost = 'https://discoveryprovider.audius.co';
    return this.audiusHost;
  },

  async searchAudius(query) {
    try {
      const host = await this.getAudiusHost();
      const endpoint = query === '__TRENDING__'
        ? `${host}/v1/tracks/trending?app_name=Hait1Music&limit=25`
        : `${host}/v1/tracks/search?query=${encodeURIComponent(query)}&app_name=Hait1Music&limit=25`;
      const data = await NativeBridge.requestJson(endpoint, { timeoutMs: 6500 });
      const list = (data && Array.isArray(data.data)) ? data.data : [];
      const parsed = list.map(it => {
        if (!it.id) return null;
        const art = it.artwork ? (it.artwork['480x480'] || it.artwork['150x150'] || it.artwork['1000x1000']) : '';
        return {
          id: 'au:' + it.id,
          audiusId: it.id,
          source: 'audius',
          title: it.title || 'Untitled',
          artist: (it.user && it.user.name) ? it.user.name : 'Audius Artist',
          cover: art || DEFAULT_COVER,
          duration: Number(it.duration || 0),
          streamUrl: `${host}/v1/tracks/${encodeURIComponent(it.id)}/stream?app_name=Hait1Music`
        };
      }).filter(Boolean);
      if (parsed.length) this.setBadge('Audius • Direct MP3');
      return parsed;
    } catch (_) {
      this.audiusHost = null;
      return [];
    }
  },

  async search(query, tab = 'all') {
    const q = (query || '').trim();
    if (!q) return [];

    // Direct YouTube Playlist URL
    const plMatch = q.match(/[?&]list=([a-zA-Z0-9_-]+)/);
    if (plMatch && /youtube\.com|youtu\.be/i.test(q)) {
      const plTracks = await this.fetchYouTubePlaylist(plMatch[1]);
      if (plTracks.length) return plTracks;
    }

    // Direct YouTube Video URL
    const ytMatch = q.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|music\.youtube\.com\/watch\?v=)([a-zA-Z0-9_-]{11})/);
    if (ytMatch) {
      const [single, related] = await Promise.all([
        this.fetchYouTubeTrackInfo(ytMatch[1]),
        this.fetchYtmRadio(ytMatch[1])
      ]);
      return single ? [single, ...related.slice(0, 15)] : related;
    }

    if (q === '__TRENDING__') {
      if (NativeBridge.hasNativeHttp() && state.settings.primarySource !== 'audius') {
        const ytm = await this.searchYouTubeMusic('топ чарт музыка 2026 хиты');
        if (ytm.length) return ytm;
      }
      return await this.searchAudius('__TRENDING__');
    }

    if (tab === 'ytm') return await this.searchYouTubeMusic(q);
    if (tab === 'yt') return await this.searchYouTubeVideos(q);
    if (tab === 'soundcloud') return await this.searchSoundCloud(q);
    if (tab === 'audius') return await this.searchAudius(q);

    // Tab === 'all': parallel multi-source search (YTM + YT Videos + SoundCloud)
    if (!NativeBridge.hasNativeHttp() || state.settings.primarySource === 'audius') {
      const au = await this.searchAudius(q);
      if (au.length) return au;
      return await this.searchYouTubeMusic(q);
    }

    const [ytmRes, ytVidRes, scRes] = await Promise.allSettled([
      this.searchYouTubeMusic(q),
      this.searchYouTubeVideos(q),
      this.searchSoundCloud(q)
    ]);

    const ytm = ytmRes.status === 'fulfilled' ? ytmRes.value : [];
    const ytVid = ytVidRes.status === 'fulfilled' ? ytVidRes.value : [];
    const sc = scRes.status === 'fulfilled' ? scRes.value : [];

    // Merge cleanly: top YTM songs -> unique YT videos (underground/remixes) -> top SoundCloud
    const merged = deduplicateTracks([
      ...ytm.slice(0, 14),
      ...ytVid.slice(0, 10),
      ...sc.slice(0, 8),
      ...ytm.slice(14)
    ]);

    if (merged.length) {
      const activeSources = [ytm.length ? 'YTM' : '', ytVid.length ? 'YT' : '', sc.length ? 'SC' : ''].filter(Boolean);
      this.setBadge(activeSources.join(' + ') || 'Multi-Search');
      return merged;
    }

    return await this.searchAudius(q);
  },

  async resolveCatalogTrackToYoutube(track) {
    if (!track) return null;
    if (track.videoId) return track.videoId;
    const q = `${track.artist || ''} ${track.title || ''}`.trim();
    if (!q) return null;
    const ytm = await this.searchYouTubeMusic(q);
    if (ytm.length && ytm[0].videoId) {
      track.videoId = ytm[0].videoId;
      track._altVideoIds = ytm.slice(1, 5).map(t => t.videoId).filter(Boolean);
      return track.videoId;
    }
    const ytVid = await this.searchYouTubeVideos(q);
    if (ytVid.length && ytVid[0].videoId) {
      track.videoId = ytVid[0].videoId;
      return track.videoId;
    }
    return null;
  },

  async resolveStream(track, forceRefresh = false) {
    if (!track) return null;
    const cached = this.streamCache.get(track.id);
    if (!forceRefresh && cached && (Date.now() - cached.ts < 45 * 60 * 1000)) {
      return cached.url;
    }

    if (track.source === 'audius') {
      const host = await this.getAudiusHost();
      const audiusId = track.audiusId || track.id.replace(/^au:/, '');
      const rawUrl = `${host}/v1/tracks/${encodeURIComponent(audiusId)}/stream?app_name=Hait1Music`;
      const playable = NativeBridge.getPlayableStreamUrl(rawUrl);
      this.streamCache.set(track.id, { url: playable, rawUrl, ts: Date.now() });
      return playable;
    }

    const vid = track.videoId || track.id.replace(/^yt:/, '');
    await this.fetchYouTubeTrackInfo(vid);
    const fresh = this.streamCache.get(track.id);
    if (fresh) return fresh.url;

    // Last resort fallback to Audius
    const au = await this.searchAudius(`${track.artist} ${track.title}`);
    if (au.length && au[0].streamUrl) {
      const playable = NativeBridge.getPlayableStreamUrl(au[0].streamUrl);
      this.streamCache.set(track.id, { url: playable, rawUrl: au[0].streamUrl, ts: Date.now() });
      return playable;
    }
    return null;
  },

  async fetchRelated(track) {
    if (!track) return [];
    if (track._related && track._related.length) return track._related;

    if (track.source === 'youtube' && NativeBridge.hasNativeHttp()) {
      const vid = track.videoId || track.id.replace(/^yt:/, '');
      const radio = await this.fetchYtmRadio(vid);
      if (radio.length) {
        track._related = radio;
        return radio;
      }
    }

    const query = track.artist && track.artist !== 'Исполнитель' ? `${track.artist} mix` : track.title;
    return await this.search(query);
  },

  prefetchUpcoming(onPrefetched) {
    const targets = [];
    for (let offset = 1; offset <= 2; offset++) {
      const idx = state.currentIndex + offset;
      if (idx >= 0 && idx < state.queue.length) {
        const tr = state.queue[idx];
        if (!this.streamCache.has(tr.id) && !this.prefetchInFlight.has(tr.id)) {
          targets.push(tr);
        }
      }
    }
    targets.forEach(async (tr) => {
      this.prefetchInFlight.add(tr.id);
      try {
        await this.resolveStream(tr);
        if (onPrefetched) onPrefetched();
      } finally {
        this.prefetchInFlight.delete(tr.id);
      }
    });
  },

  async fetchLyrics(track) {
    if (!track) return { plain: '', synced: [] };
    const { cleanTitle, cleanArtist } = cleanTrackMetaForLyrics(track.title, track.artist);
    const queries = [
      `${cleanArtist} ${cleanTitle}`.trim(),
      cleanTitle
    ].filter(Boolean);

    for (const q of queries) {
      try {
        const res = await NativeBridge.requestJson(`https://lrclib.net/api/search?q=${encodeURIComponent(q)}`, { timeoutMs: 5500 });
        if (Array.isArray(res) && res.length) {
          const best = res.find(r => r.syncedLyrics) || res.find(r => r.plainLyrics) || res[0];
          if (best.syncedLyrics || best.plainLyrics) {
            return { plain: best.plainLyrics || '', synced: parseLrc(best.syncedLyrics || '') };
          }
        }
      } catch (_) {}
    }
    return { plain: '', synced: [] };
  }
};
