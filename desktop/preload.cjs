// The only doors between the window and the rest of the app.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('agentgrid', {
  send: (msg) => ipcRenderer.send('host', msg),
  onHost: (fn) => ipcRenderer.on('host', (_e, msg) => fn(msg)),
  onCommand: (fn) => ipcRenderer.on('command', (_e, msg) => fn(msg)),
  // A dropped file's path on disk.
  pathOf: (file) => webUtils.getPathForFile(file),
});
