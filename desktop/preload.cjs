const { contextBridge, ipcRenderer } = require('electron');
const on = {}; ipcRenderer.on('dub', (e, name, data) => on[name]?.(data));
contextBridge.exposeInMainWorld('dubHost', { files: 'app://dublab/files/', call: (name, args) => ipcRenderer.invoke('dub', name, args), on: (name, f) => { on[name] = f; } });
