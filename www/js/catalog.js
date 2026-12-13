import { NativeBridge } from './native-bridge.js';
import { DEFAULT_COVER } from './state.js';

const RU_TO_LAT = {
  'а': 'a', 'б': 'b', 'в': 'v', 'г': 'g', 'д': 'd', 'е': 'e', 'ё': 'e',
  'ж': 'zh', 'з': 'z', 'и': 'i', 'й': 'y', 'к': 'k', 'л': 'l', 'м': 'm',
  'н': 'n', 'о': 'o', 'п': 'p', 'р': 'r', 'с': 's', 'т': 't', 'у': 'u',
  'ф': 'f', 'х': 'kh', 'ц': 'ts', 'ч': 'ch', 'ш': 'sh', 'щ': 'shch',
  'ъ': '', 'ы': 'y', 'ь': '', 'э': 'e', 'ю': 'yu', 'я': 'ya'
};

export function translitRuToLat(str) {
  return String(str || '')
    .toLowerCase()
    .split('')
    .map(ch => (ch in RU_TO_LAT ? RU_TO_LAT[ch] : ch))
    .join('');
}

export function hasCyrillic(str) {
  return /[а-яё]/i.test(String(str || ''));
}

export const RADIO_TAGS = [
  { id: 'lofi', label: 'Lo-Fi' },
  { id: 'phonk', label: 'Phonk' },
  { id: 'hiphop', label: 'Hip-Hop / Rap' },
  { id: 'synthwave', label: 'Synthwave' },
  { id: 'deep house', label: 'Deep House' },
  { id: 'chillout', label: 'Chillout' },
  { id: 'rock', label: 'Rock' },
  { id: 'russian', label: 'Русское' }
];

export const Catalog = {
  async searchArtistsAndAlbums(query) {
    const q = (query || '').trim();
    if (!q) return { artists: [], albums: [] };

    const [dzArtists, dzAlbums] = await Promise.all([
      NativeBridge.requestJson(`https://api.deezer.com/search/artist?q=${encodeURIComponent(q)}&limit=8`, { timeoutMs: 6000 })
        .catch(() => null),
      NativeBridge.requestJson(`https://api.deezer.com/search/album?q=${encodeURIComponent(q)}&limit=10`, { timeoutMs: 6000 })
        .catch(() => null)
    ]);

    let artists = (dzArtists?.data || []).map(a => ({
      id: String(a.id),
      provider: 'deezer',
      name: a.name || 'Артист',
      cover: a.picture_big || a.picture_medium || a.picture || DEFAULT_COVER,
      fans: Number(a.nb_fan || 0)
    }));

    let albums = (dzAlbums?.data || []).map(al => ({
      id: String(al.id),
      provider: 'deezer',
      title: al.title || 'Альбом',
      artist: al.artist?.name || 'Артист',
      cover: al.cover_big || al.cover_medium || al.cover || DEFAULT_COVER,
      trackCount: Number(al.nb_tracks || 0)
    }));

    // iTunes fallback if Deezer returned empty
    if (!albums.length) {
      try {
        const itRes = await NativeBridge.requestJson(
          `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=album&limit=8`,
          { timeoutMs: 6000 }
        );
        albums = (itRes?.results || []).map(al => ({
          id: String(al.collectionId),
          provider: 'itunes',
          title: al.collectionName || 'Альбом',
          artist: al.artistName || 'Артист',
          cover: (al.artworkUrl100 || '').replace('100x100bb', '600x600bb') || DEFAULT_COVER,
          trackCount: Number(al.trackCount || 0)
        }));
      } catch (_) {}
    }

    return { artists, albums };
  },

  async fetchArtistDetails(artist) {
    if (!artist || !artist.id) return { tracks: [], albums: [] };
    if (artist.provider === 'deezer') {
      const [topRes, albRes] = await Promise.all([
        NativeBridge.requestJson(`https://api.deezer.com/artist/${encodeURIComponent(artist.id)}/top?limit=25`, { timeoutMs: 7000 }).catch(() => null),
        NativeBridge.requestJson(`https://api.deezer.com/artist/${encodeURIComponent(artist.id)}/albums?limit=20`, { timeoutMs: 7000 }).catch(() => null)
      ]);

      const tracks = (topRes?.data || []).map(t => ({
        id: 'dz:' + t.id,
        source: 'catalog',
        title: t.title || 'Без названия',
        artist: t.artist?.name || artist.name,
        cover: t.album?.cover_big || t.album?.cover_medium || artist.cover || DEFAULT_COVER,
        duration: Number(t.duration || 0),
        isExplicit: !!t.explicit_lyrics
      }));

      const albums = (albRes?.data || []).map(al => ({
        id: String(al.id),
        provider: 'deezer',
        title: al.title || 'Альбом',
        artist: artist.name,
        cover: al.cover_big || al.cover_medium || artist.cover || DEFAULT_COVER,
        releaseDate: al.release_date || ''
      }));

      return { tracks, albums };
    }
    return { tracks: [], albums: [] };
  },

  async fetchAlbumDetails(album) {
    if (!album || !album.id) return { tracks: [] };
    if (album.provider === 'deezer') {
      const res = await NativeBridge.requestJson(`https://api.deezer.com/album/${encodeURIComponent(album.id)}`, { timeoutMs: 7000 }).catch(() => null);
      const list = res?.tracks?.data || [];
      const cover = res?.cover_big || res?.cover_medium || album.cover || DEFAULT_COVER;
      const tracks = list.map(t => ({
        id: 'dz:' + t.id,
        source: 'catalog',
        title: t.title || 'Без названия',
        artist: t.artist?.name || album.artist || 'Артист',
        cover,
        duration: Number(t.duration || 0),
        isExplicit: !!t.explicit_lyrics
      }));
      return { tracks, releaseDate: res?.release_date || '' };
    }

    if (album.provider === 'itunes') {
      const res = await NativeBridge.requestJson(`https://itunes.apple.com/lookup?id=${encodeURIComponent(album.id)}&entity=song`, { timeoutMs: 7000 }).catch(() => null);
      const list = (res?.results || []).filter(r => r.wrapperType === 'track');
      const tracks = list.map(t => ({
        id: 'it:' + t.trackId,
        source: 'catalog',
        title: t.trackName || 'Без названия',
        artist: t.artistName || album.artist || 'Артист',
        cover: (t.artworkUrl100 || '').replace('100x100bb', '600x600bb') || album.cover || DEFAULT_COVER,
        duration: Math.round(Number(t.trackTimeMillis || 0) / 1000),
        isExplicit: t.trackExplicitness === 'explicit'
      }));
      return { tracks };
    }

    return { tracks: [] };
  },

  async fetchRadioStations(tag = 'lofi') {
    const hosts = [
      'https://de1.api.radio-browser.info',
      'https://nl1.api.radio-browser.info',
      'https://at1.api.radio-browser.info'
    ];
    for (const host of hosts) {
      try {
        const url = `${host}/json/stations/bytag/${encodeURIComponent(tag)}?limit=24&order=clickcount&reverse=true&hidebroken=true`;
        const data = await NativeBridge.requestJson(url, { timeoutMs: 6500 });
        if (Array.isArray(data) && data.length) {
          return data
            .filter(st => st.url_resolved && /^https?:\/\//i.test(st.url_resolved))
            .map(st => ({
              id: 'radio:' + st.stationuuid,
              source: 'radio',
              isRadio: true,
              title: (st.name || 'Radio Station').trim(),
              artist: [st.countrycode, st.bitrate ? `${st.bitrate} kbps` : '', st.codec || 'LIVE'].filter(Boolean).join(' • '),
              cover: st.favicon && /^https?:\/\//i.test(st.favicon) ? st.favicon : DEFAULT_COVER,
              duration: 0,
              streamUrl: st.url_resolved
            }));
        }
      } catch (_) {}
    }
    return [];
  }
};
