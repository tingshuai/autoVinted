import { useEffect, useRef, useState } from 'react';
import type { IosDeviceInventory, IosInspectionReceipt } from '../src-electron/ios-devices';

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
  const [receipt, setReceipt] = useState<IosInspectionReceipt | null>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState<string>();
  const inFlight = useRef(false);
  const [taskDevice, setTaskDevice] = useState<string>();
  const [taskReceipt, setTaskReceipt] = useState<Awaited<ReturnType<typeof window.desktop.readIosTaskOne>>>();
  const [taskError, setTaskError] = useState('');

  useEffect(() => {
    if (!taskDevice) return;
    let active = true;
    async function read() {
      try {
        const saved = await window.desktop.readIosTaskOne(taskDevice!);
        if (active) setTaskReceipt(saved);
      } catch (cause) {
        if (active) setTaskError(cause instanceof Error ? cause.message : String(cause));
      }
    }
    void read();
    const timer = window.setInterval(() => void read(), 3000);
    return () => { active = false; window.clearInterval(timer); };
  }, [taskDevice]);

  async function startTaskOne(udid: string) {
    setTaskError('');
    setTaskReceipt(undefined);
    try {
      await window.desktop.startIosTaskOne(udid);
      setTaskDevice(udid);
    } catch (cause) {
      setTaskError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  async function loadReceipt(udid?: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(udid ?? 'read');
    setReceipt(undefined);
    setError('');
    try {
      const saved = udid
        ? await window.desktop.inspectIosDevice(udid)
        : await window.desktop.readLastIosInspection();
      if (udid && saved?.udid.toLowerCase() !== udid.toLowerCase()) {
        throw new Error('回执中的设备编号与所选设备不符。');
      }
      setReceipt(saved);
    } catch (cause) {
      const detail = cause instanceof Error
        ? cause.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
        : String(cause);
      setError((udid ? '设备核验未完成。' : '读取 Recorder 失败。') + detail);
    } finally {
      inFlight.current = false;
      setPending(undefined);
    }
  }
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
        <button type="button" className="ios-inspection-button" disabled={!!pending}
          onClick={() => void loadReceipt(device.udid)}>{pending === device.udid ? '正在核验…' : '核验 USB 连接'}</button>
        {device.osVersion === '18.5' && device.productType === 'iPhone12,1' && <button type="button" className="ios-inspection-button"
          disabled={taskDevice === device.udid && taskReceipt?.run.status === 'running'}
          onClick={() => void startTaskOne(device.udid)}>执行任务一 · 重装 Vinted</button>}
        <button type="button" className="ios-inspection-button" onClick={() => setTaskDevice(device.udid)}>读取任务一记录</button>
      </li>)}
    </ul>}
    <button type="button" className="ios-inspection-button" disabled={!!pending}
      onClick={() => void loadReceipt()}>{pending === 'read' ? '正在读取…' : '读取最近核验'}</button>
    {error && <p role="alert" className="ios-inspection-error">{error}</p>}
    {taskError && <p role="alert" className="ios-inspection-error">{taskError}</p>}
    {taskDevice && taskReceipt === null && <p role="status">该设备暂无任务一 Recorder 记录。</p>}
    {taskReceipt && <section aria-label="任务一 Recorder 回执" className="ios-inspection-receipt">
      <strong>任务一 · {taskReceipt.run.status}</strong>
      <p>运行编号 {taskReceipt.run.id}</p>
      <p>{taskReceipt.run.summary || '正在执行'}</p>
      <ol>{taskReceipt.steps.map(step => <li key={step.seq}>{step.action} · {step.status}
        {step.error_message ? ` · ${step.error_message}` : ''}</li>)}</ol>
    </section>}
    {receipt === null && <p role="status" className="ios-inventory-note">Recorder 暂无 USB 核验记录。</p>}
    {receipt && <section className="ios-inspection-receipt" aria-label="USB 核验回执" aria-live="polite">
      <strong>USB 核验回执</strong>
      <span className="message-status" data-status={receipt.status === 'passed' ? 'done' : 'failed'}>
        {receipt.status === 'passed' ? '已通过' : '未通过'}
      </span>
      <dl>
        <dt>设备</dt><dd>{receipt.name}</dd>
        <dt>UDID</dt><dd><code>{receipt.udid}</code></dd>
        {receipt.osVersion && <><dt>系统</dt><dd>iOS {receipt.osVersion}</dd></>}
        <dt>核验时间</dt><dd><time dateTime={receipt.checkedAt}>{new Date(receipt.checkedAt).toLocaleString('zh-CN', { hour12: false })}</time></dd>
        <dt>运行编号</dt><dd><code>{receipt.id}</code></dd>
      </dl>
      <p>{receipt.detail}</p>
    </section>}
  </section>;
}
