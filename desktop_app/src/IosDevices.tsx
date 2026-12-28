import { useEffect, useState } from 'react';
import type { IosDeviceInventory } from '../src-electron/ios-devices';

export function useIosDevices(enabled: boolean) {
  const [inventory, setInventory] = useState<IosDeviceInventory>();
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let timer: number;
    async function check() {
      try {
        const result = await window.desktop.getIosDevices();
        if (active) setInventory(result);
      } catch {
        if (active) setInventory({
          status: 'unavailable', devices: [], checkedAt: new Date().toISOString(), detail: '无法读取本机 iOS 设备列表。',
        });
      } finally {
        if (active) timer = window.setTimeout(check, 5000);
      }
    }
    void check();
    return () => { active = false; window.clearTimeout(timer); };
  }, [enabled]);
  return inventory;
}

export function iosConnectionSummary(inventory?: IosDeviceInventory) {
  if (!inventory) return '正在读取 iOS 设备';
  if (inventory.status === 'unavailable') return 'iOS 设备状态未知';
  return `USB 已连接 ${inventory.devices.length} 台`;
}

export function IosDevices({ inventory }: { inventory?: IosDeviceInventory }) {
  return <section className="ios-inventory" aria-label="本机 iOS 设备">
    <div className="ios-inventory-summary">
      <strong>{iosConnectionSummary(inventory)}</strong>
      {inventory && <time dateTime={inventory.checkedAt}>{new Date(inventory.checkedAt).toLocaleTimeString('zh-CN', { hour12: false })} 核查</time>}
    </div>
    {inventory?.status === 'unavailable' && <p className="ios-inventory-note" role="status">{inventory.detail || '设备查询失败，请检查 USB 连接。'}</p>}
    {inventory?.status === 'ok' && <ul className="ios-device-list">
      {inventory.devices.map(device => <li key={device.udid}>
        <strong>{device.name || device.productType || 'iOS 设备'}</strong>
        <span>{device.osVersion ? `iOS ${device.osVersion}` : '系统版本未读出'}</span>
        <div className="ios-device-id"><span>UDID</span> <code>{device.udid}</code></div>
      </li>)}
    </ul>}
    <p className="ios-inventory-note">当前可查看 USB 设备。真机任务尚未接入，设备就绪与占用状态待核实。</p>
  </section>;
}
