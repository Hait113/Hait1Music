const { contextBridge, ipcRenderer } = require('electron');

const proxyPort = ipcRenderer.sendSync('get-proxy-port');

contextBridge.exposeInMainWorld('Hait1Native', {
  isElectron: true,
  proxyPort,
  fetchJson: (opts) => ipcRenderer.invoke('native-fetch-json', opts),
  fetchText: (opts) => ipcRenderer.invoke('native-fetch-text', opts),
  updateDiscordRpc: (payload) => ipcRenderer.send('update-discord-rpc', payload),
  onMediaKey: (cb) => {
    ipcRenderer.on('media-key', (_ev, action) => cb(action));
  }
});
