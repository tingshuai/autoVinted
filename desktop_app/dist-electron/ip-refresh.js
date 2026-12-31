import { BrowserWindow, session } from 'electron';
import { isIP } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
const origin = 'https://rotate.changeip.cloud';
const pathname = '/backend/api_v1/proxy/change-ip';
export function authorizedRefreshUrl(value) {
    const url = URL.parse(value);
    if (url?.origin !== origin || url.pathname !== pathname || url.username || url.password || !url.searchParams.get('license') || url.searchParams.getAll('license').length !== 1) {
        throw new Error('请配置有效的已授权 IP 刷新链接');
    }
    return url;
}
export function readRefreshStatus(text, now) {
    try {
        const reply = JSON.parse(text);
        if (typeof reply.message === 'string') {
            if (reply.message === 'IP changed') {
                const before = reply.old_public_ip, after = reply.new_public_ip;
                if (typeof before === 'string' && typeof after === 'string' && isIP(before) && isIP(after) && before !== after) {
                    const elapsed = Number(reply.duration_seconds);
                    return {
                        phase: 'changed',
                        valid: true,
                        before,
                        after,
                        elapsed: Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : undefined,
                        readyAt: now + 300000
                    };
                }
                return {
                    phase: 'failed',
                    valid: true,
                    detail: '刷新服务没有证实不同的前后 IP'
                };
            }
            const limit = reply.message.match(/^cannot change IP under (\d+) minute limit$/i);
            if (limit) {
                const minutes = Number(limit[1]);
                if (minutes >= 1 && minutes <= 10) return {
                    phase: 'cooldown',
                    valid: true,
                    readyAt: now + minutes * 60000
                };
            }
        }
    } catch  {}
    if (/链接无效/.test(text)) return {
        phase: 'failed',
        valid: false,
        detail: '刷新服务返回失败状态'
    };
    const valid = /链接有效/.test(text);
    if (/更换失败|刷新失败/.test(text)) return {
        phase: 'failed',
        valid: valid || undefined,
        detail: '刷新服务返回失败状态'
    };
    if (!valid) return;
    const addresses = text.match(/[\da-f:.]+/gi)?.filter((value)=>isIP(value)) ?? [];
    const [before, after] = [
        ...new Set(addresses)
    ];
    const elapsed = text.match(/用时\s*(\d+)\s*秒/)?.[1];
    const cooldown = text.match(/(?:(\d+)\s*分(?:钟)?\s*)?(\d+)\s*秒\s*后可再次更换/);
    const seconds = cooldown && Number(cooldown[1] ?? 0) * 60 + Number(cooldown[2]);
    const readyAt = seconds ? now + seconds * 1000 : undefined;
    if (/IP\s*已更换/.test(text) && before && after && before !== after) {
        return {
            phase: 'changed',
            valid,
            before,
            after,
            elapsed: elapsed ? Number(elapsed) : undefined,
            readyAt
        };
    }
    if (/IP\s*已更换/.test(text) && addresses.length >= 2 && !after) return {
        phase: 'failed',
        valid,
        detail: '刷新服务没有证实不同的前后 IP'
    };
    if (/正在更换\s*IP|等待中/.test(text)) return {
        phase: 'running',
        valid,
        before
    };
    if (readyAt) return {
        phase: 'cooldown',
        valid,
        before,
        readyAt
    };
}
function httpCooldownSeconds(response, message) {
    const retryAfter = response.headers.get('retry-after') ?? '';
    if (/^\d+$/.test(retryAfter)) return Math.max(1, Number(retryAfter));
    if (typeof message !== 'string') return;
    const wait = message.match(/\bplease try again in\s+(?:about\s+)?(\d+)\s+(minutes?|seconds?)\b/i);
    if (wait) return Math.max(1, Number(wait[1]) * (/^minute/i.test(wait[2]) ? 60 : 1));
}
export class IpRefresh {
    active = false;
    cooldowns = new Map();
    publish;
    apiMode;
    browserSession;
    constructor(publish, apiMode = false){
        this.publish = publish;
        this.apiMode = apiMode;
    }
    getSession() {
        if (this.browserSession) return this.browserSession;
        const isolated = session.fromPartition(`ip-refresh-${randomUUID()}`, {
            cache: false
        });
        isolated.setPermissionRequestHandler((_contents, _permission, callback)=>callback(false));
        isolated.setPermissionCheckHandler(()=>false);
        isolated.on('will-download', (event)=>event.preventDefault());
        isolated.webRequest.onBeforeRequest((request, callback)=>{
            callback({
                cancel: URL.parse(request.url)?.origin !== origin
            });
        });
        this.browserSession = isolated;
        return isolated;
    }
    async run(value) {
        if (this.active) throw new Error('已有 IP 刷新正在执行');
        this.active = true;
        let view;
        let last;
        let apiAttempted = false;
        try {
            const candidate = URL.parse(value);
            if (candidate?.protocol === 'http:' && /^\/r\/[a-z\d_-]+$/i.test(candidate.pathname) && !candidate.username && !candidate.password && !candidate.search && !candidate.hash) {
                const deadline = Date.now() + 660_000;
                while(Date.now() < deadline){
                    this.publish({
                        phase: 'running'
                    });
                    const response = await fetch(candidate, {
                        redirect: 'error',
                        signal: AbortSignal.timeout(65_000)
                    });
                    const body = await response.json();
                    if (response.ok && body?.status === 'ok') {
                        const result = {
                            phase: 'changed',
                            valid: true
                        };
                        this.publish(result);
                        return result;
                    }
                    if (!response.ok && response.status !== 429 || body?.status !== 'cooldown') break;
                    const seconds = httpCooldownSeconds(response, body.message);
                    if (seconds === undefined) break;
                    const readyAt = Date.now() + seconds * 1000;
                    if (readyAt >= deadline) break;
                    this.publish({
                        phase: 'cooldown',
                        valid: true,
                        readyAt
                    });
                    await delay(readyAt - Date.now());
                }
                throw new Error('HTTP 刷新服务未确认本次成功');
            }
            const url = authorizedRefreshUrl(value);
            const key = url.searchParams.get('license');
            const readyAt = this.cooldowns.get(key) ?? 0;
            if (readyAt > Date.now()) {
                this.publish({
                    phase: 'cooldown',
                    valid: true,
                    readyAt
                });
                await delay(readyAt - Date.now());
            }
            if (this.apiMode) {
                apiAttempted = true;
                const deadline = Date.now() + 600000;
                while(Date.now() < deadline){
                    this.publish({
                        phase: 'running'
                    });
                    const response = await fetch(url, {
                        redirect: 'error',
                        headers: {
                            Accept: 'application/json'
                        },
                        signal: AbortSignal.timeout(120000)
                    });
                    const body = await response.text();
                    if (!response.ok && response.status !== 429) throw new Error(`刷新接口返回 HTTP ${response.status}`);
                    const status = readRefreshStatus(body, Date.now());
                    if (!status) throw new Error('刷新接口没有返回可核实的成功、失败或冷却回执。');
                    last = status;
                    this.publish(status);
                    if (status.readyAt) this.cooldowns.set(key, status.readyAt);
                    if (status.phase === 'changed') return status;
                    if (status.phase === 'failed') throw new Error(status.detail);
                    if (status.phase === 'cooldown' && status.readyAt) {
                        const wait = Math.max(0, status.readyAt - Date.now()) + 1000;
                        if (Date.now() + wait + 120000 > deadline) throw new Error('刷新接口冷却时间超出本次等待上限。');
                        await delay(wait);
                        continue;
                    }
                    throw new Error('刷新接口尚未确认本次 IP 更换。');
                }
                throw new Error('刷新接口未在本次等待上限内完成。');
            }
            this.publish({
                phase: 'running'
            });
            view = new BrowserWindow({
                show: false,
                webPreferences: {
                    session: this.getSession(),
                    sandbox: true,
                    contextIsolation: true,
                    nodeIntegration: false,
                    backgroundThrottling: false
                }
            });
            const contents = view.webContents;
            contents.setWindowOpenHandler(()=>({
                    action: 'deny'
                }));
            contents.on('will-navigate', (event)=>event.preventDefault());
            contents.on('will-redirect', (event)=>event.preventDefault());
            const maximumDeadline = Date.now() + 600000;
            let deadline = Date.now() + 120000;
            const timer = setTimeout(()=>{
                if (view && !view.isDestroyed()) view.destroy();
            }, 600000);
            try {
                await view.loadURL(url.href);
                while(Date.now() < deadline){
                    const body = await contents.executeJavaScript('document.body?.innerText ?? ""');
                    const status = readRefreshStatus(body, Date.now());
                    if (status) {
                        last = status;
                        this.publish(status);
                        if (status.readyAt) this.cooldowns.set(key, status.readyAt);
                        if (status.phase === 'changed') return status;
                        if (status.phase === 'failed') throw new Error(status.detail);
                        if (status.phase === 'cooldown' && status.readyAt) {
                            const wait = Math.max(0, status.readyAt - Date.now()) + 1000;
                            if (Date.now() + wait + 120000 > maximumDeadline) throw new Error('刷新服务冷却时间超出本次等待上限');
                            await delay(wait);
                            await view.loadURL(url.href);
                            deadline = Date.now() + 120000;
                            continue;
                        }
                    }
                    await delay(500);
                }
            } finally{
                clearTimeout(timer);
            }
            throw new Error('刷新服务未在 120 秒内确认 IP 已更换');
        } catch (error) {
            const detail = apiAttempted ? last?.phase === 'failed' ? last.detail : error instanceof Error && error.message !== 'fetch failed' ? error.message : `刷新接口连接失败（${error.cause?.code ?? '网络错误'}）` : value.startsWith('http:') ? 'HTTP 刷新服务不可达或未确认 IP 已更换' : !view ? '请配置有效的已授权 IP 刷新链接' : last?.phase === 'failed' ? last.detail : '未能确认 IP 已更换，请检查刷新服务状态';
            this.publish({
                ...last,
                phase: 'failed',
                detail
            });
            throw new Error(detail);
        } finally{
            if (view && !view.isDestroyed()) view.destroy();
            this.active = false;
        }
    }
}


//# sourceURL=src-electron/ip-refresh.ts