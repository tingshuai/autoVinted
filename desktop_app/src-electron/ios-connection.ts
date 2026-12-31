import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { nativeScripts, packagedResources, runNativePowerShell } from './windows-clients.js';

export type IosHostStatus = {
  appleService: 'running' | 'missing' | 'stopped' | 'unknown';
  appleUsb?: 'ready' | 'unavailable' | 'unknown';
  tunnelTask: 'running' | 'missing' | 'stopped' | 'failed' | 'conflict' | 'unknown';
};

export const appleDownloadUrl = 'https://support.apple.com/zh-cn/118290';
export const legacyIosTool = () => packagedResources
  ? path.join(packagedResources, 'ios-tools', 'ios.exe')
  : process.env.VINTED_GO_IOS_EXECUTABLE || path.join(process.env.VINTED_CODEX_DATA_DIR || 'D:\\CodexData', 'CodexDownloads', 'go-ios-1.3.2', 'bin', 'ios.exe');

export async function checkIosHost(): Promise<IosHostStatus> {
  try {
    const { stdout } = await runNativePowerShell('ios-connection.ps1', { Action: 'Check' }, 10000);
    const status = JSON.parse(stdout);
    if (!['running', 'missing', 'stopped', 'unknown'].includes(status.appleService) ||
        (status.appleUsb !== undefined && !['ready', 'unavailable', 'unknown'].includes(status.appleUsb)) ||
        !['running', 'missing', 'stopped', 'failed', 'conflict'].includes(status.tunnelTask)) throw new Error('Invalid host response');
    return status;
  } catch {
    return { appleService: 'unknown', tunnelTask: 'unknown' };
  }
}

export async function iosTunnelReady(udid: string) {
  try {
    const response = await fetch(`http://127.0.0.1:43000/remotexpc/tunnels/${encodeURIComponent(udid)}`, {
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) return false;
    const result = await response.json();
    return typeof result.address === 'string' && Boolean(result.address) && Number.isInteger(result.rsdPort);
  } catch { return false; }
}

export async function iosTunnelFailure(udid: string): Promise<string | undefined> {
  if (!process.env.LOCALAPPDATA) return;
  const installationId = createHash('sha256').update(nativeScripts.toLowerCase()).digest('hex').slice(0, 12);
  const statePath = path.join(process.env.LOCALAPPDATA, 'AutoVinted', 'ios-connection', installationId + '.state.json');
  try {
    const file = await stat(statePath);
    if (Date.now() - file.mtimeMs > 10 * 60_000) return;
    const state = JSON.parse(await readFile(statePath, 'utf8'));
    const device = state?.devices?.[udid.toLowerCase()];
    if (device?.phase !== 'failed' || Date.now() - device.updatedAt > 10 * 60_000) return;
    if (device.code === 'EACCES') {
      return '本机网络策略拒绝连接 iPhone 的 IPv6 控制隧道（EACCES）。USB 配对已完成，但控制通道未就绪；请检查防火墙、网络隔离或代理软件。';
    }
    if (device.code === 'ENETUNREACH') {
      return '本机无法到达 iPhone 的 IPv6 控制隧道（ENETUNREACH），请检查本机 IPv6 路由和网络隔离。';
    }
  } catch { /* The host may still be starting or replacing its status file. */ }
}

let enabling: Promise<void> | undefined;
export function enableIosConnection() {
  enabling ??= (async () => {
    const host = await checkIosHost();
    if (host.appleService === 'missing') throw new Error('请先安装 Apple 官方的「Apple 设备」，安装后连接并解锁 iPhone，在手机上确认「信任此电脑」，设备列表会自动更新。');
    if (host.appleService === 'unknown') throw new Error('Apple USB 接口未就绪。请打开「Apple 设备」，解锁手机并确认「信任此电脑」，设备列表会自动更新。');
    if (!existsSync(path.join(nativeScripts, 'ios-tools', 'start-remotexpc.mjs'))) {
      throw new Error('请使用新版安装包启用 iOS 连接。');
    }
    try {
      await runNativePowerShell('ios-connection.ps1', { Action: 'Enable' }, 180000);
    } catch {
      throw new Error('iOS 连接未启用。请允许 Windows 管理员确认后重试；如已确认，请检查 Apple 服务和安装目录。');
    }
  })().finally(() => { enabling = undefined; });
  return enabling;
}

let starting: Promise<unknown> | undefined;
export async function startIosConnection() {
  starting ??= runNativePowerShell('ios-connection.ps1', { Action: 'Start' }, 10000)
    .finally(() => { starting = undefined; });
  await starting;
}

export async function stopIosConnection() {
  if (!packagedResources || process.platform !== 'win32') return;
  await runNativePowerShell('ios-connection.ps1', { Action: 'Stop' }, 10000);
}
