import { state, saveState } from './state.js';

export const EQ_FREQS = [60, 230, 910, 3600, 14000];
export const EQ_LABELS = ['60 Гц', '230 Гц', '910 Гц', '3.6 кГц', '14 кГц'];

export const EQ_PRESETS = {
  flat: { name: 'Ровный', bands: [0, 0, 0, 0, 0] },
  bass: { name: 'Bass Boost', bands: [7, 4, 0, -1, 1] },
  phonk: { name: 'Phonk / Club', bands: [8, 3, -2, 3, 5] },
  vocal: { name: 'Вокал', bands: [-2, 1, 5, 4, 1] },
  night: { name: 'Ночной', bands: [3, 2, 0, -2, -3] },
  rock: { name: 'Рок', bands: [4, 2, -1, 3, 5] }
};

export const AudioFX = {
  ctx: null,
  source: null,
  filters: [],
  analyser: null,
  freqData: null,
  initialized: false,

  init(audioEl) {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.source = this.ctx.createMediaElementSource(audioEl);
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 128;
      this.analyser.smoothingTimeConstant = 0.82;
      this.freqData = new Uint8Array(this.analyser.frequencyBinCount);

      let prev = this.source;
      this.filters = EQ_FREQS.map((freq, i) => {
        const f = this.ctx.createBiquadFilter();
        f.type = i === 0 ? 'lowshelf' : i === EQ_FREQS.length - 1 ? 'highshelf' : 'peaking';
        f.frequency.value = freq;
        f.Q.value = 1.1;
        f.gain.value = Number(state.settings.eqBands?.[i] || 0);
        prev.connect(f);
        prev = f;
        return f;
      });

      prev.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);
      this.initialized = true;
    } catch (e) {
      console.warn('WebAudio EQ init skipped:', e);
    }
  },

  setBand(index, db) {
    const val = Math.max(-12, Math.min(12, Number(db) || 0));
    if (!Array.isArray(state.settings.eqBands)) state.settings.eqBands = [0, 0, 0, 0, 0];
    state.settings.eqBands[index] = val;
    state.settings.eqPreset = 'custom';
    if (this.filters[index]) {
      this.filters[index].gain.setTargetAtTime(val, this.ctx.currentTime, 0.02);
    }
    saveState();
  },

  applyPreset(key) {
    const preset = EQ_PRESETS[key];
    if (!preset) return;
    state.settings.eqPreset = key;
    state.settings.eqBands = [...preset.bands];
    preset.bands.forEach((db, i) => {
      if (this.filters[i]) {
        this.filters[i].gain.setTargetAtTime(db, this.ctx.currentTime, 0.02);
      }
    });
    saveState();
  },

  /**
   * Returns normalized bass/energy level (0..1) for reactive Canvas Silk Wave.
   */
  getAudioEnergy() {
    if (!this.initialized || !this.analyser || !state.isPlaying) return 0;
    this.analyser.getByteFrequencyData(this.freqData);
    let bassSum = 0;
    const bins = Math.min(10, this.freqData.length);
    for (let i = 0; i < bins; i++) bassSum += this.freqData[i];
    return Math.min(1, (bassSum / (bins * 255)) * 1.35);
  }
};
