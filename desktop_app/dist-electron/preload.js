import { contextBridge, ipcRenderer } from 'electron';
contextBridge.exposeInMainWorld('desktop', {
    importTxt: (text) => ipcRenderer.invoke('accounts:parse', text),
    start: (accounts, concurrency) => ipcRenderer.invoke('queue:start', accounts, concurrency),
    stop: () => ipcRenderer.invoke('queue:stop'),
    restartWorker: () => ipcRenderer.invoke('worker:restart'),
    closeWindow: (windowId) => ipcRenderer.invoke('bitbrowser:close', windowId),
    onEvent: (callback) => { const listener = (_, value) => callback(value); ipcRenderer.on('worker:event', listener); return () => ipcRenderer.removeListener('worker:event', listener); },
});
