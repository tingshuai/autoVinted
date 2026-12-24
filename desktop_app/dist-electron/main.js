import { readXinlanGroup } from './xinlan-inventory.js';
import { app, BrowserWindow, ipcMain, Tray } from 'electron';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { execFile, fork } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { migrateCountries, workflowStages } from './countries.js';
import { BitBrowserApi, reconcileBrowserProfile, reconcileWindowGroup } from './adapters.js';
import { accountForRegistration, parseTxt, toStructuredAccount } from './shared.js';
import { IpRefresh } from './ip-refresh.js';
import { ensureImportGroup, resolveImportGroup } from './import-groups.js';
import { sendRendererEvent, sendWorkerReply } from './runtime-safety.js';
import { registrationFieldPatch } from './registration-result.js';
import { assertRegistrationEligible, migrateRegistrationFacts, registrationEligibility } from './registration-eligibility.js';
import { initializeBanReviews, scheduleBanReviews, cancelBanReviews, claimBanReview, saveReviewBan, finishBanReview } from './ban-review.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const runExecutable = promisify(execFile);
let mainWindow = null;
let shuttingDown = false;
let shutdownComplete = false;
const ipRefresh = new IpRefresh(status => {
    if (activeRun)
        publish(activeRun.country, { type: 'ip-refresh', status });
});
let worker = null;
let reviewWorker = null;
let backgroundReview;
let reviewBusy = false;
let interactiveRequests = 0;
let tray = null;
const brandingPath = path.join(app.getAppPath(), app.isPackaged ? 'dist' : 'public', 'VT-bit');
const trayLabels = { idle: '就绪', running: '运行中', paused: '已停止调度', error: '异常', offline: '离线' };
let queueHadError = false;
function setTrayStatus(status) {
    if (shuttingDown || !tray || tray.isDestroyed())
        return;
    tray.setImage(path.join(brandingPath, 'tray', `${status}.ico`));
    tray.setToolTip(`AutoVinted · ${trayLabels[status]}`);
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
const database = new pg.Pool({ host: '127.0.0.1', port: Number(process.env.VINTED_DESKTOP_DB_PORT ?? 54329), database: process.env.VINTED_DESKTOP_DATABASE ?? 'autovinted', user: 'autovinted' });
const systemConfigPath = path.join(app.getPath('userData'), 'system-config.json');
const emptyConfig = { refreshUrl: '', socks5: '' };
let databaseSetup;
function ensureDatabase() {
    databaseSetup ??= initializeDatabase().catch(error => { databaseSetup = undefined; throw error; });
    return databaseSetup;
}
async function initializeDatabase() {
    const client = await database.connect();
    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(631292701)');
        let config = emptyConfig;
        const former = await client.query("SELECT to_regclass('desktop_migrations') AS table_name");
        const migrated = former.rows[0].table_name && (await client.query("SELECT 1 FROM desktop_migrations WHERE version='country-v1'")).rowCount;
        if (!migrated && !process.env.VINTED_DESKTOP_DATABASE && fs.existsSync(systemConfigPath)) {
            const saved = JSON.parse(fs.readFileSync(systemConfigPath, 'utf8'));
            config = { refreshUrl: saved.refreshUrl ?? '', socks5: saved.socks5 ?? '' };
        }
        await client.query(`CREATE TABLE IF NOT EXISTS email_imports (id BIGSERIAL PRIMARY KEY, filename TEXT NOT NULL, imported_at TIMESTAMPTZ NOT NULL DEFAULT now(), email_count INTEGER NOT NULL DEFAULT 0)`);
        await client.query(`CREATE TABLE IF NOT EXISTS email_accounts (id BIGSERIAL PRIMARY KEY, import_id BIGINT NOT NULL REFERENCES email_imports(id) ON DELETE CASCADE, email TEXT NOT NULL, UNIQUE(import_id,email))`);
        await client.query(`ALTER TABLE email_accounts ADD COLUMN IF NOT EXISTS fields JSONB`);
        await client.query(`ALTER TABLE email_accounts ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT TRUE`);
        await client.query(`ALTER TABLE email_accounts ADD COLUMN IF NOT EXISTS xinlan_verified_group TEXT`);
        await client.query(`ALTER TABLE email_accounts ADD COLUMN IF NOT EXISTS ip_refresh_url TEXT`);
        await client.query(`ALTER TABLE email_accounts ADD COLUMN IF NOT EXISTS bitbrowser_window_id TEXT`);
        await client.query(`ALTER TABLE email_accounts ADD COLUMN IF NOT EXISTS bitbrowser_window_seq TEXT`);
        await client.query(`UPDATE email_accounts SET fields = jsonb_build_object('shop_email', jsonb_build_object('label','店铺邮箱','value',email)) WHERE fields IS NULL`);
        await client.query(`UPDATE email_accounts SET fields = jsonb_set(fields, '{shop_status}', jsonb_build_object('label','店铺状态','value','未注册'), true) WHERE fields->'shop_status' IS NULL OR fields->'shop_status'->>'value' IS NULL`);
        await client.query(`UPDATE email_accounts SET fields=jsonb_set(fields, '{shop_status,value}', '"正常"') WHERE fields->'shop_status'->>'value'='未核实'`);
        await client.query(`UPDATE email_accounts SET fields=jsonb_set(fields, '{shop_status,value}', '"待验证手机号"') WHERE fields->'shop_status'->>'value'='待验手机'`);
        await migrateCountries(client, config);
        await migrateRegistrationFacts(client);
        await initializeBanReviews(client);
        await client.query(`UPDATE email_accounts SET fields=fields || jsonb_build_object('payment_method', jsonb_build_object('label','支付方式','value',NULL::text)) WHERE NOT fields ? 'payment_method'`);
        await client.query(`UPDATE email_accounts SET fields=fields || jsonb_build_object('ban_interval', jsonb_build_object('label','封禁间隔','value',NULL::text)) WHERE NOT fields ? 'ban_interval'`);
        await client.query(`INSERT INTO country_workflows(country_code, version, stages)
      SELECT country_code, version + 1, stages || $1::jsonb
      FROM (SELECT DISTINCT ON (country_code) * FROM country_workflows ORDER BY country_code, version DESC) latest
      WHERE NOT stages @> $1::jsonb OR stages->'appeal' IS DISTINCT FROM $1::jsonb->'appeal'`, [JSON.stringify(workflowStages)]);
        await client.query('COMMIT');
    }
    catch (error) {
        await client.query('ROLLBACK');
        throw error;
    }
    finally {
        client.release();
    }
}
async function getBrowserProfilePolicy(country) {
    const { rows } = await database.query(`
    SELECT platform_type AS "platformType", platform_url AS "platformUrl",
           allow_multiple_open AS "allowMultipleOpen"
    FROM country_browser_profiles WHERE country_code=$1
  `, [country]);
    if (!rows[0])
        throw new Error('当前国家尚未配置 Vinted 平台地址');
    return rows[0];
}
async function getConfig(country) {
    const result = await database.query('SELECT refresh_url AS "refreshUrl", socks5 FROM country_config WHERE country_code=$1', [country]);
    return result.rows[0] ?? emptyConfig;
}
function countryHandler(channel, handler) {
    ipcMain.handle(channel, async (_event, country, ...args) => {
        await ensureDatabase();
        if (typeof country !== 'string' || !(await database.query('SELECT 1 FROM countries WHERE code=$1', [country])).rowCount) {
            throw new Error('国家无效');
        }
        interactiveRequests++;
        try {
            return await handler(country, ...args);
        }
        finally {
            interactiveRequests--;
        }
    });
}
let activeRun;
const eventsByCountry = new Map();
function publish(country, message) {
    if (message.type === 'queue' && message.status === 'running') {
        const previous = eventsByCountry.get(country)?.get('queue');
        if (previous?.status !== 'running')
            eventsByCountry.delete(country);
    }
    const events = eventsByCountry.get(country) ?? new Map();
    events.set(message.type === 'account' ? 'account:' + message.account.row : message.type, message);
    eventsByCountry.set(country, events);
    if (!shuttingDown)
        sendRendererEvent(mainWindow, { ...message, country });
}
async function finishRun(status) {
    const run = activeRun;
    if (!run)
        return;
    activeRun = undefined;
    await database.query('UPDATE country_workflow_runs SET status=$2 WHERE id=$1', [run.id, status]);
}
async function dispatch(country, stage, payload) {
    const browserProfile = await getBrowserProfilePolicy(country);
    const result = await database.query('SELECT version, stages FROM country_workflows WHERE country_code=$1 ORDER BY version DESC LIMIT 1', [country]);
    const definition = result.rows[0];
    const stages = stage === 'launch' ? [stage, 'prepare', 'registration', 'appeal'] : [stage];
    if (!definition || stages.some(key => JSON.stringify(definition.stages[key]) !== JSON.stringify(workflowStages[key]))) {
        throw new Error('当前国家没有兼容的流程版本');
    }
    if (reviewBusy)
        throw new Error('正在进行注册后定时复查，请稍后重试');
    if (activeRun || !worker?.connected)
        throw new Error('Worker 不可用或正在执行任务');
    const child = worker;
    const pendingRun = { country, id: '' };
    activeRun = pendingRun;
    try {
        const run = await database.query('INSERT INTO country_workflow_runs(country_code,version,stage) VALUES($1,$2,$3) RETURNING id', [country, definition.version, stage]);
        pendingRun.id = run.rows[0].id;
        publish(country, { type: 'queue', status: 'running' });
        child.send({ ...payload, workflow: { country, browserProfile, version: definition.version, runId: pendingRun.id } }, error => {
            if (error && activeRun === pendingRun) {
                publish(country, { type: 'queue', status: 'completed' });
                void finishRun('failed').catch(console.error);
            }
        });
    }
    catch (error) {
        if (activeRun === pendingRun)
            activeRun = undefined;
        throw error;
    }
    return { accepted: true };
}
async function runDueBanReview() {
    if (shuttingDown || reviewBusy || activeRun || interactiveRequests || !worker?.connected)
        return;
    reviewBusy = true;
    try {
        await ensureDatabase();
        if (shuttingDown || activeRun || interactiveRequests)
            return;
        const job = await claimBanReview(database);
        if (!job)
            return;
        let failure;
        try {
            await new Promise((resolve, reject) => {
                const child = fork(path.join(__dirname, 'ban-review-worker.js'), [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
                reviewWorker = child;
                let finished = false;
                const complete = (error) => {
                    if (finished)
                        return;
                    finished = true;
                    clearTimeout(timer);
                    child.kill();
                    if (reviewWorker === child)
                        reviewWorker = null;
                    error ? reject(error) : resolve();
                };
                const timer = setTimeout(() => complete(new Error('定时复查超时，稍后自动重试')), 150000);
                child.once('error', complete);
                child.once('exit', () => complete(new Error('定时复查进程中断，稍后自动重试')));
                child.on('message', (message) => {
                    if (message.type === 'ban-review-complete') {
                        complete(message.error ? new Error(message.error) : undefined);
                        return;
                    }
                    if (message.type !== 'ban-review-save')
                        return;
                    void saveReviewBan(database, job, message.result).then(status => {
                        if (!shuttingDown)
                            publish(job.country_code, { type: 'registration-saved', status, row: job.account_id, source: 'scheduled-ban-review' });
                        sendWorkerReply(child, { type: 'ban-review-ack', requestId: message.requestId });
                    }).catch(error => sendWorkerReply(child, { type: 'ban-review-ack', requestId: message.requestId, error: error instanceof Error ? error.message : '复查保存失败' }));
                });
                child.send({ type: 'ban-review', job }, error => { if (error)
                    complete(error); });
            });
        }
        catch (error) {
            failure = error instanceof Error ? error.message : '定时复查失败';
        }
        await finishBanReview(database, job, failure);
    }
    finally {
        reviewBusy = false;
    }
}
function tickBanReviews() {
    if (backgroundReview || shuttingDown)
        return;
    backgroundReview = runDueBanReview().catch(error => console.error('定时封禁复查调度失败', error instanceof Error ? error.message : 'unknown'))
        .finally(() => { backgroundReview = undefined; });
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
    child.on('disconnect', () => {
        if (worker !== child)
            return;
        setTrayStatus('offline');
        if (activeRun) {
            publish(activeRun.country, { type: 'queue', status: 'completed' });
            void finishRun('failed').catch(console.error);
        }
    });
    child.on('message', rawMessage => {
        if (worker !== child)
            return;
        const message = rawMessage;
        if (message?.type === 'close-result' || message?.type === 'window-closed')
            return;
        if (message?.type === 'ip-refresh-request') {
            const respond = (error) => {
                if (child.connected)
                    child.send({ type: 'ip-refresh-result', requestId: message.requestId, error }, () => { });
            };
            void ipRefresh.run(message.url).then(() => respond(), (error) => respond(error.message));
            return;
        }
        const country = activeRun?.country;
        if (!country)
            return;
        updateTrayFromWorker(message);
        if (message.type === 'registration-complete' || message.type === 'appeal-complete' || (message.type === 'queue' && ['completed', 'stopped'].includes(message.status))) {
            void finishRun(message.status === 'completed' && queueHadError ? 'failed' : message.status).catch(console.error);
            if (message.type === 'registration-complete' || message.type === 'appeal-complete')
                publish(country, { type: 'queue', status: 'completed' });
        }
        if (message.type === 'appeal-write') {
            void (async () => {
                try {
                    const { attempt, confirmed, row, windowId } = message;
                    if (message.reinstated) {
                        const restored = await database.query(`UPDATE email_accounts SET fields=(fields - 'appeal_attempt') ||
              jsonb_build_object('shop_status', jsonb_build_object('label','店铺状态','value','正常'))
              WHERE id=$1 AND country_code=$2 AND bitbrowser_window_id=$3
              AND fields->'shop_status'->>'value' IN ('已申诉','已封禁')`, [row, country, windowId]);
                        if (!restored.rowCount)
                            throw new Error('解封复核对应的账号状态或窗口已变化');
                        sendWorkerReply(child, { type: 'binding-result', requestId: message.requestId, ok: true });
                        publish(country, { type: 'appeal-saved', status: '正常' });
                        return;
                    }
                    const update = confirmed
                        ? { shop_status: { label: '店铺状态', value: '已申诉' } }
                        : { appeal_attempt: attempt };
                    const saved = await database.query(`UPDATE email_accounts SET fields=fields || $1::jsonb
            WHERE id=$2 AND country_code=$3 AND bitbrowser_window_id=$4 AND fields->'shop_status'->>'value'='已封禁'
            AND (CASE WHEN $5 THEN fields->'appeal_attempt'=$6::jsonb ELSE fields->'appeal_attempt' IS NULL END)
            RETURNING id`, [JSON.stringify(update), row, country, windowId, confirmed, JSON.stringify(attempt)]);
                    if (!saved.rowCount)
                        throw new Error('申诉状态或窗口绑定已变化');
                    sendWorkerReply(child, { type: 'binding-result', requestId: message.requestId, ok: true });
                    if (confirmed)
                        publish(country, { type: 'appeal-saved', status: '已申诉' });
                }
                catch (error) {
                    sendWorkerReply(child, { type: 'binding-result', requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) });
                }
            })();
            return;
        }
        if (message.type === 'registration-result') {
            void (async () => {
                const client = await database.connect();
                try {
                    await client.query('BEGIN');
                    const { status } = message.result;
                    const fields = registrationFieldPatch(message.result);
                    const result = await client.query('UPDATE email_accounts SET fields = fields || $1::jsonb WHERE id=$2 AND country_code=$3 AND bitbrowser_window_id=$4 RETURNING id', [JSON.stringify(fields), message.row, country, message.windowId]);
                    if (!result.rowCount)
                        throw new Error('注册结果对应的国家、账号或窗口绑定已变化');
                    if (message.result.passwordCandidate && message.result.registrationSubmittedAt) {
                        const definition = await client.query('SELECT version FROM country_workflow_runs WHERE id=$1 AND country_code=$2', [activeRun?.id, country]);
                        if (!definition.rows[0])
                            throw new Error('注册运行版本不存在');
                        await scheduleBanReviews(client, country, message.row, message.windowId, message.result.registrationSubmittedAt, definition.rows[0].version, (await getBrowserProfilePolicy(country)).platformUrl);
                    }
                    if (status === '已封禁')
                        await cancelBanReviews(client, country, message.row);
                    await client.query('COMMIT');
                    sendWorkerReply(child, { type: 'binding-result', requestId: message.requestId, ok: true });
                    publish(country, { type: 'registration-saved', status });
                }
                catch (error) {
                    await client.query('ROLLBACK');
                    sendWorkerReply(child, { type: 'binding-result', requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) });
                }
                finally {
                    client.release();
                }
            })();
            return;
        }
        if (message?.type !== 'window-binding') {
            publish(country, message);
            return;
        }
        void (async () => {
            try {
                await ensureDatabase();
                const number = String(message.adPhoneNumber ?? '').trim();
                const windowId = String(message.windowId ?? '').trim();
                if (!number || !windowId)
                    throw new Error('BitBrowser 窗口绑定信息不完整');
                const result = await database.query(`UPDATE email_accounts SET fields=jsonb_set(COALESCE(fields,'{}'::jsonb),'{ad_phone_number}',jsonb_build_object('label','AD/手机编号','value',$2::text),true), bitbrowser_window_id=$3, bitbrowser_window_seq=$4 WHERE id=$1 AND country_code=$5 RETURNING id, bitbrowser_window_id, bitbrowser_window_seq`, [message.row, number, windowId, message.windowSeq || null, country]);
                if (!result.rowCount)
                    throw new Error('邮箱账号不存在');
                sendWorkerReply(child, { type: 'binding-result', requestId: message.requestId, ok: true, binding: result.rows[0] });
                publish(country, { type: 'window-binding-complete', row: message.row, adPhoneNumber: number, windowId, windowSeq: message.windowSeq });
            }
            catch (error) {
                sendWorkerReply(child, { type: 'binding-result', requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) });
            }
        })();
    });
}
app.setAppUserModelId('com.vinted.bitbrowser.desktop');
app.whenReady().then(() => {
    mainWindow = new BrowserWindow({ title: 'AutoVinted', width: 1460, height: 960, minWidth: 1100, minHeight: 740,
        icon: path.join(brandingPath, 'windows', 'VT-bit.ico'),
        webPreferences: { preload: path.join(__dirname, 'preload.mjs'), contextIsolation: true, nodeIntegration: false, sandbox: false } });
    mainWindow.on('closed', () => { mainWindow = null; if (!shuttingDown)
        app.quit(); });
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
    tickBanReviews();
    setInterval(tickBanReviews, 5000).unref();
});
ipcMain.handle('accounts:parse', (_event, text) => parseTxt(text));
ipcMain.handle('countries:list', async () => {
    await ensureDatabase();
    return (await database.query('SELECT code, name FROM countries ORDER BY code')).rows;
});
countryHandler('country:events', country => [...(eventsByCountry.get(country)?.values() ?? [])]);
countryHandler('ip-refresh:get', country => eventsByCountry.get(country)?.get('ip-refresh')?.status ?? null);
countryHandler('system-config:get', getConfig);
countryHandler('system-config:set', async (country, config) => {
    const refreshUrl = config.refreshUrl.trim();
    if (refreshUrl && new URL(refreshUrl).protocol !== 'https:')
        throw new Error('刷新链接必须使用 HTTPS');
    const socks5 = config.socks5.trim();
    await database.query(`INSERT INTO country_config VALUES ($1,$2,$3)
    ON CONFLICT(country_code) DO UPDATE SET refresh_url=excluded.refresh_url,socks5=excluded.socks5`, [country, refreshUrl, socks5]);
    return { refreshUrl, socks5 };
});
countryHandler('email-accounts:list', async (country) => {
    await ensureDatabase();
    const result = await database.query('SELECT id, filename, imported_at, email_count FROM email_imports WHERE country_code=$1 ORDER BY imported_at DESC, id DESC', [country]);
    const emails = await database.query(`SELECT e.id, e.email, e.import_id, COALESCE(e.fields, '{}'::jsonb) || jsonb_build_object('country', jsonb_build_object('label', '国家', 'value', e.country_code)) AS fields, e.enabled, COALESCE(e.xinlan_verified_group=i.filename, false) AS xinlan_imported, e.ip_refresh_url, e.bitbrowser_window_id, e.bitbrowser_window_seq, i.filename, i.imported_at FROM email_accounts e JOIN email_imports i ON i.id=e.import_id WHERE e.country_code=$1 ORDER BY i.imported_at DESC, e.id`, [country]);
    return { imports: result.rows, emails: emails.rows };
});
countryHandler('email-accounts:set-enabled', async (country, id, enabled) => {
    await ensureDatabase();
    const result = await database.query('UPDATE email_accounts SET enabled=$2 WHERE id=$1 AND country_code=$3 RETURNING id, enabled', [id, enabled, country]);
    if (!result.rowCount)
        throw new Error('邮箱账号不存在');
    return result.rows[0];
});
countryHandler('email-accounts:set-shop-status', async (country, id, shopStatus) => {
    await ensureDatabase();
    if (!['已注册', '未注册', '已封禁', '正常', '已申诉', '未核实', '注册失败', '未知', '待验证邮箱', '待验证手机号', '待验证身份ID'].includes(shopStatus))
        throw new Error('店铺状态无效');
    const fact = registrationEligibility({ shop_status: shopStatus }) === 'registered' ? { registration_confirmed: { value: 'true' } } : {};
    const result = await database.query(`UPDATE email_accounts SET fields = jsonb_set(COALESCE(fields, '{}'::jsonb), '{shop_status}', jsonb_build_object('label','店铺状态','value',$2::text), true) || $4::jsonb WHERE id=$1 AND country_code=$3 RETURNING id, fields`, [id, shopStatus, country, JSON.stringify(fact)]);
    if (!result.rowCount)
        throw new Error('邮箱账号不存在');
    return result.rows[0];
});
countryHandler('email-accounts:update-refresh-url', async (country, id, refreshUrl) => {
    await ensureDatabase();
    const value = refreshUrl.trim();
    if (value) {
        const url = new URL(value);
        if (url.protocol !== 'https:')
            throw new Error('IP 刷新链接必须使用 HTTPS');
    }
    const result = await database.query('UPDATE email_accounts SET ip_refresh_url=$2 WHERE id=$1 AND country_code=$3 RETURNING id, ip_refresh_url', [id, value || null, country]);
    if (!result.rowCount)
        throw new Error('邮箱账号不存在');
    return result.rows[0];
});
countryHandler('email-accounts:delete', async (country, id) => {
    await ensureDatabase();
    const client = await database.connect();
    try {
        await client.query('BEGIN');
        await client.query(`SELECT i.id FROM email_imports i JOIN email_accounts a ON a.import_id=i.id
      WHERE a.id=$1 AND i.country_code=$2 FOR UPDATE OF i`, [id, country]);
        const deleted = await client.query('DELETE FROM email_accounts WHERE id=$1 AND country_code=$2 RETURNING import_id', [id, country]);
        if (!deleted.rowCount)
            throw new Error('邮箱账号不存在');
        await client.query('UPDATE email_imports SET email_count=(SELECT count(*)::int FROM email_accounts WHERE import_id=$1 AND country_code=$2) WHERE id=$1 AND country_code=$2', [deleted.rows[0].import_id, country]);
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
countryHandler('email-accounts:import', async (country, filename, input) => {
    await ensureDatabase();
    const source = typeof input === 'string' ? Buffer.from(input) : Buffer.from(new Uint8Array(input));
    const contents = source.toString('utf8');
    const parsed = parseTxt(contents);
    const parsedAccounts = parsed.rows.map(row => toStructuredAccount({ ...row.fields, country }));
    if (!parsedAccounts.length) {
        const emails = [...new Set((contents.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? []).map(value => value.toLowerCase()))];
        parsedAccounts.push(...emails.map(email => toStructuredAccount({ shop_email: email, country })));
    }
    const seen = new Set();
    const accounts = parsedAccounts.filter(account => {
        const address = account.shop_email.value?.trim().toLowerCase();
        if (!address || seen.has(address))
            return false;
        seen.add(address);
        return true;
    });
    if (!accounts.length)
        throw new Error('文件中没有找到有效邮箱地址');
    const sourceFilename = path.basename(filename);
    const client = await database.connect();
    try {
        await client.query('BEGIN');
        const batch = await client.query('INSERT INTO email_imports(filename,email_count,country_code,source_contents) VALUES($1,$2,$3,$4) RETURNING id', [sourceFilename, accounts.length, country, source]);
        for (const account of accounts) {
            const email = account.shop_email.value;
            if (email)
                await client.query('INSERT INTO email_accounts(import_id,email,fields,country_code) VALUES($1,$2,$3::jsonb,$4)', [batch.rows[0].id, email, JSON.stringify(account), country]);
        }
        await ensureImportGroup(client, new BitBrowserApi(), country, sourceFilename, true);
        await client.query('COMMIT');
    }
    catch (error) {
        await client.query('ROLLBACK');
        throw error;
    }
    finally {
        client.release();
    }
    const emails = accounts.map(account => account.shop_email.value).filter(Boolean);
    const directory = app.isPackaged ? path.join(process.resourcesPath, 'xinlan') : path.join(app.getAppPath(), 'scripts');
    const verifier = await database.connect();
    try {
        // BHMailer has one active desktop selection across all import batches.
        await verifier.query('SELECT pg_advisory_lock(631292702)');
        const collision = await verifier.query('SELECT 1 FROM email_imports WHERE country_code<>$1 AND filename=$2 LIMIT 1', [country, sourceFilename]);
        if (collision.rowCount)
            return { imported: accounts.length, verified: 0,
                inventoryError: '另一国家使用了相同文件名，无法在当前心蓝客户端隔离分组' };
        const receipt = await readXinlanGroup(directory, sourceFilename, emails);
        if ('error' in receipt)
            return { imported: accounts.length, verified: 0, inventoryError: receipt.error };
        await verifier.query(`UPDATE email_accounts a
      SET xinlan_verified_group=CASE WHEN lower(a.email)=ANY($4::text[]) THEN i.filename ELSE NULL END
      FROM email_imports i WHERE (a.country_code,a.import_id)=(i.country_code,i.id)
      AND a.country_code=$1 AND i.filename=$2 AND lower(a.email)=ANY($3::text[])`, [country, sourceFilename, emails.map(email => email.toLowerCase()), receipt.members]);
        return { imported: accounts.length, verified: receipt.members.length };
    }
    finally {
        try {
            await verifier.query('SELECT pg_advisory_unlock(631292702)');
        }
        finally {
            verifier.release();
        }
    }
});
countryHandler('worker:restart', () => {
    if (activeRun)
        throw new Error('Worker 正在执行任务');
    launchWorker();
    return { ok: true };
});
countryHandler('queue:start', async (country, accounts, concurrency, launchAccount = false) => {
    if (launchAccount && accounts.length !== 1)
        throw new Error('单账号启动仅接受一个邮箱账号');
    const rows = await database.query(`SELECT e.id, e.fields, e.ip_refresh_url, e.bitbrowser_window_id, i.filename
    FROM email_accounts e JOIN email_imports i ON (i.country_code,i.id)=(e.country_code,e.import_id)
    WHERE e.country_code=$1 AND e.id=ANY($2::bigint[]) AND e.enabled`, [country, accounts.map(account => account.row)]);
    if (rows.rowCount !== accounts.length || !rows.rowCount)
        throw new Error('邮箱账号不存在或已停用');
    for (const row of rows.rows)
        assertRegistrationEligible(row.fields ?? {});
    const groups = new Map();
    const api = new BitBrowserApi();
    for (const filename of new Set(rows.rows.map(row => String(row.filename)))) {
        groups.set(filename, await resolveImportGroup(database, api, country, filename));
    }
    const scopedAccounts = rows.rows.map(row => ({
        groupId: groups.get(row.filename),
        row: row.id,
        fields: Object.fromEntries(Object.entries(row.fields).map(([key, field]) => [key, field.value])),
        refreshUrl: row.ip_refresh_url ?? '',
        windowId: row.bitbrowser_window_id ?? undefined,
    }));
    return dispatch(country, launchAccount ? 'launch' : 'prepare', { type: 'start', launchAccount, accounts: scopedAccounts, concurrency, systemConfig: await getConfig(country) });
});
countryHandler('appeal:start', async (country, id) => {
    if (country !== 'GB')
        throw new Error('该国家尚未配置申诉流程');
    const result = await database.query(`SELECT id, bitbrowser_window_id, fields->'appeal_attempt' AS pending
    FROM email_accounts WHERE id=$1 AND country_code=$2 AND fields->'shop_status'->>'value'='已封禁'`, [id, country]);
    const account = result.rows[0];
    if (!account?.bitbrowser_window_id)
        throw new Error('申诉需要已封禁且已绑定窗口的邮箱账号');
    return dispatch(country, 'appeal', { type: 'appeal', account });
});
countryHandler('registration:start', async (country, requested) => {
    if (!worker?.connected)
        throw new Error('Worker is unavailable');
    await ensureDatabase();
    const rowId = Number(requested?.row);
    if (!Number.isSafeInteger(rowId) || rowId < 1)
        throw new Error('邮箱账号行无效');
    const result = await database.query(`SELECT e.id, e.fields, e.ip_refresh_url, e.bitbrowser_window_id, e.bitbrowser_window_seq, i.filename
    FROM email_accounts e JOIN email_imports i ON (i.country_code,i.id)=(e.country_code,e.import_id)
    WHERE e.id=$1 AND e.country_code=$2 AND e.enabled`, [rowId, country]);
    if (!result.rowCount)
        throw new Error('邮箱账号不存在');
    const account = accountForRegistration(requested, result.rows[0]);
    const groupId = await resolveImportGroup(database, new BitBrowserApi(), country, result.rows[0].filename);
    return dispatch(country, 'registration', { type: 'registration', account: { ...account, groupId } });
});
countryHandler('queue:stop', country => {
    if (activeRun?.country !== country)
        throw new Error('当前国家没有运行中的任务');
    worker?.send({ type: 'stop' });
    return { accepted: true };
});
countryHandler('email-accounts:open-window', async (country, id) => {
    if (reviewBusy)
        throw new Error('正在进行注册后定时复查，请稍后重试');
    if (activeRun || !worker?.connected)
        throw new Error('Worker 不可用或正在执行任务');
    const rowId = String(id);
    if (!/^[1-9]\d{0,18}$/.test(rowId))
        throw new Error('邮箱账号行无效');
    await ensureDatabase();
    const result = await database.query(`SELECT e.id, e.fields, e.bitbrowser_window_id, e.fields->'shop_status'->>'value' AS shop_status, i.filename
    FROM email_accounts e JOIN email_imports i ON (i.country_code,i.id)=(e.country_code,e.import_id)
    WHERE e.id=$1 AND e.country_code=$2`, [rowId, country]);
    const windowId = result.rows[0]?.bitbrowser_window_id?.trim();
    if (!windowId)
        throw new Error('该邮箱账号尚未绑定比特浏览器窗口');
    const api = new BitBrowserApi();
    const groupId = await resolveImportGroup(database, api, country, result.rows[0].filename);
    await reconcileWindowGroup(api, windowId, groupId);
    await reconcileBrowserProfile(api, windowId, await getBrowserProfilePolicy(country));
    let browserPid = Number(await api.pids(windowId));
    if (!browserPid) {
        await api.open(windowId);
        browserPid = Number(await api.pids(windowId));
    }
    if (!Number.isSafeInteger(browserPid) || browserPid <= 0 || browserPid > 0x7fffffff) {
        throw new Error('已打开绑定窗口，但无法确认比特浏览器进程');
    }
    const focusScript = app.isPackaged
        ? path.join(process.resourcesPath, 'focus-browser-window.ps1')
        : path.join(app.getAppPath(), 'scripts/focus-browser-window.ps1');
    try {
        await runExecutable('powershell.exe', [
            '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
            focusScript, String(browserPid),
        ], { windowsHide: true, timeout: 12000 });
    }
    catch (error) {
        const detail = error && typeof error === 'object' && 'stderr' in error ? String(error.stderr).trim().slice(-1000) : '';
        throw new Error(`已打开绑定窗口，但 Windows 未能将它切到前台${detail ? `：${detail}` : ''}`);
    }
    const child = worker;
    await new Promise((resolve, reject) => {
        const timer = setTimeout(() => complete(new Error('登录核查超时，详见执行记录')), 180000);
        const complete = (error) => {
            clearTimeout(timer);
            child.off('message', receive);
            child.off('disconnect', disconnected);
            error ? reject(error) : resolve();
        };
        const disconnected = () => complete(new Error('Worker 已中断登录核查'));
        const receive = (message) => {
            if (message.type === 'registration-complete')
                complete(message.status === 'failed' ? new Error('登录核查失败，详见执行记录') : undefined);
        };
        child.on('message', receive);
        child.once('disconnect', disconnected);
        void dispatch(country, 'registration', { type: 'login', account: {
                row: Number(rowId), windowId,
                fields: Object.fromEntries(Object.entries(result.rows[0].fields ?? {}).map(([key, value]) => [key, value?.value ?? null])),
            } }).catch(complete);
    });
});
countryHandler('bitbrowser:close', async (country, windowId) => {
    const result = await database.query('SELECT 1 FROM email_accounts WHERE country_code=$1 AND bitbrowser_window_id=$2', [country, windowId]);
    if (!result.rowCount || !worker?.connected)
        throw new Error('窗口不存在或 Worker 不可用');
    const child = worker;
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
        const complete = (error) => {
            clearTimeout(timer);
            child.off('message', receive);
            if (error)
                reject(error);
            else {
                publish(country, { type: 'window-closed', windowId });
                resolve({ accepted: true });
            }
        };
        const receive = (message) => {
            if (message.type === 'close-result' && message.requestId === requestId) {
                complete(message.error ? new Error(message.error) : undefined);
            }
        };
        const timer = setTimeout(() => complete(new Error('关闭窗口超时')), 15000);
        child.on('message', receive);
        child.send({ type: 'close', windowId, requestId }, error => { if (error)
            complete(error); });
    });
});
app.on('before-quit', event => {
    if (shutdownComplete)
        return;
    event.preventDefault();
    if (shuttingDown)
        return;
    shuttingDown = true;
    const child = worker;
    worker = null; // Ignore disconnect/message callbacks from this retiring child.
    child?.kill();
    reviewWorker?.kill();
    if (tray && !tray.isDestroyed())
        tray.destroy();
    tray = null;
    void (async () => {
        try {
            await backgroundReview;
            await finishRun('cancelled');
        }
        finally {
            await database.end();
        }
    })().catch(console.error).finally(() => { shutdownComplete = true; app.quit(); });
});
