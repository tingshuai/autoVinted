import { chromium } from 'playwright';
import { browserBinding, runQueue } from './shared.js';
import { BitBrowserApi, fillBoundVerificationCode, refreshIp, XinlanMailbox } from './adapters.js';
const timeoutMs = Number(process.env.BITBROWSER_TIMEOUT_MS ?? 15000);
const mailbox = process.env.XINLAN_API_URL && process.env.XINLAN_API_KEY ? new XinlanMailbox(process.env.XINLAN_API_URL, process.env.XINLAN_API_KEY, timeoutMs) : null;
const bitbrowser = new BitBrowserApi(undefined, timeoutMs);
let stopped = false;
const sessions = new Map();
const emit = (event) => process.send?.(event);
async function createWindow(account) {
    const binding = browserBinding(account);
    const items = await bitbrowser.list();
    const existing = items.find(item => item.name === binding.name || item.remark === binding.remark);
    if (existing)
        return existing;
    const result = await bitbrowser.post('/browser/update', { name: binding.name, remark: binding.remark,
        platform: 'https://www.vinted.com/', platformIcon: 'vinted', url: '', userName: '', password: '',
        browserFingerPrint: { coreVersion: '156', version: '156', ostype: 'PC', os: 'Win32',
            userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36',
            isIpCreateTimeZone: true, isIpCreatePosition: false, position: '2', isIpCreateLanguage: true,
            isIpCreateDisplayLanguage: true, openWidth: 1280, openHeight: 720, resolutionType: '0', fontType: '0',
            webRTC: '0', canvas: '0', webGL: '0', webGLMeta: '0', webGLManufacturer: 'AMD', audioContext: '0',
            mediaDevice: '1', speechVoices: '0', clientRectNoiseEnabled: true, hardwareConcurrency: '12', deviceMemory: '8',
            doNotTrack: '1', deviceInfoEnabled: true, portScanProtect: '0', disableSslCipherSuitesFlag: false, enablePlugins: false },
        proxyMethod: 2, proxyType: 'noproxy', workbench: 'localServer', syncTabs: true, syncCookies: true });
    const id = result.data?.id ?? result.data?.ids?.[0];
    if (!id)
        throw new Error('BitBrowser create response omitted window id');
    const actual = await bitbrowser.detail(String(id));
    if (!actual || String(actual.id) !== String(id))
        throw new Error('Created window could not be read back');
    return actual;
}
async function openCdp(id) {
    const opened = await bitbrowser.open(id);
    const ws = opened.data?.ws ?? opened.data?.wsEndpoint ?? opened.data?.http;
    if (!ws)
        throw new Error('BitBrowser open response omitted CDP endpoint');
    const browser = await chromium.connectOverCDP(ws, { timeout: timeoutMs });
    const contexts = browser.contexts();
    if (contexts.length !== 1) {
        await browser.close();
        throw new Error(`Expected one context for window ${id}, got ${contexts.length}`);
    }
    const context = contexts[0], page = context.pages()[0] ?? await context.newPage();
    sessions.set(id, { browser, context, page });
    return { page };
}
async function runOne(account) {
    const status = (value, detail, extra = {}) => emit({ type: 'account', account: { row: account.row, status: value, detail, ...extra } });
    try {
        status('IP 刷新中');
        if (!account.refreshUrl)
            throw new Error('尚未绑定 IP 刷新链接');
        await refreshIp(account.refreshUrl, timeoutMs);
        status('IP 已刷新');
        status('窗口创建中');
        const window = await createWindow(account);
        account.windowId = String(window.id);
        account.windowSeq = Number(window.seq ?? window.serial ?? 0);
        status('窗口已创建', undefined, { windowId: account.windowId, windowSeq: account.windowSeq });
        status('窗口启动中');
        const pid = await bitbrowser.pids(account.windowId);
        const { page } = await openCdp(account.windowId);
        const detail = await bitbrowser.detail(account.windowId);
        const windowSeq = String(window.seq ?? window.serial ?? detail?.seq ?? detail?.serial ?? '');
        const adPhoneNumber = windowSeq || account.windowId;
        emit({ type: 'window-binding', row: account.row, adPhoneNumber, windowId: account.windowId, windowSeq });
        status('网页已打开', undefined, { windowId: account.windowId, windowSeq: windowSeq || account.windowSeq, pid });
        await page.goto('https://www.vinted.com', { waitUntil: 'domcontentloaded', timeout: timeoutMs });
        const title = await page.title();
        const loginVisible = await page.getByRole('link', { name: /log in|sign in/i }).first().isVisible().catch(() => false);
        if (!/vinted/i.test(title))
            throw new Error(`Unexpected website title: ${title}`);
        status('网页已打开', `已绑定独立 CDP 会话；登录入口可见：${loginVisible}`, { windowId: account.windowId, windowSeq: account.windowSeq, url: new URL(page.url()).origin });
        if (loginVisible)
            status('等待人工指示', '仅验证公开首页；真实登录未执行');
        if (mailbox) {
            const result = await fillBoundVerificationCode(page, mailbox, account.fields['shop_email'] ?? '');
            if (result.filled) {
                status('等待人工指示', '验证码已填入当前账号绑定的唯一验证码输入框；未提交登录表单');
                emit({ type: 'code-ready', row: account.row, windowId: account.windowId });
            }
        }
    }
    catch (error) {
        status('失败', error instanceof Error ? error.message : String(error));
    }
}
async function closeWindow(id) {
    const session = sessions.get(id);
    if (session) {
        await session.browser.close();
        sessions.delete(id);
    }
    await bitbrowser.close(id);
    const pids = await bitbrowser.pids(id);
    emit({ type: 'window-closed', windowId: id, pid: pids });
}
process.on('message', async (message, callback) => {
    if (message?.type === 'stop') {
        stopped = true;
        emit({ type: 'queue', status: 'stopping' });
        return;
    }
    if (message?.type === 'close') {
        try {
            await closeWindow(message.windowId);
            callback?.(null);
        }
        catch (error) {
            callback?.(error);
        }
        return;
    }
    if (message?.type !== 'start')
        return;
    stopped = false;
    const accounts = message.accounts, limit = Math.max(1, Math.min(8, Number(message.concurrency) || 1));
    emit({ type: 'queue', status: 'running', total: accounts.length, concurrency: limit });
    await runQueue(accounts, limit, async (account) => runOne(account), () => stopped);
    emit({ type: 'queue', status: stopped ? 'stopped' : 'completed' });
});
