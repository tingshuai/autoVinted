import { app, BrowserWindow, ipcMain } from 'electron';
import { fork } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { parseTxt, toStructuredAccount } from './shared.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
let mainWindow = null;
let worker = null;
const database = new pg.Pool({ host: '127.0.0.1', port: 54329, database: 'autovinted', user: 'autovinted' });
let databaseReady = false;
async function ensureDatabase() {
    if (databaseReady)
        return;
    await database.query(`CREATE TABLE IF NOT EXISTS email_imports (id BIGSERIAL PRIMARY KEY, filename TEXT NOT NULL, imported_at TIMESTAMPTZ NOT NULL DEFAULT now(), email_count INTEGER NOT NULL DEFAULT 0)`);
    await database.query(`CREATE TABLE IF NOT EXISTS email_accounts (id BIGSERIAL PRIMARY KEY, import_id BIGINT NOT NULL REFERENCES email_imports(id) ON DELETE CASCADE, email TEXT NOT NULL, UNIQUE(import_id,email))`);
    await database.query(`ALTER TABLE email_accounts ADD COLUMN IF NOT EXISTS fields JSONB`);
    await database.query(`ALTER TABLE email_accounts ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT TRUE`);
    await database.query(`UPDATE email_accounts SET fields = jsonb_build_object('shop_email', jsonb_build_object('label','店铺邮箱','value',email)) WHERE fields IS NULL`);
    databaseReady = true;
}
function launchWorker() {
    if (worker && !worker.killed)
        worker.kill();
    worker = fork(path.join(__dirname, 'worker.js'), [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    worker.on('message', message => mainWindow?.webContents.send('worker:event', message));
}
app.whenReady().then(() => {
    mainWindow = new BrowserWindow({ title: 'AutoVinted', width: 1460, height: 960, minWidth: 1100, minHeight: 740,
        webPreferences: { preload: path.join(__dirname, 'preload.mjs'), contextIsolation: true, nodeIntegration: false, sandbox: false } });
    if (process.env.VITE_DEV_SERVER_URL)
        void mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
    else
        void mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
    launchWorker();
});
ipcMain.handle('accounts:parse', (_event, text) => parseTxt(text));
ipcMain.handle('email-accounts:list', async () => {
    await ensureDatabase();
    const result = await database.query('SELECT id, filename, imported_at, email_count FROM email_imports ORDER BY imported_at DESC, id DESC');
    const emails = await database.query('SELECT e.id, e.email, e.import_id, e.fields, e.enabled, i.filename, i.imported_at FROM email_accounts e JOIN email_imports i ON i.id=e.import_id ORDER BY i.imported_at DESC, e.id');
    return { imports: result.rows, emails: emails.rows };
});
ipcMain.handle('email-accounts:set-enabled', async (_event, id, enabled) => {
    await ensureDatabase();
    const result = await database.query('UPDATE email_accounts SET enabled=$2 WHERE id=$1 RETURNING id, enabled', [id, enabled]);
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
    worker.send({ type: 'start', accounts, concurrency });
    return { accepted: true };
});
ipcMain.handle('queue:stop', () => { worker?.send({ type: 'stop' }); return { accepted: true }; });
ipcMain.handle('bitbrowser:close', (_event, windowId) => new Promise((resolve, reject) => {
    worker?.send({ type: 'close', windowId }, error => error ? reject(error) : resolve({ accepted: true }));
}));
app.on('before-quit', () => { worker?.kill(); void database.end(); });
