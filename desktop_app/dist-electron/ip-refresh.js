import { BrowserWindow, session } from 'electron';
import { isIP } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
const origin = 'https://rotate.changeip.cloud';
const pathname = '/backend/api_v1/proxy/change-ip';
export function authorizedRefreshUrl(value) {
    const url = URL.parse(value);
    if (url?.origin !== origin || url.pathname !== pathname || url.username || url.password ||
        !url.searchParams.get('license') || url.searchParams.getAll('license').length !== 1) {
        throw new Error('请配置有效的已授权 IP 刷新链接');
    }
    return url;
}
export function readRefreshStatus(text, now) {
    const valid = /链接有效/.test(text) && !/链接无效/.test(text);
    if (/链接无效|更换失败|刷新失败/.test(text))
        return { phase: 'failed', valid, detail: '刷新服务返回失败状态' };
    if (!valid)
        return;
    const [before, after] = [...new Set(text.match(/[\da-f:.]+/gi)?.filter(value => isIP(value)) ?? [])];
    const elapsed = text.match(/用时\s*(\d+)\s*秒/)?.[1];
    const cooldown = text.match(/(?:(\d+)\s*分(?:钟)?\s*)?(\d+)\s*秒\s*后可再次更换/);
    const seconds = cooldown && Number(cooldown[1] ?? 0) * 60 + Number(cooldown[2]);
    const readyAt = seconds ? now + seconds * 1000 : undefined;
    if (/IP\s*已更换/.test(text) && before && after) {
        return { phase: 'changed', valid, before, after, elapsed: elapsed ? Number(elapsed) : undefined, readyAt };
    }
    if (/正在更换\s*IP|等待中/.test(text))
        return { phase: 'running', valid, before };
    if (readyAt)
        return { phase: 'cooldown', valid, before, readyAt };
}
export class IpRefresh {
    active = false;
    cooldowns = new Map();
    publish;
    browserSession;
    constructor(publish) {
        this.publish = publish;
    }
    getSession() {
        if (this.browserSession)
            return this.browserSession;
        const isolated = session.fromPartition('ip-refresh', { cache: false });
        isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
        isolated.setPermissionCheckHandler(() => false);
        isolated.on('will-download', event => event.preventDefault());
        isolated.webRequest.onBeforeRequest((request, callback) => {
            callback({ cancel: URL.parse(request.url)?.origin !== origin });
        });
        this.browserSession = isolated;
        return isolated;
    }
    async run(value) {
        if (this.active)
            throw new Error('已有 IP 刷新正在执行');
        this.active = true;
        let view;
        let last;
        try {
            const url = authorizedRefreshUrl(value);
            const key = url.searchParams.get('license');
            const readyAt = this.cooldowns.get(key) ?? 0;
            if (readyAt > Date.now()) {
                this.publish({ phase: 'cooldown', valid: true, readyAt });
                await delay(readyAt - Date.now());
            }
            this.publish({ phase: 'running' });
            view = new BrowserWindow({ show: false, webPreferences: {
                    session: this.getSession(), sandbox: true, contextIsolation: true,
                    nodeIntegration: false, backgroundThrottling: false,
                } });
            const contents = view.webContents;
            contents.setWindowOpenHandler(() => ({ action: 'deny' }));
            contents.on('will-navigate', event => event.preventDefault());
            contents.on('will-redirect', event => event.preventDefault());
            const deadline = Date.now() + 120000;
            const timer = setTimeout(() => { if (view && !view.isDestroyed())
                view.destroy(); }, 120000);
            try {
                await view.loadURL(url.href);
                while (Date.now() < deadline) {
                    const body = await contents.executeJavaScript('document.body?.innerText ?? ""');
                    const status = readRefreshStatus(body, Date.now());
                    if (status) {
                        last = status;
                        this.publish(status);
                        if (status.readyAt)
                            this.cooldowns.set(key, status.readyAt);
                        if (status.phase === 'changed')
                            return;
                        if (status.phase === 'failed')
                            throw new Error(status.detail);
                    }
                    await delay(500);
                }
            }
            finally {
                clearTimeout(timer);
            }
            throw new Error('刷新服务未在 120 秒内确认 IP 已更换');
        }
        catch {
            const detail = !view ? '请配置有效的已授权 IP 刷新链接' :
                last?.phase === 'failed' ? last.detail : '未能确认 IP 已更换，请检查刷新服务状态';
            this.publish({ ...last, phase: 'failed', detail });
            throw new Error(detail);
        }
        finally {
            if (view && !view.isDestroyed())
                view.destroy();
            this.active = false;
        }
    }
}
