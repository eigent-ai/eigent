const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('ipcRenderer', {
  invoke: (channel, ...args) =>
    ipcRenderer.invoke('preview-test-file', channel, args),
});
contextBridge.exposeInMainWorld('electronAPI', {
  readFileAsDataUrl: (path) =>
    ipcRenderer.invoke('preview-test-file', 'read-image', [path]),
  onPreviewGuestPointerDown: (callback) => {
    const listener = (_event, guestId) => callback(guestId);
    ipcRenderer.on('preview-guest-pointer-down', listener);
    return () => ipcRenderer.off('preview-guest-pointer-down', listener);
  },
});
