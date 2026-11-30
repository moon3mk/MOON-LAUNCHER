const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('moon', {
  activate: (code) => ipcRenderer.invoke('license:activate', code),
  prepareClient: () => ipcRenderer.invoke('client:prepare'),
  quitLoader: () => ipcRenderer.send('app:quit'),
  getStatus: () => ipcRenderer.invoke('license:status'),
  onStatus: (callback) => {
    const handler = (_event, status) => callback(status);
    ipcRenderer.on('license:changed', handler);
    return () => ipcRenderer.removeListener('license:changed', handler);
  }
});
