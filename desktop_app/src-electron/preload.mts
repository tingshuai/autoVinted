import { contextBridge, ipcRenderer } from 'electron';
contextBridge.exposeInMainWorld('desktop', {
  importTxt: (text: string) => ipcRenderer.invoke('accounts:parse', text),
  start: (accounts: unknown[], concurrency: number) => ipcRenderer.invoke('queue:start', accounts, concurrency),
  stop: () => ipcRenderer.invoke('queue:stop'),
  restartWorker: () => ipcRenderer.invoke('worker:restart'),
  closeWindow: (windowId: string) => ipcRenderer.invoke('bitbrowser:close', windowId),
  onEvent: (callback: (event: unknown) => void) => { const listener = (_: Electron.IpcRendererEvent, value: unknown) => callback(value); ipcRenderer.on('worker:event', listener); return () => ipcRenderer.removeListener('worker:event', listener); },
});
