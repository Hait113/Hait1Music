// Zero-dependency Discord Rich Presence over local Windows/Unix IPC pipe
const net = require('net');
const crypto = require('crypto');

// Public Discord App ID for Hait1Music (user can override via env DISCORD_CLIENT_ID)
const DEFAULT_CLIENT_ID = process.env.DISCORD_CLIENT_ID || '1316789212345678901';

function encodeFrame(op, payload) {
  const data = Buffer.from(JSON.stringify(payload), 'utf8');
  const header = Buffer.alloc(8);
  header.writeInt32LE(op, 0);
  header.writeInt32LE(data.length, 4);
  return Buffer.concat([header, data]);
}

class DiscordRPCClient {
  constructor(clientId = DEFAULT_CLIENT_ID) {
    this.clientId = clientId;
    this.socket = null;
    this.connected = false;
    this.connecting = false;
    this.lastActivity = null;
  }

  getPipePath(id = 0) {
    if (process.platform === 'win32') return `\\\\?\\pipe\\discord-ipc-${id}`;
    const dir = process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || '/tmp';
    return `${dir}/discord-ipc-${id}`;
  }

  connect(pipeId = 0) {
    if (this.connected || this.connecting || pipeId > 3) return;
    this.connecting = true;
    const sock = net.createConnection(this.getPipePath(pipeId), () => {
      this.socket = sock;
      this.connected = true;
      this.connecting = false;
      try {
        sock.write(encodeFrame(0, { v: 1, client_id: this.clientId }));
      } catch (_) {}
      if (this.lastActivity) {
        setTimeout(() => this.setActivity(this.lastActivity), 800);
      }
    });

    sock.on('error', () => {
      this.connected = false;
      this.connecting = false;
      sock.destroy();
      if (pipeId < 3) this.connect(pipeId + 1);
    });

    sock.on('close', () => {
      this.connected = false;
      this.connecting = false;
      this.socket = null;
    });
  }

  setActivity(info) {
    this.lastActivity = info;
    if (!this.connected) {
      this.connect(0);
      return;
    }
    if (!this.socket || this.socket.destroyed) return;

    try {
      if (!info) {
        this.socket.write(encodeFrame(1, {
          cmd: 'SET_ACTIVITY',
          args: { pid: process.pid, activity: null },
          nonce: crypto.randomUUID()
        }));
        return;
      }

      const now = Math.floor(Date.now() / 1000);
      const activity = {
        type: 2, // Listening
        details: String(info.title || 'Hait1Music').slice(0, 120),
        state: String(info.artist || 'Музыка').slice(0, 120),
        assets: {
          large_image: info.cover || 'hait1music',
          large_text: info.waveActive ? 'Hait1Music • Моя волна' : 'Hait1Music'
        }
      };

      if (info.isPlaying && info.duration > 0) {
        const start = now - Math.floor(info.currentTime || 0);
        activity.timestamps = {
          start,
          end: start + Math.floor(info.duration)
        };
      }

      this.socket.write(encodeFrame(1, {
        cmd: 'SET_ACTIVITY',
        args: { pid: process.pid, activity },
        nonce: crypto.randomUUID()
      }));
    } catch (_) {}
  }

  destroy() {
    if (this.socket) {
      try { this.socket.destroy(); } catch (_) {}
      this.socket = null;
    }
    this.connected = false;
  }
}

module.exports = { DiscordRPCClient };
