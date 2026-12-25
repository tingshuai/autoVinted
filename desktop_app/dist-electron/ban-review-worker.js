import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { BitBrowserApi, configureWindowNetwork } from './adapters.js';
import { reviewBanPage } from './ban-review-page.js';
import { closeAccountWindow } from './window-cleanup.js';
const base = process.env.VINTED_TEST_DB_URL ?? 'http://127.0.0.1:8765';
async function record(method, route, payload) {
    const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json' },
        body: payload === undefined ? undefined : JSON.stringify(payload), signal: AbortSignal.timeout(5000) });
    if (!response.ok)
        throw new Error(`Recorder ${route}: HTTP ${response.status}`);
    const recorded = payload;
    if (method === 'POST' && route === '/runs' && recorded?.id)
        process.send?.({ type: 'recorder-run', id: recorded.id, active: true });
    if (method === 'PATCH' && /^\/runs\/[^/]+$/.test(route) && recorded?.status && recorded.status !== 'running')
        process.send?.({ type: 'recorder-run', id: route.split('/').at(-1), active: false });
}
async function ensureRecorder() {
    try {
        await record('GET', '/health');
        return;
    }
    catch { /* restore local service */ }
    if (base !== 'http://127.0.0.1:8765')
        throw new Error('配置的 Recorder 服务不可用');
    const child = spawn(process.env.PYTHON ?? 'python', [path.resolve(import.meta.dirname, '../../db/local_service.py')], {
        detached: true, stdio: 'ignore', windowsHide: true,
        env: { ...process.env, VINTED_TEST_DB: process.env.VINTED_TEST_DB ?? 'D:\\CodexData\\CodexDownloads\\vinted-test-db\\vinted-tests.sqlite3' },
    });
    child.unref();
    for (let n = 0; n < 40; n++) {
        await new Promise(resolve => setTimeout(resolve, 250));
        try {
            await record('GET', '/health');
            return;
        }
        catch { /* wait */ }
    }
    throw new Error('Recorder 恢复失败');
}
const waiters = new Map();
process.on('message', async (message) => {
    if (message.type === 'ban-review-ack') {
        const waiter = waiters.get(message.requestId);
        waiters.delete(message.requestId);
        if (message.error)
            waiter?.reject(new Error(message.error));
        else
            waiter?.resolve();
        return;
    }
    if (message.type !== 'ban-review')
        return;
    const job = message.job;
    const runId = randomUUID();
    let browser, anchor;
    let openedRun = false, openedWindow = false, errorMessage, seq = 0;
    const api = new BitBrowserApi();
    const step = async (action, operation) => {
        const id = randomUUID(), started = Date.now();
        await record('POST', '/steps', { id, run_id: runId, seq: ++seq, action, status: 'running',
            started_at: new Date(started).toISOString(), metadata_json: { country: job.country_code, account_row: job.account_id, minute: job.minute } });
        try {
            const result = await operation();
            await record('PATCH', `/steps/${id}`, { status: 'passed', ended_at: new Date().toISOString(), duration_ms: Date.now() - started });
            return result;
        }
        catch (error) {
            await record('PATCH', `/steps/${id}`, { status: 'failed', ended_at: new Date().toISOString(), duration_ms: Date.now() - started,
                error_type: error instanceof Error ? error.name : 'Error', error_message: error instanceof Error ? error.message : '复查异常' });
            throw error;
        }
    };
    try {
        await ensureRecorder();
        await record('POST', '/runs', { id: runId, project: 'Vinted BitBrowser Desktop', flow_name: '注册后定时封禁复查',
            flow_version: 'ban-review-v2', status: 'running', app_name: 'BitBrowser Desktop',
            metadata_json: { country: job.country_code, account_row: job.account_id, minute: job.minute, workflow_version: job.version, node: process.version, os: process.platform } });
        openedRun = true;
        await step('应用分配的 SOCKS5 并连接账号绑定窗口', async () => {
            if (!/^[a-zA-Z0-9-]+$/.test(job.window_id))
                throw new Error('窗口ID无效');
            await configureWindowNetwork(api, job.window_id, message.networkPair.socks5);
            let endpoint;
            try {
                const [port, socket] = readFileSync(path.join(process.env.BITBROWSER_CACHE_DIR ?? 'D:\\bitbrowser-cache', job.window_id, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/);
                if (!/^\d+$/.test(port) || !/^\/devtools\/browser\/[a-zA-Z0-9-]+$/.test(socket))
                    throw new Error('CDP端点无效');
                const actual = await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(3000) })).json();
                if (new URL(actual.webSocketDebuggerUrl).pathname !== socket)
                    throw new Error('CDP端点已过期');
                endpoint = `ws://127.0.0.1:${port}${socket}`;
            }
            catch { /* Reopen the same profile if it is closed. */ }
            if (!endpoint) {
                openedWindow = !await api.pids(job.window_id);
                const response = await api.open(job.window_id);
                endpoint = response.data?.ws;
            }
            if (!endpoint)
                throw new Error('绑定窗口没有CDP端点');
            browser = await chromium.connectOverCDP(endpoint, { timeout: 15000 });
            if (browser.contexts().length !== 1)
                throw new Error('账号浏览器上下文不唯一');
            // An owned, blank anchor avoids touching or focusing the user's tab.
            anchor = await browser.contexts()[0].newPage();
        });
        const fields = Object.fromEntries(Object.entries(job.fields).map(([k, v]) => [k, v?.value ?? null]));
        const save = (result) => new Promise((resolve, reject) => {
            const requestId = randomUUID();
            const timer = setTimeout(() => { waiters.delete(requestId); reject(new Error('复查结果保存超时')); }, 10000);
            waiters.set(requestId, { resolve: () => { clearTimeout(timer); resolve(); }, reject: error => { clearTimeout(timer); reject(error); } });
            process.send?.({ type: 'ban-review-save', requestId, result });
        });
        await reviewBanPage(anchor, job.platform_url, fields, step, save);
    }
    catch (error) {
        errorMessage = error instanceof Error ? error.message : '定时复查失败';
    }
    finally {
        if (openedWindow) {
            try {
                await step('关闭本次定时复查新打开的窗口', () => closeAccountWindow(api, job.window_id));
            }
            catch (error) {
                errorMessage = [errorMessage, `复查关窗失败：${String(error)}`].filter(Boolean).join('；');
            }
        }
        await anchor?.close().catch(() => { });
        await browser?.close().catch(() => { }); // Existing manually opened windows stay open.
        if (openedRun)
            await record('PATCH', `/runs/${runId}`, { status: errorMessage ? 'failed' : 'passed', ended_at: new Date().toISOString(), summary: errorMessage ?? '定时复查完成' }).catch(() => { errorMessage ??= 'Recorder最终状态保存失败'; });
        process.send?.({ type: 'ban-review-complete', error: errorMessage }, () => process.disconnect?.());
    }
});
