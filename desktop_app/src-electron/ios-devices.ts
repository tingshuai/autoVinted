import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { nativeScripts, nativeUiPython } from './windows-clients.js';
import { existsSync } from 'node:fs';
import { checkIosHost, iosTunnelFailure, iosTunnelReady, legacyIosTool, type IosHostStatus } from './ios-connection.js';

export type IosDevice = { udid: string; name: string; osVersion: string | null; productType: string | null;
  connection?: { state: 'ready' | 'setup' | 'waiting' | 'unsupported'; detail: string } };
export const iosDeviceRoute=(device:IosDevice)=>({
  'iPhone12,1/18.1.1':'iphone11-ios18.1.1-native-v1',
  'iPhone12,1/18.5':'iphone11-ios18.5-native-v1',
  'iPhone13,2/16.6':'iphone12-ios16.6-legacy-v1',
} as Record<string,string>)[`${device.productType}/${device.osVersion}`]??null;
export const supportedIosDevice=(device:IosDevice)=>Boolean(iosDeviceRoute(device));
export const compatibleIosNetworkDevice=supportedIosDevice;
export type IosInspectionReceipt = IosDevice & {
  id: string;
  checkedAt: string;
  status: 'passed' | 'failed';
  detail: string;
};
export type IosDeviceInventory = {
  status: 'ok' | 'unavailable';
  devices: (IosDevice & { occupied?: boolean })[];
  occupancyError?: string;
  checkedAt: string;
  detail?: string;
  host?: IosHostStatus;
};

const execute = promisify(execFile);
let pending: Promise<IosDeviceInventory> | undefined;

async function probe(): Promise<IosDeviceInventory> {
  const unavailable = (detail: string): IosDeviceInventory => ({
    status: 'unavailable', devices: [], checkedAt: new Date().toISOString(), detail,
  });
  if (process.platform !== 'win32') return unavailable('设备列表仅支持 Windows。');
  const host = await checkIosHost();
  // Always ask usbmux. Service names and host diagnostics cannot hide a real phone.
  const python = nativeUiPython();
  try {
    const { stdout } = await execute(python, ['-I', '-B', path.join(nativeScripts, 'ios-usb-inventory.py')], {
      windowsHide: true, timeout: 12000, maxBuffer: 256 * 1024, encoding: 'utf8',
    });
    const devices = JSON.parse(stdout.trim());
    if (!Array.isArray(devices) || !devices.every(row => row && typeof row.udid === 'string' && row.udid &&
        typeof row.name === 'string' && (row.osVersion === null || typeof row.osVersion === 'string') &&
        (row.productType === null || typeof row.productType === 'string'))) {
      return unavailable('USB 设备清单格式异常，请重新读取。');
    }
    const connected = await Promise.all((devices as IosDevice[]).map(async device => {
      if (!device.productType || !device.osVersion) {
        return { ...device, connection: { state: 'waiting',
          detail: '尚未读出完整型号和系统版本。请解锁手机；如手机出现信任提示，请确认后等待重新读取。' } } as IosDevice;
      }
      // The tunnel host and automation routes both use exact model/OS pairs.
      // A running host cannot connect an unsupported pair, regardless of trust.
      if (!supportedIosDevice(device)) {
        return { ...device, connection: { state: 'unsupported',
          detail: `当前 ${device.productType} / iOS ${device.osVersion} 尚未适配，无法建立控制通道，手机不会执行操作。当前已适配 iPhone 11 / iOS 18.1.1、18.5，以及 iPhone 12 / iOS 16.6。` } } as IosDevice;
      }
      const legacy = device.osVersion?.startsWith('16.');
      const ready = legacy ? existsSync(legacyIosTool()) : await iosTunnelReady(device.udid);
      const failure = !legacy && !ready && host.tunnelTask === 'running' ? await iosTunnelFailure(device.udid) : undefined;
      const state = ready ? 'ready' : legacy || host.tunnelTask !== 'running' ? 'setup' : 'waiting';
      const detail = ready ? '电脑连接通道已就绪' : failure ?? (legacy ? '缺少随包 USB 连接工具，请重新安装新版 AutoVinted。'
        : host.tunnelTask === 'running' ? '正在连接手机。请保持解锁，并在手机上确认信任此电脑。'
        : host.tunnelTask === 'conflict' ? '手机连接服务冲突，当前手机通道未就绪。已停止自动重试，请检查原连接服务后重新启用。'
        : host.tunnelTask === 'failed' ? '手机连接服务启动失败，已停止自动重试。请重新启用连接。'
        : '首次使用需要启用 iOS 连接，Windows 将请求管理员确认。');
      return { ...device, connection: { state, detail } } as IosDevice;
    }));
    return { status: 'ok', devices: connected,
      host: { ...host, appleService: 'running', appleUsb: 'ready' }, checkedAt: new Date().toISOString() };
  } catch (error) {
    const failure = error as { code?: number | string; killed?: boolean; stderr?: string };
    if (failure.code === 'ENOENT') return unavailable('未找到桌面端内置的 python.exe。');
    if (failure.killed) return unavailable('USB 设备检测超时。');
    if (error instanceof SyntaxError) return unavailable('USB 设备清单格式异常，请重新读取。');
    const missing = failure.stderr?.match(/No module named ['"]([\w.]+)['"]/);
    if (missing) return unavailable(`内置 Python 缺少模块 ${missing[1]}。`);
    if (failure.stderr?.includes('DLL load failed')) return unavailable('内置 Python 无法加载依赖 DLL。');
    if (failure.stderr?.includes("can't open file")) return unavailable('无法打开 iOS 设备检测脚本。');
    if (failure.code !== 1 || failure.stderr?.trim()) return unavailable('内置 Python 未能正常运行设备检测脚本。');
    const detail = host.appleService === 'missing'
      ? '未能读取 Apple USB 接口。请安装 Apple 官方的「Apple 设备」，安装后连接并解锁 iPhone，在手机上确认「信任此电脑」，设备列表会自动更新。'
      : host.appleService === 'stopped' ? 'Apple 设备服务当前未运行。启动服务后，设备列表会自动更新。'
      : '未能读取 Apple USB 接口。请打开「Apple 设备」，连接并解锁 iPhone，确认「信任此电脑」后，设备列表会自动更新。';
    return { ...unavailable(detail), host };
  }
}

export function getIosDevices() {
  pending ??= probe().finally(() => { pending = undefined; });
  return pending;
}
