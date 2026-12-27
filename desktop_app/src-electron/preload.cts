const { contextBridge, ipcRenderer }: typeof import('electron') = require('electron');
import type { Desktop } from './model.js';

const api: Desktop = {
  snapshot: country => ipcRenderer.invoke('ios:snapshot', country),
  accountCopyOptions: (country, id) => ipcRenderer.invoke('ios:account-copy-options', country, id),
  accountHistory: (country, id, before) => ipcRenderer.invoke('ios:account-history', country, id, before),
  copyAccountField: (country, id, field) => ipcRenderer.invoke('ios:account-copy-field', country, id, field),
  importFile: country => ipcRenderer.invoke('ios:import', country),
  importDroppedFile: (country, filename, contents) => ipcRenderer.invoke('ios:import-drop', country, filename, contents),
  enqueue: (country, action, ids, device, linkId, reviewCandidate) =>
    ipcRenderer.invoke('ios:enqueue', country, action, ids, device, linkId, reviewCandidate),
  enqueueAppealReceipt: (country, id, device, noticeUrl, body) => ipcRenderer.invoke('ios:appeal-receipt', country, id, device, noticeUrl, body),
  enqueueAppealOpen: (country, id, device, noticeUrl) => ipcRenderer.invoke('ios:appeal-open', country, id, device, noticeUrl),
  releaseAppealHandoff: (country, jobId) => ipcRenderer.invoke('ios:release-appeal-handoff', country, jobId),
  cancelQueue: country => ipcRenderer.invoke('ios:cancel', country),
  enable: (country, id, enabled) => ipcRenderer.invoke('ios:enable', country, id, enabled),
  deleteAccount: (country, id) => ipcRenderer.invoke('ios:delete-account', country, id),
  steps: id => ipcRenderer.invoke('ios:steps', id),
  openJobEvidence: (country, id) => ipcRenderer.invoke('ios:job-evidence', country, id),
  connectXinlan: (region, uid, sign) => ipcRenderer.invoke('ios:xinlan-connect', region, uid, sign),
  findXinlanClient: () => ipcRenderer.invoke('ios:xinlan-client-find'),
  chooseXinlanClient: () => ipcRenderer.invoke('ios:xinlan-client-choose'),
  launchXinlanClient: () => ipcRenderer.invoke('ios:xinlan-client-launch'),
  resumeXinlanBatch: (country, importId) => ipcRenderer.invoke('ios:xinlan-batch-resume', country, importId),
  syncXinlan: (country, ids) => ipcRenderer.invoke('ios:xinlan-sync', country, ids),
  review: (country, id) => ipcRenderer.invoke('ios:public-review', country, id),
  listTabs: () => ipcRenderer.invoke('ios:tabs'),
  addLink: (country, label, selector, cooldown, device) => ipcRenderer.invoke('ios:add-link', country, label, selector, cooldown, device),
  updateLink: (country, id, label, cooldown, device) => ipcRenderer.invoke('ios:update-link', country, id, label, cooldown, device),
  removeLink: (country, id) => ipcRenderer.invoke('ios:remove-link', country, id),
  verifyLink: (country, id) => ipcRenderer.invoke('ios:verify-link', country, id),
  connectRefreshStatus: (server, token) => ipcRenderer.invoke('ios:refresh-status-connect', server, token),
  stopRefreshStatus: () => ipcRenderer.invoke('ios:refresh-status-stop'),
  syncRefreshStatus: () => ipcRenderer.invoke('ios:refresh-status-sync'),
};
contextBridge.exposeInMainWorld('desktop', api);
