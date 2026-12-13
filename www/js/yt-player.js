// Official YouTube IFrame Player API controller for reliable playback & seeking

let apiPromise = null;

function loadYouTubeIframeApi() {
  if (window.YT && window.YT.Player) return Promise.resolve(true);
  if (apiPromise) return apiPromise;

  apiPromise = new Promise((resolve) => {
    const prevReady = window.onYouTubeIframeAPIReady;
    const timeout = setTimeout(() => resolve(false), 10000);

    window.onYouTubeIframeAPIReady = () => {
      clearTimeout(timeout);
      if (typeof prevReady === 'function') {
        try { prevReady(); } catch (_) {}
      }
      resolve(true);
    };

    const existing = document.querySelector('script[src*="youtube.com/iframe_api"]');
    if (!existing) {
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      s.async = true;
      s.onerror = () => { clearTimeout(timeout); resolve(false); };
      document.head.appendChild(s);
    }
  });

  return apiPromise;
}

export const YTPlayer = {
  player: null,
  ready: false,
  readyPromise: null,
  active: false,
  currentVideoId: '',
  volume: 85,
  muted: false,
  tickTimer: null,
  lastSeekTarget: null,
  lastSeekAt: 0,

  callbacks: {
    onPlay: () => {},
    onPause: () => {},
    onEnded: () => {},
    onTimeUpdate: () => {},
    onError: () => {}
  },

  setCallbacks(cbs) {
    this.callbacks = { ...this.callbacks, ...cbs };
  },

  async ensureReady() {
    if (this.ready && this.player) return true;
    if (this.readyPromise) return this.readyPromise;

    this.readyPromise = (async () => {
      const loaded = await loadYouTubeIframeApi();
      if (!loaded || !window.YT || !window.YT.Player) {
        this.readyPromise = null;
        return false;
      }

      const host = document.getElementById('ytPlayerHost');
      if (!host) {
        this.readyPromise = null;
        return false;
      }

      return await new Promise((resolve) => {
        const timeout = setTimeout(() => {
          this.readyPromise = null;
          resolve(false);
        }, 12000);

        const playerVars = {
          autoplay: 1,
          controls: 0,
          disablekb: 1,
          fs: 0,
          iv_load_policy: 3,
          modestbranding: 1,
          playsinline: 1,
          rel: 0,
          enablejsapi: 1
        };
        if (window.location.origin && window.location.origin !== 'null') {
          playerVars.origin = window.location.origin;
        }

        this.player = new window.YT.Player(host, {
          width: '200',
          height: '200',
          playerVars,
          events: {
            onReady: () => {
              clearTimeout(timeout);
              this.ready = true;
              try {
                this.player.setVolume(this.volume);
                if (this.muted) this.player.mute();
                else this.player.unMute();
              } catch (_) {}
              resolve(true);
            },
            onStateChange: (ev) => {
              if (!this.active) return;
              const st = ev.data;
              if (st === window.YT.PlayerState.PLAYING) {
                this.startTicker();
                this.callbacks.onPlay();
              } else if (st === window.YT.PlayerState.PAUSED) {
                this.callbacks.onPause();
              } else if (st === window.YT.PlayerState.ENDED) {
                this.stopTicker();
                this.callbacks.onEnded();
              }
            },
            onError: (ev) => {
              if (!this.active) return;
              this.stopTicker();
              this.callbacks.onError(ev.data);
            }
          }
        });
      });
    })();

    return this.readyPromise;
  },

  startTicker() {
    if (this.tickTimer) return;
    this.tickTimer = setInterval(() => {
      if (!this.active || !this.ready || !this.player) return;
      const curr = this.getCurrentTime();
      const dur = this.getDuration();
      this.callbacks.onTimeUpdate(curr, dur);
    }, 250);
  },

  stopTicker() {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  },

  async loadVideo(videoId, startSec = 0) {
    const ok = await this.ensureReady();
    if (!ok || !this.player) return false;
    this.active = true;
    this.currentVideoId = videoId;
    this.lastSeekTarget = startSec > 0 ? startSec : null;
    this.lastSeekAt = startSec > 0 ? Date.now() : 0;

    try {
      this.player.setVolume(this.volume);
      if (this.muted) this.player.mute();
      else this.player.unMute();
      this.player.loadVideoById({
        videoId,
        startSeconds: startSec > 0 ? startSec : 0
      });
      this.startTicker();
      return true;
    } catch (e) {
      console.warn('YTPlayer loadVideo error:', e);
      return false;
    }
  },

  play() {
    if (!this.ready || !this.player) return;
    try {
      this.player.playVideo();
      this.startTicker();
    } catch (_) {}
  },

  pause() {
    if (!this.ready || !this.player) return;
    try {
      this.player.pauseVideo();
    } catch (_) {}
  },

  stop() {
    this.active = false;
    this.currentVideoId = '';
    this.lastSeekTarget = null;
    this.stopTicker();
    if (this.ready && this.player) {
      try { this.player.stopVideo(); } catch (_) {}
    }
  },

  seekTo(sec) {
    if (!this.ready || !this.player || !isFinite(sec)) return;
    const clamped = Math.max(0, sec);
    this.lastSeekTarget = clamped;
    this.lastSeekAt = Date.now();
    try {
      this.player.seekTo(clamped, true);
      this.callbacks.onTimeUpdate(clamped, this.getDuration());
    } catch (_) {}
  },

  setVolume(vol0to100) {
    const v = Math.max(0, Math.min(100, Math.round(Number(vol0to100) || 0)));
    this.volume = v;
    if (this.ready && this.player) {
      try { this.player.setVolume(v); } catch (_) {}
    }
  },

  setMuted(isMuted) {
    this.muted = !!isMuted;
    if (this.ready && this.player) {
      try {
        if (this.muted) this.player.mute();
        else this.player.unMute();
      } catch (_) {}
    }
  },

  getCurrentTime() {
    if (!this.ready || !this.player) return 0;
    try {
      const t = Number(this.player.getCurrentTime()) || 0;
      // Avoid 200ms snap-back right after seekTo()
      if (this.lastSeekTarget !== null && (Date.now() - this.lastSeekAt < 900)) {
        if (Math.abs(t - this.lastSeekTarget) > 2) return this.lastSeekTarget;
        this.lastSeekTarget = null;
      }
      return t;
    } catch (_) {
      return 0;
    }
  },

  getDuration() {
    if (!this.ready || !this.player) return 0;
    try {
      const d = Number(this.player.getDuration()) || 0;
      return isFinite(d) && d > 0 ? d : 0;
    } catch (_) {
      return 0;
    }
  },

  isPaused() {
    if (!this.ready || !this.player || !window.YT) return true;
    try {
      const st = this.player.getPlayerState();
      return st !== window.YT.PlayerState.PLAYING && st !== window.YT.PlayerState.BUFFERING;
    } catch (_) {
      return true;
    }
  }
};
