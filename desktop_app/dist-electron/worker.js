import { requestBudgets } from './request-budgets.js';
import { SharedXinlanMailbox } from './shared-mailbox.js';
import { enrichBoundLoginWallet, loginBoundAccount } from './login.js';
import { closeEmptyStartupTabs } from './browser-tabs.js';
import { launchAccount } from './account-launch.js';
import { boundLoginPassword, recoverAcceptedRegistration, preserveAppealUntilReinstated } from './registration-result.js';
import { scenarioScreenshot } from './registration-evidence.js';
import { runAccountTask, closeAccountWindow } from './window-cleanup.js';
import { continueBoundEmailVerification, verifyRegistrationEmail } from './email-verification.js';
import { enrichWalletProvider } from './wallet-enrichment.js';
import { collectWalletPaymentProvider } from './wallet-provider.js';
import { appealAccount } from './appeal.js';
import { chromium } from 'playwright';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { browserBinding, runQueue } from './shared.js';
import { reconcileWindowGroup, reconcileBrowserProfile, BitBrowserApi, configureWindowFingerprint, configureWindowNetwork, createBitBrowserWindow, parseSocks5Config, reconcileWindowOsVersion, resolveBitBrowserWindowSource, verifyWindowFingerprint } from './adapters.js';
import { verifyVintedPage, registerEmail } from './registration.js';
import { banInterval, collectBanTiming } from './ban-timing.js';
import { ensureBitBrowser } from './bitbrowser-service.js';
import { reviewBanPage } from './late-ban-review.js';
import { loadVintedHomepage, waitForVintedPage } from './vinted-page-wait.js';
import { SessionBlockedError, sessionBlockedResult } from './session-blocked.js';
import { classifyRegistrationRejection } from './registration-rejection.js';
import { registrationEligibility } from './registration-eligibility.js';
import { loginAfterExistingAccount } from './existing-account-login.js';
import { nativeScripts, nativeUiPython } from './windows-clients.js';
import { writeRecorder } from './recorder-worker.js';
import { openCdpEndpoint } from './bitbrowser-cdp.js';
const timeoutMs = Number(process.env.BITBROWSER_TIMEOUT_MS ?? 15000);
const mailboxWaiters = new Map();
const mailbox = new SharedXinlanMailbox(payload => new Promise((resolve, reject) => {
    const requestId = randomUUID();
    const timer = setTimeout(() => { if (mailboxWaiters.delete(requestId))
        reject(new Error('共享心蓝服务响应超时')); }, requestBudgets.xinlanAck);
    timer.unref();
    mailboxWaiters.set(requestId, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
    emit({ type: 'xinlan-mailbox', requestId, ...payload });
}));
process.on('message', (message) => {
    if (message?.type !== 'xinlan-mailbox-result')
        return;
    const waiter = mailboxWaiters.get(message.requestId);
    if (!waiter)
        return;
    mailboxWaiters.delete(message.requestId);
    if (message.error)
        waiter.reject(Object.assign(new Error(message.error), message.errorCode === 'XINLAN_QUOTA_EXHAUSTED' ? { code: message.errorCode, quotaScope: message.quotaScope } : {}));
    else
        waiter.resolve(message.result);
});
const bitbrowser = new BitBrowserApi(undefined, timeoutMs);
let stopped = false;
const sessions = new Map();
const flowHashes = Object.fromEntries(['adapters.js', 'shared-mailbox.js', 'registration.js', 'email-verification.js', 'login.js', 'existing-account-login.js', 'appeal.js', 'registration-result.js', 'registration-evidence.js', 'privacy-consent.js', 'human-input.js', 'wallet-provider.js', 'wallet-enrichment.js', 'ban-review-page.js', 'ban-timing.js', 'late-ban-review.js', 'vinted-page-wait.js', 'window-cleanup.js', 'bitbrowser-cdp.js', 'request-budgets.js', 'session-blocked.js', 'registration-rejection.js', 'unregistered-cleanup.js', 'worker.js'].map(name => [name, createHash('sha256').update(fs.readFileSync(new URL(name, import.meta.url))).digest('hex')]));
const emit = (event) => { if (process.connected)
    process.send?.(event, () => { }); };
const execFileAsync = promisify(execFile);
const passwordPromptMonitors = new Map();
function passwordPromptHelper() {
    const script = path.join(nativeScripts, 'dismiss-password-prompt.py');
    const python = nativeUiPython();
    return python && fs.existsSync(python) && fs.existsSync(script) ? { script, python } : undefined;
}
const pendingPasswordChecks = new Map();
function inspectPasswordPrompt(windowId, seq) {
    const pending = pendingPasswordChecks.get(windowId);
    if (pending)
        return pending;
    const check = (async () => {
        const helper = passwordPromptHelper();
        const pid = Number(await bitbrowser.pids(windowId));
        if (!helper || !Number.isSafeInteger(pid) || pid <= 0 || !/^[1-9]\d*$/.test(seq)) {
            return { handled: false, reason: 'Native helper or bound window unavailable' };
        }
        const { stdout } = await execFileAsync(helper.python, [helper.script, '--pid', String(pid), '--window-seq', seq], { encoding: 'utf8', timeout: 10000, windowsHide: true });
        return JSON.parse(stdout);
    })().finally(() => pendingPasswordChecks.delete(windowId));
    pendingPasswordChecks.set(windowId, check);
    return check;
}
async function recordPasswordPrompt(accountRow, windowId, result) {
    const runId = randomUUID(), stepId = randomUUID(), now = new Date().toISOString();
    await recorderRequest('POST', '/runs', { id: runId, project: 'Vinted BitBrowser Desktop', flow_name: 'Dismiss browser save-password prompt', flow_version: 'desktop-email-v5', status: 'running', app_name: 'BitBrowser Desktop', metadata_json: { account_row: accountRow, window_id: windowId, module_hashes: flowHashes } });
    await recorderRequest('POST', '/steps', { id: stepId, run_id: runId, seq: 1, action: '核对绑定窗口的保存密码提示并点击 Never', status: 'running', started_at: now, metadata_json: { account_row: accountRow, window_id: windowId, ...result } });
    await recorderRequest('PATCH', `/steps/${stepId}`, { status: result.handled ? 'passed' : 'failed', ended_at: new Date().toISOString(), metadata_json: { account_row: accountRow, window_id: windowId, ...result } });
    await recorderRequest('PATCH', `/runs/${runId}`, { status: result.handled ? 'passed' : 'failed', ended_at: new Date().toISOString(), result_code: result.handled ? 'never_clicked' : 'prompt_not_dismissed', summary: String(result.reason ?? '已点击 Never') });
}
function stopPasswordPromptMonitor(windowId) {
    const monitor = passwordPromptMonitors.get(windowId);
    if (monitor)
        clearInterval(monitor.timer);
    passwordPromptMonitors.delete(windowId);
}
function startPasswordPromptMonitor(account) {
    const windowId = account.windowId;
    if (process.platform !== 'win32' || !windowId || !passwordPromptHelper())
        return;
    const existing = passwordPromptMonitors.get(windowId);
    const suppliedSeq = Number(account.windowSeq) > 0 ? String(account.windowSeq) : '';
    if (existing) {
        existing.accountRow = account.row;
        existing.windowSeq = suppliedSeq || existing.windowSeq;
        return;
    }
    const monitor = { timer: undefined, accountRow: account.row, windowSeq: suppliedSeq };
    let checking = false;
    const check = async () => {
        if (checking || !sessions.has(windowId))
            return;
        checking = true;
        try {
            const detail = monitor.windowSeq ? undefined : await bitbrowser.detail(windowId);
            const seq = monitor.windowSeq || String(detail?.seq ?? detail?.serial ?? '');
            monitor.windowSeq = seq;
            const result = await inspectPasswordPrompt(windowId, seq);
            if (result.detected || result.handled)
                await recordPasswordPrompt(monitor.accountRow, windowId, result);
        }
        catch (error) {
            console.error('保存密码提示检查失败', error instanceof Error ? error.message : String(error));
        }
        finally {
            checking = false;
        }
    };
    monitor.timer = setInterval(() => { void check(); }, 2000);
    monitor.timer.unref();
    passwordPromptMonitors.set(windowId, monitor);
    void check();
}
emit({ type: 'worker-loaded', pid: process.pid, hashes: flowHashes, loadedAt: new Date().toISOString() });
const bindingWaiters = new Map();
process.on('message', (message) => {
    if (message?.type !== 'binding-result')
        return;
    const waiter = bindingWaiters.get(message.requestId);
    if (!waiter)
        return;
    bindingWaiters.delete(message.requestId);
    if (message.ok)
        waiter.resolve();
    else
        waiter.reject(new Error(message.error || '邮箱账号窗口绑定失败'));
});
let startupTail = Promise.resolve();
async function reserveStartup() {
    const previous = startupTail;
    let release;
    startupTail = new Promise(resolve => { release = resolve; });
    await previous;
    return release;
}
function requestWindowGroup(row) {
    return new Promise((resolve, reject) => {
        const requestId = randomUUID();
        const finish = (error, groupId) => {
            clearTimeout(timer);
            process.off('message', receive);
            if (groupId)
                resolve(groupId);
            else
                reject(new Error(error || '未取得比特浏览器来源分组'));
        };
        const receive = (message) => {
            if (message?.type === 'window-group-result' && message.requestId === requestId)
                finish(message.error, message.groupId);
        };
        const timer = setTimeout(() => finish('比特浏览器来源分组确认超时'), 45000);
        process.on('message', receive);
        process.send({ type: 'window-group-request', requestId, row }, error => {
            if (error)
                finish('无法联系窗口分组后台');
        });
    });
}
function reserveProfileWindow(row, windowId) {
    return new Promise((resolve, reject) => {
        const requestId = randomUUID();
        bindingWaiters.set(requestId, { resolve, reject });
        emit({ type: 'network-window-bind', requestId, row, windowId });
        setTimeout(() => {
            if (bindingWaiters.delete(requestId))
                reject(new Error('保存网络配置与窗口绑定超时'));
        }, requestBudgets.businessAck).unref();
    });
}
async function createWindow(account, groupId, systemConfig, workflow, source) {
    const binding = browserBinding(account, workflow.country);
    if (source.kind === 'existing') {
        const existing = source;
        await reserveProfileWindow(account.row, String(existing.id));
        const existingDetail = await bitbrowser.detail(String(existing.id));
        if (!existingDetail?.browserFingerPrint)
            throw new Error('BitBrowser existing profile fingerprint is unavailable');
        const result = await bitbrowser.post('/browser/update/partial', { ids: [String(existing.id)],
            randomFingerprint: false,
            browserFingerPrint: await configureWindowFingerprint(bitbrowser, String(existing.id), existingDetail.browserFingerPrint),
            ...parseSocks5Config(systemConfig.socks5) });
        if (result.success === false)
            throw new Error('BitBrowser SOCKS5 配置更新失败');
        const actual = await reconcileWindowOsVersion(bitbrowser, String(existing.id), await bitbrowser.detail(String(existing.id)));
        const proxy = parseSocks5Config(systemConfig.socks5);
        if (!actual || String(actual.proxyType).toLowerCase() !== 'socks5' || String(actual.host) !== proxy.host || Number(actual.port) !== proxy.port || String(actual.proxyUserName ?? '') !== proxy.proxyUserName)
            throw new Error('BitBrowser 窗口 SOCKS5 配置读回不一致');
        verifyWindowFingerprint(actual.browserFingerPrint);
        await reconcileWindowGroup(bitbrowser, String(existing.id), groupId, actual);
        await reconcileBrowserProfile(bitbrowser, String(existing.id), workflow.browserProfile);
        return actual;
    }
    const proxy = parseSocks5Config(systemConfig.socks5);
    const actual = await createBitBrowserWindow(bitbrowser, source.id, groupId, binding, proxy, workflow.browserProfile);
    if (String(actual.proxyType).toLowerCase() !== 'socks5' || String(actual.host) !== proxy.host || Number(actual.port) !== proxy.port || String(actual.proxyUserName ?? '') !== proxy.proxyUserName)
        throw new Error('新建窗口 SOCKS5 配置读回不一致');
    return actual;
}
async function openCdp(id) {
    const cached = sessions.get(id);
    if (cached?.browser.isConnected() && !cached.page.isClosed())
        return { page: cached.page };
    sessions.delete(id);
    const ws = await openCdpEndpoint(bitbrowser, id, process.env.BITBROWSER_CACHE_DIR ?? 'D:\\bitbrowser-cache');
    const browser = await chromium.connectOverCDP(ws, { timeout: timeoutMs });
    const contexts = browser.contexts();
    if (contexts.length !== 1) {
        await browser.close();
        throw new Error(`Expected one context for window ${id}, got ${contexts.length}`);
    }
    const context = contexts[0], page = context.pages().find(page => {
        try {
            return /^(?:www\.)?vinted\.(?:co\.uk|it)$/.test(new URL(page.url()).hostname);
        }
        catch {
            return false;
        }
    }) ?? context.pages().find(page => page.url() === 'about:blank') ?? await context.newPage();
    await closeEmptyStartupTabs(context, page);
    sessions.set(id, { browser, context, page });
    return { page };
}
async function checkSocks5(raw, platformUrl) {
    const proxy = parseSocks5Config(raw);
    const host = proxy.host.includes(':') ? `[${proxy.host}]` : proxy.host;
    const options = [`proxy = ${JSON.stringify(`socks5h://${host}:${proxy.port}`)}`];
    if (proxy.proxyUserName) {
        options.push(`proxy-user = ${JSON.stringify(`${proxy.proxyUserName}:${proxy.proxyPassword}`)}`);
    }
    return new Promise((resolve, reject) => {
        const check = spawn('curl.exe', ['-q', '--config', '-', '--noproxy', '', '--head',
            '--silent', '--output', 'NUL', '--max-time', '15', platformUrl], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
        check.once('error', () => reject(new Error('无法运行 Windows curl.exe 检查 SOCKS5')));
        check.once('close', code => {
            if (code === 0)
                resolve('reachable');
            else if (code === 28)
                resolve('unconfirmed');
            else if (code === 97)
                reject(new Error('SOCKS5 握手或连接请求失败，请检查工作台配置的代理节点及认证信息'));
            else
                reject(new Error(`通过 SOCKS5 访问 Vinted 失败（curl ${code}），请检查代理节点和网络`));
        });
        check.stdin.on('error', reject);
        check.stdin.end(options.join('\n') + '\n');
    });
}
function refreshInBackground() {
    return new Promise((resolve, reject) => {
        const requestId = randomUUID();
        const receive = (message) => {
            if (message?.type !== 'ip-refresh-result' || message.requestId !== requestId)
                return;
            process.off('message', receive);
            if (message.error)
                reject(new Error(message.error));
            else
                resolve(message.retainUntil);
        };
        process.on('message', receive);
        process.send({ type: 'ip-refresh-request', requestId }, error => {
            if (!error)
                return;
            process.off('message', receive);
            reject(new Error('无法联系 IP 刷新后台'));
        });
    });
}
let retainUntil = 0;
async function runOne(account, systemConfig, workflow, prepareOnly, reuseOpen) {
    const status = (value, detail, extra = {}) => emit({ type: 'account', account: { row: account.row, status: value, detail, ...extra } });
    let unlock, runId = '', seq = 0, terminal = 'passed', resultCode = 'homepage_loaded', summary = 'BitBrowser 窗口已打开并绑定到邮箱账号。';
    const step = async (action, operation, evidence = {}) => {
        const id = randomUUID(), started = Date.now();
        seq++;
        await recorderRequest('POST', '/steps', { id, run_id: runId, seq, action, status: 'running', started_at: new Date(started).toISOString(), metadata_json: { account_row: account.row, window_id: account.windowId ?? null, ...evidence } });
        try {
            const value = await operation();
            await recorderRequest('PATCH', `/steps/${id}`, { status: 'passed', ended_at: new Date().toISOString(), duration_ms: Date.now() - started });
            return value;
        }
        catch (error) {
            const capture = await captureScenario(sessions.get(account.windowId ?? '')?.page, { run_id: runId, step_id: id, account_row: account.row, action });
            await recorderRequest('PATCH', `/steps/${id}`, { status: 'failed', ended_at: new Date().toISOString(), duration_ms: Date.now() - started, error_type: error instanceof Error ? error.name : 'Error', error_message: error instanceof Error ? error.message : String(error), metadata_json: { account_row: account.row, window_id: account.windowId ?? null, ...evidence, ...capture } });
            throw error;
        }
    };
    try {
        runId = randomUUID();
        await recorderRequest('POST', '/runs', { id: runId, project: 'Vinted BitBrowser Desktop', flow_name: 'BitBrowser account window startup and binding', flow_version: 'desktop-v4', status: 'running', app_name: 'AutoVinted', labels_json: ['bitbrowser', 'desktop', 'window-binding'], metadata_json: { account_row: account.row, workflow } });
        status('BitBrowser 检查中');
        await step('Check BitBrowser Local API', () => ensureBitBrowser(bitbrowser));
        if (!systemConfig.refreshUrl)
            throw new Error('请先在工作台配置成对的刷新链接和 SOCKS5');
        if (!systemConfig.socks5)
            throw new Error('请先在工作台配置 SOCKS5');
        const groupId = await step('创建或复用比特浏览器来源分组', () => requestWindowGroup(account.row));
        account.groupId = groupId;
        const source = await step('刷新 IP 前核实账号窗口或比特浏览器基准配置', () => resolveBitBrowserWindowSource(bitbrowser, groupId, browserBinding(account, workflow.country), account.windowId));
        unlock = await reserveStartup();
        if (!reuseOpen) {
            status('IP 刷新中');
            retainUntil = await step('Refresh IP in the background and verify the new address', refreshInBackground);
        }
        status('SOCKS5 检查中');
        const proxyProbe = await step('Verify SOCKS5 access to Vinted before opening the window', () => checkSocks5(systemConfig.socks5, workflow.browserProfile.platformUrl));
        if (proxyProbe === 'unconfirmed') {
            await step('SOCKS5 预检在 15 秒内未返回，继续在绑定窗口核验首页', async () => { }, { curlExitCode: 28 });
        }
        status('IP 刷新完成');
        status(reuseOpen ? '复用已有窗口' : '窗口创建中');
        const window = reuseOpen
            ? await step('核实已打开窗口使用本次分配的网络配置', async () => {
                await configureWindowNetwork(bitbrowser, account.windowId, systemConfig.socks5);
                await reconcileWindowGroup(bitbrowser, account.windowId, groupId);
                return bitbrowser.detail(account.windowId);
            })
            : await step('Create and read back the account BitBrowser profile', () => createWindow(account, groupId, systemConfig, workflow, source));
        account.windowId = String(window.id);
        account.windowSeq = Number(window.seq ?? window.serial ?? 0);
        await step('开窗前持久化网络配置与窗口关联', () => reserveProfileWindow(account.row, account.windowId));
        status('窗口已创建', undefined, { windowId: account.windowId, windowSeq: account.windowSeq });
        status('窗口启动中');
        const pid = await step('Open BitBrowser and connect its CDP session', async () => { const alive = await bitbrowser.pids(account.windowId); await openCdp(account.windowId); return alive; });
        const { page } = sessions.get(account.windowId);
        startPasswordPromptMonitor(account);
        const detail = await step('Read back BitBrowser window sequence', () => bitbrowser.detail(account.windowId));
        const windowSeq = String(window.seq ?? window.serial ?? detail?.seq ?? detail?.serial ?? '');
        const adPhoneNumber = windowSeq || account.windowId;
        await step('Persist AD/phone number and BitBrowser window binding', () => new Promise((resolve, reject) => {
            const requestId = randomUUID();
            bindingWaiters.set(requestId, { resolve, reject });
            process.send?.({ type: 'window-binding', requestId, row: account.row, adPhoneNumber, windowId: account.windowId, windowSeq });
            setTimeout(() => { const waiter = bindingWaiters.get(requestId); if (waiter) {
                bindingWaiters.delete(requestId);
                waiter.reject(new Error('主进程未确认邮箱账号窗口绑定写入'));
            } }, requestBudgets.businessAck).unref();
        }), { ad_phone_number: adPhoneNumber, window_seq: windowSeq });
        status('网页加载中', undefined, { windowId: account.windowId, windowSeq: windowSeq || account.windowSeq, pid });
        const { loginVisible } = await step('Load and verify the Vinted public homepage', () => loadVintedHomepage(page, workflow.browserProfile.platformUrl, step), { expected_origin: new URL(workflow.browserProfile.platformUrl).origin, proxyProbe });
        unlock();
        unlock = undefined;
        status('网页已打开', `已绑定独立 CDP 会话；登录入口可见：${loginVisible}`, { windowId: account.windowId, windowSeq: account.windowSeq, url: new URL(page.url()).origin });
        if (prepareOnly && loginVisible)
            status('等待人工指示', '仅验证公开首页；真实登录未执行');
    }
    catch (error) {
        terminal = 'failed';
        resultCode = 'window_startup_or_binding_failed';
        summary = error instanceof Error ? error.message : String(error);
        if (error instanceof SessionBlockedError && account.windowId && sessions.has(account.windowId)) {
            const result = await sessionBlockedResult(sessions.get(account.windowId).page, step);
            await step('保存并确认首页 session blocked 状态', () => new Promise((resolve, reject) => {
                const requestId = randomUUID();
                bindingWaiters.set(requestId, { resolve, reject });
                emit({ type: 'registration-result', requestId, row: account.row, windowId: account.windowId, result });
                setTimeout(() => { if (bindingWaiters.delete(requestId))
                    reject(new Error('会话阻断状态保存确认超时')); }, requestBudgets.businessAck).unref();
            }));
            status('session blocked', result.remark);
            resultCode = 'session_blocked';
        }
        else
            status('失败', summary);
    }
    finally {
        unlock?.();
        if (runId)
            await recorderRequest('PATCH', `/runs/${runId}`, { status: terminal, ended_at: new Date().toISOString(), result_code: resultCode, summary });
    }
    return terminal === 'passed';
}
async function closeWindow(id) {
    stopPasswordPromptMonitor(id);
    const session = sessions.get(id);
    sessions.delete(id);
    // The official API still works when a stalled CDP connection cannot disconnect.
    await closeAccountWindow(bitbrowser, id);
    if (session) {
        let timer;
        try {
            await Promise.race([session.browser.close().catch(() => { }), new Promise(resolve => { timer = setTimeout(resolve, 2000); })]);
        }
        finally {
            clearTimeout(timer);
        }
    }
    emit({ type: 'window-closed', windowId: id, pid: null });
}
async function finishAutomaticWindow(account, workflow, keepOpen = false) {
    if (account.windowRemoved)
        return;
    const runId = randomUUID(), stepId = randomUUID(), started = Date.now();
    const action = keepOpen ? '保留账号窗口' : '流程结束关闭绑定窗口并核对进程';
    const evidence = await captureScenario(sessions.get(account.windowId ?? '')?.page, { run_id: runId, step_id: stepId, account_row: account.row, action });
    let cleanupStatus = account.windowId ? keepOpen ? 'kept' : 'closed' : 'skipped';
    let cleanupDetail;
    try {
        if (account.windowId && !keepOpen)
            await closeWindow(account.windowId);
    }
    catch (error) {
        cleanupStatus = 'failed';
        cleanupDetail = error instanceof Error ? error.message : String(error);
    }
    emit({ type: 'account', account: { row: account.row, cleanupStatus, cleanupDetail } });
    const status = cleanupStatus === 'failed' ? 'failed' : 'passed';
    await recorderRequest('POST', '/runs', { id: runId, project: 'Vinted BitBrowser Desktop', flow_name: 'Automatic flow window cleanup', flow_version: 'desktop-email-v5', status: 'running', app_name: 'BitBrowser Desktop', metadata_json: { account_row: account.row, window_id: account.windowId, workflow, module_hashes: flowHashes } });
    await recorderRequest('POST', '/steps', { id: stepId, run_id: runId, seq: 1, action, status, started_at: new Date(started).toISOString(), ended_at: new Date().toISOString(),
        duration_ms: Date.now() - started, error_message: cleanupDetail, metadata_json: { account_row: account.row, window_id: account.windowId, cleanup_status: cleanupStatus, ...evidence } });
    await recorderRequest('PATCH', `/runs/${runId}`, { status, ended_at: new Date().toISOString(), summary: cleanupDetail ??
            (cleanupStatus === 'closed' ? '窗口已关闭，账号数据和窗口配置保留' : cleanupStatus === 'kept' ? '保留账号窗口' : '没有绑定窗口，无需关闭') });
}
async function observeRetainedWindow(account, workflow, registered, onBan) {
    if (!account.windowId || !sessions.has(account.windowId))
        return false;
    const page = sessions.get(account.windowId).page;
    if (registered && !page.isClosed() && Date.now() < retainUntil) {
        const outcome = await recordRegistration(account, workflow, async (step) => {
            const result = await reviewBanPage(page, workflow.browserProfile.platformUrl, account.fields, step, result => new Promise((resolve, reject) => {
                const requestId = randomUUID();
                bindingWaiters.set(requestId, { resolve, reject });
                emit({ type: 'registration-result', requestId, row: account.row, windowId: account.windowId,
                    result: recoverAcceptedRegistration(result, account.fields) });
                setTimeout(() => { if (bindingWaiters.delete(requestId))
                    reject(new Error('保留窗口封禁结果保存超时')); }, requestBudgets.businessAck).unref();
            }), retainUntil);
            return result ?? { status: '未知', remark: '保留期结束，未观察到明确封禁证据；原账号状态保留' };
        }).catch(() => undefined);
        if (outcome?.status === '已封禁') {
            try {
                await onBan();
            }
            catch (error) {
                emit({ type: 'account', account: { row: account.row, status: '失败', detail: error instanceof Error ? error.message : String(error) } });
            }
            await waitForRetention();
            return true;
        }
        if (outcome?.registrationUnregistered) {
            stopPasswordPromptMonitor(account.windowId);
            sessions.delete(account.windowId);
            account.windowRemoved = true;
            account.windowId = undefined;
            account.windowSeq = undefined;
            return true;
        }
    }
    await waitForRetention();
    return false;
    async function waitForRetention() {
        while (!page.isClosed() && Date.now() < retainUntil) {
            await new Promise(resolve => setTimeout(resolve, Math.min(1000, retainUntil - Date.now())));
        }
    }
}
async function recorderRequest(method, route, payload) {
    try {
        await writeRecorder(method, route, payload);
    }
    catch (error) {
        emit({ type: 'recorder-failure', detail: error instanceof Error ? error.message : String(error) });
    }
}
async function captureScenario(...args) {
    try {
        return await scenarioScreenshot(...args);
    }
    catch (error) {
        return { screenshotUnavailable: true, screenshotFailure: error instanceof Error ? error.message : String(error) };
    }
}
async function recordRegistration(account, workflow, action, appeal = false, login = false) {
    const runId = randomUUID();
    await recorderRequest('POST', '/runs', { id: runId, project: 'Vinted BitBrowser Desktop', flow_name: login ? 'Vinted bound account login check' : appeal ? '申述' : 'Vinted email registration', flow_version: 'desktop-email-v5', status: 'running', app_name: 'BitBrowser Desktop', labels_json: login ? ['bitbrowser', 'login', 'open-window'] : appeal ? ['bitbrowser', 'appeal'] : ['bitbrowser', 'registration', 'stage-two'], metadata_json: { account_row: account.row, workflow, module_hashes: flowHashes } });
    startPasswordPromptMonitor(account);
    let seq = 0;
    const step = async (name, operation, evidence = {}) => {
        const id = randomUUID(), started = Date.now();
        seq++;
        await recorderRequest('POST', '/steps', { id, run_id: runId, seq, action: name, status: 'running', started_at: new Date(started).toISOString(), metadata_json: { account_row: account.row, window_id: account.windowId, ...evidence } });
        try {
            const result = await operation();
            await recorderRequest('PATCH', `/steps/${id}`, { status: 'passed', ended_at: new Date().toISOString(), duration_ms: Date.now() - started });
            return result;
        }
        catch (error) {
            const page = sessions.get(account.windowId ?? '')?.page;
            const capture = await captureScenario(page, { run_id: runId, step_id: id, account_row: account.row, action: name });
            let nativePrompt;
            if (process.platform === 'win32' && error instanceof Error && error.name === 'TimeoutError' && account.windowId && account.windowSeq) {
                try {
                    nativePrompt = await inspectPasswordPrompt(account.windowId, String(account.windowSeq));
                }
                catch {
                    nativePrompt = { handled: false, reason: 'Native prompt inspection unavailable' };
                }
            }
            await recorderRequest('PATCH', `/steps/${id}`, { status: 'failed', ended_at: new Date().toISOString(), duration_ms: Date.now() - started, error_type: error instanceof Error ? error.name : 'Error', error_message: error instanceof Error ? error.message : String(error), metadata_json: { account_row: account.row, window_id: account.windowId, ...evidence, ...capture, nativePrompt } });
            throw error;
        }
    };
    try {
        const result = await action(step);
        await step('记录实际终态与路线分支证据', async () => { }, { outcome: result.status, reason: result.remark, ...await captureScenario(sessions.get(account.windowId ?? '')?.page, { run_id: runId, account_row: account.row, action: 'terminal', outcome: result.status }) });
        await recorderRequest('PATCH', `/runs/${runId}`, { status: ['已封禁', '正常', '已申诉', '待验证邮箱', '待验证手机号', '待验证身份ID'].includes(result.status) ? 'passed' : 'failed', ended_at: new Date().toISOString(), result_code: result.status, summary: result.remark || result.status });
        return result;
    }
    catch (error) {
        await recorderRequest('PATCH', `/runs/${runId}`, { status: 'failed', ended_at: new Date().toISOString(), result_code: login ? 'login_page_error' : appeal ? 'appeal_page_error' : 'registration_page_error', summary: error instanceof Error ? error.message : String(error) });
        throw error;
    }
}
async function startRegistration(account, workflow) {
    const status = (value, detail) => emit({ type: 'account', account: { row: account.row, status: value, detail, windowId: account.windowId, windowSeq: account.windowSeq } });
    try {
        if (!account.windowId)
            throw new Error('阶段二必须接收阶段一已绑定的 BitBrowser 窗口');
        if (['已注册', '已封禁', '正常', '已申诉', '未核实', '验证邮箱失败'].includes(account.fields.shop_status ?? ''))
            throw new Error('该账号已标记为已注册');
        status('注册处理中', '复用阶段一已打开的 BitBrowser 窗口；不刷新 IP、不新建窗口');
        const result = await recordRegistration(account, workflow, async (step) => {
            let session = sessions.get(account.windowId);
            await step('Connect to the stage-one window CDP session', async () => {
                const groupId = account.groupId ?? await requestWindowGroup(account.row);
                await reconcileWindowGroup(bitbrowser, account.windowId, groupId);
                await reconcileBrowserProfile(bitbrowser, account.windowId, workflow.browserProfile);
                if (!session) {
                    await openCdp(account.windowId);
                    session = sessions.get(account.windowId);
                }
                if (!session)
                    throw new Error('无法连接阶段一 CDP 页面');
                verifyVintedPage(session.page.url(), workflow.browserProfile.platformUrl);
            });
            if (!session)
                throw new Error('无法连接阶段一 CDP 页面');
            if (account.fields.registration_attempt && verifyVintedPage(session.page.url(), workflow.browserProfile.platformUrl).pathname === '/wallet/setup') {
                await step('复核钱包页对应账号的注册状态', async () => {
                    const page = session.page;
                    await waitForVintedPage(page, workflow.browserProfile.platformUrl, async () => {
                        const path = verifyVintedPage(page.url(), workflow.browserProfile.platformUrl).pathname;
                        if (path.startsWith('/main/banned') || path.startsWith('/users/verification/')) {
                            return (await page.evaluate(() => document.body?.innerText ?? '')).trim() ? true : undefined;
                        }
                        if (!/^\/(?:catalog(?:\/.*)?)?$/.test(path))
                            throw new Error('注册恢复首页跳转到非预期页面');
                        const entry = page.locator('header [data-testid="header--login-button-fallback"], header [data-testid="header--login-button"], header a[href*="/select_type"]');
                        return /vinted/i.test(await page.title()) &&
                            (await entry.first().isVisible() || await page.getByTestId('user-menu-button').isVisible()) ? true : undefined;
                    }, { navigate: workflow.browserProfile.platformUrl, step, phase: 'registration' });
                });
            }
            const save = async (result, beforeSubmit = false) => {
                await new Promise((resolve, reject) => {
                    const requestId = randomUUID();
                    bindingWaiters.set(requestId, { resolve, reject });
                    emit({ type: 'registration-result', requestId, row: account.row, windowId: account.windowId, result, beforeSubmit });
                    setTimeout(() => {
                        if (bindingWaiters.delete(requestId))
                            reject(new Error('注册结果写入确认超时，保存结果待复核；禁止重复提交'));
                    }, requestBudgets.businessAck).unref();
                });
                if (result.registrationSubmittedAt)
                    account.fields.registration_submitted_at = result.registrationSubmittedAt;
                if (result.attemptedUsername)
                    account.fields.registration_attempt = result.attemptedUsername;
                if (result.passwordCandidate)
                    account.fields.registration_password_attempt = result.passwordCandidate;
                if (result.username && result.submitted)
                    account.fields.shop_name = result.username;
                if (!result.preserveStatus)
                    account.fields.shop_status = result.status;
                if (result.submitted || result.registrationConfirmed)
                    account.fields.registration_confirmed = 'true';
                if (result.registrationResponseStatus !== undefined)
                    account.fields.registration_response_status = String(result.registrationResponseStatus);
                if (result.registrationResponsePath)
                    account.fields.registration_response_path = result.registrationResponsePath;
                if (result.registrationResponseAt)
                    account.fields.registration_response_at = result.registrationResponseAt;
                if (result.registrationUnregistered) {
                    stopPasswordPromptMonitor(account.windowId);
                    sessions.delete(account.windowId);
                    account.windowRemoved = true;
                    account.windowId = undefined;
                    account.windowSeq = undefined;
                }
            };
            let walletProbe;
            let result = await registerEmail(session.page, {
                country: workflow.country, platformUrl: workflow.browserProfile.platformUrl,
                email: account.fields.shop_email ?? '',
                registrationPassword: account.fields.registration_attempt
                    ? account.fields.registration_password_attempt ?? account.fields.shop_password ?? undefined : undefined,
                verifyEmail: mailbox ? (openFromConfirmedSettings) => verifyRegistrationEmail(session.page, {
                    email: account.fields.shop_email ?? '',
                    mailPassword: account.fields.shop_email_password ?? undefined,
                    twoFactorAuth: account.fields.two_factor_auth ?? undefined,
                    loginCredentials: account.fields.login_credentials ?? undefined,
                    recoveryEmail: account.fields.recovery_email ?? undefined,
                    platformUrl: workflow.browserProfile.platformUrl,
                    mailbox,
                    openFromConfirmedSettings,
                    requestedAfter: account.fields.registration_submitted_at ? Date.parse(account.fields.registration_submitted_at) : undefined,
                }, step) : undefined,
                attemptedUsername: account.fields.registration_attempt ?? undefined,
                registrationSubmittedAt: account.fields.registration_submitted_at ?? undefined,
                onSubmissionResponse: async (response) => {
                    await step('立即保存实际注册提交响应，独立于页面等待', () => save({ status: '未知', preserveStatus: true, remark: '',
                        registrationResponseStatus: response.status, registrationResponsePath: new URL(response.url).pathname,
                        registrationResponseAt: new Date().toISOString(), registrationSubmittedAt: account.fields.registration_submitted_at ?? undefined }));
                    if (response.status >= 400)
                        return;
                    walletProbe = step('收到注册提交响应后打开钱包设置页采集支付方式', async () => {
                        const probe = await session.page.context().newPage();
                        try {
                            return await collectWalletPaymentProvider(probe, workflow.browserProfile.platformUrl, step);
                        }
                        finally {
                            await probe.close().catch(() => { });
                        }
                    }, { responseStatus: response.status, responsePath: new URL(response.url).pathname }).catch(() => undefined);
                },
            }, step, save);
            result = await loginAfterExistingAccount(result, account.fields.shop_password, save, password => step('平台提示邮箱已注册，使用已保存的店铺凭据登录并核对归属', () => loginBoundAccount(session.page, {
                platformUrl: workflow.browserProfile.platformUrl, email: account.fields.shop_email ?? '',
                password, previousStatus: '未知',
            }, step)));
            if (result.status !== '已封禁') {
                const paymentMethod = await walletProbe;
                if (result.submitted && paymentMethod)
                    result.paymentMethod = paymentMethod;
            }
            if (!result.paymentMethod && result.status !== '已封禁') {
                result = await enrichWalletProvider(session.page, workflow.browserProfile.platformUrl, result, step, save);
            }
            if (result.status === '已封禁') {
                result.banDetectedAt = account.fields.ban_detected_at ?? new Date().toISOString();
                result.bannedAt = account.fields.banned_at ?? result.banDetectedAt;
                result.banTimeSource = account.fields.ban_time_source ?? 'first-detected';
                result.banInterval = banInterval(result.registrationSubmittedAt, result.bannedAt, result.banTimeSource !== 'official-message');
                await step('先保存已确认的封禁状态', () => save(result));
                result = await step('采集原始封禁通知并统计封禁间隔', () => collectBanTiming(session.page, workflow.browserProfile.platformUrl, account.fields, result, true, step));
                const paymentMethod = await walletProbe;
                if (result.submitted && paymentMethod)
                    result.paymentMethod = paymentMethod;
                if (!result.paymentMethod)
                    result = await enrichWalletProvider(session.page, workflow.browserProfile.platformUrl, result, step, save);
            }
            await step('回写并确认邮箱账号注册结果', () => save(result));
            return result;
        });
        status(result.status === '正常' ? '注册成功，未封禁' : result.status, result.remark);
        return result.status;
    }
    catch (error) {
        status('失败', error instanceof Error ? error.message : String(error));
        return undefined;
    }
}
async function startAppeal(row, windowId, workflow, pending, recheck = false, windowSeq) {
    await recordRegistration({ row, windowId, windowSeq }, workflow, async (step) => {
        const page = await step('连接账号绑定窗口', async () => {
            const session = sessions.get(windowId);
            if (session?.browser.isConnected() && !session.page.isClosed())
                return session.page;
            await reconcileWindowGroup(bitbrowser, windowId, await requestWindowGroup(row));
            const { page: opened } = await openCdp(windowId);
            if (opened.url() === 'about:blank') {
                const response = await opened.goto(workflow.browserProfile.platformUrl, { waitUntil: 'commit', timeout: 0 });
                if (response && !response.ok())
                    throw new Error(`Vinted 页面请求失败（HTTP ${response.status()}）`);
            }
            return opened;
        });
        const save = (attempt, confirmed = false, reinstated = false) => new Promise((resolve, reject) => {
            const requestId = randomUUID();
            bindingWaiters.set(requestId, { resolve, reject });
            emit({ type: 'appeal-write', requestId, row, windowId, attempt, confirmed, reinstated });
            setTimeout(() => {
                if (bindingWaiters.delete(requestId))
                    reject(new Error('申诉写入确认超时，结果待复核；禁止重复提交'));
            }, requestBudgets.businessAck).unref();
        });
        if (recheck) {
            const platformUrl = workflow.browserProfile.platformUrl;
            const restored = await step('复核账号是否已解封', async () => {
                const probe = await page.context().newPage();
                try {
                    return await waitForVintedPage(probe, platformUrl, async () => {
                        const path = verifyVintedPage(probe.url(), platformUrl).pathname;
                        if (path.startsWith('/main/banned') || await probe.getByRole('heading', { name: /^Your account is blocked$/i }).isVisible())
                            return false;
                        if (/^\/(?:member\/(?:login|register|signup)|users\/verification)(?:\/|$)/.test(path))
                            return false;
                        if (!/^\/(?:catalog(?:\/.*)?)?$/.test(path))
                            throw new Error('解封复核首页跳转到非预期页面');
                        if (!/vinted/i.test(await probe.title()))
                            return;
                        if (await probe.locator('header [data-testid="user-menu-button"]:visible').count() === 1)
                            return true;
                        const login = probe.locator('header [data-testid="header--login-button-fallback"], header [data-testid="header--login-button"], header a[href*="/select_type"]');
                        if (await login.first().isVisible())
                            return false;
                    }, { navigate: platformUrl, step, phase: 'appeal' });
                }
                finally {
                    await probe.close();
                    await page.bringToFront();
                }
            });
            if (restored)
                await step('回写正常状态', () => save(undefined, false, true));
            return { status: restored ? '正常' : '已申诉', remark: restored ? '' : '未核实解封，保留账号状态' };
        }
        await appealAccount(page, workflow.browserProfile.platformUrl, workflow.country, step, pending, save);
        return { status: '已申诉', remark: '' };
    }, true);
}
process.on('message', async (message) => {
    if (message?.type === 'stop') {
        stopped = true;
        emit({ type: 'queue', status: 'stopping' });
        return;
    }
    if (message?.type === 'close') {
        let error;
        try {
            await closeWindow(message.windowId);
        }
        catch (failure) {
            error = failure instanceof Error ? failure.message : String(failure);
        }
        emit({ type: 'close-result', requestId: message.requestId, error });
        return;
    }
    if (message?.type === 'appeal') {
        const { account, workflow, recheck } = message;
        let status = 'completed';
        emit({ type: 'account', account: { row: account.id, status: '申诉处理中', action: 'appeal' } });
        try {
            await runAccountTask(async () => {
                await configureWindowNetwork(bitbrowser, account.bitbrowser_window_id, message.systemConfig.socks5);
                return startAppeal(account.id, account.bitbrowser_window_id, workflow, account.pending, recheck, Number(account.bitbrowser_window_seq) || undefined);
            }, () => finishAutomaticWindow({ row: account.id, windowId: account.bitbrowser_window_id }, workflow, message.reusedOpenWindow === true));
            emit({ type: 'account', account: { row: account.id, status: '已申诉' } });
        }
        catch (error) {
            status = 'failed';
            emit({ type: 'account', account: { row: account.id, status: '失败', detail: error instanceof Error ? error.message : String(error) } });
            emit({ type: 'appeal-error', detail: error instanceof Error ? error.message : String(error) });
        }
        emit({ type: 'appeal-complete', status });
        return;
    }
    if (message?.type === 'login') {
        const { account, workflow } = message;
        let status = 'completed';
        let removedUnregisteredWindow = false;
        try {
            const loginResult = await recordRegistration({ row: account.row, windowId: account.windowId, windowSeq: account.windowSeq }, workflow, async (step) => {
                const page = await step('连接账号绑定窗口', async () => (await openCdp(account.windowId)).page);
                let result = await loginBoundAccount(page, {
                    platformUrl: workflow.browserProfile.platformUrl, email: account.fields.shop_email ?? '',
                    password: boundLoginPassword(account.fields),
                    previousStatus: ['已封禁', '已申诉', '正常', '待验证邮箱', '验证邮箱失败', '待验证手机号', '待验证身份ID', '注册失败', '未知', 'session blocked'].includes(account.fields.shop_status ?? '')
                        ? account.fields.shop_status : undefined,
                }, step);
                result = classifyRegistrationRejection({ ...result, registrationSubmittedAt: account.fields.registration_submitted_at ?? undefined }, account.fields.registration_response_status && account.fields.registration_response_path ? {
                    status: Number(account.fields.registration_response_status), path: account.fields.registration_response_path,
                    at: account.fields.registration_response_at ?? undefined,
                } : undefined, verifyVintedPage(page.url(), workflow.browserProfile.platformUrl).pathname, registrationEligibility(account.fields) === 'registered'
                    || ['shop_name', 'shop_password', 'registration_date'].some(key => Boolean(account.fields[key])));
                if (result.loginFailure && !account.fields.shop_password && boundLoginPassword(account.fields))
                    result.candidatePasswordRejected = true;
                const save = (result) => new Promise((resolve, reject) => {
                    const requestId = randomUUID();
                    bindingWaiters.set(requestId, { resolve, reject });
                    emit({ type: 'registration-result', requestId, row: account.row, windowId: account.windowId, result });
                    setTimeout(() => { if (bindingWaiters.delete(requestId))
                        reject(new Error('登录结果保存确认超时，结果待复核')); }, requestBudgets.businessAck).unref();
                });
                if (result.status === 'session blocked' || result.registrationUnregistered) {
                    await step('保存核实后的 session blocked 状态', () => save(result));
                    emit({ type: 'account', account: { row: account.row, status: result.status, detail: result.remark } });
                    return result;
                }
                // Email verification can stop without reaching the later wallet step.
                // Confirmed settings already establish ownership of this wallet.
                if (!account.fields.payment_method && ((!result.preserveStatus && result.status === '待验证邮箱') || result.emailPendingObserved)) {
                    const wallet = await enrichBoundLoginWallet(page, workflow.browserProfile.platformUrl, { status: '待验证邮箱', remark: '' }, step);
                    if (wallet.status === '已封禁') {
                        result = { ...wallet, remark: [result.remark, wallet.remark].filter(Boolean).join('；') };
                    }
                    else {
                        await step('在继续验证邮箱前保存支付方式采集结果', () => save({ ...wallet, preserveStatus: true }));
                    }
                }
                const beforeEmailVerification = result;
                const keepAppealAfterEmail = (observed) => account.fields.shop_status === '已申诉'
                    && ['正常', '待验证身份ID'].includes(observed.status);
                result = await continueBoundEmailVerification(page, result, {
                    email: account.fields.shop_email ?? '',
                    mailPassword: account.fields.shop_email_password ?? undefined,
                    twoFactorAuth: account.fields.two_factor_auth ?? undefined,
                    loginCredentials: account.fields.login_credentials ?? undefined,
                    recoveryEmail: account.fields.recovery_email ?? undefined,
                    platformUrl: workflow.browserProfile.platformUrl,
                    mailbox,
                }, step, observed => save(keepAppealAfterEmail(observed)
                    ? { ...observed, preserveStatus: true,
                        remark: `${observed.remark}；已核实原申诉状态，保留已申诉` }
                    : observed));
                // The continuation has already saved its verified or blocked outcome.
                if (result !== beforeEmailVerification)
                    return keepAppealAfterEmail(result)
                        ? { ...result, status: '已申诉', remark: `${result.remark}；已核实原申诉状态，保留已申诉` }
                        : account.fields.shop_status === '已申诉' && result.preserveStatus
                            ? { ...result, status: '已申诉' } : result;
                if (result.preserveStatus) {
                    await step('记录账号设置未核实原因并保留原状态', () => save(result));
                    return result;
                }
                if (result.status === '未知')
                    return result;
                result = recoverAcceptedRegistration(result, account.fields);
                const preserveAppeal = (observed) => preserveAppealUntilReinstated(observed, account.fields.shop_status, account.confirmedAppealReceipt);
                result = preserveAppeal(result);
                const statusBeforeWallet = result.status;
                if (!result.paymentMethod)
                    result = await enrichBoundLoginWallet(page, workflow.browserProfile.platformUrl, result, step, save);
                const verifiedBan = result.status === '已封禁';
                result = preserveAppeal(result);
                if (verifiedBan && statusBeforeWallet !== result.status) {
                    await step('立即保存钱包采集期间核实的封禁或已申诉状态', () => save(result));
                }
                const needsOriginalBanTime = account.fields.ban_detected_at && account.fields.ban_time_source !== 'official-message';
                if (result.status === '已封禁' || needsOriginalBanTime) {
                    const observedStatus = result.status;
                    const timing = await step('复核封禁通知时间及注册间隔', () => collectBanTiming(page, workflow.browserProfile.platformUrl, account.fields, { ...result, status: '已封禁' }, true, step));
                    result = { ...timing, status: observedStatus };
                }
                await step('保存核实后的登录状态', () => save(result));
                return result;
            }, false, true);
            removedUnregisteredWindow = loginResult.registrationUnregistered === true;
            if (loginResult.status === '未知')
                throw new Error(loginResult.remark);
        }
        catch (error) {
            status = 'failed';
            emit({ type: 'account', account: { row: account.row, status: '失败', detail: error instanceof Error ? error.message : String(error) } });
        }
        emit({ type: 'account', account: { row: account.row, cleanupStatus: removedUnregisteredWindow ? 'deleted' : 'kept' } });
        emit({ type: 'registration-complete', status });
        return;
    }
    if (message?.type === 'registration') {
        try {
            const result = await runAccountTask(async () => {
                await configureWindowNetwork(bitbrowser, message.account.windowId, message.systemConfig.socks5);
                return startRegistration(message.account, message.workflow);
            }, () => finishAutomaticWindow(message.account, message.workflow, message.reusedOpenWindow === true));
            emit({ type: 'registration-complete', status: result === '正常' || result === '已封禁' || ['待验证邮箱', '待验证手机号', '待验证身份ID'].includes(result ?? '') ? 'completed' : 'failed' });
        }
        catch (error) {
            emit({ type: 'account', account: { row: message.account.row, status: '失败', detail: String(error) } });
            emit({ type: 'registration-complete', status: 'failed' });
        }
        return;
    }
    if (message?.type !== 'start')
        return;
    stopped = false;
    const accounts = message.accounts, systemConfig = message.systemConfig, limit = Math.max(1, Math.min(8, Number(message.concurrency) || 1));
    emit({ type: 'queue', status: 'running', total: accounts.length, concurrency: limit });
    const workflow = message.workflow;
    await runQueue(accounts, limit, async (account) => {
        const status = (value, detail) => emit({ type: 'account', account: { row: account.row, status: value, detail } });
        const appeal = async () => {
            if (workflow.country !== 'GB')
                throw new Error('已封禁，当前国家尚未配置申诉流程');
            status('申诉处理中');
            await startAppeal(account.row, account.windowId, workflow, undefined, false, account.windowSeq);
            status('已申诉', '已核对 Vinted 客服回执');
        };
        let registered = false;
        let awaitingReview = false;
        try {
            await runAccountTask(async () => {
                try {
                    if (!message.launchAccount) {
                        await runOne(account, systemConfig, workflow, true, message.reusedOpenWindow === true);
                        return;
                    }
                    await launchAccount({
                        prepare: () => runOne(account, systemConfig, workflow, false, message.reusedOpenWindow === true),
                        register: async () => {
                            const result = await startRegistration(account, workflow);
                            // A submitted registration can remain on a challenge or loading page
                            // until the initial observation ends. Keep reviewing its bound window
                            // during the existing refresh retention period without submitting again.
                            registered = ['正常', '待验证邮箱', '验证邮箱失败', '待验证手机号', '待验证身份ID'].includes(result ?? '')
                                || ((!result || result === '未知') && !!account.fields.registration_submitted_at);
                            return result;
                        },
                        appeal,
                        registrationFailed: result => {
                            awaitingReview = result === '未知';
                            status(result === 'session blocked' ? result : awaitingReview ? '待复核' : '失败', `注册结果为「${result}」，详情见邮箱账号备注。`);
                        },
                    });
                }
                finally {
                    const confirmedBan = await observeRetainedWindow(account, workflow, registered, appeal);
                    if (awaitingReview && !confirmedBan)
                        status('待复核', '保留期结束，注册结果仍待复核，详情见邮箱账号备注。');
                }
            }, () => finishAutomaticWindow(account, workflow, message.keepWindowOpen === true || message.reusedOpenWindow === true));
        }
        catch (error) {
            status('失败', error instanceof Error ? error.message : String(error));
        }
        finally {
            emit({ type: 'account-task-finished', row: account.row });
        }
    }, () => stopped);
    emit({ type: 'queue', status: stopped ? 'stopped' : 'completed' });
});
