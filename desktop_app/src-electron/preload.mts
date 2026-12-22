import { contextBridge, ipcRenderer } from 'electron';
contextBridge.exposeInMainWorld('desktop', {
  getSystemConfig: () => ipcRenderer.invoke('system-config:get'),
  setSystemConfig: (config: {refreshUrl:string;socks5:string}) => ipcRenderer.invoke('system-config:set', config),
  importTxt: (text: string) => ipcRenderer.invoke('accounts:parse', text),
  listEmailAccounts: () => ipcRenderer.invoke('email-accounts:list'),
  setEmailEnabled: (id: number, enabled: boolean) => ipcRenderer.invoke('email-accounts:set-enabled', id, enabled),
  setShopStatus: (id: number, shopStatus: string) => ipcRenderer.invoke('email-accounts:set-shop-status', id, shopStatus),
  updateRefreshUrl: (id: number, refreshUrl: string) => ipcRenderer.invoke('email-accounts:update-refresh-url', id, refreshUrl),
  bindAccountWindow: (id: number, adPhoneNumber: string, windowId: string, windowSeq: string) => ipcRenderer.invoke('email-accounts:bind-window', id, adPhoneNumber, windowId, windowSeq),
  deleteEmailAccount: (id: number) => ipcRenderer.invoke('email-accounts:delete', id),
  importEmailFile: (filename: string, contents: string) => ipcRenderer.invoke('email-accounts:import', filename, contents),
  start: (accounts: unknown[], concurrency: number) => ipcRenderer.invoke('queue:start', accounts, concurrency),
  stop: () => ipcRenderer.invoke('queue:stop'),
  restartWorker: () => ipcRenderer.invoke('worker:restart'),
  closeWindow: (windowId: string) => ipcRenderer.invoke('bitbrowser:close', windowId),
  onEvent: (callback: (event: unknown) => void) => { const listener = (_: Electron.IpcRendererEvent, value: unknown) => callback(value); ipcRenderer.on('worker:event', listener); return () => ipcRenderer.removeListener('worker:event', listener); },
});
