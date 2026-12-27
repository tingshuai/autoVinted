import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, safeStorage, shell, Tray } from 'electron';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { promises as fs, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { accountCopyFields, actions, countries } from './model.js';
import type { Account, Action, Country, Device, EmailImportResult, Job, Region, SharedRefreshStatus, Snapshot } from './model.js';
import { EmailImportFormatError, emailImportExtensions, emailImportMaxBytes, emailImportSizeError, validateEmailImport } from './email-import-format.js';
import { BhMailerApi, parseMailboxOAuth } from './bhmailer-api.js';
import type { BhMailerConfig } from './bhmailer-api.js';
import { assignXinlanSourceGroup, XinlanSourceGroupMissing, xinlanSourceGroup } from './xinlan-groups.js';
import { locateXinlanClient } from './xinlan-client.js';
import { checkPublicMember } from './public-review.js';
import { exchangeRefreshStatus, statusBase, statusScope } from './refresh-status.js';
import type { StatusConnection, StatusProjection } from './refresh-status.js';
import { authorizedRefreshUrl, refreshIpInBackground, socks5Configuration } from './ip-refresh.js';
import type { RefreshReceipt } from './ip-refresh.js';

const project = app.isPackaged ? path.join(process.resourcesPath, 'automation')
  : fileURLToPath(new URL('../..', import.meta.url));
const appData = process.env.AUTOVINTED_IOS_DATA || path.join(process.env.VINTED_CODEX_DATA_DIR || 'D:\\CodexData', 'autovinted-ios');
const assets = path.join(app.getAppPath(), 'dist');
const python = process.env.AUTOVINTED_IOS_PYTHON || (app.isPackaged &&
  existsSync(path.join(process.resourcesPath, 'python', 'python.exe'))
    ? path.join(process.resourcesPath, 'python', 'python.exe') : 'python');
const connectionPath = path.join(appData, 'xinlan.dat');
const xinlanClientPath = path.join(appData, 'xinlan-client.txt');
const statusConnectionPath = path.join(appData, 'refresh-status.dat');
const xinlanRegions: Record<Region, string> = {
  mainland: 'https://bsh.bhdata.com:30015/bhmailer',
  hongkong: 'https://authhk.bhdata.com:30015/bhmailer',
};
let window: BrowserWindow | null = null;
let tray: Tray | null = null;
let recorderProcess: ChildProcess | null = null;
let recorderUrl = '';
let xinlan: BhMailerApi | null = null;
let devices: Device[] = [];
let deviceError: string | null = null;
let ticking = false;
let syncing = false;
let connectingXinlan = false;
let reviewBusy = false;
let statusConnection: StatusConnection | null = null;
let sharedRefresh: SharedRefreshStatus = { publisher: null, links: [], error: null };
let statusSync: Promise<void> | null = null;

function bridge<T>(command: string, args: Record<string, unknown> = {}, timeout = 30000,
  refresh?: () => Promise<RefreshReceipt>): Promise<T> {
  return new Promise((resolve, reject) => {
    const child = spawn(python, ['-B', '-m', 'vinted_automation.desktop_bridge'], {
      cwd: project, windowsHide: true,
      env: { ...process.env, AUTOVINTED_IOS_DATA: appData, PYTHONIOENCODING: 'utf-8',
        VINTED_TEST_DB_URL: recorderUrl || 'http://127.0.0.1:1', AUTOVINTED_REFRESH_PIPE: refresh ? '1' : '0' },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let reply: { ok: boolean; result: T; error?: string } | undefined;
    let refreshRequested = false;
    const timer = timeout ? setTimeout(() => child.kill(), timeout) : null;
    createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', line => {
      try {
        const entry = JSON.parse(line);
        if (typeof entry.ok === 'boolean') reply = entry;
        if (refresh && entry.event === 'refresh-ip' && !refreshRequested) {
          refreshRequested = true;
          void refresh().catch((): RefreshReceipt => ({ state: 'unknown', cooldown: 0 }))
            .then(result => { if (child.stdin.writable) child.stdin.end(`${JSON.stringify(result)}\n`); });
        }
      } catch { /* The runner can emit additional diagnostic lines. */ }
    });
    child.stdin.on('error', () => {});
    child.on('error', () => reject(new Error('无法启动 iOS 自动化运行器，请检查 Python')));
    child.on('close', () => {
      if (timer) clearTimeout(timer);
      if (reply?.ok) resolve(reply.result);
      else reject(new Error(reply?.error || 'iOS 自动化运行器未返回完整结果'));
    });
    const payload = `${JSON.stringify({ command, ...args })}\n`;
    if (refresh) child.stdin.write(payload);
    else child.stdin.end(payload);
  });
}

async function startRecorder() {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(python, ['-B', '-u', '-m', 'db.local_service'], {
      cwd: project, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, VINTED_TEST_DB: path.join(appData, 'recorder.sqlite3'),
        VINTED_TEST_DB_PORT: '0', VINTED_TEST_DB_HOST: '127.0.0.1' },
    });
    recorderProcess = child;
    let output = '';
    const deadline = setTimeout(() => { child.kill(); reject(new Error('独立 Recorder 数据库启动超时')); }, 10000);
    child.stdout.setEncoding('utf8').on('data', data => {
      output += data;
      const match = output.match(/SQLite service listening on 127\.0\.0\.1:(\d+);/);
      if (match) {
        clearTimeout(deadline);
        recorderUrl = `http://127.0.0.1:${match[1]}`;
        resolve();
      }
    });
    child.once('error', () => {
      clearTimeout(deadline);
      reject(new Error('独立 Recorder 无法启动'));
    });
    child.once('exit', () => {
      clearTimeout(deadline);
      recorderUrl = '';
      recorderProcess = null;
      reject(new Error('独立 Recorder 进程退出'));
    });
  });
}

function countryCode(value: unknown): Country {
  if (typeof value !== 'string' || !Object.hasOwn(countries, value)) throw new Error('选择有效国家');
  return value as Country;
}

function accountIds(values: unknown): number[] {
  if (!Array.isArray(values) || values.length > 1000 ||
      !values.every(value => Number.isSafeInteger(value) && value > 0)) throw new Error('选择有效账号');
  return [...new Set(values)];
}

function localHandler(channel: string, handler: (...args: any[]) => unknown) {
  ipcMain.handle(`ios:${channel}`, (event, ...args) => {
    if (!window || event.sender.id !== window.webContents.id || event.senderFrame !== window.webContents.mainFrame) {
      throw new Error('无法核实桌面工作台来源');
    }
    return handler(...args);
  });
}

type Claimed = Job & { country: Country; device: string; link: { refresh_url: string | null } | null };

async function migrateSavedRefreshUrls() {
  const rows = await bridge<{ id: string; encrypted_url: string }[]>('legacy-refresh-urls');
  for (const row of rows) {
    let url;
    try {
      url = authorizedRefreshUrl(safeStorage.decryptString(Buffer.from(row.encrypted_url, 'base64')));
    } catch { continue; }
    await bridge('migrate-refresh-url', { id: row.id, encrypted_url: row.encrypted_url, refreshUrl: url.href });
  }
}
type PrivateAccount = Pick<Account, 'id' | 'email' | 'filename'> & { fields: Record<string, string> };
type ArchivedImport = { importId: number | null; added: number; skipped: number };

function xinlanScope(api: BhMailerApi) {
  return createHash('sha256').update(JSON.stringify([api.config.base, api.config.uid])).digest('hex');
}

async function syncArchivedXinlan(country: Country, ids: number[], api: BhMailerApi) {
  if (syncing) throw new Error('心蓝同步正在执行');
  if (connectingXinlan || api !== xinlan) throw new Error('心蓝授权正在切换，请重新同步');
  const scope = xinlanScope(api);
  syncing = true;
  try {
    const accounts = await bridge<PrivateAccount[]>('xinlan-accounts', { country, ids });
    const current = await api.accountEmails();
    const missing = accounts.filter(account => !current.has(account.email));
    for (const account of missing) {
      const fields = account.fields;
      try {
        await api.setAccount({ email: account.email, pass: fields.shop_email_password, tfakey: fields.two_factor_auth,
          proofemail: fields.recovery_email, ...parseMailboxOAuth(fields.login_credentials) });
      } catch {
        // The readback determines whether the provider kept a write after a network interruption.
        break;
      }
    }
    const verified = missing.length ? await api.accountEmails() : current;
    const confirmed = accounts.filter(account => verified.has(account.email));
    await bridge('xinlan-inventory', { country, scope, ids, verifiedIds: confirmed.map(account => account.id) });
    const groups = new Map<string, PrivateAccount[]>();
    for (const account of confirmed) {
      const name = xinlanSourceGroup(country, account.filename);
      groups.set(name, [...(groups.get(name) ?? []), account]);
    }
    let assigned = 0;
    const missingGroups: string[] = [];
    for (const [name, members] of groups) {
      try {
        await assignXinlanSourceGroup(members.map(account => account.email), name, api);
        await bridge('xinlan-group', { country, scope, ids: members.map(account => account.id), group: name });
        assigned += members.length;
      } catch (error) {
        if (error instanceof XinlanSourceGroupMissing) missingGroups.push(name);
      }
    }
    const result = `心蓝读回 ${confirmed.length}/${accounts.length} 个账号，分组核对 ${assigned}/${confirmed.length} 个。`;
    if (missingGroups.length) return `${result}请在心蓝建立根分组：${missingGroups.join('、')}。`;
    if (assigned < accounts.length) return result + '其余账号仍待同步，可继续核对。';
    return result;
  } finally {
    syncing = false;
  }
}

async function syncPendingXinlanBatch(country: Country, importId: number, api: BhMailerApi) {
  const ids = await bridge<number[]>('xinlan-pending-batch', { country, importId, scope: xinlanScope(api) });
  if (ids.length) return syncArchivedXinlan(country, ids, api);
}

async function currentXinlanClient() {
  const selected = await fs.readFile(xinlanClientPath, 'utf8').catch(error => {
    if (error?.code === 'ENOENT') return process.env.AUTOVINTED_XINLAN_EXE;
    throw error;
  });
  return locateXinlanClient(selected);
}
type ScheduledReview = { id: number; country: Country; username: string; lease_token: string };

async function refreshQueue() {
  if (ticking) return;
  ticking = true;
  try {
    await bridge('recover-interrupted', { activeJobs: [...activeWorkers] });
    devices = await bridge<Device[]>('inventory');
    deviceError = null;
    for (let attempt = 0; attempt < devices.length; attempt++) {
      const job = await bridge<Claimed | null>('claim', {
        devices: devices.filter(device => device.ready).map(d => d.id), configured_refresh_only: true,
      });
      if (!job) break;
      void runPhone(job);
    }
  } catch (error) {
    deviceError = error instanceof Error ? error.message : '设备检查失败';
  } finally {
    ticking = false;
    updateTray();
  }
}

async function refreshPublicReviews() {
  if (reviewBusy) return;
  reviewBusy = true;
  try {
    const due = await bridge<ScheduledReview | null>('next-review');
    if (!due) return;
    const result = await checkPublicMember(due.country, due.username);
    await bridge('finish-review', { id: due.id, leaseToken: due.lease_token, result });
  } catch { /* The claim expires when a review cannot commit. */ }
  finally { reviewBusy = false; }
}

function syncSharedRefresh() {
  const connection = statusConnection;
  if (!connection) return Promise.resolve();
  if (statusSync) return statusSync;
  statusSync = (async () => {
    try {
      const projection = await bridge<StatusProjection>('refresh-status-projection', { scope: statusScope(connection) });
      if (connection !== statusConnection) return;
      const reply = await exchangeRefreshStatus(connection.base, connection.token, projection);
      if (reply.publisher !== connection.publisher) throw new Error('刷新状态服务的发布端身份已变化');
      if (connection === statusConnection) sharedRefresh = { ...reply, error: null };
    } catch (error) {
      if (connection === statusConnection) {
        sharedRefresh = { ...sharedRefresh, error: error instanceof Error ? error.message : '刷新状态同步失败' };
      }
    }
  })().finally(() => { statusSync = null; });
  return statusSync;
}

const activeWorkers = new Set<string>();
async function runPhone(job: Claimed) {
  activeWorkers.add(job.id);
  try {
    const url = job.link?.refresh_url;
    const refresh = job.action === 'environment.refresh' && url
      ? async () => refreshIpInBackground(url) : undefined;
    await bridge('run-phone', { country: job.country, id: job.id, mailbox: xinlan?.config,
      desktop_refresh: job.action === 'environment.refresh',
      stop_at_email_verification: process.env.AUTOVINTED_IOS_ACCEPT_EMAIL_VERIFICATION === '1',
    }, 0, refresh);
  } catch (error) {
    deviceError = error instanceof Error ? error.message : '手机任务记录待核实';
  } finally {
    activeWorkers.delete(job.id);
    updateTray();
  }
}

localHandler('snapshot', async raw => {
  const result = await bridge<Omit<Snapshot, 'devices' | 'deviceError' | 'xinlan' | 'sharedRefresh'>>('snapshot', {
    country: countryCode(raw), xinlanScope: xinlan ? xinlanScope(xinlan) : null,
  });
  for (const job of result.jobs) {
    if (job.status === 'running' && !activeWorkers.has(job.id)) job.pending_verification = true;
  }
  for (const link of result.links) {
    if (link.job_id && !activeWorkers.has(link.job_id)) link.pending_verification = true;
  }
  return { ...result, devices, deviceError, xinlan: Boolean(xinlan), sharedRefresh };
});

localHandler('account-copy-options', (country, id) =>
  bridge('account-copy-options', { country: countryCode(country), id: accountIds([id])[0] }));
localHandler('account-history', (country, id, before) =>
  bridge('account-history', { country: countryCode(country), id: accountIds([id])[0], before }));
localHandler('account-copy-field', async (country, id, field) => {
  if (typeof field !== 'string' || !Object.hasOwn(accountCopyFields, field)) throw new Error('此账号字段不可复制');
  const value = await bridge<string>('account-copy-value', { country: countryCode(country), id: accountIds([id])[0], field });
  clipboard.writeText(value);
});
async function archiveEmailFile(country: Country, filename: string, contents: ArrayBuffer): Promise<EmailImportResult> {
  if (contents.byteLength > emailImportMaxBytes) return { formatError: emailImportSizeError };
  let rows: ReturnType<typeof validateEmailImport>;
  try {
    rows = validateEmailImport(filename, contents);
  } catch (error) {
    if (error instanceof EmailImportFormatError) return { formatError: error.message };
    throw error;
  }
  const archive = await bridge<ArchivedImport>('archive', { country, filename, rows, original: Buffer.from(contents).toString('base64') });
  const api = xinlan;
  if (!archive.importId || !api) return archive;
  try {
    const xinlanStatus = await syncPendingXinlanBatch(country, archive.importId, api);
    return xinlanStatus ? { ...archive, xinlanStatus } : archive;
  } catch {
    return { ...archive, xinlanStatus: '已保留本机存档。心蓝核对尚未完成，可重导同一文件继续同步。' };
  }
}

localHandler('import', async raw => {
  const country = countryCode(raw);
  const selected = await dialog.showOpenDialog(window!, {
    title: '选择邮箱账号文件', properties: ['openFile'],
    filters: [{ name: '邮箱账号', extensions: emailImportExtensions.split(',').map(value => value.slice(1)) }],
  });
  const file = selected.filePaths[0];
  if (selected.canceled || !file) return null;
  const stat = await fs.stat(file);
  if (stat.size > emailImportMaxBytes || !stat.isFile()) return { formatError: emailImportSizeError };
  return archiveEmailFile(country, path.basename(file), new Uint8Array(await fs.readFile(file)).buffer);
});
localHandler('import-drop', (raw, filename, contents) => {
  if (typeof filename !== 'string' || !filename || filename !== path.basename(filename) ||
      filename.length > 255 || !(contents instanceof ArrayBuffer)) {
    return { formatError: '请选择一个有效的邮箱账号文件。' };
  }
  return archiveEmailFile(countryCode(raw), filename, contents);
});
localHandler('enqueue', (country, action: Action, ids, device, linkId, reviewCandidate) => {
  if (typeof action !== 'string' || !Object.hasOwn(actions, action)) throw new Error('选择有效任务');
  const ready = devices.filter(item => item.ready);
  const usesNetwork = ['environment.refresh', 'vinted.google_register', 'vinted.safari_register'].includes(action);
  if (usesNetwork && !device && ready.length === 1) device = ready[0].id;
  if ((actions[action].requiresDevice || usesNetwork && ready.length > 1 || device != null) &&
      !ready.some(item => item.id === device)) {
    throw new Error('请选择执行本任务的已就绪 iPhone');
  }
  if (action === 'environment.refresh' && (typeof linkId !== 'string' || !/^[0-9a-f-]{36}$/.test(linkId))) {
    throw new Error('请选择要使用的网络配置');
  }
  if (linkId != null && (typeof linkId !== 'string' || !/^[0-9a-f-]{36}$/.test(linkId))) throw new Error('请选择有效的网络配置');
  return bridge('enqueue', { country: countryCode(country), action, ids: accountIds(ids), device, linkId, reviewCandidate });
});
localHandler('cancel', country => bridge('cancel-queued', { country: countryCode(country) }));
localHandler('appeal-receipt', (country, id, device, noticeUrl, body) => {
  if (!devices.some(item => item.id === device && item.ready)) {
    throw new Error('请选择执行本任务的已就绪 iPhone');
  }
  if (typeof noticeUrl !== 'string' || noticeUrl.length > 2048 || typeof body !== 'string' || body.length > 10000) {
    throw new Error('请检查官方通知链接和申诉正文');
  }
  return bridge('appeal-receipt', { country: countryCode(country), id: accountIds([id])[0], device, noticeUrl, body });
});
localHandler('appeal-open', (country, id, device, noticeUrl) => {
  if (!devices.some(item => item.id === device && item.ready)) {
    throw new Error('请选择执行本任务的已就绪 iPhone');
  }
  if (typeof noticeUrl !== 'string' || noticeUrl.length > 2048) throw new Error('请检查官方封禁通知链接');
  return bridge('appeal-open', { country: countryCode(country), id: accountIds([id])[0], device, noticeUrl });
});
localHandler('release-appeal-handoff', (country, id) => {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) throw new Error('请选择正在手动处理的申诉');
  return bridge('release-appeal-handoff', { country: countryCode(country), id });
});
localHandler('enable', (country, id, enabled) => bridge('enable', {
  country: countryCode(country), id: accountIds([id])[0], enabled: enabled === true,
}));
localHandler('delete-account', async (rawCountry, rawId) => {
  const country = countryCode(rawCountry);
  const id = accountIds([rawId])[0];
  const snapshot = await bridge<Snapshot>('snapshot', { country });
  const account = snapshot.accounts.find(row => row.id === id);
  const owner = window;
  if (!account) throw new Error('找不到该国家下选中的邮箱账号');
  if (!owner || owner.isDestroyed()) return false;
  const answer = await dialog.showMessageBox(owner, {
    type: 'warning', buttons: ['取消', '删除账号'], defaultId: 0, cancelId: 0,
    message: `删除${countries[country][0]}站账号 ${account.email}？`,
    detail: '删除此账号及其业务记录，取消待运行任务。导入原件和 Recorder 运行记录将保留。',
  });
  if (answer.response !== 1) return false;
  await bridge('delete-account', { country, id });
  return true;
});
localHandler('steps', id => bridge('recorder-steps', { id }));
localHandler('job-evidence', async (country, id) => {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) throw new Error('请选择任务');
  const png = await bridge<string>('job-evidence', { country: countryCode(country), id });
  if (await shell.openPath(png)) throw new Error('无法打开原始截图，请检查 Windows 的图片查看器');
});
function networkPairInput(rawUrl: unknown, socks: unknown) {
  if (typeof rawUrl !== 'string' || rawUrl.length > 4096 || typeof socks !== 'string' || socks.length > 2048) {
    throw new Error('请填写刷新链接和 SOCKS5');
  }
  const url = authorizedRefreshUrl(rawUrl);
  const selector = createHash('sha256').update(url.searchParams.get('license')!).digest('hex');
  return { selector, refreshUrl: url.href, socks5: socks5Configuration(socks) };
}

localHandler('add-link', (country, label, rawUrl, socks5, cooldown) =>
  bridge('add-link', { country: countryCode(country), label, cooldown, ...networkPairInput(rawUrl, socks5) }));
localHandler('saved-network-pair', (country, id) => {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) throw new Error('请选择网络配置');
  return bridge('saved-network-pair', { country: countryCode(country), id });
});
localHandler('update-link', (rawCountry, id, label, rawUrl, socks5, cooldown) => {
  const country = countryCode(rawCountry);
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) throw new Error('请选择网络配置');
  return bridge('update-link', { country, id, label, cooldown, ...networkPairInput(rawUrl, socks5) });
});
localHandler('remove-link', async (rawCountry, id) => {
  const country = countryCode(rawCountry);
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) throw new Error('请选择刷新链接');
  const link = (await bridge<Snapshot>('snapshot', { country })).links.find(row => row.id === id);
  const owner = window;
  if (!link) throw new Error('找不到该国家下选中的刷新链接');
  if (!owner || owner.isDestroyed()) return false;
  const answer = await dialog.showMessageBox(owner, {
    type: 'warning', buttons: ['取消', '移除配置'], defaultId: 0, cancelId: 0,
    message: `移除${countries[country][0]}站网络配置「${link.label}」？`,
    detail: '此配置将从本机工作台和下一次状态同步中移除。',
  });
  if (answer.response !== 1) return false;
  await bridge('remove-link', { country, id });
  return true;
});
localHandler('refresh-status-connect', async (server, secret) => {
  if (typeof server !== 'string' || typeof secret !== 'string') throw new Error('请填写刷新状态服务地址和连接密钥');
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows 凭据加密不可用');
  const base = statusBase(server);
  const token = secret.trim();
  const reply = await exchangeRefreshStatus(base, token);
  const connection = { base, token, publisher: reply.publisher };
  await fs.writeFile(statusConnectionPath, safeStorage.encryptString(JSON.stringify(connection)));
  await statusSync;
  statusConnection = connection;
  sharedRefresh = { ...reply, error: null };
  await syncSharedRefresh();
  if (sharedRefresh.error) throw new Error(sharedRefresh.error);
});
localHandler('refresh-status-sync', async () => {
  if (!statusConnection) throw new Error('请先连接刷新状态服务');
  await syncSharedRefresh();
  if (sharedRefresh.error) throw new Error(sharedRefresh.error);
});
localHandler('refresh-status-stop', async () => {
  await fs.rm(statusConnectionPath, { force: true });
  statusConnection = null;
  sharedRefresh = { publisher: null, links: [], error: null };
});

localHandler('xinlan-connect', async (region: Region, uid, sign) => {
  if (!Object.hasOwn(xinlanRegions, region) || typeof uid !== 'string' || typeof sign !== 'string' ||
      !uid.trim() || !sign.trim()) throw new Error('请填写心蓝授权 ID 和 API Key');
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows 凭据加密不可用');
  if (connectingXinlan || syncing) throw new Error('请等本次心蓝操作完成后切换连接');
  const config = { base: xinlanRegions[region], uid: uid.trim(), sign: sign.trim() };
  connectingXinlan = true;
  try {
    const trial = new BhMailerApi({ ...config, timeoutMs: 7000 });
    const info = await trial.getApiInfo();
    if (info.code === 4) throw new Error('请先登录心蓝客户端并保持在线');
    if (info.code !== 0 || String(info.data?.uid) !== config.uid) throw new Error('心蓝授权 ID 核验失败');
    await trial.groups();
    await fs.writeFile(connectionPath, safeStorage.encryptString(JSON.stringify(config)));
    xinlan = new BhMailerApi(config);
  } finally { connectingXinlan = false; }
});
localHandler('xinlan-client-find', currentXinlanClient);
localHandler('xinlan-client-choose', async () => {
  const { canceled, filePaths: [file] } = await dialog.showOpenDialog(window!, {
    title: '选择心蓝邮箱助手 BHMailer.exe', properties: ['openFile'],
    filters: [{ name: 'Windows 程序', extensions: ['exe'] }],
  });
  if (canceled || !file) return null;
  const client = await locateXinlanClient(file);
  if (!client) throw new Error('无法核验所选心蓝客户端');
  await fs.writeFile(xinlanClientPath, client.path);
  return client;
});
localHandler('xinlan-client-launch', async () => {
  const client = await currentXinlanClient();
  if (!client) throw new Error('未找到心蓝邮箱助手，请先选择程序');
  if (client.running === null) throw new Error('已发现心蓝进程，但暂时无法核对其程序位置');
  if (client.running) return '心蓝客户端已运行。';
  if (await shell.openPath(client.path)) throw new Error('无法打开心蓝邮箱助手');
  return '已启动心蓝邮箱助手，请在客户端核对登录状态。';
});
localHandler('xinlan-batch-resume', async (rawCountry, rawId) => {
  if (!xinlan) throw new Error('请先连接心蓝');
  return await syncPendingXinlanBatch(countryCode(rawCountry), accountIds([rawId])[0], xinlan)
    ?? '该批次没有需要继续同步的启用账号。';
});
localHandler('xinlan-sync', async (rawCountry, rawIds) => {
  const country = countryCode(rawCountry);
  const ids = accountIds(rawIds);
  if (!xinlan || !ids.length) throw new Error('请连接心蓝并选择要同步的账号');
  return syncArchivedXinlan(country, ids, xinlan);
});
localHandler('public-review', async (rawCountry, requestedId) => {
  const country = countryCode(rawCountry);
  const id = accountIds([requestedId])[0];
  if (reviewBusy) throw new Error('已有公开会员复查正在运行');
  reviewBusy = true;
  try {
    const snapshot = await bridge<Snapshot>('snapshot', { country });
    const username = snapshot.accounts.find(row => row.id === id)?.shop_name;
    if (!username) throw new Error('需要已核实的店铺名才能进行公开复查');
    const result = await checkPublicMember(country, username);
    await bridge('save-review', { country, id, username, result });
    return result;
  } finally {
    reviewBusy = false;
  }
});

function openWindow() {
  window = new BrowserWindow({ title: 'AutoVinted-iOS', width: 1280, height: 840, minWidth: 970, minHeight: 650,
    icon: path.join(assets, 'VT-ios', 'windows', 'VT-ios.ico'), backgroundColor: '#f5f7f4',
    webPreferences: { preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)), sandbox: true,
      contextIsolation: true, nodeIntegration: false },
  });
  window.setMenuBarVisibility(false);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  void window.loadFile(path.join(assets, 'index.html'));
  window.on('close', event => {
    if (activeWorkers.size) { event.preventDefault(); window?.hide(); }
  });
  window.on('closed', () => { window = null; });
}

function updateTray() {
  if (!tray) return;
  const state = activeWorkers.size ? 'running' : deviceError ? 'error' :
    devices.some(device => device.ready) ? 'idle' : 'offline';
  tray.setImage(path.join(assets, 'VT-ios', 'tray', `${state}.ico`));
  tray.setToolTip(activeWorkers.size ? `AutoVinted-iOS · ${activeWorkers.size} 项任务运行中` : 'AutoVinted-iOS');
}

app.setName('AutoVinted-iOS');
mkdirSync(path.join(appData, 'profile'), { recursive: true });
app.setPath('userData', path.join(appData, 'profile'));
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (window) { window.show(); window.focus(); } });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => recorderProcess?.kill());
  void app.whenReady().then(async () => {
    await fs.mkdir(appData, { recursive: true });
    try {
      const file = await fs.readFile(connectionPath);
      xinlan = new BhMailerApi(JSON.parse(safeStorage.decryptString(file)) as BhMailerConfig);
    } catch { xinlan = null; }
    try {
      const file = await fs.readFile(statusConnectionPath);
      const connection = JSON.parse(safeStorage.decryptString(file)) as StatusConnection;
      statusConnection = { ...connection, base: statusBase(connection.base) };
      sharedRefresh = { publisher: connection.publisher, links: [], error: null };
    } catch { statusConnection = null; }
    await migrateSavedRefreshUrls();
    openWindow();
    const trayPath = path.join(assets, 'VT-ios', 'tray', 'offline.ico');
    if (existsSync(trayPath)) {
      tray = new Tray(trayPath);
      const show = () => { window?.show(); window?.focus(); };
      tray.on('click', show);
      tray.setContextMenu(Menu.buildFromTemplate([{ label: '打开工作台', click: show },
        { label: '退出', click: () => { if (!activeWorkers.size) app.quit(); } }]));
    }
    try { await startRecorder(); }
    catch (error) { deviceError = error instanceof Error ? error.message : 'Recorder 无法启动'; }
    await refreshQueue();
    setInterval(() => void refreshQueue(), 3500).unref();
    setInterval(() => void refreshPublicReviews(), 12000).unref();
    void syncSharedRefresh();
    setInterval(() => void syncSharedRefresh(), 12000).unref();
  });
}
