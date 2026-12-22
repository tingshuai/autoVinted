import { contextBridge, ipcRenderer } from 'electron';
contextBridge.exposeInMainWorld('desktop', {
    getSystemConfig: () => ipcRenderer.invoke('system-config:get'),
    setSystemConfig: (config) => ipcRenderer.invoke('system-config:set', config),
    importTxt: (text) => ipcRenderer.invoke('accounts:parse', text),
    listEmailAccounts: () => ipcRenderer.invoke('email-accounts:list'),
    setEmailEnabled: (id, enabled) => ipcRenderer.invoke('email-accounts:set-enabled', id, enabled),
    setShopStatus: (id, shopStatus) => ipcRenderer.invoke('email-accounts:set-shop-status', id, shopStatus),
    updateRefreshUrl: (id, refreshUrl) => ipcRenderer.invoke('email-accounts:update-refresh-url', id, refreshUrl),
    deleteEmailAccount: (id) => ipcRenderer.invoke('email-accounts:delete', id),
    importEmailFile: (filename, contents) => ipcRenderer.invoke('email-accounts:import', filename, contents),
    start: (accounts, concurrency) => ipcRenderer.invoke('queue:start', accounts, concurrency),
    startRegistration: (account) => ipcRenderer.invoke('registration:start', account),
    stop: () => ipcRenderer.invoke('queue:stop'),
    restartWorker: () => ipcRenderer.invoke('worker:restart'),
    closeWindow: (windowId) => ipcRenderer.invoke('bitbrowser:close', windowId),
    onEvent: (callback) => { const listener = (_, value) => callback(value); ipcRenderer.on('worker:event', listener); return () => ipcRenderer.removeListener('worker:event', listener); },
});
