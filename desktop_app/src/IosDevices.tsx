import { useEffect, useState } from 'react';
import { Check, History, Smartphone, X } from 'lucide-react';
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

type Task = NonNullable<Awaited<ReturnType<typeof window.desktop.readIosTaskThree>>>;

const phases = [
  ['task-one', '重装 Vinted'],
  ['task-two', '更新环境'],
  ['task-three', '注册'],
] as const;
const statusNames: Record<string, string> = {
  passed: '已通过', running: '执行中', failed: '失败', blocked: '受阻', interrupted: '已中断',
};
const modelNames: Record<string, string> = {
  'iPhone12,1': 'iPhone 11',
  'iPhone13,2': 'iPhone 12',
};

function DeviceTask({ task }: { task: Task }) {
  const { job, runs } = task;
  const running = job.status === 'running';
  const quota=job.evidence?.mailbox_quota;
  const basePhases:readonly (readonly [string,string])[]=job.kind==='email-verification'
    ? [['email-verification',runs.appeal||job.phase==='appeal'?'邮箱状态复核':'邮箱验证']] : phases;
  const visiblePhases:readonly (readonly [string,string])[]=runs.appeal||job.phase==='appeal'
    ? [...basePhases,['appeal','封禁申诉']] : basePhases;
  const passed = visiblePhases.filter(([id]) => runs[id]?.run?.status === 'passed'&&runs[id]?.run?.result_code!=='mailbox_quota_exhausted').length;
  const hasReceipt = visiblePhases.some(([id]) => runs[id]?.run?.status);
  const heading = running ? '当前任务' : quota?.handled?'上次任务已结束':`上次任务${statusNames[job.status] ?? job.status}`;
  return <section className="ios-device-task" data-history={!running} aria-label={heading}>
    <div className="ios-task-heading">
      <strong>{!running && <History size={14} aria-hidden="true" />}{heading} · 账号 #{job.account_id}{job.kind==='email-verification'?' · 邮箱验证恢复':''}</strong>
      <span className={passed === visiblePhases.length ? 'ios-all-passed' : undefined}>
        {running || hasReceipt ? `${passed}/${visiblePhases.length} 项通过` : '本机无阶段回执'}
      </span>
    </div>
    {job.network_pair_row && <div>网络配置 · 第 {job.network_pair_row} 行</div>}
    {job.network_pair_row===null && <div>原网络配置已移除</div>}
    {quota&&<div className="ios-quota-notice" role="status">{quota.message}{quota.registrationConfirmed?' 账号保留原验证状态。':' 本次未确认注册，原状态保留。'}</div>}
    {job.network_state && job.network_state!=='released' && <div>{job.network_state==='blocked'?'网络收尾受阻，配置继续占用':job.network_state==='releasing'?'等待保留期及手机代理断开':'网络配置占用中'}</div>}
    <ol className="ios-task-phases">{visiblePhases.map(([id, name]) => {
      const receipt = runs[id];
      const status = receipt?.run?.result_code==='mailbox_quota_exhausted'?'quota-exhausted':
        receipt?.run?.status ?? (running && job.phase === id ? 'running' : 'pending');
      const failed = ['failed', 'blocked', 'interrupted'].includes(status);
      const label = status==='quota-exhausted'?(quota?.emailPending?'额度不足，待验证邮箱':quota?.registrationConfirmed?'额度不足，原状态保留':'额度不足，未确认注册'):
        statusNames[status] ?? (status === 'pending' ? (running ? '待执行' : '无回执') : status);
      return <li key={id} data-status={status}>
        <span className="ios-phase-icon" aria-label={label} role="img">
          {status === 'passed' ? <Check size={12} /> : failed ? <X size={12} /> : null}
        </span>
        <span>{name}</span>
        <span className="ios-phase-result">{status !== 'passed' && label}
          {receipt?.run?.status && <>{status !== 'passed' && ' · '}{receipt.steps.length} 步</>}</span>
      </li>;
    })}</ol>
    {!running && job.status !== 'passed' && job.detail && <details key={job.id} className="ios-task-detail">
      <summary>查看上次任务原因</summary>
      <p>{job.detail}</p>
    </details>}
  </section>;
}

export function IosDevices({ inventory, country }: { inventory?: IosDeviceInventory; country: string }) {
  const [tasks, setTasks] = useState<Record<string, { task?: Task | null; error?: string }>>({});
  const deviceIds = inventory?.devices.map(device => device.udid).join(',') ?? '';
  useEffect(() => {
    if (inventory?.status !== 'ok') return;
    let active = true;
    let timer: number;
    async function read() {
      const entries = await Promise.all(inventory!.devices.map(async device => {
        try {
          const id = await window.desktop.lastIosTaskThree(device.udid, country);
          return [device.udid, { task: id ? await window.desktop.readIosTaskThree(id) : null }] as const;
        } catch (cause) {
          return [device.udid, { error: cause instanceof Error ? cause.message : String(cause) }] as const;
        }
      }));
      if (active) {
        setTasks(Object.fromEntries(entries));
        timer = window.setTimeout(read, 3000);
      }
    }
    void read();
    return () => { active = false; window.clearTimeout(timer); };
  }, [inventory?.status, deviceIds, country]);
  return <section className="ios-inventory" aria-label="本机 iOS 设备">
    <div className="ios-inventory-summary">
      <strong data-connected={Boolean(inventory?.devices.length)}>{iosConnectionSummary(inventory)}</strong>
      {inventory && <time dateTime={inventory.checkedAt}>{new Date(inventory.checkedAt).toLocaleTimeString('zh-CN', { hour12: false })} 核查</time>}
    </div>
    {inventory?.status === 'unavailable' && <p className="ios-inventory-note" role="status">{inventory.detail || '设备查询失败，请检查 USB 连接。'}</p>}
    {inventory?.occupancyError && <p role="alert" className="ios-inspection-error">{inventory.occupancyError}</p>}
    {inventory?.status === 'ok' && <ul className="ios-device-list">
      {inventory.devices.map(device => {
        const result = tasks[device.udid];
        const model = modelNames[device.productType ?? ''] || device.productType || device.name || 'iOS 设备';
        return <li key={device.udid} className="ios-device-card">
          <div className="ios-device-heading">
            <Smartphone size={20} aria-hidden="true" />
            <strong title={device.name}>{model} · {device.udid.slice(-4).toUpperCase()}</strong>
            {typeof device.occupied === 'boolean' && <span className="ios-occupancy" data-busy={device.occupied}>
              {device.occupied ? '占用' : '空闲'}
            </span>}
          </div>
          <div className="ios-device-connection"><span>USB 已连接</span> · {device.osVersion ? `iOS ${device.osVersion}` : '系统版本未读出'}</div>
          <div className="ios-device-id"><span>UDID</span> <code>{device.udid}</code></div>
          {result?.task && <DeviceTask task={result.task} />}
          {result?.error && <p role="alert" className="ios-inspection-error">任务读取失败 · {result.error}</p>}
        </li>;
      })}
    </ul>}
  </section>;
}
