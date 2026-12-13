import { NativeBridge } from './native-bridge.js';

export const DEFAULT_COVER = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 200 200'%3E%3Cdefs%3E%3ClinearGradient id='g' x1='0%25' y1='0%25' x2='100%25' y2='100%25'%3E%3Cstop offset='0%25' stop-color='%233730a3'/%3E%3Cstop offset='100%25' stop-color='%231e1b4b'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='200' height='200' fill='url(%23g)'/%3E%3Cpath d='M55 112V88M78 134V66M100 148V52M122 130V70M145 110V90' stroke='%23ffffff' stroke-width='10' stroke-linecap='round' opacity='0.82'/%3E%3C/svg%3E";

export const ICON_PLAY = '<path d="M8 5.14v14l11-7-11-7z"/>';
export const ICON_PAUSE = '<path d="M6 5h4v14H6zm8 0h4v14h-4z"/>';

export const CURATED_MIXES = [
  { id: 'daily', title: 'Плейлист дня', desc: 'Свежий баланс твоих вкусов и открытий', query: '__WAVE__', icon: '✦', grad: 'linear-gradient(135deg,#3730a3,#5d69f6)', useHistoryCollage: true },
  { id: 'dejavu', title: 'Дежавю', desc: 'Незнакомые треки, которые точно зайдут', query: 'underground rap cloud hip hop dark trap', icon: '☾', grad: 'linear-gradient(135deg,#1e1b4b,#6d28d9)' },
  { id: 'repeat', title: 'На повторе', desc: 'Треки, которые ты включаешь чаще всего', query: '__HISTORY__', icon: '↻', grad: 'linear-gradient(135deg,#0f172a,#2563eb)', useLikedCollage: true },
  { id: 'stash', title: 'Тайник', desc: 'Ночной фонк, дрилл и плотный бас', query: 'phonk night drive dark bass', icon: '⚡', grad: 'linear-gradient(135deg,#3b0764,#1d4ed8)' },
  { id: 'focus', title: 'Фокус и код', desc: 'Lo-Fi, эмбиент и электроника для работы', query: 'lofi chill electronic study beats', icon: '🎧', grad: 'linear-gradient(135deg,#0c4a6e,#4f46e5)' },
  { id: 'trends', title: 'Тренды дня', desc: 'Популярные композиции прямо сейчас', query: '__TRENDING__', icon: '🔥', grad: 'linear-gradient(135deg,#581c87,#0284c7)' }
];

export const SEARCH_CHIPS = [
  'Phonk', 'Russian Rap', 'Miyagi', 'Lo-Fi Beats', 'Trap', 'Synthwave', 'Rock', 'Deep House'
];

export const WAVE_MOODS = {
  auto: { label: 'Всё', suffix: '' },
  energy: { label: 'Энергия', suffix: 'phonk bass trap workout hype' },
  chill: { label: 'Чилл', suffix: 'lofi chill ambient relax' },
  night: { label: 'Ночь', suffix: 'night drive atmospheric dark wave' },
  fresh: { label: 'Открытия', suffix: 'new music 2026 underground' }
};

export const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
export const hasCloudStorage = !!(tg && tg.CloudStorage && tg.initData);

if (tg) {
  try {
    tg.ready();
    tg.expand();
    if (tg.setHeaderColor) tg.setHeaderColor('#0b0c15');
    if (tg.setBackgroundColor) tg.setBackgroundColor('#0b0c15');
    if (tg.disableVerticalSwipes) tg.disableVerticalSwipes();
  } catch (_) {}
}

const LOCAL_KEY = 'hait1music_state_v2';
const LEGACY_KEY = 'hait1music_state_v1';
const CLOUD_META_KEY = 'h1m_meta';
const CLOUD_CHUNK_PREFIX = 'h1m_c_';
const MAX_CHUNK_BYTES = 3600;

export function compactTrack(t) {
  return {
    id: t.id,
    videoId: t.videoId || (t.source === 'youtube' ? t.id.replace(/^yt:/, '') : ''),
    audiusId: t.audiusId || (t.source === 'audius' ? t.id.replace(/^au:/, '') : ''),
    source: t.source,
    title: t.title,
    artist: t.artist,
    cover: t.cover,
    duration: t.duration || 0,
    isRadio: !!t.isRadio,
    streamUrl: (t.source === 'audius' || t.source === 'radio') ? (t.streamUrl || '') : '',
    scTranscodingUrl: t.scTranscodingUrl || '',
    scIsHls: !!t.scIsHls
  };
}

function splitUtf8Chunks(str, maxBytes) {
  const enc = new TextEncoder();
  const chunks = [];
  let curr = '';
  let currBytes = 0;
  for (const ch of str) {
    const b = enc.encode(ch).length;
    if (currBytes + b > maxBytes) {
      chunks.push(curr);
      curr = ch;
      currBytes = b;
    } else {
      curr += ch;
      currBytes += b;
    }
  }
  if (curr) chunks.push(curr);
  return chunks;
}

export const CloudSync = {
  cloudGet(keys) {
    return new Promise((resolve) => {
      if (!hasCloudStorage) return resolve({});
      tg.CloudStorage.getItems(keys, (err, vals) => resolve(err ? {} : (vals || {})));
    });
  },
  cloudSet(key, value) {
    return new Promise((resolve) => {
      if (!hasCloudStorage) return resolve(false);
      tg.CloudStorage.setItem(key, value, (err) => resolve(!err));
    });
  },
  cloudRemove(keys) {
    return new Promise((resolve) => {
      if (!hasCloudStorage || !keys.length) return resolve(true);
      tg.CloudStorage.removeItems(keys, () => resolve(true));
    });
  },

  async load() {
    let localData = null;
    try {
      const raw = localStorage.getItem(LOCAL_KEY) || localStorage.getItem(LEGACY_KEY);
      if (raw) localData = JSON.parse(raw);
    } catch (_) {}

    if (!hasCloudStorage) return localData;

    try {
      const metaRes = await this.cloudGet([CLOUD_META_KEY]);
      if (metaRes[CLOUD_META_KEY]) {
        const meta = JSON.parse(metaRes[CLOUD_META_KEY]);
        const count = Number(meta.count || 0);
        if (count > 0 && count < 100) {
          const keys = Array.from({ length: count }, (_, i) => CLOUD_CHUNK_PREFIX + i);
          const chunkMap = await this.cloudGet(keys);
          let joined = '';
          for (const k of keys) joined += (chunkMap[k] || '');
          const cloudData = JSON.parse(joined);
          if (!localData || (cloudData.updatedAt || 0) >= (localData.updatedAt || 0)) {
            localStorage.setItem(LOCAL_KEY, JSON.stringify(cloudData));
            return cloudData;
          }
        }
      }
    } catch (_) {}
    return localData;
  },

  saveTimer: null,
  scheduleSave(data) {
    data.updatedAt = Date.now();
    const payload = JSON.stringify({
      liked: data.liked.slice(0, 200).map(compactTrack),
      disliked: data.disliked.slice(0, 200),
      history: data.history.slice(0, 60).map(compactTrack),
      playlists: data.playlists.slice(0, 40).map(p => ({
        id: p.id,
        name: p.name,
        tracks: p.tracks.slice(0, 150).map(compactTrack)
      })),
      searchHistory: (data.searchHistory || []).slice(0, 12),
      settings: data.settings,
      updatedAt: data.updatedAt
    });

    try { localStorage.setItem(LOCAL_KEY, payload); } catch (_) {}

    if (!hasCloudStorage) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flushCloud(payload), 700);
  },

  async flushCloud(payload) {
    try {
      const prevMetaRaw = (await this.cloudGet([CLOUD_META_KEY]))[CLOUD_META_KEY];
      const prevCount = prevMetaRaw ? Number(JSON.parse(prevMetaRaw).count || 0) : 0;
      const chunks = splitUtf8Chunks(payload, MAX_CHUNK_BYTES);
      for (let i = 0; i < chunks.length; i++) {
        await this.cloudSet(CLOUD_CHUNK_PREFIX + i, chunks[i]);
      }
      await this.cloudSet(CLOUD_META_KEY, JSON.stringify({ count: chunks.length, ts: Date.now() }));
      if (prevCount > chunks.length) {
        const obsolete = [];
        for (let i = chunks.length; i < prevCount; i++) obsolete.push(CLOUD_CHUNK_PREFIX + i);
        await this.cloudRemove(obsolete);
      }
    } catch (_) {}
  }
};

export const state = {
  liked: [],
  disliked: [],
  history: [],
  playlists: [],
  offlineIds: new Set(),
  settings: {
    userName: 'Hait1',
    primarySource: 'auto',
    discordRpc: true,
    volume: 85,
    eqPreset: 'flat',
    eqBands: [0, 0, 0, 0, 0]
  },
  queue: [],
  currentIndex: -1,
  isPlaying: false,
  isLoadingTrack: false,
  activeAudioSource: '',
  waveActive: false,
  waveMood: 'auto',
  waveSeedLabel: '',
  shuffle: false,
  repeatMode: 0,
  similarTracks: [],
  lyrics: { trackId: null, plain: '', synced: [], loading: false, lastActiveIdx: -1 },
  activeView: 'home',
  activeLibTab: 'liked',
  activePlaylistId: null,
  rightTab: 'queue',
  fsTab: 'player',
  queueFilter: '',
  searchResults: [],
  searchArtists: [],
  searchAlbums: [],
  searchTab: 'all',
  searchHistory: [],
  searchQuery: '',
  detailView: null,
  radioTag: 'lofi',
  radioStations: [],
  pendingAddTrack: null,
  editingPlaylistId: null
};

export function saveState() {
  CloudSync.scheduleSave(state);
}

export function isDisliked(id) { return state.disliked.includes(id); }
export function isLiked(id) { return state.liked.some(t => t.id === id); }
export function currentTrack() { return state.queue[state.currentIndex] || null; }

export function fmtTime(sec) {
  if (!isFinite(sec) || sec <= 0) return '0:00';
  const s = Math.floor(sec);
  return `${Math.floor(s / 60)}:${(s % 60) < 10 ? '0' : ''}${s % 60}`;
}

export function escHtml(s) {
  return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
export function escAttr(s) { return escHtml(s); }

export function deduplicateTracks(list) {
  const seen = new Set();
  return list.filter(t => {
    if (!t || !t.id || seen.has(t.id)) return false;
    seen.add(t.id);
    return true;
  });
}

let toastTimer = null;
export function showToast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2500);
}

export function getSyncPlatformText() {
  if (hasCloudStorage) return 'Telegram Cloud';
  return NativeBridge.platformLabel();
}
