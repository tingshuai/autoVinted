import { contextBridge, ipcRenderer } from 'electron';
const updates = {
    getUpdateState: () => ipcRenderer.invoke('app-update:get'),
    checkUpdate: () => ipcRenderer.invoke('app-update:check'),
    startUpdate: () => ipcRenderer.invoke('app-update:start'),
    deferUpdate: () => ipcRenderer.invoke('app-update:defer'),
    onUpdateState: callback => {
        const listener = (_event, state) => callback(state);
        ipcRenderer.on('app-update:state', listener);
        return () => ipcRenderer.removeListener('app-update:state', listener);
    },
};
contextBridge.exposeInMainWorld('desktop', {
    ...updates,
    beginEmailImport: (id, country) => ipcRenderer.invoke('email-accounts:begin-import', id, country),
    endEmailImport: (id) => ipcRenderer.invoke('email-accounts:end-import', id),
    getWindowsClients: () => ipcRenderer.invoke('windows-clients:get'),
    pickWindowsClient: (client) => ipcRenderer.invoke('windows-clients:pick', client),
    resetWindowsClient: (client) => ipcRenderer.invoke('windows-clients:reset', client),
    onlineStatus: () => ipcRenderer.invoke('online:status'),
    serviceStatus: () => ipcRenderer.invoke('services:status'),
    getIosDevices: () => ipcRenderer.invoke('ios-devices:list'),
    startIosTaskOne: (udid) => ipcRenderer.invoke('ios-task-one:start', udid),
    readIosTaskOne: (udid) => ipcRenderer.invoke('ios-task-one:read', udid),
    startIosTaskTwo: (udid, country = 'GB') => ipcRenderer.invoke('ios-task-two:start', udid, country),
    readIosTaskTwo: (udid) => ipcRenderer.invoke('ios-task-two:read', udid),
    startIosTaskThree: (udid, accountId, country = 'GB') => ipcRenderer.invoke('ios-task-three:start', udid, accountId, country),
    startIosAccount: (accountId, country = 'GB') => ipcRenderer.invoke('ios-account:start', accountId, country),
    startIosQueue: (country = 'GB') => ipcRenderer.invoke('ios-queue:start', country),
    readIosTaskThree: (jobId) => ipcRenderer.invoke('ios-task-three:read', jobId),
    lastIosTaskThree: (udid, country = 'GB') => ipcRenderer.invoke('ios-task-three:last', udid, country),
    inspectIosDevice: (udid) => ipcRenderer.invoke('ios-devices:inspect', udid),
    readLastIosInspection: () => ipcRenderer.invoke('ios-devices:last-inspection'),
    rememberedLogin: () => ipcRenderer.invoke('online:remembered-login'),
    setRememberLogin: (remember) => ipcRenderer.invoke('online:set-remember', remember),
    onlineLogin: (username, password, remember) => ipcRenderer.invoke('online:login', username, password, remember),
    listCountries: () => ipcRenderer.invoke('countries:list'),
    getCountryEvents: (country = 'GB') => ipcRenderer.invoke('country:events', country),
    getSystemConfig: (country = 'GB') => ipcRenderer.invoke('system-config:get', country),
    setSystemConfig: (config, country = 'GB') => ipcRenderer.invoke('system-config:set', country, config),
    getNetworkPairs: (country = 'GB') => ipcRenderer.invoke('network-pairs:get', country),
    getNetworkAvailability: (country = 'GB') => ipcRenderer.invoke('network-availability:get', country),
    setNetworkPairs: (pairs, country = 'GB') => ipcRenderer.invoke('network-pairs:set', country, pairs),
    importTxt: (text) => ipcRenderer.invoke('accounts:parse', text),
    listEmailAccounts: (country = 'GB') => ipcRenderer.invoke('email-accounts:list', country),
    getHistoricalNetworkRows: (ids, country = 'GB') => ipcRenderer.invoke('email-accounts:historical-network-rows', country, ids),
    openBoundWindow: (id, country = 'GB') => ipcRenderer.invoke('email-accounts:open-window', country, id),
    setEmailEnabled: (id, enabled, country = 'GB') => ipcRenderer.invoke('email-accounts:set-enabled', country, id, enabled),
    setShopStatus: (id, shopStatus, country = 'GB') => ipcRenderer.invoke('email-accounts:set-shop-status', country, id, shopStatus),
    updateRefreshUrl: (id, refreshUrl, country = 'GB') => ipcRenderer.invoke('email-accounts:update-refresh-url', country, id, refreshUrl),
    deleteEmailAccount: (id, country = 'GB') => ipcRenderer.invoke('email-accounts:delete', country, id),
    importEmailFile: (filename, contents, country = 'GB', id, connection) => ipcRenderer.invoke('email-accounts:import', country, filename, contents, id, connection),
    onImportProgress: (callback) => {
        const listener = (_event, progress) => callback(progress);
        ipcRenderer.on('email-accounts:import-progress', listener);
        return () => ipcRenderer.removeListener('email-accounts:import-progress', listener);
    },
    start: (accounts, concurrency, country = 'GB', launchAccount = false, source) => ipcRenderer.invoke('queue:start', country, accounts, concurrency, launchAccount, source),
    addToWorkbenchQueue: (ids, country = 'GB') => ipcRenderer.invoke('workbench:add', country, ids),
    clearWorkbenchQueue: (country = 'GB') => ipcRenderer.invoke('workbench:clear', country),
    startWorkbenchQueue: (concurrency, country = 'GB') => ipcRenderer.invoke('workbench:start', country, concurrency),
    startAppeal: (id, country = 'GB') => ipcRenderer.invoke('appeal:start', country, id),
    startRegistration: (account, country = 'GB') => ipcRenderer.invoke('registration:start', country, account),
    stop: (country = 'GB') => ipcRenderer.invoke('queue:stop', country),
    restartWorker: (country = 'GB') => ipcRenderer.invoke('worker:restart', country),
    closeWindow: (windowId, country = 'GB') => ipcRenderer.invoke('bitbrowser:close', country, windowId),
    onEvent: (callback) => { const listener = (_, value) => callback(value); ipcRenderer.on('worker:event', listener); return () => ipcRenderer.removeListener('worker:event', listener); },
});
