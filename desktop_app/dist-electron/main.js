import { app, BrowserWindow, ipcMain, Tray } from 'electron';
import fs from 'node:fs';
import { fork } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { BitBrowserApi } from './adapters.js';
import { accountForRegistration, parseTxt, toStructuredAccount } from './shared.js';
import { IpRefresh } from './ip-refresh.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
let mainWindow = null;
let refreshStatus = null;
const ipRefresh = new IpRefresh(status => {
    refreshStatus = status;
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('worker:event', { type: 'ip-refresh', status });
    }
});
let worker = null;
let tray = null;
const brandingPath = path.join(app.getAppPath(), app.isPackaged ? 'dist' : 'public', 'VT-bit');
const trayLabels = { idle: '就绪', running: '运行中', paused: '已停止调度', error: '异常', offline: '离线' };
let queueHadError = false;
function setTrayStatus(status) {
    tray?.setImage(path.join(brandingPath, 'tray', `${status}.ico`));
    tray?.setToolTip(`AutoVinted · ${trayLabels[status]}`);
}
function updateTrayFromWorker(message) {
    if (message?.type === 'account' && message.account?.status === '失败') {
        queueHadError = true;
        setTrayStatus('error');
    }
    if (message?.type !== 'queue')
        return;
    switch (message.status) {
        case 'running':
            queueHadError = false;
            setTrayStatus('running');
            break;
        case 'stopping':
        case 'stopped':
            setTrayStatus('paused');
            break;
        case 'completed':
            setTrayStatus(queueHadError ? 'error' : 'idle');
            break;
    }
}
const database = new pg.Pool({ host: '127.0.0.1', port: 54329, database: 'autovinted', user: 'autovinted' });
const systemConfigPath = path.join(app.getPath('userData'), 'system-config.json');
let systemConfig = { refreshUrl: '', socks5: '' };
let databaseReady = false;
async function ensureDatabase() {
    if (databaseReady)
        return;
    await database.query(`CREATE TABLE IF NOT EXISTS email_imports (id BIGSERIAL PRIMARY KEY, filename TEXT NOT NULL, imported_at TIMESTAMPTZ NOT NULL DEFAULT now(), email_count INTEGER NOT NULL DEFAULT 0)`);
    await database.query(`CREATE TABLE IF NOT EXISTS email_accounts (id BIGSERIAL PRIMARY KEY, import_id BIGINT NOT NULL REFERENCES email_imports(id) ON DELETE CASCADE, email TEXT NOT NULL, UNIQUE(import_id,email))`);
    await database.query(`ALTER TABLE email_accounts ADD COLUMN IF NOT EXISTS fields JSONB`);
    await database.query(`ALTER TABLE email_accounts ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT TRUE`);
    await database.query(`ALTER TABLE email_accounts ADD COLUMN IF NOT EXISTS ip_refresh_url TEXT`);
    await database.query(`ALTER TABLE email_accounts ADD COLUMN IF NOT EXISTS bitbrowser_window_id TEXT`);
    await database.query(`ALTER TABLE email_accounts ADD COLUMN IF NOT EXISTS bitbrowser_window_seq TEXT`);
    await database.query(`UPDATE email_accounts SET fields = jsonb_build_object('shop_email', jsonb_build_object('label','店铺邮箱','value',email)) WHERE fields IS NULL`);
    await database.query(`UPDATE email_accounts SET fields = jsonb_set(fields, '{shop_status}', jsonb_build_object('label','店铺状态','value','未注册'), true) WHERE fields->'shop_status' IS NULL OR fields->'shop_status'->>'value' IS NULL`);
    databaseReady = true;
}
function launchWorker() {
    if (worker && !worker.killed)
        worker.kill();
    const child = fork(path.join(__dirname, 'worker.js'), [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    worker = child;
    queueHadError = false;
    setTrayStatus('idle');
    child.on('error', () => { if (worker === child)
        setTrayStatus('error'); });
    child.on('disconnect', () => { if (worker === child)
        setTrayStatus('offline'); });
    child.on('message', rawMessage => {
        if (worker !== child)
            return;
        const message = rawMessage;
        if (message?.type === 'ip-refresh-request') {
            const respond = (error) => {
                if (child.connected)
                    child.send({ type: 'ip-refresh-result', requestId: message.requestId, error }, () => { });
            };
            void ipRefresh.run(message.url).then(() => respond(), (error) => respond(error.message));
            return;
        }
        updateTrayFromWorker(message);
        if (message?.type !== 'window-binding') {
            mainWindow?.webContents.send('worker:event', message);
            return;
        }
        void (async () => {
            try {
                await ensureDatabase();
                const number = String(message.adPhoneNumber ?? '').trim();
                const windowId = String(message.windowId ?? '').trim();
                if (!number || !windowId)
                    throw new Error('BitBrowser 窗口绑定信息不完整');
                const result = await database.query(`UPDATE email_accounts SET fields=jsonb_set(COALESCE(fields,'{}'::jsonb),'{ad_phone_number}',jsonb_build_object('label','AD/手机编号','value',$2::text),true), bitbrowser_window_id=$3, bitbrowser_window_seq=$4 WHERE id=$1 RETURNING id, bitbrowser_window_id, bitbrowser_window_seq`, [message.row, number, windowId, message.windowSeq || null]);
                if (!result.rowCount)
                    throw new Error('邮箱账号不存在');
                worker?.send({ type: 'binding-result', requestId: message.requestId, ok: true, binding: result.rows[0] });
                mainWindow?.webContents.send('worker:event', { type: 'window-binding-complete', row: message.row, adPhoneNumber: number, windowId, windowSeq: message.windowSeq });
            }
            catch (error) {
                worker?.send({ type: 'binding-result', requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) });
            }
        })();
    });
}
app.setAppUserModelId('com.vinted.bitbrowser.desktop');
app.whenReady().then(() => {
    try {
        systemConfig = { ...systemConfig, ...JSON.parse(fs.readFileSync(systemConfigPath, 'utf8')) };
    }
    catch { /* first launch */ }
    mainWindow = new BrowserWindow({ title: 'AutoVinted', width: 1460, height: 960, minWidth: 1100, minHeight: 740,
        icon: path.join(brandingPath, 'windows', 'VT-bit.ico'),
        webPreferences: { preload: path.join(__dirname, 'preload.mjs'), contextIsolation: true, nodeIntegration: false, sandbox: false } });
    mainWindow.removeMenu();
    tray = new Tray(path.join(brandingPath, 'tray', 'idle.ico'));
    tray.on('click', () => {
        mainWindow?.restore();
        mainWindow?.show();
        mainWindow?.focus();
    });
    if (process.env.VITE_DEV_SERVER_URL)
        void mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
    else
        void mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
    launchWorker();
});
ipcMain.handle('accounts:parse', (_event, text) => parseTxt(text));
ipcMain.handle('ip-refresh:get', () => refreshStatus);
ipcMain.handle('system-config:get', () => systemConfig);
ipcMain.handle('system-config:set', (_event, config) => {
    const refreshUrl = config.refreshUrl.trim();
    if (refreshUrl && new URL(refreshUrl).protocol !== 'https:')
        throw new Error('刷新链接必须使用 HTTPS');
    systemConfig = { refreshUrl, socks5: config.socks5.trim() };
    fs.mkdirSync(path.dirname(systemConfigPath), { recursive: true });
    fs.writeFileSync(systemConfigPath, JSON.stringify(systemConfig, null, 2), { mode: 0o600 });
    return systemConfig;
});
ipcMain.handle('email-accounts:list', async () => {
    await ensureDatabase();
    const result = await database.query('SELECT id, filename, imported_at, email_count FROM email_imports ORDER BY imported_at DESC, id DESC');
    const emails = await database.query('SELECT e.id, e.email, e.import_id, e.fields, e.enabled, e.ip_refresh_url, e.bitbrowser_window_id, e.bitbrowser_window_seq, i.filename, i.imported_at FROM email_accounts e JOIN email_imports i ON i.id=e.import_id ORDER BY i.imported_at DESC, e.id');
    return { imports: result.rows, emails: emails.rows };
});
ipcMain.handle('email-accounts:set-enabled', async (_event, id, enabled) => {
    await ensureDatabase();
    const result = await database.query('UPDATE email_accounts SET enabled=$2 WHERE id=$1 RETURNING id, enabled', [id, enabled]);
    if (!result.rowCount)
        throw new Error('邮箱账号不存在');
    return result.rows[0];
});
ipcMain.handle('email-accounts:set-shop-status', async (_event, id, shopStatus) => {
    await ensureDatabase();
    if (!['已注册', '未注册'].includes(shopStatus))
        throw new Error('店铺状态无效');
    const result = await database.query(`UPDATE email_accounts SET fields = jsonb_set(COALESCE(fields, '{}'::jsonb), '{shop_status}', jsonb_build_object('label','店铺状态','value',$2::text), true) WHERE id=$1 RETURNING id, fields`, [id, shopStatus]);
    if (!result.rowCount)
        throw new Error('邮箱账号不存在');
    return result.rows[0];
});
ipcMain.handle('email-accounts:update-refresh-url', async (_event, id, refreshUrl) => {
    await ensureDatabase();
    const value = refreshUrl.trim();
    if (value) {
        const url = new URL(value);
        if (url.protocol !== 'https:')
            throw new Error('IP 刷新链接必须使用 HTTPS');
    }
    const result = await database.query('UPDATE email_accounts SET ip_refresh_url=$2 WHERE id=$1 RETURNING id, ip_refresh_url', [id, value || null]);
    if (!result.rowCount)
        throw new Error('邮箱账号不存在');
    return result.rows[0];
});
ipcMain.handle('email-accounts:delete', async (_event, id) => {
    await ensureDatabase();
    const client = await database.connect();
    try {
        await client.query('BEGIN');
        const deleted = await client.query('DELETE FROM email_accounts WHERE id=$1 RETURNING import_id', [id]);
        if (!deleted.rowCount)
            throw new Error('邮箱账号不存在');
        await client.query('UPDATE email_imports SET email_count=(SELECT count(*)::int FROM email_accounts WHERE import_id=$1) WHERE id=$1', [deleted.rows[0].import_id]);
        await client.query('COMMIT');
        return { ok: true };
    }
    catch (error) {
        await client.query('ROLLBACK');
        throw error;
    }
    finally {
        client.release();
    }
});
ipcMain.handle('email-accounts:import', async (_event, filename, contents) => {
    await ensureDatabase();
    const parsed = parseTxt(contents);
    const accounts = parsed.rows.map(row => toStructuredAccount(row.fields));
    if (!accounts.length) {
        const emails = [...new Set((contents.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? []).map(value => value.toLowerCase()))];
        accounts.push(...emails.map(email => toStructuredAccount({ shop_email: email })));
    }
    if (!accounts.length)
        throw new Error('文件中没有找到有效邮箱地址');
    const client = await database.connect();
    try {
        await client.query('BEGIN');
        const batch = await client.query('INSERT INTO email_imports(filename,email_count) VALUES($1,$2) RETURNING id', [path.basename(filename), accounts.length]);
        for (const account of accounts) {
            const email = account.shop_email.value;
            if (email)
                await client.query('INSERT INTO email_accounts(import_id,email,fields) VALUES($1,$2,$3::jsonb)', [batch.rows[0].id, email, JSON.stringify(account)]);
        }
        await client.query('COMMIT');
        return { imported: accounts.length };
    }
    catch (error) {
        await client.query('ROLLBACK');
        throw error;
    }
    finally {
        client.release();
    }
});
ipcMain.handle('worker:restart', () => { launchWorker(); return { ok: true }; });
ipcMain.handle('queue:start', (_event, accounts, concurrency) => {
    if (!worker?.connected)
        throw new Error('Worker is unavailable');
    worker.send({ type: 'start', accounts, concurrency, systemConfig });
    return { accepted: true };
});
ipcMain.handle('registration:start', async (_event, requested) => {
    if (!worker?.connected)
        throw new Error('Worker is unavailable');
    await ensureDatabase();
    const rowId = Number(requested?.row);
    if (!Number.isSafeInteger(rowId) || rowId < 1)
        throw new Error('邮箱账号行无效');
    const result = await database.query('SELECT id, fields, ip_refresh_url, bitbrowser_window_id, bitbrowser_window_seq FROM email_accounts WHERE id=$1', [rowId]);
    const account = accountForRegistration(requested, result.rows[0]);
    worker.send({ type: 'registration', account });
    return { accepted: true };
});
ipcMain.handle('queue:stop', () => { worker?.send({ type: 'stop' }); return { accepted: true }; });
ipcMain.handle('email-accounts:open-window', async (_event, id) => {
    const rowId = String(id);
    if (!/^[1-9]\d{0,18}$/.test(rowId))
        throw new Error('邮箱账号行无效');
    await ensureDatabase();
    const result = await database.query('SELECT bitbrowser_window_id FROM email_accounts WHERE id=$1', [rowId]);
    const windowId = result.rows[0]?.bitbrowser_window_id?.trim();
    if (!windowId)
        throw new Error('该邮箱账号尚未绑定比特浏览器窗口');
    await new BitBrowserApi().open(windowId);
});
ipcMain.handle('bitbrowser:close', (_event, windowId) => new Promise((resolve, reject) => {
    worker?.send({ type: 'close', windowId }, error => error ? reject(error) : resolve({ accepted: true }));
}));
app.on('before-quit', () => { tray?.destroy(); tray = null; worker?.kill(); void database.end(); });
