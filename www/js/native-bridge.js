// Unified bridge for Electron (.exe), Capacitor (Android .apk), and Web browser

export const NativeBridge = {
  isElectron() {
    return !!(window.Hait1Native && window.Hait1Native.isElectron);
  },

  isCapacitor() {
    return !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  },

  hasNativeHttp() {
    return this.isElectron() || !!(window.Capacitor?.Plugins?.CapacitorHttp);
  },

  platformLabel() {
    if (this.isElectron()) return 'Windows App';
    if (this.isCapacitor()) return 'Android App';
    return 'Web';
  },

  /**
   * Perform CORS-free HTTP JSON request via Electron IPC, CapacitorHttp, or browser fetch.
   */
  async requestJson(url, { method = 'GET', headers = {}, body = null, timeoutMs = 8000 } = {}) {
    if (this.isElectron()) {
      return await window.Hait1Native.fetchJson({ url, method, headers, body, timeoutMs });
    }

    if (window.Capacitor?.Plugins?.CapacitorHttp) {
      const res = await window.Capacitor.Plugins.CapacitorHttp.request({
        url,
        method,
        headers,
        data: body || undefined,
        connectTimeout: timeoutMs,
        readTimeout: timeoutMs
      });
      if (res.status < 200 || res.status >= 300) {
        throw new Error('HTTP ' + res.status);
      }
      return typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const opts = { method, headers: { ...headers }, signal: ctrl.signal };
      if (body != null) {
        opts.body = typeof body === 'string' ? body : JSON.stringify(body);
      }
      const res = await fetch(url, opts);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  },

  /**
   * Perform CORS-free HTTP text request via Electron IPC, CapacitorHttp, or browser fetch.
   */
  async requestText(url, { method = 'GET', headers = {}, timeoutMs = 8000 } = {}) {
    if (this.isElectron() && window.Hait1Native.fetchText) {
      return await window.Hait1Native.fetchText({ url, method, headers, timeoutMs });
    }

    if (window.Capacitor?.Plugins?.CapacitorHttp) {
      const res = await window.Capacitor.Plugins.CapacitorHttp.request({
        url,
        method,
        headers,
        responseType: 'text',
        connectTimeout: timeoutMs,
        readTimeout: timeoutMs
      });
      if (res.status < 200 || res.status >= 300) {
        throw new Error('HTTP ' + res.status);
      }
      return typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { method, headers: { ...headers }, signal: ctrl.signal });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.text();
    } finally {
      clearTimeout(timer);
    }
  },

  /**
   * Wrap stream URL through Electron local proxy (injects User-Agent + CORS headers for Web Audio EQ).
   * If transcode=true, Electron transcodes AAC-only streams to MP3 on the fly.
   * If isHls=true, Electron downloads unencrypted HLS segments and caches a seekable MP3.
   */
  getPlayableStreamUrl(rawUrl, userAgent = '', transcode = false, isHls = false) {
    if (!rawUrl) return '';
    if (this.isElectron() && window.Hait1Native.proxyPort) {
      const params = new URLSearchParams({ url: rawUrl });
      if (userAgent) params.set('ua', userAgent);
      if (transcode) params.set('transcode', '1');
      if (isHls) params.set('hls', '1');
      return `http://127.0.0.1:${window.Hait1Native.proxyPort}/stream?${params.toString()}`;
    }
    return rawUrl;
  },

  /**
   * Update Discord Rich Presence (Electron only).
   */
  updateDiscordRpc(payload) {
    if (this.isElectron() && window.Hait1Native.updateDiscordRpc) {
      window.Hait1Native.updateDiscordRpc(payload);
    }
  },

  /**
   * Register global media key callbacks from Electron main process.
   */
  onMediaKey(callback) {
    if (this.isElectron() && window.Hait1Native.onMediaKey) {
      window.Hait1Native.onMediaKey(callback);
    }
  }
};
