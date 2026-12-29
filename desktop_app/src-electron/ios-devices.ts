import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { nativeScripts, nativeUiPython } from './windows-clients.js';

export type IosDevice = { udid: string; name: string; osVersion: string | null; productType: string | null };
export const iosDeviceRoute=(device:IosDevice)=>({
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
};

const execute = promisify(execFile);
let pending: Promise<IosDeviceInventory> | undefined;

async function probe(): Promise<IosDeviceInventory> {
  const unavailable = (detail: string): IosDeviceInventory => ({
    status: 'unavailable', devices: [], checkedAt: new Date().toISOString(), detail,
  });
  if (process.platform !== 'win32') return unavailable('设备列表仅支持 Windows。');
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
    return { status: 'ok', devices, checkedAt: new Date().toISOString() };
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
    return unavailable('未能读取 USB 设备，请核实 Apple Mobile Device Service 正在运行后重试。');
  }
}

export function getIosDevices() {
  pending ??= probe().finally(() => { pending = undefined; });
  return pending;
}
