import {
  state, saveState, DEFAULT_COVER, ICON_PLAY, ICON_PAUSE,
  CURATED_MIXES, SEARCH_CHIPS, tg, isLiked, currentTrack,
  fmtTime, escHtml, escAttr, showToast, compactTrack, getSyncPlatformText
} from './state.js';
import { Engine } from './engine.js';
import { Catalog, RADIO_TAGS } from './catalog.js';
import { AudioFX, EQ_LABELS, EQ_PRESETS } from './audio-fx.js';
import { OfflineCache } from './offline-cache.js';
import { Party, encodePlaylistShareCode, decodePlaylistShareCode } from './party.js';
import {
  audio, seekTo, playQueue, playCurrentTrack, playNextInQueue, nextTrack,
  startMyWave, toggleLike, cacheTrackOffline
} from './player.js';

function renderCollageHtml(tracks, fallbackIcon) {
  const covers = (tracks || []).map(t => t.cover).filter(c => c && !c.startsWith('data:'));
  if (!covers.length) return fallbackIcon;
  const four = [0, 1, 2, 3].map(i => covers[i % covers.length]);
  return `<div class="collage-2x2">${four.map(c => `<img src="${escAttr(c)}" loading="lazy" onerror="this.src='${DEFAULT_COVER}'">`).join('')}</div>`;
}

export function updateProfileAndGreeting() {
  const tgUser = tg && tg.initDataUnsafe && tg.initDataUnsafe.user ? tg.initDataUnsafe.user : null;
  const displayName = tgUser
    ? (tgUser.first_name || tgUser.username || 'Пользователь')
    : (state.settings.userName || 'Hait1');
  const handle = tgUser && tgUser.username ? '@' + tgUser.username : getSyncPlatformText();

  document.getElementById('profileName').textContent = displayName;
  document.getElementById('syncLabel').textContent = handle;
  const av = document.getElementById('profileAvatar');
  if (tgUser && tgUser.photo_url) {
    av.innerHTML = `<img src="${escAttr(tgUser.photo_url)}" alt="">`;
  } else {
    av.textContent = displayName.charAt(0).toUpperCase();
  }

  const h = new Date().getHours();
  const greet = h < 6 ? 'Доброй ночи' : h < 12 ? 'Доброе утро' : h < 18 ? 'Добрый день' : 'Добрый вечер';
  document.getElementById('greetingText').textContent = `${greet}, ${displayName}`;
}

export function switchView(view) {
  state.activeView = view;
  document.querySelectorAll('.nav-item[data-view]').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  document.querySelectorAll('.mnav-btn[data-view]').forEach(b => b.classList.toggle('active', b.dataset.view === view));

  document.getElementById('viewHome').classList.toggle('hidden', view !== 'home');
  document.getElementById('viewSearch').classList.toggle('hidden', view !== 'search');
  document.getElementById('viewDetail').classList.toggle('hidden', view !== 'detail');
  document.getElementById('viewRadio').classList.toggle('hidden', view !== 'radio');
  document.getElementById('viewLibrary').classList.toggle('hidden', view !== 'library' && view !== 'history');
  document.getElementById('viewMobileQueue').classList.toggle('hidden', view !== 'queue');

  if (view === 'history') {
    state.activeLibTab = 'history';
    state.activePlaylistId = null;
    renderLibrary();
  } else if (view === 'library') {
    state.activePlaylistId = null;
    renderLibrary();
  } else if (view === 'search') {
    renderSearchHistory();
    renderSearchResults();
  } else if (view === 'detail') {
    renderDetailView();
  } else if (view === 'radio') {
    renderRadioView();
  } else if (view === 'queue') {
    renderRightPanel();
  }
  document.getElementById('mainScroll').scrollTop = 0;
}

export function updatePlayerUI() {
  const tr = currentTrack();
  const cover = tr ? (tr.cover || DEFAULT_COVER) : DEFAULT_COVER;
  const title = tr ? tr.title : 'Hait1Music';
  const artist = tr ? tr.artist : 'Выбери трек или включи волну';
  const liked = tr ? isLiked(tr.id) : false;
  const cached = tr ? OfflineCache.has(tr.id) : false;
  const playSvg = state.isLoadingTrack
    ? '<circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2.5" stroke-dasharray="32 16"/>'
    : (state.isPlaying ? ICON_PAUSE : ICON_PLAY);

  document.getElementById('barCover').src = cover;
  document.getElementById('barTitle').textContent = title;
  document.getElementById('barArtist').textContent = artist;
  document.getElementById('barPlayIcon').innerHTML = playSvg;
  document.getElementById('btnLike').classList.toggle('liked', liked);
  document.getElementById('btnShuffle').classList.toggle('active', state.shuffle);
  document.getElementById('btnRepeat').classList.toggle('active', state.repeatMode > 0);
  document.getElementById('btnRepeat').classList.toggle('repeat-one', state.repeatMode === 2);
  document.getElementById('btnCacheCurrent').classList.toggle('active', cached);

  const activeSrc = state.activeAudioSource || (cached ? 'offline' : (tr?.source || ''));
  const srcShort = activeSrc === 'soundcloud' ? 'SC' : activeSrc === 'youtube' ? 'YT' : activeSrc === 'offline' ? 'OFF' : activeSrc === 'audius' ? 'AU' : 'SC';
  const srcFull = activeSrc === 'soundcloud' ? 'SOUNDCLOUD' : activeSrc === 'youtube' ? 'YOUTUBE' : activeSrc === 'offline' ? 'OFFLINE' : (tr ? tr.source.toUpperCase() : '');

  for (const btnId of ['btnToggleSource', 'btnFsToggleSource']) {
    const b = document.getElementById(btnId);
    if (b) {
      b.textContent = srcShort;
      b.classList.toggle('is-sc', activeSrc === 'soundcloud');
      b.classList.toggle('is-yt', activeSrc === 'youtube');
      b.title = activeSrc === 'soundcloud'
        ? 'Источник: SoundCloud (EQ) — нажми, чтобы переключить на YouTube'
        : 'Источник: YouTube — нажми, чтобы переключить на SoundCloud (EQ)';
    }
  }

  document.getElementById('rightCover').src = cover;
  document.getElementById('rightTitle').textContent = tr ? tr.title : 'Ничего не играет';
  document.getElementById('rightArtist').textContent = tr ? tr.artist : 'Запусти «Мою волну»';
  document.getElementById('rightSourceTag').textContent = tr ? srcFull : '';
  document.getElementById('rightEqBars').classList.toggle('paused', !state.isPlaying);

  document.getElementById('wavePlayIcon').innerHTML = (state.waveActive && state.isPlaying) ? ICON_PAUSE : ICON_PLAY;

  const mini = document.getElementById('mobileMiniPlayer');
  mini.classList.toggle('has-track', !!tr);
  document.getElementById('miniCover').src = cover;
  document.getElementById('miniTitle').textContent = title;
  document.getElementById('miniArtist').textContent = artist;
  document.getElementById('miniPlayIcon').innerHTML = playSvg;
  document.getElementById('miniLikeBtn').classList.toggle('liked', liked);

  document.getElementById('fsCover').src = cover;
  document.getElementById('fsTitle').textContent = title;
  document.getElementById('fsArtist').textContent = artist;
  document.getElementById('fsPlayIcon').innerHTML = playSvg;
  document.getElementById('fsLikeBtn').classList.toggle('liked', liked);
  document.getElementById('fsShuffleBtn').classList.toggle('active', state.shuffle);
  document.getElementById('fsRepeatBtn').classList.toggle('active', state.repeatMode > 0);
  document.getElementById('fsRepeatBtn').classList.toggle('repeat-one', state.repeatMode === 2);
  document.getElementById('fsModeLabel').textContent = state.waveActive ? 'Моя волна' : 'Очередь';
  document.getElementById('fsSourceLabel').textContent = tr ? `${srcFull} • Hait1Music` : 'Hait1Music';
}

export function updateHomeWidgets() {
  document.getElementById('quickLikedCount').textContent = `${state.liked.length} треков`;
  document.getElementById('quickRepeatCount').textContent = state.history.length ? `${state.history.length} недавних` : 'Твои частые треки';

  document.getElementById('quickDailyArt').innerHTML = renderCollageHtml([...state.liked, ...state.history], '✦');
  document.getElementById('quickRepeatArt').innerHTML = renderCollageHtml(state.history.length ? state.history : state.liked, '↻');

  const fourthTitle = document.getElementById('quickFourthTitle');
  const fourthSub = document.getElementById('quickFourthSub');
  const fourthArt = document.getElementById('quickFourthArt');
  if (state.playlists.length) {
    const pl = state.playlists[0];
    fourthTitle.textContent = pl.name;
    fourthSub.textContent = `${pl.tracks.length} треков`;
    fourthArt.innerHTML = renderCollageHtml(pl.tracks, '♫');
  } else {
    fourthTitle.textContent = 'Тренды сейчас';
    fourthSub.textContent = 'Свежий поток дня';
    fourthArt.innerHTML = '🔥';
  }

  renderSidebarPlaylists();
  renderCurated();
}

export function renderCurated() {
  const grid = document.getElementById('curatedGrid');
  grid.innerHTML = CURATED_MIXES.map(m => {
    let coverInner = `<div class="mix-cover-icon">${m.icon}</div><div class="mix-cover-badge">Подборка</div>`;
    const pool = m.useLikedCollage ? state.liked : m.useHistoryCollage ? [...state.liked, ...state.history] : [];
    if (pool.length) {
      coverInner = `${renderCollageHtml(pool, m.icon)}<div style="position:absolute;inset:0;background:linear-gradient(180deg,transparent 55%,rgba(11,12,21,0.72) 100%);"></div>`;
    }
    return `
      <div class="mix-card" data-mix="${m.id}">
        <div class="mix-cover" style="background:${m.grad};padding:${pool.length ? '0' : '11px'};">
          ${coverInner}
          <div class="mix-play-hover">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.14v14l11-7-11-7z"/></svg>
          </div>
        </div>
        <div class="mix-title">${escHtml(m.title)}</div>
        <div class="mix-desc">${escHtml(m.desc)}</div>
      </div>
    `;
  }).join('');

  grid.querySelectorAll('.mix-card').forEach(card => {
    card.addEventListener('click', async () => {
      const mix = CURATED_MIXES.find(m => m.id === card.dataset.mix);
      if (!mix) return;
      if (mix.query === '__WAVE__') return startMyWave();
      if (mix.query === '__HISTORY__') {
        if (state.history.length) return playQueue(state.history, 0, false);
        return startMyWave();
      }
      showToast(`Загружаю «${mix.title}»...`);
      const res = await Engine.search(mix.query);
      if (res.length) playQueue(res, 0, true, mix.title);
      else showToast('Не удалось загрузить подборку');
    });
  });
}

function getSourceBadgeHtml(tr) {
  if (tr.source === 'soundcloud') return '<span class="src-badge sc">SC</span>';
  if (tr.source === 'radio') return '<span class="src-badge radio">LIVE</span>';
  if (tr.source === 'catalog') return '<span class="src-badge catalog">КАТАЛОГ</span>';
  if (tr.source === 'audius') return '<span class="src-badge">AUDIUS</span>';
  if (tr.subSource === 'yt-video') return '<span class="src-badge yt-vid">YT</span>';
  return '<span class="src-badge">YTM</span>';
}

function renderTrackRow(tr, idx, options = {}) {
  const curr = currentTrack();
  const playing = curr && curr.id === tr.id;
  const liked = isLiked(tr.id);
  const cached = OfflineCache.has(tr.id);
  return `
    <div class="track-row ${playing ? 'playing' : ''}" data-idx="${idx}">
      <div class="track-cover-wrap">
        <img src="${escAttr(tr.cover || DEFAULT_COVER)}" loading="lazy" onerror="this.src='${DEFAULT_COVER}'">
      </div>
      <div class="track-meta">
        <div class="track-title">${escHtml(tr.title)}</div>
        <div class="track-artist">
          <span class="artist-link" data-artist-q="${escAttr(tr.artist)}" title="Найти треки артиста">${escHtml(tr.artist)}</span>
          ${getSourceBadgeHtml(tr)}
          ${tr.isExplicit ? '<span class="src-badge" title="Explicit">E</span>' : ''}
          ${cached ? '<span class="cached-badge">ОФЛАЙН</span>' : ''}
        </div>
      </div>
      <div class="track-actions">
        <button class="ctrl-btn" data-act="playnext" data-idx="${idx}" title="Играть следующим">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M5 4l10 8-10 8V4zM19 5v14"/></svg>
        </button>
        <button class="ctrl-btn ${cached ? 'active' : ''}" data-act="cache" data-idx="${idx}" title="Сохранить в офлайн">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3v12m0 0-4-4m4 4 4-4M4 19h16"/></svg>
        </button>
        <button class="ctrl-btn ${liked ? 'liked' : ''}" data-act="like" data-idx="${idx}" title="Нравится">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="${liked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2"><path d="M12 21s-7-4.6-9.3-8.6C.8 9.2 2.4 5 6.2 5c2.2 0 3.7 1.2 4.8 2.6C12.1 6.2 13.6 5 15.8 5c3.8 0 5.4 4.2 3.5 7.4C19 16.4 12 21 12 21z"/></svg>
        </button>
        <button class="ctrl-btn" data-act="addpl" data-idx="${idx}" title="В плейлист">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14"/></svg>
        </button>
        ${options.removable ? `<button class="ctrl-btn" data-act="remove" data-idx="${idx}" title="Удалить">&times;</button>` : ''}
      </div>
      <div class="track-dur">${fmtTime(tr.duration)}</div>
    </div>
  `;
}

function bindTrackListEvents(container, tracks, onRemove) {
  container.querySelectorAll('.track-row').forEach(row => {
    row.addEventListener('click', (e) => {
      const artistEl = e.target.closest('.artist-link');
      if (artistEl && artistEl.dataset.artistQ && !tracks[Number(row.dataset.idx)]?.isRadio) {
        e.stopPropagation();
        const aq = artistEl.dataset.artistQ;
        document.getElementById('searchInput').value = aq;
        performSearch(aq, 'all');
        return;
      }
      const btn = e.target.closest('button[data-act]');
      const idx = Number(row.dataset.idx);
      const tr = tracks[idx];
      if (!tr) return;
      if (btn) {
        e.stopPropagation();
        const act = btn.dataset.act;
        if (act === 'like') toggleLike(tr);
        else if (act === 'addpl') openPlaylistModal(tr);
        else if (act === 'playnext') playNextInQueue(tr);
        else if (act === 'cache') cacheTrackOffline(tr);
        else if (act === 'remove' && onRemove) onRemove(idx);
        return;
      }
      playQueue(tracks, idx, false);
    });
  });
}

export function renderSearchHistory() {
  const row = document.getElementById('searchHistoryRow');
  if (!row) return;
  if (!state.searchHistory.length) {
    row.innerHTML = '';
    return;
  }
  row.innerHTML = state.searchHistory.map(q =>
    `<button class="history-chip" data-hq="${escAttr(q)}">⏱ ${escHtml(q)}</button>`
  ).join('') + `<button class="history-chip" id="btnClearSearchHist" title="Очистить историю">✕</button>`;

  row.querySelectorAll('[data-hq]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.getElementById('searchInput').value = btn.dataset.hq;
      performSearch(btn.dataset.hq);
    });
  });
  const clr = document.getElementById('btnClearSearchHist');
  if (clr) {
    clr.addEventListener('click', () => {
      state.searchHistory = [];
      saveState();
      renderSearchHistory();
    });
  }
}

export function renderSearchChips() {
  const box = document.getElementById('searchChips');
  box.innerHTML = SEARCH_CHIPS.map(c => `<button class="chip" data-q="${escAttr(c)}">${escHtml(c)}</button>`).join('');
  box.querySelectorAll('.chip').forEach(btn => {
    btn.addEventListener('click', () => {
      document.getElementById('searchInput').value = btn.dataset.q;
      performSearch(btn.dataset.q);
    });
  });
}

let searchAbortId = 0;
export async function performSearch(query, forcedTab = null) {
  const q = (query || '').trim();
  if (forcedTab) state.searchTab = forcedTab;
  state.searchQuery = q;

  document.querySelectorAll('#searchSourceTabs .chip').forEach(c => {
    c.classList.toggle('active', c.dataset.stab === state.searchTab);
  });

  switchView('search');
  const resultsEl = document.getElementById('searchResults');
  const shelfEl = document.getElementById('searchCatalogShelf');
  const heading = document.getElementById('searchHeading');
  const meta = document.getElementById('searchMeta');

  if (!q) {
    heading.textContent = 'Поиск музыки';
    meta.textContent = '';
    shelfEl.innerHTML = '';
    resultsEl.innerHTML = '<div class="empty-state">Введи название трека, артиста, альбома или вставь ссылку на YouTube / плейлист.</div>';
    return;
  }

  // Save to search history
  if (!/^https?:\/\//i.test(q)) {
    state.searchHistory = [q, ...state.searchHistory.filter(x => x.toLowerCase() !== q.toLowerCase())].slice(0, 10);
    saveState();
    renderSearchHistory();
  }

  const myId = ++searchAbortId;
  heading.textContent = `Результаты: «${q}»`;
  meta.innerHTML = '<span class="spinner"></span>';
  shelfEl.innerHTML = '';
  resultsEl.innerHTML = '<div class="empty-state"><span class="spinner"></span><br><br>Ищу по всем библиотекам...</div>';

  const tab = state.searchTab || 'all';
  const needCatalog = (tab === 'all' || tab === 'catalog') && !/^https?:\/\//i.test(q);
  const needTracks = tab !== 'catalog';

  const [tracks, catalog] = await Promise.all([
    needTracks ? Engine.search(q, tab) : Promise.resolve([]),
    needCatalog ? Catalog.searchArtistsAndAlbums(q) : Promise.resolve({ artists: [], albums: [] })
  ]);

  if (myId !== searchAbortId) return;

  state.searchResults = tracks;
  state.searchArtists = catalog.artists || [];
  state.searchAlbums = catalog.albums || [];

  const totalCount = tracks.length + state.searchArtists.length + state.searchAlbums.length;
  meta.textContent = totalCount
    ? `${tracks.length} треков • ${Engine.lastWorkingLabel}`
    : (tab === 'soundcloud' && Engine.lastScError === 'blocked' ? 'SoundCloud заблокирован провайдером' : 'Ничего не найдено');
  renderSearchResults();
}

export function renderSearchResults() {
  const resultsEl = document.getElementById('searchResults');
  const shelfEl = document.getElementById('searchCatalogShelf');

  if (!state.searchQuery) {
    shelfEl.innerHTML = '';
    resultsEl.innerHTML = '<div class="empty-state">Введи название трека, артиста или выбери жанр выше.</div>';
    return;
  }

  // Render Artists & Albums shelf (on 'all' and 'catalog' tabs)
  let shelfHtml = '';
  if ((state.searchTab === 'all' || state.searchTab === 'catalog') && state.searchArtists.length) {
    const list = state.searchTab === 'all' ? state.searchArtists.slice(0, 6) : state.searchArtists;
    shelfHtml += `
      <div class="catalog-shelf-block">
        <div class="catalog-shelf-title">Артисты</div>
        <div class="artists-row">
          ${list.map((a, i) => `
            <div class="artist-card" data-artist-idx="${i}">
              <img class="artist-avatar" src="${escAttr(a.cover || DEFAULT_COVER)}" loading="lazy" onerror="this.src='${DEFAULT_COVER}'">
              <div class="artist-card-name">${escHtml(a.name)}</div>
              <div class="artist-card-sub">Артист</div>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }

  if ((state.searchTab === 'all' || state.searchTab === 'catalog') && state.searchAlbums.length) {
    const list = state.searchTab === 'all' ? state.searchAlbums.slice(0, 6) : state.searchAlbums;
    shelfHtml += `
      <div class="catalog-shelf-block">
        <div class="catalog-shelf-title">Альбомы</div>
        <div class="cards-row">
          ${list.map((al, i) => `
            <div class="mix-card" data-album-idx="${i}">
              <div class="mix-cover" style="padding:0;">
                <img src="${escAttr(al.cover || DEFAULT_COVER)}" style="width:100%;height:100%;object-fit:cover;" loading="lazy" onerror="this.src='${DEFAULT_COVER}'">
              </div>
              <div class="mix-title">${escHtml(al.title)}</div>
              <div class="mix-desc">${escHtml(al.artist)}</div>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }

  shelfEl.innerHTML = shelfHtml;
  shelfEl.querySelectorAll('[data-artist-idx]').forEach(el => {
    el.addEventListener('click', () => openArtistDetail(state.searchArtists[Number(el.dataset.artistIdx)]));
  });
  shelfEl.querySelectorAll('[data-album-idx]').forEach(el => {
    el.addEventListener('click', () => openAlbumDetail(state.searchAlbums[Number(el.dataset.albumIdx)]));
  });

  if (state.searchTab === 'catalog') {
    resultsEl.innerHTML = shelfHtml ? '' : '<div class="empty-state">Артисты и альбомы по запросу не найдены.</div>';
    return;
  }

  if (!state.searchResults.length) {
    if (state.searchTab === 'soundcloud' && Engine.lastScError === 'blocked') {
      resultsEl.innerHTML = '<div class="empty-state">SoundCloud не отвечает (скорее всего, заблокирован у провайдера без VPN). Переключись на вкладку «Все» или «YouTube Видео».</div>';
    } else {
      resultsEl.innerHTML = '<div class="empty-state">Ничего не найдено. Попробуй вкладку «YouTube Видео» или другой запрос.</div>';
    }
    return;
  }

  resultsEl.innerHTML = (shelfHtml ? '<div class="catalog-shelf-title" style="margin-bottom:8px;">Треки</div>' : '') +
    state.searchResults.map((t, i) => renderTrackRow(t, i)).join('');
  bindTrackListEvents(resultsEl, state.searchResults);
}

/* ===== ARTIST & ALBUM DETAIL VIEWS ===== */
export async function openArtistDetail(artist) {
  if (!artist) return;
  state.detailView = {
    type: 'artist',
    title: artist.name,
    subtitle: 'Загружаю треки и альбомы...',
    cover: artist.cover,
    tracks: [],
    albums: [],
    loading: true
  };
  switchView('detail');
  const data = await Catalog.fetchArtistDetails(artist);
  if (state.detailView?.title !== artist.name) return;
  state.detailView.tracks = data.tracks || [];
  state.detailView.albums = data.albums || [];
  state.detailView.subtitle = `${state.detailView.tracks.length} популярных треков • ${state.detailView.albums.length} альбомов`;
  state.detailView.loading = false;
  renderDetailView();
}

export async function openAlbumDetail(album) {
  if (!album) return;
  state.detailView = {
    type: 'album',
    title: album.title,
    subtitle: album.artist || 'Альбом',
    cover: album.cover,
    tracks: [],
    albums: [],
    loading: true
  };
  switchView('detail');
  const data = await Catalog.fetchAlbumDetails(album);
  if (state.detailView?.title !== album.title) return;
  state.detailView.tracks = data.tracks || [];
  state.detailView.subtitle = `${album.artist || ''}${data.releaseDate ? ' • ' + data.releaseDate.slice(0, 4) : ''} • ${state.detailView.tracks.length} треков`;
  state.detailView.loading = false;
  renderDetailView();
}

export function renderDetailView() {
  const box = document.getElementById('detailContent');
  const d = state.detailView;
  if (!box || !d) return;

  box.innerHTML = `
    <div style="margin-bottom:12px;">
      <button class="btn-secondary" id="btnDetailBack">← Назад к поиску</button>
    </div>
    <div class="detail-hero">
      <img class="detail-cover ${d.type === 'artist' ? 'round' : ''}" src="${escAttr(d.cover || DEFAULT_COVER)}" onerror="this.src='${DEFAULT_COVER}'">
      <div class="detail-meta">
        <div class="detail-type">${d.type === 'artist' ? 'Артист' : 'Альбом'}</div>
        <div class="detail-title">${escHtml(d.title)}</div>
        <div class="detail-sub">${escHtml(d.subtitle)}</div>
        <div class="detail-actions">
          <button class="btn-primary" id="btnDetailPlayAll">▶ Слушать всё</button>
          <button class="btn-secondary" id="btnDetailSearchYt">Искать на YouTube</button>
        </div>
      </div>
    </div>
    ${d.loading ? '<div class="empty-state"><span class="spinner"></span><br><br>Загружаю каталог...</div>' : `
      <div class="catalog-shelf-title" style="margin-bottom:8px;">${d.type === 'artist' ? 'Популярные треки' : 'Треклист'}</div>
      <div class="track-list" id="detailTracksBox">
        ${d.tracks.length ? d.tracks.map((t, i) => renderTrackRow(t, i)).join('') : '<div class="empty-state">Треки не найдены</div>'}
      </div>
      ${d.albums.length ? `
        <div class="catalog-shelf-title" style="margin:20px 0 10px;">Альбомы и релизы</div>
        <div class="cards-row" id="detailAlbumsBox">
          ${d.albums.map((al, i) => `
            <div class="mix-card" data-dalb="${i}">
              <div class="mix-cover" style="padding:0;">
                <img src="${escAttr(al.cover || DEFAULT_COVER)}" style="width:100%;height:100%;object-fit:cover;" loading="lazy" onerror="this.src='${DEFAULT_COVER}'">
              </div>
              <div class="mix-title">${escHtml(al.title)}</div>
              <div class="mix-desc">${escHtml(al.releaseDate ? al.releaseDate.slice(0, 4) : al.artist)}</div>
            </div>
          `).join('')}
        </div>
      ` : ''}
    `}
  `;

  document.getElementById('btnDetailBack').onclick = () => switchView('search');
  document.getElementById('btnDetailPlayAll').onclick = () => {
    if (d.tracks.length) playQueue(d.tracks, 0, false);
  };
  document.getElementById('btnDetailSearchYt').onclick = () => {
    document.getElementById('searchInput').value = d.title;
    performSearch(d.title, 'yt');
  };
  if (!d.loading && d.tracks.length) {
    bindTrackListEvents(document.getElementById('detailTracksBox'), d.tracks);
  }
  box.querySelectorAll('[data-dalb]').forEach(el => {
    el.addEventListener('click', () => openAlbumDetail(d.albums[Number(el.dataset.dalb)]));
  });
}

/* ===== ONLINE RADIO VIEW ===== */
export async function renderRadioView(forceLoad = false) {
  const tagsBox = document.getElementById('radioTagChips');
  const resBox = document.getElementById('radioResults');
  if (!tagsBox || !resBox) return;

  tagsBox.innerHTML = RADIO_TAGS.map(t =>
    `<button class="chip ${state.radioTag === t.id ? 'active' : ''}" data-rtag="${escAttr(t.id)}">${escHtml(t.label)}</button>`
  ).join('');

  tagsBox.querySelectorAll('[data-rtag]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.radioTag = btn.dataset.rtag;
      renderRadioView(true);
    });
  });

  if (forceLoad || !state.radioStations.length) {
    resBox.innerHTML = '<div class="empty-state"><span class="spinner"></span><br><br>Подключаю живые радиостанции...</div>';
    state.radioStations = await Catalog.fetchRadioStations(state.radioTag);
  }

  if (!state.radioStations.length) {
    resBox.innerHTML = '<div class="empty-state">Не удалось загрузить станции. Попробуй другой жанр.</div>';
    return;
  }

  resBox.innerHTML = state.radioStations.map((st, i) => renderTrackRow(st, i)).join('');
  bindTrackListEvents(resBox, state.radioStations);
}

export function renderSidebarPlaylists() {
  const box = document.getElementById('sidebarPlaylists');
  const items = [
    { id: '__liked__', name: 'Любимое', thumb: '♥', cover: '' },
    ...state.playlists.map(p => ({ id: p.id, name: p.name, thumb: '♫', cover: p.tracks[0]?.cover || '' }))
  ];
  box.innerHTML = items.map(p => `
    <button class="pl-item ${state.activePlaylistId === p.id ? 'active' : ''}" data-plid="${escAttr(p.id)}">
      <div class="pl-thumb">${p.cover && !p.cover.startsWith('data:') ? `<img src="${escAttr(p.cover)}" alt="">` : p.thumb}</div>
      <div class="pl-name">${escHtml(p.name)}</div>
    </button>
  `).join('');

  box.querySelectorAll('.pl-item').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.plid;
      if (id === '__liked__') { state.activeLibTab = 'liked'; state.activePlaylistId = null; }
      else { state.activeLibTab = 'playlists'; state.activePlaylistId = id; }
      switchView('library');
    });
  });
}

export async function renderLibrary() {
  document.querySelectorAll('#libraryTabs .chip').forEach(c => {
    c.classList.toggle('active', c.dataset.libtab === state.activeLibTab);
  });

  const content = document.getElementById('libraryContent');
  const titleEl = document.getElementById('libraryTitle');
  const playAllBtn = document.getElementById('btnLibPlayAll');

  if (state.activePlaylistId) {
    const pl = state.playlists.find(p => p.id === state.activePlaylistId);
    if (!pl) { state.activePlaylistId = null; return renderLibrary(); }
    titleEl.textContent = pl.name;
    playAllBtn.onclick = () => playQueue(pl.tracks, 0, false);
    content.innerHTML = `
      <div style="display:flex;gap:8px;margin-bottom:12px;flex-wrap:wrap;">
        <button class="btn-secondary" id="btnBackToPls">← Все плейлисты</button>
        <button class="btn-secondary" id="btnRenamePl">Переименовать</button>
        <button class="btn-secondary" id="btnSharePl">Поделиться с кентом</button>
        <button class="btn-danger" id="btnDeletePl">Удалить</button>
      </div>
      <div class="track-list" id="plTracksBox">
        ${pl.tracks.length ? pl.tracks.map((t, i) => renderTrackRow(t, i, { removable: true })).join('') : '<div class="empty-state">Плейлист пока пуст. Нажми «+» на любом треке, чтобы добавить его сюда.</div>'}
      </div>
    `;
    document.getElementById('btnBackToPls').onclick = () => { state.activePlaylistId = null; renderLibrary(); };
    document.getElementById('btnRenamePl').onclick = () => openCreatePlaylistModal(pl);
    document.getElementById('btnSharePl').onclick = async () => {
      const code = encodePlaylistShareCode(pl);
      try {
        await navigator.clipboard.writeText(code);
        showToast('Код плейлиста скопирован! Скинь его кенту в чат.');
      } catch (_) {
        showToast('Не удалось скопировать в буфер');
      }
    };
    document.getElementById('btnDeletePl').onclick = () => {
      state.playlists = state.playlists.filter(p => p.id !== pl.id);
      state.activePlaylistId = null;
      saveState();
      updateHomeWidgets();
      renderLibrary();
      showToast('Плейлист удалён');
    };
    bindTrackListEvents(document.getElementById('plTracksBox'), pl.tracks, (idx) => {
      pl.tracks.splice(idx, 1);
      saveState();
      updateHomeWidgets();
      renderLibrary();
    });
    return;
  }

  if (state.activeLibTab === 'liked') {
    titleEl.textContent = `Любимое (${state.liked.length})`;
    playAllBtn.onclick = () => playQueue(state.liked, 0, false);
    content.innerHTML = state.liked.length
      ? `<div class="track-list">${state.liked.map((t, i) => renderTrackRow(t, i)).join('')}</div>`
      : '<div class="empty-state">Пока нет любимых треков. Ставь ♥ понравившимся композициям — на их основе строится «Моя волна».</div>';
    bindTrackListEvents(content, state.liked);
  } else if (state.activeLibTab === 'offline') {
    const offlineTracks = await OfflineCache.listTracks();
    titleEl.textContent = `Офлайн-кэш (${offlineTracks.length})`;
    playAllBtn.onclick = () => playQueue(offlineTracks, 0, false);
    content.innerHTML = offlineTracks.length
      ? `<div class="track-list">${offlineTracks.map((t, i) => renderTrackRow(t, i, { removable: true })).join('')}</div>`
      : '<div class="empty-state">Офлайн-треков пока нет. Нажми ⬇ на любом треке, чтобы слушать его без интернета.</div>';
    bindTrackListEvents(content, offlineTracks, async (idx) => {
      await OfflineCache.removeTrack(offlineTracks[idx].id);
      showToast('Удалено из офлайн-кэша');
      renderLibrary();
    });
  } else if (state.activeLibTab === 'history') {
    titleEl.textContent = `История (${state.history.length})`;
    playAllBtn.onclick = () => playQueue(state.history, 0, false);
    content.innerHTML = state.history.length
      ? `<div class="track-list">${state.history.map((t, i) => renderTrackRow(t, i)).join('')}</div>`
      : '<div class="empty-state">История прослушиваний пока пуста.</div>';
    bindTrackListEvents(content, state.history);
  } else if (state.activeLibTab === 'playlists') {
    titleEl.textContent = `Плейлисты (${state.playlists.length})`;
    playAllBtn.onclick = () => playQueue(state.playlists.flatMap(p => p.tracks), 0, false);
    if (!state.playlists.length) {
      content.innerHTML = '<div class="empty-state">Плейлистов пока нет. Нажми «+ Плейлист», чтобы создать или импортировать из YouTube.</div>';
    } else {
      content.innerHTML = `<div class="cards-row">${state.playlists.map(p => `
        <div class="mix-card" data-openpl="${escAttr(p.id)}">
          <div class="mix-cover" style="background:linear-gradient(135deg,#2e1065,#1e3a8a);padding:${p.tracks.length ? '0' : '11px'};">
            ${p.tracks.length ? renderCollageHtml(p.tracks, '♫') : '<div class="mix-cover-icon">♫</div>'}
          </div>
          <div class="mix-title">${escHtml(p.name)}</div>
          <div class="mix-desc">${p.tracks.length} треков</div>
        </div>
      `).join('')}</div>`;
      content.querySelectorAll('[data-openpl]').forEach(el => {
        el.addEventListener('click', () => { state.activePlaylistId = el.dataset.openpl; renderLibrary(); });
      });
    }
  } else if (state.activeLibTab === 'disliked') {
    titleEl.textContent = `Скрытые треки (${state.disliked.length})`;
    playAllBtn.onclick = () => showToast('Скрытые треки не проигрываются');
    content.innerHTML = state.disliked.length
      ? `<div style="margin-bottom:12px;"><button class="btn-secondary" id="btnClearDisliked">Очистить чёрный список (${state.disliked.length})</button></div>
         <div class="empty-state" style="text-align:left;padding:12px;">Эти треки пропускаются в «Моей волне»:<br><small style="color:var(--text-muted);word-break:break-all;">${escHtml(state.disliked.join(', '))}</small></div>`
      : '<div class="empty-state">Скрытых треков нет.</div>';
    const clr = document.getElementById('btnClearDisliked');
    if (clr) clr.onclick = () => { state.disliked = []; saveState(); renderLibrary(); showToast('Список дизлайков очищен'); };
  }
}

function buildRightHtml(tab) {
  if (tab === 'queue') {
    if (!state.queue.length) return '<div class="empty-state">Очередь пуста. Запусти «Мою волну» или найди трек.</div>';
    const filter = (state.queueFilter || '').trim().toLowerCase();
    const rows = state.queue
      .map((tr, i) => ({ tr, i }))
      .filter(({ tr, i }) => {
        if (i === state.currentIndex && !filter) return false;
        if (!filter) return true;
        return tr.title.toLowerCase().includes(filter) || tr.artist.toLowerCase().includes(filter);
      });

    if (!rows.length) return '<div class="empty-state">В очереди больше нет треков.</div>';

    return rows.map(({ tr, i }) => {
      const isCurr = i === state.currentIndex;
      const isPrefetched = Engine.streamCache.has(tr.id) || OfflineCache.has(tr.id);
      return `
        <div class="q-row ${isCurr ? 'playing' : ''}" data-qidx="${i}" draggable="true">
          <img class="q-cover" src="${escAttr(tr.cover || DEFAULT_COVER)}" loading="lazy" onerror="this.src='${DEFAULT_COVER}'">
          <div class="track-meta">
            <div class="track-title">${isPrefetched ? '<span class="prefetch-dot" title="Готово к мгновенному старту"></span>' : ''}${escHtml(tr.title)}</div>
            <div class="track-artist">${escHtml(tr.artist)}</div>
          </div>
          <div class="q-right-meta">
            <span>${fmtTime(tr.duration)}</span>
            <button class="icon-btn-sm q-del" data-qdel="${i}" title="Убрать">&times;</button>
          </div>
        </div>
      `;
    }).join('');
  }

  if (tab === 'lyrics') {
    if (!currentTrack()) return '<div class="empty-state">Включи трек, чтобы увидеть текст.</div>';
    if (state.lyrics.loading) return '<div class="empty-state"><span class="spinner"></span><br><br>Ищу текст песни...</div>';
    if (state.lyrics.synced.length) {
      return `<div class="lyrics-box">${state.lyrics.synced.map((l, i) => `<div class="lyrics-line" data-ltime="${l.time}" data-lidx="${i}">${escHtml(l.text)}</div>`).join('')}</div>`;
    }
    if (state.lyrics.plain) return `<div class="lyrics-box">${escHtml(state.lyrics.plain)}</div>`;
    return '<div class="empty-state">Текст для этого трека не найден в базе LRCLIB.</div>';
  }

  if (tab === 'similar') {
    if (!currentTrack()) return '<div class="empty-state">Включи трек, чтобы увидеть похожие.</div>';
    if (!state.similarTracks.length) return '<div class="empty-state">Подбираю похожие композиции...</div>';
    return state.similarTracks.map((tr, i) => `
      <div class="q-row" data-sidx="${i}">
        <img class="q-cover" src="${escAttr(tr.cover || DEFAULT_COVER)}" loading="lazy" onerror="this.src='${DEFAULT_COVER}'">
        <div class="track-meta">
          <div class="track-title">${escHtml(tr.title)}</div>
          <div class="track-artist">${escHtml(tr.artist)}</div>
        </div>
        <div class="q-right-meta">
          <span>${fmtTime(tr.duration)}</span>
          <button class="icon-btn-sm" data-sadd="${i}" title="В очередь">+</button>
        </div>
      </div>
    `).join('');
  }
  return '';
}

let draggedQueueIdx = null;

function bindRightInteractions(container, tab) {
  if (tab === 'queue') {
    container.querySelectorAll('.q-row').forEach(row => {
      const idx = Number(row.dataset.qidx);
      row.addEventListener('click', (e) => {
        const del = e.target.closest('[data-qdel]');
        if (del) {
          e.stopPropagation();
          if (idx === state.currentIndex) return nextTrack();
          state.queue.splice(idx, 1);
          if (idx < state.currentIndex) state.currentIndex--;
          renderRightPanel();
          return;
        }
        state.currentIndex = idx;
        playCurrentTrack();
      });

      // Drag and drop queue reorder
      row.addEventListener('dragstart', () => {
        draggedQueueIdx = idx;
        row.classList.add('dragging');
      });
      row.addEventListener('dragend', () => {
        draggedQueueIdx = null;
        row.classList.remove('dragging');
        container.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'));
      });
      row.addEventListener('dragover', (e) => {
        e.preventDefault();
        if (draggedQueueIdx !== null && draggedQueueIdx !== idx) row.classList.add('drag-over');
      });
      row.addEventListener('dragleave', () => row.classList.remove('drag-over'));
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        row.classList.remove('drag-over');
        if (draggedQueueIdx === null || draggedQueueIdx === idx) return;
        const currId = currentTrack()?.id;
        const [moved] = state.queue.splice(draggedQueueIdx, 1);
        const target = draggedQueueIdx < idx ? idx - 1 : idx;
        state.queue.splice(target, 0, moved);
        if (currId) state.currentIndex = state.queue.findIndex(t => t.id === currId);
        renderRightPanel();
      });
    });
  } else if (tab === 'lyrics') {
    container.querySelectorAll('.lyrics-line[data-ltime]').forEach(el => {
      el.addEventListener('click', () => {
        const t = parseFloat(el.dataset.ltime);
        if (isFinite(t)) {
          seekTo(t);
        }
      });
    });
  } else if (tab === 'similar') {
    container.querySelectorAll('.q-row[data-sidx]').forEach(row => {
      row.addEventListener('click', (e) => {
        const addBtn = e.target.closest('[data-sadd]');
        const idx = Number(row.dataset.sidx);
        const tr = state.similarTracks[idx];
        if (!tr) return;
        if (addBtn) {
          e.stopPropagation();
          state.queue.push(tr);
          showToast('Добавлено в очередь');
          Engine.prefetchUpcoming(() => renderRightPanel());
          return;
        }
        playQueue(state.similarTracks, idx, true, `Похожие на ${currentTrack()?.title || ''}`);
      });
    });
  }
}

export function renderRightPanel() {
  document.getElementById('queueSearchWrap').classList.toggle('hidden', state.rightTab !== 'queue');
  document.getElementById('rightListLabel').textContent =
    state.rightTab === 'queue' ? 'Далее' : state.rightTab === 'lyrics' ? 'Текст трека' : 'Похожие треки';
  document.getElementById('btnClearQueue').classList.toggle('hidden', state.rightTab !== 'queue');

  const rBox = document.getElementById('rightContent');
  rBox.innerHTML = buildRightHtml(state.rightTab);
  bindRightInteractions(rBox, state.rightTab);

  if (state.activeView === 'queue') {
    const mBox = document.getElementById('mobileRightContent');
    mBox.innerHTML = buildRightHtml(state.rightTab);
    bindRightInteractions(mBox, state.rightTab);
  }

  if (state.fsTab !== 'player') {
    const fsSub = document.getElementById('fsSubpanel');
    fsSub.innerHTML = buildRightHtml(state.fsTab);
    bindRightInteractions(fsSub, state.fsTab);
  }
}

export function highlightSyncedLyric(currSec) {
  let activeIdx = -1;
  for (let i = 0; i < state.lyrics.synced.length; i++) {
    if (currSec >= state.lyrics.synced[i].time) activeIdx = i;
    else break;
  }
  if (activeIdx === state.lyrics.lastActiveIdx) return;
  state.lyrics.lastActiveIdx = activeIdx;

  document.querySelectorAll('.lyrics-line').forEach(el => {
    const isAct = Number(el.dataset.lidx) === activeIdx;
    el.classList.toggle('active', isAct);
    if (isAct) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  });
}

/* ===== PLAYLISTS & MODALS ===== */
export function createPlaylist(name, tracks = []) {
  const clean = (name || '').trim();
  if (!clean) return null;
  const pl = { id: 'pl_' + Date.now(), name: clean, tracks: tracks.map(compactTrack) };
  state.playlists.unshift(pl);
  saveState();
  updateHomeWidgets();
  if (state.activeView === 'library') renderLibrary();
  return pl;
}

export function openCreatePlaylistModal(existingPl = null) {
  state.editingPlaylistId = existingPl ? existingPl.id : null;
  document.getElementById('createPlTitle').textContent = existingPl ? 'Переименовать плейлист' : 'Новый плейлист / Импорт';
  document.getElementById('newPlNameInput').value = existingPl ? existingPl.name : '';
  document.getElementById('importPlUrlInput').value = '';
  document.getElementById('importPlUrlInput').closest('.field').classList.toggle('hidden', !!existingPl);
  document.getElementById('createPlModal').classList.add('open');
  setTimeout(() => document.getElementById('newPlNameInput').focus(), 50);
}

export async function submitCreatePlaylistModal() {
  const name = document.getElementById('newPlNameInput').value.trim();
  const importVal = document.getElementById('importPlUrlInput').value.trim();

  if (state.editingPlaylistId) {
    if (!name) return;
    const pl = state.playlists.find(p => p.id === state.editingPlaylistId);
    if (pl) {
      pl.name = name;
      saveState();
      updateHomeWidgets();
      renderLibrary();
      showToast('Плейлист переименован');
    }
    document.getElementById('createPlModal').classList.remove('open');
    return;
  }

  // Friend share code import
  if (importVal.startsWith('h1m-pl:')) {
    const decoded = decodePlaylistShareCode(importVal);
    if (!decoded) { showToast('Неверный код плейлиста'); return; }
    createPlaylist(name || decoded.name, decoded.tracks);
    document.getElementById('createPlModal').classList.remove('open');
    showToast(`Импортирован «${name || decoded.name}» (${decoded.tracks.length} треков)`);
    return;
  }

  // YouTube playlist URL import
  const plMatch = importVal.match(/[?&]list=([a-zA-Z0-9_-]+)/);
  if (plMatch) {
    showToast('Импортирую плейлист с YouTube...');
    const tracks = await Engine.fetchYouTubePlaylist(plMatch[1]);
    if (!tracks.length) {
      showToast('Не удалось загрузить плейлист (проверь, что он публичный)');
      return;
    }
    createPlaylist(name || 'YouTube Плейлист', tracks);
    document.getElementById('createPlModal').classList.remove('open');
    showToast(`Импортировано ${tracks.length} треков!`);
    return;
  }

  if (!name) {
    showToast('Введи название плейлиста');
    return;
  }
  createPlaylist(name);
  document.getElementById('createPlModal').classList.remove('open');
  showToast(`Плейлист «${name}» создан`);
}

export function openPlaylistModal(track) {
  if (!track) return;
  state.pendingAddTrack = compactTrack(track);
  const list = document.getElementById('plModalList');
  if (!state.playlists.length) {
    list.innerHTML = '<div style="font-size:12.5px;color:var(--text-muted);">Пока нет плейлистов — создай новый ниже.</div>';
  } else {
    list.innerHTML = state.playlists.map(p => `
      <button class="btn-secondary" data-addtopl="${escAttr(p.id)}" style="text-align:left;display:flex;justify-content:space-between;">
        <span>♫ ${escHtml(p.name)}</span>
        <span style="color:var(--text-muted);">${p.tracks.length}</span>
      </button>
    `).join('');
    list.querySelectorAll('[data-addtopl]').forEach(btn => {
      btn.addEventListener('click', () => {
        const pl = state.playlists.find(p => p.id === btn.dataset.addtopl);
        if (pl && state.pendingAddTrack) {
          if (!pl.tracks.some(t => t.id === state.pendingAddTrack.id)) {
            pl.tracks.unshift(state.pendingAddTrack);
            saveState();
            updateHomeWidgets();
            showToast(`Добавлено в «${pl.name}»`);
          } else {
            showToast('Трек уже в этом плейлисте');
          }
        }
        document.getElementById('playlistModal').classList.remove('open');
      });
    });
  }
  document.getElementById('plModalNewName').value = '';
  document.getElementById('playlistModal').classList.add('open');
}

/* ===== EQUALIZER MODAL ===== */
export function renderEqModal() {
  const presetsEl = document.getElementById('eqPresets');
  presetsEl.innerHTML = Object.entries(EQ_PRESETS).map(([key, p]) => `
    <button class="chip ${state.settings.eqPreset === key ? 'active' : ''}" data-eqpreset="${key}">${p.name}</button>
  `).join('');

  presetsEl.querySelectorAll('[data-eqpreset]').forEach(btn => {
    btn.addEventListener('click', () => {
      AudioFX.init(audio);
      AudioFX.applyPreset(btn.dataset.eqpreset);
      renderEqModal();
    });
  });

  const bands = state.settings.eqBands || [0, 0, 0, 0, 0];
  const grid = document.getElementById('eqGrid');
  grid.innerHTML = EQ_LABELS.map((label, i) => `
    <div class="eq-band">
      <div class="eq-db" id="eqDb${i}">${bands[i] > 0 ? '+' : ''}${bands[i]} дБ</div>
      <div class="eq-slider-wrap">
        <input class="eq-slider" type="range" min="-12" max="12" step="1" value="${bands[i]}" data-eqband="${i}">
      </div>
      <div class="eq-freq">${label}</div>
    </div>
  `).join('');

  grid.querySelectorAll('[data-eqband]').forEach(inp => {
    inp.addEventListener('input', () => {
      AudioFX.init(audio);
      const idx = Number(inp.dataset.eqband);
      const val = Number(inp.value);
      AudioFX.setBand(idx, val);
      document.getElementById(`eqDb${idx}`).textContent = `${val > 0 ? '+' : ''}${val} дБ`;
      presetsEl.querySelectorAll('.chip').forEach(c => c.classList.remove('active'));
    });
  });
}

/* ===== PARTY UI ===== */
export function updatePartyUI() {
  const active = Party.isActive();
  const topBtn = document.getElementById('btnPartyTop');
  const topLabel = document.getElementById('partyTopLabel');
  topBtn.classList.toggle('live', active);
  topLabel.textContent = active ? `${Party.roomCode} (${Party.members.length})` : 'Комната';

  document.getElementById('partyDisconnectedView').classList.toggle('hidden', active);
  document.getElementById('partyConnectedView').classList.toggle('hidden', !active);
  if (active) {
    document.getElementById('partyCodeDisplay').textContent = Party.roomCode;
    document.getElementById('partyMembersList').innerHTML = Party.members
      .map(m => `<span class="party-member-chip">${escHtml(m.name)}</span>`).join('');
  }
}

export function openSettingsModal() {
  document.getElementById('cfgUserName').value = state.settings.userName || 'Hait1';
  document.getElementById('cfgPrimarySource').value = state.settings.primarySource || 'auto';
  document.getElementById('cfgDiscordRpc').checked = state.settings.discordRpc !== false;
  document.getElementById('mirrorStatusBox').textContent =
    `Активный движок: ${Engine.lastWorkingLabel}. Платформа: ${getSyncPlatformText()}. Офлайн-треков: ${state.offlineIds.size}.`;
  document.getElementById('settingsModal').classList.add('open');
}
