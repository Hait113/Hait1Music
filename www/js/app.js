import { state, CloudSync, saveState, currentTrack, showToast } from './state.js';
import { Engine } from './engine.js';
import { AudioFX } from './audio-fx.js';
import { OfflineCache } from './offline-cache.js';
import { NativeBridge } from './native-bridge.js';
import { Party } from './party.js';
import {
  audio, playbackRef, getPlaybackTime, getPlaybackDuration, seekTo, setVolume, setMuted, isPlaybackMuted,
  registerUiHooks, playQueue, togglePlayPause, nextTrack, prevTrack, toggleTrackSource,
  startMyWave, toggleLike, dislikeCurrentTrack, cacheTrackOffline,
  resizeWaveCanvas, startWaveAnimation
} from './player.js';
import {
  updateProfileAndGreeting, switchView, updatePlayerUI, updateHomeWidgets,
  renderSearchChips, performSearch, renderSearchResults, renderLibrary,
  renderRightPanel, highlightSyncedLyric, createPlaylist, openCreatePlaylistModal,
  submitCreatePlaylistModal, openPlaylistModal, renderEqModal, updatePartyUI,
  openSettingsModal
} from './ui.js';

registerUiHooks({
  updatePlayerUI,
  renderRightPanel,
  updateHomeWidgets,
  renderLibrary,
  renderSearchResults,
  highlightSyncedLyric
});

Party.onStatusChange = updatePartyUI;

/* ===== NAVIGATION ===== */
document.querySelectorAll('.nav-item[data-view], .mnav-btn[data-view]').forEach(btn => {
  btn.addEventListener('click', () => switchView(btn.dataset.view));
});

document.getElementById('navStartWave').addEventListener('click', () => {
  switchView('home');
  startMyWave();
});

/* ===== WAVE MOODS ===== */
document.querySelectorAll('#waveMoods .mood-chip').forEach(chip => {
  chip.addEventListener('click', () => {
    state.waveMood = chip.dataset.mood;
    document.querySelectorAll('#waveMoods .mood-chip').forEach(c => c.classList.toggle('active', c === chip));
    startMyWave();
  });
});

/* ===== SEARCH ===== */
const searchInput = document.getElementById('searchInput');
const searchClear = document.getElementById('searchClear');
let searchDebounce = null;
searchInput.addEventListener('input', () => {
  const val = searchInput.value;
  searchClear.classList.toggle('visible', val.length > 0);
  clearTimeout(searchDebounce);
  if (val.trim().length >= 2) searchDebounce = setTimeout(() => performSearch(val), 450);
});
searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { clearTimeout(searchDebounce); performSearch(searchInput.value); }
});
searchClear.addEventListener('click', () => {
  searchInput.value = '';
  searchClear.classList.remove('visible');
  state.searchQuery = '';
  state.searchResults = [];
  renderSearchResults();
});

/* ===== SEARCH SOURCE TABS ===== */
document.querySelectorAll('#searchSourceTabs .chip').forEach(btn => {
  btn.addEventListener('click', () => {
    state.searchTab = btn.dataset.stab;
    document.querySelectorAll('#searchSourceTabs .chip').forEach(c => c.classList.toggle('active', c === btn));
    if (state.searchQuery) performSearch(state.searchQuery, state.searchTab);
  });
});

/* ===== QUEUE FILTER & CLEAR ===== */
document.getElementById('queueFilterInput').addEventListener('input', (e) => {
  state.queueFilter = e.target.value;
  renderRightPanel();
});

document.getElementById('btnClearQueue').addEventListener('click', () => {
  const curr = currentTrack();
  state.queue = curr ? [curr] : [];
  state.currentIndex = curr ? 0 : -1;
  state.waveActive = false;
  renderRightPanel();
  showToast('Очередь очищена');
});

/* ===== HOME QUICK CARDS ===== */
document.getElementById('btnStartWave').addEventListener('click', () => {
  if (state.waveActive && currentTrack()) togglePlayPause();
  else startMyWave();
});
document.getElementById('btnWaveRefresh').addEventListener('click', () => startMyWave());

document.getElementById('quickLiked').addEventListener('click', () => {
  if (state.liked.length) playQueue(state.liked, 0, false);
  else { state.activeLibTab = 'liked'; switchView('library'); }
});
document.getElementById('quickDaily').addEventListener('click', () => startMyWave());
document.getElementById('quickRepeat').addEventListener('click', () => {
  if (state.history.length) playQueue(state.history, 0, false);
  else showToast('Сначала послушай пару треков');
});
document.getElementById('quickFourth').addEventListener('click', async () => {
  if (state.playlists.length && state.playlists[0].tracks.length) {
    return playQueue(state.playlists[0].tracks, 0, false);
  }
  showToast('Загружаю тренды...');
  const res = await Engine.search('__TRENDING__');
  if (res.length) playQueue(res, 0, true, 'Тренды');
});

/* ===== LIBRARY TABS ===== */
document.querySelectorAll('#libraryTabs .chip').forEach(btn => {
  btn.addEventListener('click', () => {
    state.activeLibTab = btn.dataset.libtab;
    state.activePlaylistId = null;
    renderLibrary();
  });
});

document.getElementById('btnNewPlaylist').addEventListener('click', () => openCreatePlaylistModal());
document.getElementById('btnLibNewPl').addEventListener('click', () => openCreatePlaylistModal());
document.getElementById('closeCreatePlModal').addEventListener('click', () => document.getElementById('createPlModal').classList.remove('open'));
document.getElementById('cancelCreatePl').addEventListener('click', () => document.getElementById('createPlModal').classList.remove('open'));
document.getElementById('confirmCreatePl').addEventListener('click', submitCreatePlaylistModal);

/* ===== RIGHT TABS ===== */
document.querySelectorAll('#rightTabs .tab-btn, #mobileRightTabs .tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    state.rightTab = btn.dataset.rtab;
    document.querySelectorAll('#rightTabs .tab-btn, #mobileRightTabs .tab-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.rtab === state.rightTab);
    });
    renderRightPanel();
  });
});

/* ===== PLAYER CONTROLS ===== */
['btnPlayPause', 'miniPlayBtn', 'fsPlayBtn'].forEach(id => {
  document.getElementById(id).addEventListener('click', (e) => { e.stopPropagation(); togglePlayPause(); });
});
['btnNext', 'fsNextBtn'].forEach(id => document.getElementById(id).addEventListener('click', nextTrack));
['btnPrev', 'fsPrevBtn'].forEach(id => document.getElementById(id).addEventListener('click', prevTrack));
['btnLike', 'miniLikeBtn', 'fsLikeBtn'].forEach(id => {
  document.getElementById(id).addEventListener('click', (e) => { e.stopPropagation(); toggleLike(currentTrack()); });
});
['btnDislike', 'fsDislikeBtn'].forEach(id => document.getElementById(id).addEventListener('click', dislikeCurrentTrack));
['btnShuffle', 'fsShuffleBtn'].forEach(id => {
  document.getElementById(id).addEventListener('click', () => {
    state.shuffle = !state.shuffle;
    updatePlayerUI();
    showToast(state.shuffle ? 'Перемешивание включено' : 'Перемешивание выключено');
  });
});
['btnRepeat', 'fsRepeatBtn'].forEach(id => {
  document.getElementById(id).addEventListener('click', () => {
    state.repeatMode = (state.repeatMode + 1) % 3;
    updatePlayerUI();
    showToast(state.repeatMode === 2 ? 'Повтор одного трека' : state.repeatMode === 1 ? 'Повтор очереди' : 'Повтор выключен');
  });
});

document.getElementById('btnCacheCurrent').addEventListener('click', () => cacheTrackOffline(currentTrack()));
document.getElementById('btnToggleSource').addEventListener('click', () => toggleTrackSource());
document.getElementById('btnFsToggleSource').addEventListener('click', () => toggleTrackSource());

function onSeekInput(e) {
  const dur = getPlaybackDuration();
  if (dur > 0) {
    seekTo((Number(e.target.value) / 1000) * dur);
  }
}
document.getElementById('seekBar').addEventListener('input', onSeekInput);
document.getElementById('fsSeekBar').addEventListener('input', onSeekInput);
document.getElementById('topProgressTrack').addEventListener('click', (e) => {
  const dur = getPlaybackDuration();
  if (dur <= 0) return;
  const rect = e.currentTarget.getBoundingClientRect();
  seekTo(Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * dur);
});

const volBar = document.getElementById('volBar');
volBar.addEventListener('input', () => {
  const v = Number(volBar.value);
  setVolume(v);
  state.settings.volume = v;
  saveState();
});
document.getElementById('btnMute').addEventListener('click', () => {
  const nextMuted = !isPlaybackMuted();
  setMuted(nextMuted);
  volBar.value = nextMuted ? 0 : (state.settings.volume || 85);
});

document.getElementById('btnAddCurrentToPl').addEventListener('click', () => openPlaylistModal(currentTrack()));
document.getElementById('btnFsAddPl').addEventListener('click', () => openPlaylistModal(currentTrack()));

/* ===== FULLSCREEN MOBILE PLAYER ===== */
document.getElementById('miniTapArea').addEventListener('click', () => document.getElementById('fsPlayer').classList.add('open'));
document.getElementById('miniCover').addEventListener('click', () => document.getElementById('fsPlayer').classList.add('open'));
document.getElementById('btnCloseFs').addEventListener('click', () => document.getElementById('fsPlayer').classList.remove('open'));

document.querySelectorAll('#fsTabs .tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    state.fsTab = btn.dataset.fstab;
    document.querySelectorAll('#fsTabs .tab-btn').forEach(b => b.classList.toggle('active', b.dataset.fstab === state.fsTab));
    const isMain = state.fsTab === 'player';
    document.getElementById('fsMainTab').classList.toggle('hidden', !isMain);
    document.getElementById('fsSubpanel').classList.toggle('active', !isMain);
    if (!isMain) renderRightPanel();
  });
});

/* ===== ADD TO PLAYLIST MODAL ===== */
document.getElementById('closePlModal').addEventListener('click', () => document.getElementById('playlistModal').classList.remove('open'));
document.getElementById('plModalCreateAdd').addEventListener('click', () => {
  const name = document.getElementById('plModalNewName').value.trim();
  if (!name) return;
  const pl = createPlaylist(name);
  if (pl && state.pendingAddTrack) {
    pl.tracks.unshift(state.pendingAddTrack);
    saveState();
    updateHomeWidgets();
    showToast(`Создан «${pl.name}» и добавлен трек`);
  }
  document.getElementById('playlistModal').classList.remove('open');
});

/* ===== EQUALIZER MODAL ===== */
document.getElementById('btnEqTop').addEventListener('click', () => {
  renderEqModal();
  document.getElementById('eqModal').classList.add('open');
});
document.getElementById('closeEqModal').addEventListener('click', () => document.getElementById('eqModal').classList.remove('open'));
document.getElementById('btnEqDone').addEventListener('click', () => document.getElementById('eqModal').classList.remove('open'));
document.getElementById('btnEqReset').addEventListener('click', () => {
  AudioFX.applyPreset('flat');
  renderEqModal();
  showToast('Эквалайзер сброшен');
});

/* ===== PARTY ROOM MODAL ===== */
['btnPartyTop', 'navOpenParty'].forEach(id => {
  document.getElementById(id).addEventListener('click', () => {
    updatePartyUI();
    document.getElementById('partyModal').classList.add('open');
  });
});
document.getElementById('closePartyModal').addEventListener('click', () => document.getElementById('partyModal').classList.remove('open'));
document.getElementById('btnCreateParty').addEventListener('click', () => Party.createRoom(playbackRef));
document.getElementById('btnJoinParty').addEventListener('click', () => {
  Party.joinRoom(document.getElementById('partyJoinInput').value);
});
document.getElementById('btnCopyPartyCode').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(Party.roomCode);
    showToast('Код комнаты скопирован!');
  } catch (_) {}
});
document.getElementById('btnLeaveParty').addEventListener('click', () => {
  Party.leave();
  showToast('Ты вышел из комнаты');
});

/* ===== SETTINGS MODAL ===== */
['btnSettingsDesktop', 'btnSettingsTop', 'btnSettingsSidebarIcon', 'profileCard'].forEach(id => {
  document.getElementById(id).addEventListener('click', openSettingsModal);
});
document.getElementById('closeSettings').addEventListener('click', () => document.getElementById('settingsModal').classList.remove('open'));
document.getElementById('cancelSettings').addEventListener('click', () => document.getElementById('settingsModal').classList.remove('open'));
document.getElementById('saveSettings').addEventListener('click', () => {
  state.settings.userName = document.getElementById('cfgUserName').value.trim() || 'Hait1';
  state.settings.primarySource = document.getElementById('cfgPrimarySource').value;
  state.settings.discordRpc = document.getElementById('cfgDiscordRpc').checked;
  saveState();
  updateProfileAndGreeting();
  document.getElementById('settingsModal').classList.remove('open');
  showToast('Настройки сохранены');
});

document.getElementById('btnTestEngine').addEventListener('click', async () => {
  const box = document.getElementById('mirrorStatusBox');
  box.textContent = 'Проверяю YouTube Music Native и Audius...';
  const [ytm, au] = await Promise.all([
    Engine.searchYouTubeMusic('Miyagi').then(r => r.length > 0),
    Engine.searchAudius('lofi').then(r => r.length > 0)
  ]);
  box.innerHTML = `
    YouTube Music (Native): <b>${ytm ? 'OK (прямой доступ)' : 'Недоступно (только в .exe/.apk)'}</b><br>
    Audius (Direct MP3): <b>${au ? 'OK' : 'Не отвечает'}</b>
  `;
});

document.getElementById('btnClearOfflineCache').addEventListener('click', async () => {
  await OfflineCache.clearAll();
  showToast('Офлайн-кэш очищен');
  if (state.activeView === 'library') renderLibrary();
});

document.getElementById('btnExportLib').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify({
    liked: state.liked,
    disliked: state.disliked,
    history: state.history,
    playlists: state.playlists,
    settings: state.settings
  }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'hait1music-backup.json';
  a.click();
  showToast('Бэкап скачан');
});

const importFileInput = document.getElementById('importFileInput');
document.getElementById('btnImportLib').addEventListener('click', () => importFileInput.click());
importFileInput.addEventListener('change', async (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    if (Array.isArray(parsed.liked)) state.liked = parsed.liked;
    if (Array.isArray(parsed.disliked)) state.disliked = parsed.disliked;
    if (Array.isArray(parsed.history)) state.history = parsed.history;
    if (Array.isArray(parsed.playlists)) state.playlists = parsed.playlists;
    if (parsed.settings) state.settings = { ...state.settings, ...parsed.settings };
    saveState();
    updateProfileAndGreeting();
    updateHomeWidgets();
    renderLibrary();
    showToast('Медиатека восстановлена');
  } catch (_) {
    showToast('Неверный формат файла бэкапа');
  }
});

/* ===== KEYBOARD HOTKEYS & GLOBAL MEDIA KEYS ===== */
window.addEventListener('keydown', (e) => {
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA')) return;
  if (e.code === 'Space') { e.preventDefault(); togglePlayPause(); }
  else if (e.code === 'ArrowRight' && e.ctrlKey) { e.preventDefault(); nextTrack(); }
  else if (e.code === 'ArrowLeft' && e.ctrlKey) { e.preventDefault(); prevTrack(); }
  else if (e.code === 'ArrowRight' && getPlaybackDuration() > 0) { e.preventDefault(); seekTo(getPlaybackTime() + 5); }
  else if (e.code === 'ArrowLeft' && getPlaybackDuration() > 0) { e.preventDefault(); seekTo(getPlaybackTime() - 5); }
  else if (e.code === 'ArrowUp') { e.preventDefault(); volBar.value = Math.min(100, Number(volBar.value) + 5); volBar.dispatchEvent(new Event('input')); }
  else if (e.code === 'ArrowDown') { e.preventDefault(); volBar.value = Math.max(0, Number(volBar.value) - 5); volBar.dispatchEvent(new Event('input')); }
  else if (e.code === 'KeyL') { toggleLike(currentTrack()); }
  else if (e.code === 'KeyM') { document.getElementById('btnMute').click(); }
});

NativeBridge.onMediaKey((action) => {
  if (action === 'playpause') togglePlayPause();
  else if (action === 'next') nextTrack();
  else if (action === 'prev') prevTrack();
});

/* ===== PWA INSTALL & SW ===== */
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstall = e;
  document.getElementById('btnInstallPWA').classList.remove('hidden');
});
document.getElementById('btnInstallPWA').addEventListener('click', async () => {
  if (!deferredInstall) return;
  deferredInstall.prompt();
  await deferredInstall.userChoice;
  deferredInstall = null;
  document.getElementById('btnInstallPWA').classList.add('hidden');
});

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  if (NativeBridge.isElectron()) {
    navigator.serviceWorker.getRegistrations().then(regs => regs.forEach(r => r.unregister())).catch(() => {});
  } else {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

/* ===== BOOTSTRAP ===== */
async function init() {
  const saved = await CloudSync.load();
  if (saved) {
    if (Array.isArray(saved.liked)) state.liked = saved.liked;
    if (Array.isArray(saved.disliked)) state.disliked = saved.disliked;
    if (Array.isArray(saved.history)) state.history = saved.history;
    if (Array.isArray(saved.playlists)) state.playlists = saved.playlists;
    if (Array.isArray(saved.searchHistory)) state.searchHistory = saved.searchHistory;
    if (saved.settings) state.settings = { ...state.settings, ...saved.settings };
  }

  await OfflineCache.refreshIndex();

  volBar.value = state.settings.volume ?? 85;
  setVolume(volBar.value);

  Engine.setBadge(NativeBridge.hasNativeHttp() ? `YouTube Music • ${NativeBridge.platformLabel()}` : 'Audius • Web');
  updateProfileAndGreeting();
  renderSearchChips();
  updateHomeWidgets();
  updatePlayerUI();
  renderRightPanel();
  updatePartyUI();

  resizeWaveCanvas();
  window.addEventListener('resize', resizeWaveCanvas, { passive: true });
  startWaveAnimation();
}

init();
