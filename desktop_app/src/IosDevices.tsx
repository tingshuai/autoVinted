import { useEffect, useState } from 'react';
import { Check, History, Smartphone, X } from 'lucide-react';
import { Button } from '@mantine/core';
import type { IosDeviceInventory } from '../src-electron/ios-devices';
import { iosAutomationReadiness } from '../src-electron/ios-device-readiness';
import type { WdaRenewalState } from '../src-electron/wda-renewal';

function remainingTime(expiresAt: string, now: number) {
  const expiry = Date.parse(expiresAt);
  if (!Number.isFinite(expiry)) return '有效期未知';
  const remaining = expiry - now;
  if (remaining <= 0) return '已到期';
  const hours = Math.floor(remaining / 3600000);
  if (!hours) return '剩余不足 1 小时 · 即将到期';
  return `剩余 ${Math.floor(hours / 24)} 天 ${hours % 24} 小时${remaining <= 48 * 3600000 ? ' · 48 小时内到期' : ''}`;
}

function WdaSignature({ state, udid, now }: { state?: WdaRenewalState; udid: string; now: number }) {
  const key = udid.toLowerCase();
  const receipt = state?.receipts?.[key];
  const confirmed = state?.confirmed?.[key];
  const candidate = state?.packages?.[key];
  return <div className="ios-inventory-note" role="status" style={{ overflowWrap: 'anywhere', fontSize: 13 }}>
    {state?.active === key && <div>正在检查并更新 WDA…</div>}
    {confirmed?.expiresAt ? <>
      <div><strong>设备签名 · {remainingTime(confirmed.expiresAt, now)}</strong></div>
      <div>到期 · {new Date(confirmed.expiresAt).toLocaleString('zh-CN')}</div>
      <div>上次 USB 核实 · {new Date(confirmed.verifiedAt!).toLocaleString('zh-CN')}</div>
      <div>签名团队 · {confirmed.teamId} · 构建 {confirmed.buildId}</div>
      <div>以上为上次核实记录；手机签名变化后需重新核实。</div>
    </> : <div>设备签名到期时间 · 尚未通过 USB 核实</div>}
    {candidate && <>
      <div>可用包有效期 · {new Date(candidate.expiresAt).toLocaleString('zh-CN')}（{remainingTime(candidate.expiresAt, now)}）</div>
      <div>包有效期不代表手机当前已安装版本的有效期。</div>
    </>}
    {receipt && <div>上次更新 · {new Date(receipt.checkedAt).toLocaleString('zh-CN')} · {receipt.message}</div>}
  </div>;
}

export function useIosDevices(enabled: boolean) {
  const [inventory, setInventory] = useState<IosDeviceInventory>();
  const [checking, setChecking] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let timer: number;
    async function check() {
      setChecking(true);
      try {
        const result = await window.desktop.getIosDevices();
        if (active) setInventory(result);
      } catch {
        if (active) setInventory({
          status: 'unavailable', devices: [], checkedAt: new Date().toISOString(), detail: '无法读取本机 iOS 设备列表。',
        });
      } finally {
        if (active) setChecking(false);
        if (active) timer = window.setTimeout(check, 5000);
      }
    }
    void check();
    return () => { active = false; window.clearTimeout(timer); };
  }, [enabled, revision]);
  return { inventory, checking, refresh: () => setRevision(value => value + 1) };
}

export function iosConnectionSummary(inventory?: IosDeviceInventory) {
  if (!inventory) return '正在读取 iOS 设备';
  if (inventory.host?.appleService === 'missing') return '需要安装 Apple 服务';
  if (inventory.host?.appleService === 'stopped') return 'Apple 服务未运行';
  if (inventory.host?.appleService === 'unknown') return 'Apple 服务检测失败';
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
  const [retrying,setRetrying]=useState(false);
  const [cleanupError,setCleanupError]=useState('');
  const [retryNotice,setRetryNotice]=useState('');
  const { job, runs } = task;
  useEffect(()=>{
    setCleanupError('');
    setRetryNotice('');
  },[job.network_state,job.cleanup_active,job.cleanup_state,job.cleanup_attempts]);
  useEffect(()=>{
    if(!retryNotice)return;
    const timer=window.setTimeout(()=>setRetryNotice(''),5000);
    return ()=>window.clearTimeout(timer);
  },[retryNotice]);
  const running = job.status === 'running';
  const quota=job.evidence?.mailbox_quota;
  const basePhases:readonly (readonly [string,string])[]=job.kind==='login'?[['login','Vinted 登录']]:job.kind==='email-verification'
    ? [['email-verification',runs.appeal||job.phase==='appeal'?'邮箱状态复核':'邮箱验证']] : phases;
  const visiblePhases:readonly (readonly [string,string])[]=runs.appeal||job.phase==='appeal'
    ? [...basePhases,['appeal','封禁申诉']] : basePhases;
  const passed = visiblePhases.filter(([id]) => runs[id]?.run?.status === 'passed'&&runs[id]?.run?.result_code!=='mailbox_quota_exhausted').length;
  const hasReceipt = visiblePhases.some(([id]) => runs[id]?.run?.status);
  const heading = running ? '当前任务' : quota?.handled?'上次任务已结束':`上次任务${statusNames[job.status] ?? job.status}`;
  const TaskContainer = running ? 'section' : 'details';
  const TaskHeading = running ? 'div' : 'summary';
  return <TaskContainer className="ios-device-task" data-history={!running} aria-label={heading}>
    <TaskHeading className="ios-task-heading">
      <strong>{!running && <History size={14} aria-hidden="true" />}{heading} · 账号 #{job.account_id}{job.kind==='login'?' · iOS Vinted 登录':job.kind==='email-verification'?' · 邮箱验证恢复':''}</strong>
      <span className={passed === visiblePhases.length ? 'ios-all-passed' : undefined}>
        {running || hasReceipt ? `${passed}/${visiblePhases.length} 项通过` : '本机无阶段回执'}
      </span>
    </TaskHeading>
    {job.network_pair_row && <div>网络配置 · 第 {job.network_pair_row} 行</div>}
    {job.network_pair_row===null && <div>原网络配置已移除</div>}
    {quota&&<div className="ios-quota-notice" role="status">{quota.message}{quota.registrationConfirmed?' 账号保留原验证状态。':' 本次未确认注册，原状态保留。'}</div>}
    {job.network_state && job.network_state!=='released' && <div>{job.network_state==='blocked'?'网络收尾受阻，配置继续占用':job.network_state==='releasing'?'等待保留期及手机代理断开':'网络配置占用中'}</div>}
    {job.network_state==='released'&&<div>手机和网络已释放</div>}
    {!running&&job.network_state&&job.network_state!=='released'&&<>
      <div>{job.cleanup_active?'正在核实手机代理是否断开':job.cleanup_state==='running'?'上次收尾已中断，等待重新核实':job.cleanup_state==='needs_attention'?'多次收尾未通过，需要检查手机':job.cleanup_next_retry_at?'等待自动重试':'等待手机接入并恢复控制通道'}
        {job.cleanup_attempts?` · 已尝试 ${job.cleanup_attempts} 次`:''}</div>
      {!job.cleanup_active&&job.evidence?.network_cleanup?.detail&&<div>{job.evidence.network_cleanup.detail}</div>}
      {job.cleanup_next_retry_at&&<div>下次检查：{new Date(job.cleanup_next_retry_at).toLocaleString('zh-CN',{hour12:false})}</div>}
      <Button variant="default" size="xs" loading={retrying} disabled={job.cleanup_active||Boolean(retryNotice)} onClick={()=>{
        setRetrying(true);setCleanupError('');
        void window.desktop.retryIosCleanup(job.udid,job.id,job.cleanup_attempts??0).then(({state})=>{
          setRetryNotice({running:'已在收尾，等待核实结果。',released:'手机和网络已释放。',
            updated:'收尾状态已更新，正在读取最新结果。',queued:'已请求重新核实。'}[state]);
        }).catch(error=>setCleanupError((error instanceof Error?error.message:String(error))
          .replace(/^Error invoking remote method 'ios-devices:retry-cleanup': (?:Error: )?/,''))).finally(()=>setRetrying(false));
      }}>重新核实并收尾</Button>
      {retryNotice&&!job.cleanup_active&&<div role="status">{retryNotice}</div>}
      {cleanupError&&<p role="alert">{cleanupError}</p>}
    </>}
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
    {!running && job.status !== 'passed' && job.detail && <div className="ios-task-detail">
      <strong>查看上次任务原因</strong>
      <p>{job.detail}</p>
    </div>}
  </TaskContainer>;
}

export function IosDevices({ inventory, country, checking, onRefresh }: {
  inventory?: IosDeviceInventory; country: string; checking: boolean; onRefresh: () => void;
}) {
  const [enabling, setEnabling] = useState(false);
  const [actionError, setActionError] = useState('');
  const [wda, setWda] = useState<WdaRenewalState>();
  const [changingWda, setChangingWda] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    const refresh = () => setNow(Date.now());
    window.addEventListener('focus', refresh);
    return () => { window.clearInterval(timer); window.removeEventListener('focus', refresh); };
  }, []);
  useEffect(() => {
    let active = true;
    void window.desktop.getWdaRenewal().then(state => { if (active) setWda(state); }).catch(error => {
      if (active) setActionError(error instanceof Error ? error.message : String(error));
    });
    return () => { active = false; };
  }, [inventory?.checkedAt]);
  async function changeWda(update: boolean, source = false) {
    setChangingWda(true);
    setActionError('');
    try {
      let state = wda;
      if (source) state = await window.desktop.chooseWdaSource();
      else if (!update || (!state?.catalog && !state?.source)) state = await window.desktop.chooseWdaCatalog();
      if (update && state?.catalog) state = await window.desktop.updateLocalWda();
      setWda(state);
      onRefresh();
    } catch (error) {
      setActionError(error instanceof Error ? error.message.replace(/^Error invoking remote method 'wda-renewal:[^']+': (?:Error: )?/, '') : String(error));
    } finally {
      try { setWda(await window.desktop.getWdaRenewal()); } catch { /* Keep the action's original error. */ }
      setChangingWda(false);
    }
  }
  async function enable() {
    setEnabling(true);
    setActionError('');
    try { await window.desktop.enableIosConnection(); onRefresh(); }
    catch (error) { setActionError(error instanceof Error ? error.message : '连接配置失败，请重试。'); }
    finally { setEnabling(false); }
  }
  const needsApple = inventory?.host?.appleService === 'missing';
  const stoppedApple = inventory?.host?.appleService === 'stopped';
  const connectionFailed = inventory?.host?.tunnelTask === 'failed' || inventory?.host?.tunnelTask === 'conflict';
  const needsTunnel = inventory?.devices.some(device => device.osVersion?.startsWith('18.') && device.connection?.state === 'setup');
  const [tasks, setTasks] = useState<Record<string, { task?: Task | null; error?: string }>>({});
  const deviceIds = inventory?.devices.map(device => device.udid).join(',') ?? '';
  const connected = new Set(inventory?.devices.map(device => device.udid.toLowerCase()) ?? []);
  const otherWdaDevices = [...new Set([...Object.keys(wda?.confirmed ?? {}), ...Object.keys(wda?.packages ?? {}),
    ...Object.keys(wda?.receipts ?? {})])].filter(udid => !connected.has(udid));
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
    <div className="ios-connection-actions" style={{ flexWrap: 'wrap', gap: 8 }}>
      <Button size="xs" fz={13} loading={Boolean(wda?.running)} disabled={changingWda || !inventory?.devices.length || enabling}
        onClick={() => void changeWda(true)}>更新本机到期设备</Button>
      <Button size="xs" fz={13} variant="default" disabled={changingWda || wda?.running}
        onClick={() => void changeWda(false)}>{wda?.catalog ? '更换签名包目录' : '选择签名包目录'}</Button>
      <Button size="xs" fz={13} variant="default" disabled={changingWda || wda?.running}
        onClick={() => void changeWda(false, true)}>{wda?.source ? '更换自动同步目录' : '设置 Mac 自动同步'}</Button>
    </div>
    {wda?.catalog && <p className="ios-inventory-note" style={{ overflowWrap: 'anywhere' }}>WDA 签名包目录 · {wda.catalog}</p>}
    {wda?.source && <div className="ios-inventory-note" style={{ overflowWrap: 'anywhere', fontSize: 13 }}>
      <div>Mac 自动同步 · {wda.source}</div>
      <div>{wda.syncing ? '正在同步签名包…' : '每分钟同步签名包，安装仍由你点击触发。'}</div>
      {wda.syncedAt && <div>上次同步成功 · {new Date(wda.syncedAt).toLocaleString('zh-CN')}</div>}
      {wda.syncError && <div role="alert">同步失败 · {wda.syncError}。保留上批缓存，下次自动重试；本次未续期。</div>}
    </div>}
    {wda?.catalogError && <p className="ios-inspection-error" role="alert">签名清单读取失败 · {wda.catalogError}</p>}
    {inventory?.status === 'unavailable' && !needsApple && !stoppedApple && <p className="ios-inventory-note" role="status">{inventory.detail || '设备查询失败，请检查 USB 连接。'}</p>}
    {(needsApple || stoppedApple || needsTunnel) && <div className="ios-setup-notice">
      {needsApple ? <>
        <strong>安装 Apple 设备服务</strong>
        <p>从 Apple 官方页面下载并安装「Apple 设备」。用数据线连接并解锁 iPhone，在手机上确认「信任此电脑」后，设备会自动出现在列表中。</p>
        <Button size="xs" onClick={() => { void window.desktop.openAppleDownload().catch(() => setActionError('无法打开浏览器，请访问 support.apple.com/zh-cn/118290。')); }}>前往 Apple 官方下载</Button>
      </> : <>
        <strong>{stoppedApple ? '启动 Apple 设备服务' : connectionFailed ? '手机连接异常' : '启用 iOS 连接'}</strong>
        <p>{stoppedApple ? '应用将启动本机服务并配置连接。' : connectionFailed ? '连接服务上次启动失败，已停止自动重试。' : '首次配置后，应用会自动连接已适配的手机。'}请允许 Windows 的管理员确认，并保持手机解锁。</p>
        <Button size="xs" loading={enabling} onClick={() => void enable()}>{stoppedApple ? '启动服务并启用连接' : connectionFailed ? '重新启用连接' : '启用 iOS 连接'}</Button>
      </>}
    </div>}
    {inventory?.status === 'unavailable' && <div className="ios-connection-actions">
      <Button size="xs" variant="default" loading={checking} disabled={enabling} onClick={() => { setActionError(''); onRefresh(); }}>立即重试</Button>
    </div>}
    {actionError && <p className="ios-inspection-error" role="alert">{actionError}</p>}
    {inventory?.status === 'ok' && !inventory.devices.length && <p className="ios-inventory-note">Apple USB 接口已就绪。请用数据线连接并解锁 iPhone，在手机上确认「信任此电脑」。</p>}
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
          {device.connection && <p className="ios-transport-status" data-ready={device.connection.state === 'ready'} role="status">{device.connection.detail}</p>}
          <p className="ios-inventory-note" style={{ fontSize: 13 }} role="status">
            {iosAutomationReadiness(device) === 'production' ? '已适配完整流程 · 可参与自动注册' :
              iosAutomationReadiness(device) === 'adapting' ? '完整流程适配中 · 不参与自动注册' : '尚未适配完整流程'}
          </p>
          <div className="ios-device-id"><span>UDID</span> <code>{device.udid}</code></div>
          <WdaSignature state={wda} udid={device.udid} now={now} />
          {result?.task && <DeviceTask key={result.task.job.id} task={result.task} />}
          {result?.error && <p role="alert" className="ios-inspection-error">任务读取失败 · {result.error}</p>}
        </li>;
      })}
    </ul>}
    {otherWdaDevices.length > 0 && <>
      <p className="ios-inventory-note" style={{ fontSize: 13 }}>其他已登记设备 · 未在当前 USB 列表中</p>
      <ul className="ios-device-list">{otherWdaDevices.map(udid => <li className="ios-device-card" key={udid}>
        <strong>iPhone · {udid.slice(-4).toUpperCase()}</strong>
        <div className="ios-device-id"><span>UDID</span> <code>{udid.toUpperCase()}</code></div>
        <WdaSignature state={wda} udid={udid} now={now} />
      </li>)}</ul>
    </>}
  </section>;
}
