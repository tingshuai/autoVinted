import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { nativeScripts, nativeUiPython } from './windows-clients.js';

export type IosDevice = { udid: string; name: string; osVersion: string | null; productType: string | null };
export type IosInspectionReceipt = IosDevice & {
  id: string;
  checkedAt: string;
  status: 'passed' | 'failed';
  detail: string;
};
export type IosDeviceInventory = {
  status: 'ok' | 'unavailable';
  devices: IosDevice[];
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
  if (!python) return unavailable('请配置桌面端共用的 Python 运行环境。');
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
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return unavailable('找不到桌面端共用的 Python 运行环境。');
    return unavailable('未能读取 USB 设备，请核实 Apple Mobile Device Service 正在运行后重试。');
  }
}

export function getIosDevices() {
  pending ??= probe().finally(() => { pending = undefined; });
  return pending;
}
