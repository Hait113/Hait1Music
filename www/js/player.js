import {
  state, saveState, isDisliked, isLiked, currentTrack,
  compactTrack, deduplicateTracks, showToast, fmtTime, WAVE_MOODS
} from './state.js';
import { Engine } from './engine.js';
import { AudioFX } from './audio-fx.js';
import { OfflineCache } from './offline-cache.js';
import { NativeBridge } from './native-bridge.js';
import { Party } from './party.js';
import { YTPlayer } from './yt-player.js';

export const audio = document.getElementById('audioEl');
let failStreak = 0;
let mutedState = false;

export function getPlaybackTime() {
  return YTPlayer.active ? YTPlayer.getCurrentTime() : (audio.currentTime || 0);
}

export function getPlaybackDuration() {
  if (YTPlayer.active) {
    return YTPlayer.getDuration() || (currentTrack()?.duration || 0);
  }
  return isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (currentTrack()?.duration || 0);
}

export function seekTo(sec) {
  const dur = getPlaybackDuration();
  if (!isFinite(sec) || dur <= 0) return;
  const target = Math.max(0, Math.min(sec, dur));
  if (YTPlayer.active) {
    YTPlayer.seekTo(target);
  } else if (isFinite(audio.duration) && audio.duration > 0) {
    audio.currentTime = target;
  }
  updateProgressUI(target, dur);
  syncDiscordPresence(currentTrack());
  Party.broadcastState(playbackRef);
}

export function setVolume(vol0to100) {
  const v = Math.max(0, Math.min(100, Number(vol0to100) || 0));
  mutedState = v === 0;
  audio.volume = v / 100;
  audio.muted = mutedState;
  YTPlayer.setVolume(v);
  YTPlayer.setMuted(mutedState);
}

export function setMuted(isMuted) {
  mutedState = !!isMuted;
  audio.muted = mutedState;
  YTPlayer.setMuted(mutedState);
}

export function isPlaybackMuted() {
  return mutedState;
}

export const playbackRef = {
  get currentTime() { return getPlaybackTime(); }
};

let uiHooks = {
  updatePlayerUI: () => {},
  renderRightPanel: () => {},
  updateHomeWidgets: () => {},
  renderLibrary: () => {},
  renderSearchResults: () => {},
  highlightSyncedLyric: () => {}
};

export function registerUiHooks(hooks) {
  uiHooks = { ...uiHooks, ...hooks };
}

function syncDiscordPresence(track) {
  if (!state.settings.discordRpc) {
    NativeBridge.updateDiscordRpc(null);
    return;
  }
  if (!track) {
    NativeBridge.updateDiscordRpc(null);
    return;
  }
  NativeBridge.updateDiscordRpc({
    title: track.title,
    artist: track.artist,
    cover: track.cover && !track.cover.startsWith('data:') ? track.cover : '',
    isPlaying: state.isPlaying,
    currentTime: getPlaybackTime(),
    duration: getPlaybackDuration(),
    waveActive: state.waveActive
  });
}

export async function playQueue(tracks, startIndex = 0, isWave = false, waveLabel = '') {
  const filtered = tracks.filter(t => t && !isDisliked(t.id));
  if (!filtered.length) {
    showToast('Нет доступных треков');
    return;
  }
  state.queue = filtered;
  state.currentIndex = Math.max(0, Math.min(startIndex, filtered.length - 1));
  state.waveActive = isWave;
  state.waveSeedLabel = waveLabel;
  failStreak = 0;
  await playCurrentTrack();
}

export function playNextInQueue(track) {
  if (!track) return;
  const clean = compactTrack(track);
  if (!state.queue.length) {
    playQueue([clean], 0, false);
    return;
  }
  const insertAt = Math.max(0, state.currentIndex + 1);
  state.queue.splice(insertAt, 0, clean);
  uiHooks.renderRightPanel();
  Engine.prefetchUpcoming(() => uiHooks.renderRightPanel());
  showToast(`Следующим: «${clean.title}»`);
}

export async function playCurrentTrack(forceRefresh = false, startAtSec = 0, forcedSource = null) {
  const track = currentTrack();
  if (!track) return;

  const pref = forcedSource || track._preferredSource || 'auto';
  state.isLoadingTrack = true;
  uiHooks.updatePlayerUI();
  uiHooks.renderRightPanel();

  const vol = state.settings.volume ?? 85;
  setVolume(mutedState ? 0 : vol);
  if (mutedState) setMuted(true);

  const finishPlaybackUi = (sourceTag) => {
    state.activeAudioSource = sourceTag;
    state.isLoadingTrack = false;
    pushHistory(track);
    updateMediaSession(track);
    syncDiscordPresence(track);
    uiHooks.updatePlayerUI();
    uiHooks.renderRightPanel();
    Party.broadcastState(playbackRef);
    loadTrackExtras(track);
    if (state.waveActive && (state.queue.length - state.currentIndex <= 3)) {
      extendWave(track);
    }
  };

  // 0. Offline Cache (instant, EQ enabled) unless user explicitly toggled SC/YT
  const hasOffline = !forceRefresh && pref === 'auto' && OfflineCache.has(track.id);
  if (hasOffline) {
    YTPlayer.stop();
    const blobUrl = await OfflineCache.getBlobUrl(track.id);
    if (blobUrl) {
      failStreak = 0;
      AudioFX.init(audio);
      audio.src = blobUrl;
      audio.volume = vol / 100;
      audio.muted = mutedState;
      if (startAtSec > 0) audio.currentTime = startAtSec;
      try { await audio.play(); state.isPlaying = true; } catch (_) { state.isPlaying = false; }
      Engine.setBadge('Офлайн • Локальный кэш (EQ)');
      finishPlaybackUi('offline');
      return;
    }
  }

  // 0.5. Live Online Radio stream (direct <audio> with EQ & live wave)
  if (track.source === 'radio' && track.streamUrl) {
    YTPlayer.stop();
    failStreak = 0;
    AudioFX.init(audio);
    audio.src = NativeBridge.getPlayableStreamUrl(track.streamUrl);
    audio.volume = vol / 100;
    audio.muted = mutedState;
    try {
      await audio.play();
      state.isPlaying = true;
    } catch (_) {
      state.isPlaying = false;
      showToast('Нажми Play для старта радио');
    }
    Engine.setBadge('Радио • LIVE (EQ)');
    finishPlaybackUi('radio');
    return;
  }

  // 1. Primary source: SoundCloud (uncensored MP3 -> direct <audio> with Web Audio EQ & wave)
  const trySoundCloud =
    (pref === 'auto' || pref === 'soundcloud' || track.source === 'soundcloud') &&
    track.source !== 'audius' &&
    state.settings.primarySource !== 'audius' &&
    NativeBridge.hasNativeHttp();

  if (trySoundCloud) {
    const sc = await Engine.resolveSoundCloudStream(track, forceRefresh);
    if (sc && sc.url && currentTrack()?.id === track.id) {
      YTPlayer.stop();
      failStreak = 0;
      AudioFX.init(audio);
      audio.src = sc.url;
      audio.volume = vol / 100;
      audio.muted = mutedState;
      if (startAtSec > 0) audio.currentTime = startAtSec;
      try {
        await audio.play();
        state.isPlaying = true;
      } catch (_) {
        state.isPlaying = false;
        showToast('Нажми Play для старта воспроизведения');
      }
      Engine.setBadge(sc.isHls ? 'SoundCloud • HQ MP3 (EQ)' : 'SoundCloud • Direct MP3 (EQ)');
      finishPlaybackUi('soundcloud');
      return;
    } else if (pref === 'soundcloud' || track.source === 'soundcloud') {
      if (Engine.lastScError === 'blocked') {
        showToast('SoundCloud недоступен у провайдера (нужен VPN), ищу на YouTube...');
      } else {
        showToast('На SoundCloud нет этого трека, включаю YouTube');
      }
    }
  }

  // 2. Fallback #1: Official YouTube IFrame Player (full seek, 101/150 candidate rotation)
  // Also resolves catalog (Deezer/iTunes) or failed SoundCloud tracks to YouTube automatically!
  if ((track.source === 'catalog' || track.source === 'soundcloud') && !track.videoId) {
    await Engine.resolveCatalogTrackToYoutube(track);
  }

  const tryYoutubeIframe =
    (pref === 'auto' || pref === 'youtube' || pref === 'soundcloud') &&
    (track.source === 'youtube' || !!track.videoId) &&
    pref !== 'direct';

  if (tryYoutubeIframe) {
    try {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    } catch (_) {}

    const vid = track.videoId || track.id.replace(/^yt:/, '');
    const ytOk = await YTPlayer.loadVideo(vid, startAtSec);
    if (ytOk && currentTrack()?.id === track.id) {
      failStreak = 0;
      state.isPlaying = true;
      Engine.setBadge('YouTube • Official Player');
      finishPlaybackUi('youtube');
      return;
    }
  }

  // 3. Fallback #2: Direct stream / Audius via <audio> (supports Web Audio EQ)
  YTPlayer.stop();
  const streamUrl = await Engine.resolveStream(track, forceRefresh);

  if (!streamUrl) {
    failStreak++;
    state.isLoadingTrack = false;
    if (failStreak < 3 && state.currentIndex + 1 < state.queue.length) {
      showToast('Не удалось открыть поток, переключаю...');
      state.currentIndex++;
      return playCurrentTrack();
    }
    showToast('Не удалось загрузить поток. Проверь интернет или источник.');
    uiHooks.updatePlayerUI();
    return;
  }

  failStreak = 0;
  AudioFX.init(audio);
  audio.src = streamUrl;
  audio.volume = vol / 100;
  audio.muted = mutedState;
  if (startAtSec > 0) {
    audio.currentTime = startAtSec;
  }

  try {
    await audio.play();
    state.isPlaying = true;
  } catch (_) {
    state.isPlaying = false;
    showToast('Нажми Play для старта воспроизведения');
  }

  finishPlaybackUi(track.source === 'audius' ? 'audius' : 'audius');
  Engine.prefetchUpcoming(() => uiHooks.renderRightPanel());
}

export async function toggleTrackSource() {
  const tr = currentTrack();
  if (!tr) {
    showToast('Сначала включи трек');
    return;
  }
  const resumeAt = getPlaybackTime();
  if (state.activeAudioSource === 'soundcloud') {
    tr._preferredSource = 'youtube';
    showToast('Переключаю источник на YouTube...');
    await playCurrentTrack(false, resumeAt, 'youtube');
  } else {
    tr._preferredSource = 'soundcloud';
    showToast('Переключаю источник на SoundCloud (EQ)...');
    await playCurrentTrack(false, resumeAt, 'soundcloud');
  }
}

export async function loadTrackExtras(track) {
  state.lyrics = { trackId: track.id, plain: '', synced: [], loading: true, lastActiveIdx: -1 };
  if (state.rightTab === 'lyrics' || state.fsTab === 'lyrics') uiHooks.renderRightPanel();

  Engine.fetchLyrics(track).then(res => {
    if (currentTrack() && currentTrack().id === track.id) {
      state.lyrics = { trackId: track.id, plain: res.plain, synced: res.synced, loading: false, lastActiveIdx: -1 };
      if (state.rightTab === 'lyrics' || state.fsTab === 'lyrics') uiHooks.renderRightPanel();
    }
  });

  Engine.fetchRelated(track).then(rel => {
    if (currentTrack() && currentTrack().id === track.id) {
      state.similarTracks = rel.filter(t => t.id !== track.id && !isDisliked(t.id)).slice(0, 18);
      if (state.rightTab === 'similar') uiHooks.renderRightPanel();
    }
  });
}

export function pushHistory(track) {
  state.history = [compactTrack(track), ...state.history.filter(t => t.id !== track.id)].slice(0, 60);
  saveState();
  uiHooks.updateHomeWidgets();
}

export function togglePlayPause() {
  if (!currentTrack()) { startMyWave(); return; }
  if (YTPlayer.active) {
    if (YTPlayer.isPaused()) {
      YTPlayer.play();
      state.isPlaying = true;
    } else {
      YTPlayer.pause();
      state.isPlaying = false;
    }
    uiHooks.updatePlayerUI();
    updateMediaSessionState();
    syncDiscordPresence(currentTrack());
    Party.broadcastState(playbackRef);
    return;
  }
  AudioFX.init(audio);
  if (audio.paused) {
    audio.play().then(() => {
      state.isPlaying = true;
      uiHooks.updatePlayerUI();
      updateMediaSessionState();
      syncDiscordPresence(currentTrack());
      Party.broadcastState(playbackRef);
    }).catch(() => {});
  } else {
    audio.pause();
    state.isPlaying = false;
    uiHooks.updatePlayerUI();
    updateMediaSessionState();
    syncDiscordPresence(currentTrack());
    Party.broadcastState(playbackRef);
  }
}

export function nextTrack() {
  if (!state.queue.length) return;
  if (state.repeatMode === 2) {
    seekTo(0);
    if (YTPlayer.active) YTPlayer.play();
    else audio.play().catch(() => {});
    Party.broadcastState(playbackRef);
    return;
  }
  if (state.shuffle && state.queue.length > 1) {
    let idx = state.currentIndex;
    while (idx === state.currentIndex) idx = Math.floor(Math.random() * state.queue.length);
    state.currentIndex = idx;
  } else if (state.currentIndex + 1 < state.queue.length) {
    state.currentIndex++;
  } else if (state.repeatMode === 1) {
    state.currentIndex = 0;
  } else if (state.waveActive) {
    startMyWave();
    return;
  } else {
    state.isPlaying = false;
    uiHooks.updatePlayerUI();
    syncDiscordPresence(currentTrack());
    return;
  }
  playCurrentTrack();
}

export function prevTrack() {
  if (!state.queue.length) return;
  if (getPlaybackTime() > 4) {
    seekTo(0);
    Party.broadcastState(playbackRef);
    return;
  }
  state.currentIndex = (state.currentIndex - 1 + state.queue.length) % state.queue.length;
  playCurrentTrack();
}

export async function startMyWave() {
  const moodCfg = WAVE_MOODS[state.waveMood] || WAVE_MOODS.auto;
  showToast(`Настраиваю «Мою волну» (${moodCfg.label})...`);
  const positiveSeeds = [...state.liked, ...state.history].filter(t => !isDisliked(t.id));
  let tracks = [];
  let seedLabel = `Волна • ${moodCfg.label}`;

  if (state.waveMood !== 'auto') {
    const seedArtist = positiveSeeds.length
      ? positiveSeeds[Math.floor(Math.random() * Math.min(6, positiveSeeds.length))].artist
      : '';
    const q = seedArtist && Math.random() < 0.5 ? `${seedArtist} ${moodCfg.suffix}` : moodCfg.suffix;
    tracks = await Engine.search(q);
  } else if (positiveSeeds.length) {
    const seed = positiveSeeds[Math.floor(Math.random() * Math.min(8, positiveSeeds.length))];
    seedLabel = `По мотивам: ${seed.artist}`;
    tracks = await Engine.fetchRelated(seed);
    if (!tracks.length) tracks = await Engine.search(`${seed.artist} mix`);
  }

  if (!tracks.length) tracks = await Engine.search('__TRENDING__');

  const fresh = deduplicateTracks(tracks).filter(t => !isDisliked(t.id));
  if (!fresh.length) {
    showToast('Не удалось загрузить волну. Проверь интернет.');
    return;
  }

  for (let i = fresh.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [fresh[i], fresh[j]] = [fresh[j], fresh[i]];
  }

  await playQueue(fresh, 0, true, seedLabel);
  const sub = document.getElementById('waveSubtitle');
  if (sub) sub.textContent = `${seedLabel} • Бесконечная очередь`;
}

export async function extendWave(seedTrack) {
  const more = await Engine.fetchRelated(seedTrack);
  const existing = new Set(state.queue.map(t => t.id));
  const added = more.filter(t => !existing.has(t.id) && !isDisliked(t.id)).slice(0, 12);
  if (added.length) {
    state.queue.push(...added);
    uiHooks.renderRightPanel();
    Engine.prefetchUpcoming(() => uiHooks.renderRightPanel());
  }
}

export function toggleLike(track) {
  if (!track) return;
  if (isLiked(track.id)) {
    state.liked = state.liked.filter(t => t.id !== track.id);
    showToast('Убрано из «Любимого»');
  } else {
    state.liked.unshift(compactTrack(track));
    state.disliked = state.disliked.filter(id => id !== track.id);
    showToast('Добавлено в «Любимое» ♥');
  }
  saveState();
  uiHooks.updatePlayerUI();
  uiHooks.updateHomeWidgets();
  if (state.activeView === 'library') uiHooks.renderLibrary();
  if (state.activeView === 'search') uiHooks.renderSearchResults();
}

export async function dislikeCurrentTrack() {
  const track = currentTrack();
  if (!track) return;
  if (!state.disliked.includes(track.id)) state.disliked.unshift(track.id);
  state.liked = state.liked.filter(t => t.id !== track.id);
  saveState();
  uiHooks.updateHomeWidgets();

  state.queue.splice(state.currentIndex, 1);

  if (state.waveActive) {
    showToast('Скрыто. Перестраиваю «Мою волну»...');
    state.queue = state.queue.slice(0, state.currentIndex);
    const altSeeds = [...state.liked, ...state.history].filter(t => t.id !== track.id && t.artist !== track.artist && !isDisliked(t.id));
    let fresh = [];
    if (altSeeds.length) {
      const seed = altSeeds[Math.floor(Math.random() * Math.min(6, altSeeds.length))];
      fresh = await Engine.fetchRelated(seed);
    }
    if (!fresh.length) fresh = await Engine.search('__TRENDING__');
    const clean = fresh.filter(t => t.id !== track.id && !isDisliked(t.id));
    if (clean.length) {
      state.queue.push(...clean);
      await playCurrentTrack();
      return;
    }
  } else {
    showToast('Трек скрыт и пропущен');
  }

  if (state.currentIndex >= state.queue.length) state.currentIndex = 0;
  if (state.queue.length) playCurrentTrack();
  else { YTPlayer.stop(); audio.pause(); state.isPlaying = false; uiHooks.updatePlayerUI(); }
}

export async function cacheTrackOffline(track) {
  if (!track) return;
  if (OfflineCache.has(track.id)) {
    showToast('Трек уже сохранён в офлайн');
    return;
  }
  showToast(`Сохраняю «${track.title}» в офлайн...`);
  try {
    const url = await Engine.resolveStream(track);
    if (!url) throw new Error('Нет потока');
    const bytes = await OfflineCache.saveTrack(track, url);
    const mb = (bytes / (1024 * 1024)).toFixed(1);
    showToast(`Сохранено в офлайн (${mb} МБ)`);
    uiHooks.updatePlayerUI();
    if (state.activeView === 'library') uiHooks.renderLibrary();
    if (state.activeView === 'search') uiHooks.renderSearchResults();
  } catch (e) {
    console.warn(e);
    showToast('Не удалось сохранить в офлайн');
  }
}

/* ===== MEDIA SESSION ===== */
function updateMediaSession(track) {
  if (!('mediaSession' in navigator) || !track) return;
  const art = track.cover && !track.cover.startsWith('data:') ? track.cover : '';
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist,
      album: state.waveActive ? 'Hait1Music • Моя волна' : 'Hait1Music',
      artwork: art ? [
        { src: art, sizes: '192x192', type: 'image/jpeg' },
        { src: art, sizes: '512x512', type: 'image/jpeg' }
      ] : []
    });
    navigator.mediaSession.setActionHandler('play', () => togglePlayPause());
    navigator.mediaSession.setActionHandler('pause', () => togglePlayPause());
    navigator.mediaSession.setActionHandler('previoustrack', () => prevTrack());
    navigator.mediaSession.setActionHandler('nexttrack', () => nextTrack());
    navigator.mediaSession.setActionHandler('seekto', (details) => {
      if (details.seekTime != null) {
        seekTo(details.seekTime);
      }
    });
  } catch (_) {}
  updateMediaSessionState();
}

function updateMediaSessionState() {
  if (!('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.playbackState = state.isPlaying ? 'playing' : 'paused';
    const dur = getPlaybackDuration();
    if (isFinite(dur) && dur > 0 && navigator.mediaSession.setPositionState) {
      navigator.mediaSession.setPositionState({
        duration: dur,
        playbackRate: 1,
        position: Math.min(getPlaybackTime(), dur)
      });
    }
  } catch (_) {}
}

/* ===== PARTY REMOTE SYNC ===== */
Party.onRemoteSync = async (msg) => {
  if (!msg || !msg.track) return;
  const curr = currentTrack();
  const driftSec = msg.isPlaying ? Math.max(0, (Date.now() - (msg.ts || Date.now())) / 1000) : 0;
  const targetTime = (msg.time || 0) + driftSec;

  if (!curr || curr.id !== msg.track.id) {
    state.queue = [msg.track];
    state.currentIndex = 0;
    state.waveActive = false;
    await playCurrentTrack(false, targetTime);
    if (!msg.isPlaying) {
      if (YTPlayer.active) YTPlayer.pause();
      else audio.pause();
      state.isPlaying = false;
      uiHooks.updatePlayerUI();
    }
    return;
  }

  const dur = getPlaybackDuration();
  if (Math.abs(getPlaybackTime() - targetTime) > 1.8 && dur > 0) {
    seekTo(Math.min(targetTime, dur));
  }
  if (msg.isPlaying && !state.isPlaying) {
    if (YTPlayer.active) YTPlayer.play();
    else audio.play().catch(() => {});
  } else if (!msg.isPlaying && state.isPlaying) {
    if (YTPlayer.active) YTPlayer.pause();
    else audio.pause();
  }
};

function updateProgressUI(curr, dur) {
  const safeDur = isFinite(dur) && dur > 0 ? dur : (currentTrack()?.duration || 0);
  const pct = safeDur > 0 ? Math.min(1000, Math.round((curr / safeDur) * 1000)) : 0;

  document.getElementById('timeCurr').textContent = fmtTime(curr);
  document.getElementById('timeDur').textContent = fmtTime(safeDur);
  document.getElementById('seekBar').value = pct;
  document.getElementById('topProgressFill').style.width = (pct / 10) + '%';

  document.getElementById('fsTimeCurr').textContent = fmtTime(curr);
  document.getElementById('fsTimeDur').textContent = fmtTime(safeDur);
  document.getElementById('fsSeekBar').value = pct;
  document.getElementById('miniProgress').style.width = (pct / 10) + '%';

  if (state.lyrics.synced.length && (state.rightTab === 'lyrics' || state.fsTab === 'lyrics')) {
    uiHooks.highlightSyncedLyric(curr);
  }
}

/* ===== YOUTUBE IFRAME PLAYER EVENTS ===== */
YTPlayer.setCallbacks({
  onPlay: () => {
    state.isPlaying = true;
    uiHooks.updatePlayerUI();
    updateMediaSessionState();
    syncDiscordPresence(currentTrack());
  },
  onPause: () => {
    state.isPlaying = false;
    uiHooks.updatePlayerUI();
    updateMediaSessionState();
    syncDiscordPresence(currentTrack());
  },
  onEnded: () => nextTrack(),
  onTimeUpdate: (curr, dur) => updateProgressUI(curr, dur),
  onError: async (code) => {
    const tr = currentTrack();
    if (!tr || state.isLoadingTrack) return;
    console.warn('YTPlayer error code:', code, 'for', tr.id, 'vid:', YTPlayer.currentVideoId);

    // Error 101/150/153: owner disabled embedding or 18+ age-gate -> try next YouTube candidate first
    if (code === 101 || code === 150 || code === 153) {
      if (!tr._failedYtVids) tr._failedYtVids = new Set();
      if (YTPlayer.currentVideoId) tr._failedYtVids.add(YTPlayer.currentVideoId);
      if (tr.videoId) tr._failedYtVids.add(tr.videoId);

      if (tr._failedYtVids.size < 4) {
        const nextVid = await Engine.findNextYouTubeCandidate(tr, tr._failedYtVids);
        // Make sure user didn't switch tracks while searching
        if (nextVid && currentTrack() && currentTrack().id === tr.id) {
          tr.videoId = nextVid;
          const ok = await YTPlayer.loadVideo(nextVid, 0);
          if (ok) {
            Engine.setBadge('YouTube • Alt Official Player');
            return;
          }
        }
      }

      // No embeddable YouTube candidate left -> fallback to direct stream / Audius
      if (failStreak < 2) {
        failStreak++;
        YTPlayer.stop();
        playCurrentTrack(true, 0, 'direct');
        return;
      }
    } else if (failStreak < 2) {
      failStreak++;
      nextTrack();
      return;
    }

    failStreak = 0;
    state.isPlaying = false;
    uiHooks.updatePlayerUI();
    showToast('Не удалось воспроизвести трек');
  }
});

/* ===== AUDIO EVENTS ===== */
audio.addEventListener('ended', () => {
  if (!YTPlayer.active) nextTrack();
});
audio.addEventListener('play', () => {
  if (YTPlayer.active) return;
  state.isPlaying = true;
  uiHooks.updatePlayerUI();
  updateMediaSessionState();
  syncDiscordPresence(currentTrack());
});
audio.addEventListener('pause', () => {
  if (YTPlayer.active) return;
  state.isPlaying = false;
  uiHooks.updatePlayerUI();
  updateMediaSessionState();
  syncDiscordPresence(currentTrack());
});

audio.addEventListener('timeupdate', () => {
  if (YTPlayer.active) return;
  const curr = audio.currentTime || 0;
  const dur = isFinite(audio.duration) ? audio.duration : (currentTrack()?.duration || 0);
  updateProgressUI(curr, dur);
});

audio.addEventListener('error', () => {
  if (YTPlayer.active) return;
  const tr = currentTrack();
  if (!tr || state.isLoadingTrack) return;
  const resumeAt = audio.currentTime > 1 ? audio.currentTime : 0;
  if (state.activeAudioSource === 'soundcloud') {
    Engine.scStreamCache.delete(tr.id);
    if (failStreak < 2) {
      failStreak++;
      playCurrentTrack(false, resumeAt, 'youtube');
      return;
    }
  }
  Engine.streamCache.delete(tr.id);
  if (failStreak < 2) { failStreak++; playCurrentTrack(true, resumeAt, 'direct'); }
  else { failStreak = 0; nextTrack(); }
});

/* ===== BEAT-REACTIVE CANVAS SILK WAVE ===== */
const waveCanvas = document.getElementById('waveCanvas');
const wCtx = waveCanvas ? waveCanvas.getContext('2d') : null;
let wavePhase = 0;
let waveAmp = 0.25;

export function resizeWaveCanvas() {
  if (!waveCanvas || !wCtx) return;
  const rect = waveCanvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  waveCanvas.width = rect.width * dpr;
  waveCanvas.height = rect.height * dpr;
  wCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

export function startWaveAnimation() {
  function drawWave() {
    requestAnimationFrame(drawWave);
    if (!waveCanvas || !wCtx) return;
    const rect = waveCanvas.getBoundingClientRect();
    if (!rect.width || !rect.height || document.hidden) return;
    const w = rect.width;
    const h = rect.height;

    const energy = AudioFX.getAudioEnergy();
    const baseTarget = state.isPlaying ? (state.waveActive ? 0.85 : 0.65) : 0.24;
    const targetAmp = baseTarget + energy * 1.15;
    waveAmp += (targetAmp - waveAmp) * 0.12;
    wavePhase += state.isPlaying ? (0.032 + energy * 0.045) : 0.011;

    wCtx.clearRect(0, 0, w, h);

    const lines = [
      { color: `rgba(139, 148, 255, ${0.32 + energy * 0.35})`, width: 1.7 + energy, freq: 0.0085, speed: 1.0, amp: 16, yOff: 0.72 },
      { color: `rgba(93, 105, 246, ${0.26 + energy * 0.3})`, width: 1.3 + energy * 0.8, freq: 0.012, speed: -1.25, amp: 13, yOff: 0.76 },
      { color: `rgba(196, 181, 253, ${0.2 + energy * 0.28})`, width: 1.1 + energy * 0.6, freq: 0.016, speed: 1.5, amp: 9, yOff: 0.68 }
    ];

    for (const l of lines) {
      wCtx.beginPath();
      wCtx.lineWidth = l.width;
      wCtx.strokeStyle = l.color;
      for (let x = 0; x <= w; x += 6) {
        const env = Math.sin((x / w) * Math.PI);
        const y = h * l.yOff
          + Math.sin(x * l.freq + wavePhase * l.speed) * l.amp * waveAmp * env
          + Math.cos(x * l.freq * 1.7 - wavePhase * 1.1) * (l.amp * 0.35) * waveAmp * env;
        if (x === 0) wCtx.moveTo(x, y);
        else wCtx.lineTo(x, y);
      }
      wCtx.stroke();
    }
  }
  requestAnimationFrame(drawWave);
}
