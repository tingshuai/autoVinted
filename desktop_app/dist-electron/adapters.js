import { BhMailerApi, loadBhMailerConfig, parseMailboxOAuth } from './bhmailer-api.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { VINTED_MAIL_FIELDS, parseVintedCodeMail } from './vinted-mail.js';
export function browserProfileFields(policy) {
    return { platform: policy.platformUrl, platformIcon: 'other', isSynOpen: 0 };
}
function matchesBrowserProfile(profile, policy) {
    const expected = browserProfileFields(policy);
    return profile?.platform === expected.platform && profile.platformIcon === expected.platformIcon
        && String(profile.isSynOpen) === String(expected.isSynOpen);
}
export async function reconcileBrowserProfile(api, id, policy) {
    const current = await api.detail(id);
    if (String(current?.id) !== id)
        throw new Error('无法读回 BitBrowser 窗口');
    if (matchesBrowserProfile(current, policy))
        return;
    await api.post('/browser/update/partial', { ids: [id], ...browserProfileFields(policy) });
    const updated = await api.detail(id);
    if (String(updated?.id) !== id || !matchesBrowserProfile(updated, policy)) {
        throw new Error('BitBrowser 平台、平台 URL 或多开设置读回不一致');
    }
}
export async function reconcileWindowGroup(api, id, groupId, current) {
    const profile = current ?? await api.detail(id);
    if (String(profile?.id) !== id)
        throw new Error('无法读回比特浏览器窗口分组');
    if (String(profile.groupId) === groupId)
        return;
    await api.post('/browser/group/update', { groupId, browserIds: [id] });
    const updated = await api.detail(id);
    if (String(updated?.id) !== id || String(updated.groupId) !== groupId) {
        throw new Error('比特浏览器窗口分组读回不一致');
    }
}
export function resolveBitBrowserBase(explicit = process.env.BITBROWSER_API_URL, discoveryFile = path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'BitBrowser', 'config.json')) {
    if (explicit)
        return explicit.replace(/\/$/, '');
    try {
        const { localServerAddress } = JSON.parse(fs.readFileSync(discoveryFile, 'utf8'));
        const url = new URL(localServerAddress);
        if (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
            && !url.username && !url.password && !url.search && !url.hash && url.pathname === '/') {
            return url.origin;
        }
    }
    catch { /* Client not installed, or no valid published loopback endpoint. */ }
    return 'http://127.0.0.1:54345';
}
export class BitBrowserConnectionError extends Error {
}
export class BitBrowserTimeoutError extends BitBrowserConnectionError {
}
export class BitBrowserApi {
    base;
    timeout;
    constructor(base = resolveBitBrowserBase(), timeout = Number(process.env.BITBROWSER_TIMEOUT_MS ?? 15000)) {
        this.base = base;
        this.timeout = timeout;
    }
    async post(route, payload) {
        const body = JSON.stringify(payload);
        const signal = AbortSignal.timeout(this.timeout);
        let response;
        try {
            response = await fetch(`${this.base}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal });
        }
        catch (cause) {
            const ErrorType = signal.aborted ? BitBrowserTimeoutError : BitBrowserConnectionError;
            throw new ErrorType(`比特浏览器本地 API${signal.aborted ? '响应超时' : '连接失败'}（${route}）`, { cause });
        }
        if (!response.ok)
            throw new Error(`BitBrowser ${route} returned HTTP ${response.status}`);
        let result;
        try {
            result = await response.json();
        }
        catch (cause) {
            const ErrorType = signal.aborted ? BitBrowserTimeoutError : BitBrowserConnectionError;
            throw new ErrorType(`比特浏览器本地 API${signal.aborted ? '响应超时' : '连接失败'}（${route}）`, { cause });
        }
        if (result.success === false)
            throw new Error(`BitBrowser ${route} rejected the request`);
        return result;
    }
    async list() {
        const profiles = new Map();
        const pageSize = 100;
        let total;
        for (let page = 0;; page++) {
            const result = await this.post('/browser/list', { page, pageSize });
            const data = result.data;
            const batch = Array.isArray(data) ? data : data?.list;
            if (!Array.isArray(batch))
                throw new Error('比特浏览器窗口列表响应不完整');
            const rawTotal = data?.totalNum;
            if (rawTotal !== undefined)
                total = Number(rawTotal);
            if (total !== undefined && (!Number.isSafeInteger(total) || total < 0)) {
                throw new Error('比特浏览器窗口列表总数无效');
            }
            const previousSize = profiles.size;
            for (const profile of batch) {
                if (!profile?.id)
                    throw new Error('比特浏览器窗口列表缺少窗口 ID');
                profiles.set(String(profile.id), profile);
            }
            if (batch.length && profiles.size === previousSize) {
                throw new Error('比特浏览器窗口列表分页未推进，无法确认完整清单');
            }
            if (total !== undefined && profiles.size >= total)
                return [...profiles.values()];
            if (total === undefined && batch.length < pageSize)
                return [...profiles.values()];
            if (profiles.size === previousSize)
                throw new Error('比特浏览器窗口列表分页未推进，无法确认完整清单');
        }
    }
    async detail(id) { const result = await this.post('/browser/detail', { id }); return result.data; }
    async pids(id) { const result = await this.post('/browser/pids/alive', { ids: [id] }); return result.data?.[id] ?? null; }
    async open(id) { return this.post('/browser/open', { id }); }
    async close(id) { return this.post('/browser/close', { id }); }
}
/** Resolve the account window or required baseline before refreshing its IP. */
export async function resolveBitBrowserWindowSource(api, groupId, binding, windowId) {
    if (windowId)
        return { kind: 'existing', id: windowId };
    const profiles = await api.list();
    const existing = profiles.find(profile => String(profile.groupId) === groupId
        && (profile.name === binding.name || profile.remark === binding.remark));
    if (existing)
        return { kind: 'existing', id: String(existing.id) };
    const baseline = profiles.find(profile => profile.name === 'VintedDesktop-Profile-001');
    if (!baseline?.id)
        throw new Error('缺少比特浏览器基准配置 VintedDesktop-Profile-001，尚未刷新 IP 或创建窗口');
    return { kind: 'baseline', id: String(baseline.id) };
}
const requiredFingerprint = {
    ostype: 'PC', os: 'Win32', osVersion: '10', coreVersion: '156', version: '156',
    hardwareConcurrency: '12', deviceMemory: '8', webRTC: '0', position: '2',
    isIpCreatePosition: false, webGLMeta: '0',
};
function hasAmdGraphics(value) {
    return /\bAMD\b/i.test(String(value.webGLManufacturer ?? ''))
        && /\bAMD\b/i.test(String(value.webGLRender ?? ''));
}
export async function configureWindowFingerprint(api, browserId, current) {
    let graphics = current;
    for (let attempt = 0; !hasAmdGraphics(graphics) && attempt < 24; attempt++) {
        const result = await api.post('/browser/fingerprint/random', { browserId });
        graphics = result.data ?? {};
    }
    if (!hasAmdGraphics(graphics))
        throw new Error('未生成 AMD WebGL 厂商及渲染器');
    return {
        ...current, ...requiredFingerprint,
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36',
        webGLManufacturer: graphics.webGLManufacturer, webGLRender: graphics.webGLRender,
    };
}
export async function createBitBrowserWindow(api, baselineId, groupId, binding, proxy, policy) {
    const fingerprint = await configureWindowFingerprint(api, baselineId, {
        isIpCreateTimeZone: true, isIpCreatePosition: false, position: '2', isIpCreateLanguage: true,
        isIpCreateDisplayLanguage: true, openWidth: 1280, openHeight: 720, resolutionType: '0', fontType: '0',
        canvas: '0', webGL: '0', audioContext: '0',
        mediaDevice: '1', speechVoices: '0', clientRectNoiseEnabled: true,
        doNotTrack: '1', deviceInfoEnabled: true, portScanProtect: '0', disableSslCipherSuitesFlag: false, enablePlugins: false,
    });
    // A custom Windows UA lets BitBrowser select either 10 or 11. Its generated UA honors osVersion.
    const result = await api.post('/browser/update', {
        ...binding, groupId, ...browserProfileFields(policy), url: '', userName: '', password: '',
        randomFingerprint: false, browserFingerPrint: { ...fingerprint, userAgent: '' },
        ...proxy, workbench: 'localServer', syncTabs: true, syncCookies: true,
    });
    const id = result.data?.id ?? result.data?.ids?.[0];
    if (!id)
        throw new Error('BitBrowser create response omitted window id');
    const actual = await api.detail(String(id));
    if (String(actual?.id) !== String(id))
        throw new Error('Created window could not be read back');
    if (String(actual.groupId) !== groupId)
        throw new Error('新建窗口的比特浏览器分组读回不一致');
    verifyWindowFingerprint(actual.browserFingerPrint);
    if (!matchesBrowserProfile(actual, policy))
        throw new Error('新建窗口的平台、平台 URL 或多开设置读回不一致');
    return actual;
}
export function verifyWindowFingerprint(actual = {}) {
    const mismatch = Object.entries(requiredFingerprint).find(([key, expected]) => String(actual[key]) !== String(expected));
    if (mismatch)
        throw new Error(`窗口指纹读回不一致：${mismatch[0]}`);
    if (!hasAmdGraphics(actual))
        throw new Error('窗口未保存 AMD WebGL 厂商及渲染器');
}
export async function reconcileWindowOsVersion(api, id, profile) {
    if (String(profile?.id) !== id)
        throw new Error('无法读回 BitBrowser 窗口');
    const expected = requiredFingerprint.osVersion;
    if (String(profile.browserFingerPrint?.osVersion) === expected)
        return profile;
    // BitBrowser can save a different OS version on creation even when one is supplied.
    await api.post('/browser/update/partial', { ids: [id], browserFingerPrint: { osVersion: expected } });
    const updated = await api.detail(id);
    if (String(updated?.id) !== id)
        throw new Error('无法读回更新系统版本后的 BitBrowser 窗口');
    return updated;
}
export async function refreshIp(url, timeout = 15000) {
    const target = new URL(url);
    if (target.protocol !== 'https:' && target.hostname !== '127.0.0.1' && target.hostname !== 'localhost')
        throw new Error('IP 刷新链接必须使用 HTTPS');
    const response = await fetch(target, { redirect: 'error', signal: AbortSignal.timeout(timeout) });
    if (!response.ok)
        throw new Error(`IP 刷新 HTTP ${response.status}`);
    const body = await response.text();
    if (!/success|成功|ok|刷新/i.test(body))
        throw new Error('IP 刷新响应未包含可核验的成功标记');
}
export function parseRefreshCountdown(body) {
    try {
        const data = JSON.parse(body);
        for (const key of ['countdown', 'countDown', 'remaining', 'remainingSeconds', 'secondsRemaining', 'retryAfter', 'retry_after', 'waitSeconds']) {
            const value = data?.[key] ?? data?.data?.[key];
            if (Number.isFinite(Number(value)) && Number(value) > 0)
                return Math.ceil(Number(value));
        }
    }
    catch { /* HTML/text response */ }
    const match = body.match(/(?:countdown|countDown|remaining(?:Seconds)?|secondsRemaining|retryAfter|retry_after|waitSeconds|倒计时)[^\d]{0,30}(\d{1,5})/i) ?? body.match(/(\d{1,5})\s*(?:秒|seconds?)/i);
    return match ? Number(match[1]) : 0;
}
export function parseSocks5Config(raw) {
    const value = raw.trim().replace(/^socks5:(?:\/\/)?/i, '');
    const uri = value.match(/^(?:([^:@]+):([^@]+)@)?(\[[^\]]+\]|[^:/]+):(\d{1,5})$/);
    const legacy = value.match(/^(\[[^\]]+\]|[^:]+):(\d{1,5}):([^:]+):(.+)$/);
    const host = uri?.[3] ?? legacy?.[1];
    const port = Number(uri?.[4] ?? legacy?.[2]);
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535)
        throw new Error('系统 SOCKS5 格式应为 socks5:host:port:user:password、host:port、user:password@host:port 或 host:port:user:password');
    return { proxyMethod: 2, proxyType: 'socks5', host: host.replace(/^\[|\]$/g, ''), port,
        proxyUserName: uri?.[1] ?? legacy?.[3] ?? '', proxyPassword: uri?.[2] ?? legacy?.[4] ?? '' };
}
export function profileUsesSocks5(profile, raw) {
    const proxy = parseSocks5Config(raw);
    return String(profile.proxyType).toLowerCase() === proxy.proxyType &&
        String(profile.host).toLowerCase() === proxy.host.toLowerCase() &&
        Number(profile.port) === proxy.port &&
        String(profile.proxyUserName ?? '') === proxy.proxyUserName;
}
export async function configureWindowNetwork(api, windowId, socks5) {
    if (!await api.pids(windowId)) {
        await api.post('/browser/update/partial', { ids: [windowId], ...parseSocks5Config(socks5) });
    }
    const profile = await api.detail(windowId);
    if (!profile || !profileUsesSocks5(profile, socks5))
        throw new Error('绑定窗口的 SOCKS5 与占用配置不一致');
}
export async function waitRefreshReady(url, timeout = 15000, onWait = () => { }, maxCountdownSeconds = 600) {
    const target = new URL(url);
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        const response = await fetch(target, { redirect: 'error', signal: AbortSignal.timeout(Math.min(5000, Math.max(1, deadline - Date.now()))) });
        const body = await response.text();
        if (response.ok) {
            const seconds = parseRefreshCountdown(body);
            if (!/success|成功|ok|刷新/i.test(body))
                throw new Error('刷新链接响应未包含可核验的成功标记');
            if (!seconds)
                return;
            if (seconds > maxCountdownSeconds)
                throw new Error('刷新链接返回的倒计时超出 10 分钟上限');
            onWait(seconds);
            await new Promise(resolve => setTimeout(resolve, seconds * 1000));
            return;
        }
        await new Promise(resolve => setTimeout(resolve, 1000));
    }
    throw new Error('读取刷新链接状态超时');
}
export class XinlanMailbox {
    api;
    requestedEmail;
    constructor(apiOrUrl, keyOrEmail, timeout = 15000) {
        if (typeof apiOrUrl === 'string') {
            this.api = new BhMailerApi({
                base: apiOrUrl.replace(/\/$/, ''),
                uid: process.env.XINLAN_BHMAILER_UID ?? '0',
                sign: keyOrEmail ?? '',
                timeoutMs: timeout,
            });
        }
        else {
            this.api = apiOrUrl;
            this.requestedEmail = keyOrEmail;
        }
    }
    static fromEnv() {
        const api = BhMailerApi.fromEnv();
        return api ? new XinlanMailbox(api) : null;
    }
    async codeFor(email, credentials = {}, verification = {}) {
        if (!email || !/^[\w.+-]+@[\w.-]+$/.test(email))
            throw new Error('邮件邮箱与当前账号不匹配');
        if (this.requestedEmail && this.requestedEmail.toLowerCase() !== email.toLowerCase()) {
            throw new Error('邮件邮箱与当前账号不匹配');
        }
        const configuredAge = Number(process.env.XINLAN_BHMAILER_MAX_AGE_MINUTES ?? 10);
        const ageMinutes = Number.isFinite(configuredAge) ? Math.max(1, Math.min(30, configuredAge)) : 10;
        const started = Date.now();
        const since = Math.max(started - ageMinutes * 60000, verification.requestedAfter ?? 0);
        const host = new URL(verification.platformUrl ?? 'https://www.vinted.co.uk/').hostname;
        if (!['www.vinted.co.uk', 'www.vinted.it'].includes(host))
            throw new Error('不支持的 Vinted 邮件站点');
        const sender = 'no-reply@' + host.replace(/^www\./, '');
        const response = await this.api.checkMail(email, {
            pass: credentials.pass,
            tfakey: credentials.tfakey,
            clientid: credentials.clientid,
            refreshtoken: credentials.refreshtoken,
            proofemail: credentials.proofemail,
            sent: String(since),
            from: sender,
            // BHMailer checkMail treats title as one literal search term. The pipe
            // expression would exclude a real "Verify your email address" message.
            // Search the official sender, then validate the subject and body locally.
            title: '',
            fields: VINTED_MAIL_FIELDS,
        });
        const receipt = parseVintedCodeMail(response, email, sender, since);
        await verification.onReceipt?.(receipt);
        return receipt.code;
    }
    async ensureAccount(input) {
        const result = await this.api.setAccount(input);
        if (result.code !== 0)
            throw new Error(result.msg || '心蓝账号写入失败');
        return result;
    }
}
export { loadBhMailerConfig, parseMailboxOAuth };
export async function fillBoundVerificationCode(page, mailbox, email) {
    const input = page.locator('input[autocomplete="one-time-code"], input[name="code"], input[aria-label*="verification code" i]');
    if (await input.count() !== 1 || !await input.isVisible())
        return { filled: false };
    const code = await mailbox.codeFor(email);
    await input.fill(code);
    return { filled: true };
}
