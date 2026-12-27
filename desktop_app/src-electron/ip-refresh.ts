import { BrowserWindow, session } from 'electron';
import { isIP } from 'node:net';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const origin = 'https://rotate.changeip.cloud';
const pathname = '/backend/api_v1/proxy/change-ip';

export function authorizedRefreshUrl(value: string) {
  const url = URL.parse(value.trim());
  if (url?.origin !== origin || url.pathname !== pathname || url.username || url.password || url.hash ||
      url.searchParams.getAll('license').length !== 1 || !url.searchParams.get('license')) {
    throw new Error('请填写这台 iPhone 对应的已授权刷新链接');
  }
  return url;
}

export function socks5Configuration(value: string) {
  const input = value.trim();
  const address = input.replace(/^socks5:(?:\/\/)?/i, '');
  const uri = address.match(/^(?:([^:@\s]+):([^@\s]+)@)?(\[[^\]]+\]|[^:/\s]+):(\d{1,5})$/);
  const legacy = address.match(/^(\[[^\]]+\]|[^:/\s]+):(\d{1,5}):([^:\s]+):([^\r\n]+)$/);
  const port = Number(uri?.[4] ?? legacy?.[2]);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error('SOCKS5 格式应为 host:port、host:port:user:password 或 user:password@host:port');
  }
  return input;
}

export type RefreshReceipt = { state: 'verified' | 'not-sent' | 'unknown'; cooldown: number };

export function readRefreshStatus(text: string) {
  if (/链接无效|更换失败|刷新失败/.test(text)) return { state: 'failed' as const, cooldown: 0 };
  if (!/链接有效/.test(text)) return { state: 'pending' as const, cooldown: 0 };
  const countdown = text.match(/(?:(\d+)\s*分(?:钟)?\s*)?(\d+)\s*秒\s*后可再次更换/);
  const raw = countdown ? Number(countdown[1] ?? 0) * 60 + Number(countdown[2]) : 0;
  const cooldown = Number.isSafeInteger(raw) ? Math.min(raw, 604800) : 0;
  const addresses = new Set((text.match(/[\da-f:.]+/gi) ?? []).filter(value => isIP(value) === 6)
    .map(value => new URL(`http://[${value}]/`).hostname));
  if (/IP\s*已更换/.test(text) && addresses.size === 2) return { state: 'changed' as const, cooldown };
  if (!/IP\s*已更换|正在更换\s*IP/.test(text) && cooldown) return { state: 'cooldown' as const, cooldown };
  return { state: 'pending' as const, cooldown };
}

/** Reuse the bit edition's isolated HTML response handling for the Task 2 provider. */
export async function refreshIpInBackground(value: string): Promise<RefreshReceipt> {
  const url = authorizedRefreshUrl(value);
  const isolated = session.fromPartition(`ios-refresh-${randomUUID()}`, { cache: false });
  isolated.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  isolated.setPermissionCheckHandler(() => false);
  isolated.on('will-download', event => event.preventDefault());
  isolated.webRequest.onBeforeRequest((request, done) => {
    done({ cancel: URL.parse(request.url)?.origin !== origin });
  });
  const browser = new BrowserWindow({ show: false, webPreferences: {
    session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
  } });
  const contents = browser.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', event => event.preventDefault());
  contents.on('will-redirect', event => event.preventDefault());
  const totalDeadline = Date.now() + 600_000;
  const closeAtDeadline = setTimeout(() => { if (!browser.isDestroyed()) browser.destroy(); }, 600_000);
  try {
    let httpStatus = 0;
    contents.on('did-navigate', (_event, _url, status) => { httpStatus = status; });
    let attemptDeadline = Date.now() + 180_000;
    await browser.loadURL(url.href);
    while (Date.now() < Math.min(attemptDeadline, totalDeadline)) {
      if (contents.getURL() !== url.href) break;
      const text = await contents.mainFrame.executeJavaScript('document.body?.innerText ?? ""') as string;
      const result = readRefreshStatus(text);
      if (result.state === 'changed' && httpStatus >= 200 && httpStatus < 300) {
        return { state: 'verified', cooldown: result.cooldown };
      }
      if (result.state === 'failed') {
        return { state: /链接无效/.test(text) ? 'not-sent' : 'unknown', cooldown: 0 };
      }
      if (result.state === 'cooldown' && (httpStatus === 429 || httpStatus >= 200 && httpStatus < 300)) {
        const wait = (result.cooldown + 1) * 1000;
        if (Date.now() + wait + 180_000 > totalDeadline) {
          return { state: 'not-sent', cooldown: result.cooldown };
        }
        await delay(wait);
        attemptDeadline = Date.now() + 180_000;
        httpStatus = 0;
        await browser.loadURL(url.href);
        continue;
      }
      if (httpStatus >= 300 && httpStatus !== 429) break;
      await delay(500);
    }
  } catch { /* A sent request with an unreadable result stays pending. */ }
  finally {
    clearTimeout(closeAtDeadline);
    if (!browser.isDestroyed()) browser.destroy();
  }
  return { state: 'unknown', cooldown: 0 };
}
