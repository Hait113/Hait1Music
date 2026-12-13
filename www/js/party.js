import { state, currentTrack, showToast, compactTrack } from './state.js';

const PEER_PREFIX = 'h1m-party-';

function randomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

export const Party = {
  peer: null,
  role: null, // 'host' | 'guest'
  roomCode: '',
  connections: new Map(), // peerId -> { conn, name }
  hostConn: null,
  members: [],
  onRemoteSync: null,
  onStatusChange: null,
  suppressBroadcast: false,

  isActive() {
    return !!(this.role && this.roomCode);
  },

  notifyUI() {
    if (this.onStatusChange) this.onStatusChange();
  },

  getMyName() {
    return state.settings.userName || 'Hait1';
  },

  createRoom(audioEl) {
    if (typeof window.Peer === 'undefined') {
      showToast('PeerJS ещё загружается, попробуй через пару секунд');
      return;
    }
    this.leave();
    const code = randomCode();
    this.roomCode = code;
    this.role = 'host';
    this.members = [{ name: this.getMyName() + ' (DJ)', isHost: true }];

    const peer = new window.Peer(PEER_PREFIX + code);
    this.peer = peer;

    peer.on('open', () => {
      showToast(`Комната ${code} создана!`);
      this.notifyUI();
    });

    peer.on('connection', (conn) => {
      conn.on('data', (msg) => {
        if (msg?.type === 'hello') {
          this.connections.set(conn.peer, { conn, name: msg.name || 'Кент' });
          this.rebuildMembers();
          this.broadcastMembers();
          // Immediately send current playback state
          this.sendStateTo(conn, audioEl);
          showToast(`${msg.name || 'Кент'} зашёл в комнату`);
        }
      });

      conn.on('close', () => {
        this.connections.delete(conn.peer);
        this.rebuildMembers();
        this.broadcastMembers();
      });
    });

    peer.on('error', (err) => {
      console.warn('Party host error:', err);
      showToast('Ошибка комнаты WebRTC: ' + (err.type || err.message));
    });

    this.notifyUI();
  },

  joinRoom(rawCode) {
    if (typeof window.Peer === 'undefined') {
      showToast('PeerJS ещё загружается, попробуй через пару секунд');
      return;
    }
    const code = String(rawCode || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length < 4) {
      showToast('Введи корректный код комнаты');
      return;
    }
    this.leave();
    this.roomCode = code;
    this.role = 'guest';
    this.members = [{ name: this.getMyName(), isHost: false }];

    const peer = new window.Peer();
    this.peer = peer;

    peer.on('open', () => {
      const conn = peer.connect(PEER_PREFIX + code, { reliable: true });
      this.hostConn = conn;

      conn.on('open', () => {
        conn.send({ type: 'hello', name: this.getMyName() });
        showToast(`Подключились к комнате ${code}!`);
        this.notifyUI();
      });

      conn.on('data', (msg) => {
        if (msg?.type === 'members') {
          this.members = msg.members || [];
          this.notifyUI();
        } else if (msg?.type === 'sync' && this.onRemoteSync) {
          this.suppressBroadcast = true;
          Promise.resolve(this.onRemoteSync(msg)).finally(() => {
            setTimeout(() => { this.suppressBroadcast = false; }, 400);
          });
        }
      });

      conn.on('close', () => {
        showToast('Диджей закрыл комнату');
        this.leave();
      });
    });

    peer.on('error', () => {
      showToast('Не удалось подключиться к комнате ' + code);
      this.leave();
    });

    this.notifyUI();
  },

  rebuildMembers() {
    this.members = [
      { name: this.getMyName() + ' (DJ)', isHost: true },
      ...[...this.connections.values()].map(c => ({ name: c.name, isHost: false }))
    ];
    this.notifyUI();
  },

  broadcastMembers() {
    if (this.role !== 'host') return;
    const payload = { type: 'members', members: this.members };
    for (const { conn } of this.connections.values()) {
      if (conn.open) conn.send(payload);
    }
  },

  sendStateTo(conn, audioEl) {
    const tr = currentTrack();
    if (!tr || !conn.open) return;
    conn.send({
      type: 'sync',
      track: compactTrack(tr),
      isPlaying: state.isPlaying,
      time: audioEl ? (audioEl.currentTime || 0) : 0,
      ts: Date.now()
    });
  },

  broadcastState(audioEl) {
    if (this.role !== 'host' || this.suppressBroadcast) return;
    const tr = currentTrack();
    if (!tr) return;
    const payload = {
      type: 'sync',
      track: compactTrack(tr),
      isPlaying: state.isPlaying,
      time: audioEl ? (audioEl.currentTime || 0) : 0,
      ts: Date.now()
    };
    for (const { conn } of this.connections.values()) {
      if (conn.open) conn.send(payload);
    }
  },

  leave() {
    if (this.hostConn) {
      try { this.hostConn.close(); } catch (_) {}
      this.hostConn = null;
    }
    for (const { conn } of this.connections.values()) {
      try { conn.close(); } catch (_) {}
    }
    this.connections.clear();
    if (this.peer) {
      try { this.peer.destroy(); } catch (_) {}
      this.peer = null;
    }
    this.role = null;
    this.roomCode = '';
    this.members = [];
    this.notifyUI();
  }
};

/**
 * Shareable playlist encoder/decoder (serverless, copy-paste code between friends!)
 */
export function encodePlaylistShareCode(playlist) {
  const payload = {
    n: playlist.name,
    t: playlist.tracks.slice(0, 100).map(tr => ({
      i: tr.id,
      s: tr.source,
      t: tr.title,
      a: tr.artist,
      c: tr.cover,
      d: tr.duration || 0
    }))
  };
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return 'h1m-pl:' + btoa(bin);
}

export function decodePlaylistShareCode(code) {
  const clean = String(code || '').trim();
  if (!clean.startsWith('h1m-pl:')) return null;
  try {
    const bin = atob(clean.slice(7));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    if (!parsed || !Array.isArray(parsed.t)) return null;
    return {
      name: parsed.n || 'Плейлист от кента',
      tracks: parsed.t.map(x => ({
        id: x.i,
        videoId: x.s === 'youtube' ? x.i.replace(/^yt:/, '') : '',
        audiusId: x.s === 'audius' ? x.i.replace(/^au:/, '') : '',
        source: x.s || 'youtube',
        title: x.t || 'Без названия',
        artist: x.a || 'Исполнитель',
        cover: x.c || '',
        duration: Number(x.d || 0)
      }))
    };
  } catch (_) {
    return null;
  }
}
