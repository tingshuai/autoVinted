import { contextBridge, ipcRenderer } from 'electron';
import type { ImportProgress } from './import-progress.js';
import type { WindowsClient } from './windows-clients.js';
import type { UpdateBridge, UpdateState } from './update-types.js';
const updates: UpdateBridge = {
  getUpdateState: () => ipcRenderer.invoke('app-update:get'),
  checkUpdate: () => ipcRenderer.invoke('app-update:check'),
  startUpdate: () => ipcRenderer.invoke('app-update:start'),
  deferUpdate: () => ipcRenderer.invoke('app-update:defer'),
  onUpdateState: callback => {
    const listener = (_event: Electron.IpcRendererEvent, state: UpdateState) => callback(state);
    ipcRenderer.on('app-update:state', listener);
    return () => ipcRenderer.removeListener('app-update:state', listener);
  },
};
contextBridge.exposeInMainWorld('desktop', {
  ...updates,
  listSharedXinlan: () => ipcRenderer.invoke('xinlan-shared:list'),
  connectSharedXinlan: (input?: { profileId?: string; name?: string }) => ipcRenderer.invoke('xinlan-shared:connect', input),
  updateSharedXinlan: (id: string, input: { enabled?: boolean; name?: string }) => ipcRenderer.invoke('xinlan-shared:update', id, input),
  checkSharedXinlan: (id: string) => ipcRenderer.invoke('xinlan-shared:check', id),
  beginEmailImport: (id: string, country: string) => ipcRenderer.invoke('email-accounts:begin-import', id, country),
  endEmailImport: (id: string) => ipcRenderer.invoke('email-accounts:end-import', id),
  getWindowsClients: () => ipcRenderer.invoke('windows-clients:get'),
  pickWindowsClient: (client: WindowsClient) => ipcRenderer.invoke('windows-clients:pick', client),
  resetWindowsClient: (client: WindowsClient) => ipcRenderer.invoke('windows-clients:reset', client),
  onlineStatus: () => ipcRenderer.invoke('online:status'),
  remoteExecutionStatus: () => ipcRenderer.invoke('remote-execution:status'),
  setRemoteExecution: (enabled:boolean) => ipcRenderer.invoke('remote-execution:set-enabled',enabled),
  serviceStatus: () => ipcRenderer.invoke('services:status'),
  getIosDevices: () => ipcRenderer.invoke('ios-devices:list'),
  getWdaRenewal: () => ipcRenderer.invoke('wda-renewal:state'),
  chooseWdaCatalog: () => ipcRenderer.invoke('wda-renewal:folder'),
  chooseWdaSource: () => ipcRenderer.invoke('wda-renewal:source'),
  updateLocalWda: () => ipcRenderer.invoke('wda-renewal:update'),
  openAppleDownload: () => ipcRenderer.invoke('ios-devices:apple-download'),
  enableIosConnection: () => ipcRenderer.invoke('ios-devices:enable-connection'),
  retryIosCleanup: (udid:string,jobId:string,attempt:number) => ipcRenderer.invoke('ios-devices:retry-cleanup',udid,jobId,attempt),
  startIosTaskOne: (udid: string) => ipcRenderer.invoke('ios-task-one:start', udid),
  readIosTaskOne: (udid: string) => ipcRenderer.invoke('ios-task-one:read', udid),
  startIosTaskTwo: (udid: string, country = 'GB') => ipcRenderer.invoke('ios-task-two:start', udid, country),
  readIosTaskTwo: (udid: string) => ipcRenderer.invoke('ios-task-two:read', udid),
  startIosTaskThree: (udid: string, accountId: number, country = 'GB') => ipcRenderer.invoke('ios-task-three:start', udid, accountId, country),
  startIosAccount: (accountId: number, country = 'GB') => ipcRenderer.invoke('ios-account:start', accountId, country),
  continueIosEmailVerification: (accountId:number,country='GB')=>ipcRenderer.invoke('ios-account:continue-email-verification',accountId,country),
  loginIosAccount: (accountId:number,country='GB')=>ipcRenderer.invoke('ios-account:login',accountId,country),
  startIosQueue: (country = 'GB',concurrency?:number) => ipcRenderer.invoke('ios-queue:start', country,concurrency),
  readIosTaskThree: (jobId: string) => ipcRenderer.invoke('ios-task-three:read', jobId),
  lastIosTaskThree: (udid: string, country = 'GB') => ipcRenderer.invoke('ios-task-three:last', udid, country),
  inspectIosDevice: (udid: string) => ipcRenderer.invoke('ios-devices:inspect', udid),
  readLastIosInspection: () => ipcRenderer.invoke('ios-devices:last-inspection'),
  rememberedLogin: () => ipcRenderer.invoke('online:remembered-login'),
  setRememberLogin: (remember: boolean) => ipcRenderer.invoke('online:set-remember', remember),
  onlineLogin: (username: string, password: string, remember?: boolean) => ipcRenderer.invoke('online:login', username, password, remember),
  listCountries: () => ipcRenderer.invoke('countries:list'),
  getCountryEvents: (country = 'GB') => ipcRenderer.invoke('country:events', country),
  getSystemConfig: (country = 'GB') => ipcRenderer.invoke('system-config:get', country),
  setSystemConfig: (config: {refreshUrl:string;socks5:string}, country = 'GB') => ipcRenderer.invoke('system-config:set', country, config),
  getNetworkPairs: (country = 'GB') => ipcRenderer.invoke('network-pairs:get', country),
  getNetworkAvailability: (country = 'GB') => ipcRenderer.invoke('network-availability:get', country),
  setNetworkPairs: (pairs: unknown, country = 'GB') => ipcRenderer.invoke('network-pairs:set', country, pairs),
  setNetworkPairEnabled: (pairId: string, enabled: boolean, country = 'GB') =>
    ipcRenderer.invoke('network-pairs:set-enabled', country, pairId, enabled),
  importTxt: (text: string) => ipcRenderer.invoke('accounts:parse', text),
  listEmailAccounts: (country = 'GB') => ipcRenderer.invoke('email-accounts:list', country),
  getHistoricalNetworkRows: (ids: string[], country = 'GB') => ipcRenderer.invoke('email-accounts:historical-network-rows', country, ids),
  openBoundWindow: (id: number, country = 'GB') => ipcRenderer.invoke('email-accounts:open-window', country, id),
  setEmailEnabled: (id: number, enabled: boolean, country = 'GB') => ipcRenderer.invoke('email-accounts:set-enabled', country, id, enabled),
  setShopStatus: (id: number, shopStatus: string, country = 'GB') => ipcRenderer.invoke('email-accounts:set-shop-status', country, id, shopStatus),
  updateRefreshUrl: (id: number, refreshUrl: string, country = 'GB') => ipcRenderer.invoke('email-accounts:update-refresh-url', country, id, refreshUrl),
  deleteEmailAccount: (id: number, country = 'GB') => ipcRenderer.invoke('email-accounts:delete', country, id),
  importEmailFile: (filename: string, contents: string | ArrayBuffer, country = 'GB', id?: string) =>
    ipcRenderer.invoke('email-accounts:import', country, filename, contents, id),
  onImportProgress: (callback: (progress: ImportProgress) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: ImportProgress) => callback(progress);
    ipcRenderer.on('email-accounts:import-progress', listener);
    return () => ipcRenderer.removeListener('email-accounts:import-progress', listener);
  },
  start: (accounts: unknown[], concurrency: number, country = 'GB', launchAccount = false, source?: 'account-row') => ipcRenderer.invoke('queue:start', country, accounts, concurrency, launchAccount, source),
  addToWorkbenchQueue: (ids: (number|string)[], country = 'GB') => ipcRenderer.invoke('workbench:add', country, ids),
  clearWorkbenchQueue: (country = 'GB') => ipcRenderer.invoke('workbench:clear', country),
  startWorkbenchQueue: (concurrency: number, country = 'GB') => ipcRenderer.invoke('workbench:start', country, concurrency),
  startAppeal: (id: number, country = 'GB') => ipcRenderer.invoke('appeal:start', country, id),
  startRegistration: (account: unknown, country = 'GB') => ipcRenderer.invoke('registration:start', country, account),
  stop: (country = 'GB') => ipcRenderer.invoke('queue:stop', country),
  restartWorker: (country = 'GB') => ipcRenderer.invoke('worker:restart', country),
  closeWindow: (windowId: string, country = 'GB') => ipcRenderer.invoke('bitbrowser:close', country, windowId),
  onEvent: (callback: (event: unknown) => void) => { const listener = (_: Electron.IpcRendererEvent, value: unknown) => callback(value); ipcRenderer.on('worker:event', listener); return () => ipcRenderer.removeListener('worker:event', listener); },
});
