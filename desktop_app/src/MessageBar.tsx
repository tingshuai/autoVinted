import { useEffect, useId, useRef, useState, type PointerEvent } from 'react';
import { Tabs } from '@mantine/core';
import { Activity, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Circle, Grip, LoaderCircle, Minus, PanelBottom, PanelLeft, PanelRight, TriangleAlert, X } from 'lucide-react';
import type { ImportStepStatus } from '../src-electron/import-progress';
import type { RefreshEvent } from '../src-electron/ip-refresh';
import type { RefreshPair } from '../src-electron/network-pair-types';
import type { IosDeviceInventory } from '../src-electron/ios-devices';
import { IosDevices } from './IosDevices';
import './MessageBar.css';

export type SystemMessage = {
  id: string;
  kind: string;
  title: string;
  subject: string;
  context: string;
  time: string;
  status: 'running' | 'done' | 'failed' | 'partial';
  steps: { id: string; label: string; status: ImportStepStatus; detail?: string }[];
  summary?: string;
};

export type Dock = 'left' | 'right' | 'bottom';
export type MessageTab = 'ip-refresh' | 'email-import' | 'ios-devices';
const docks = [
  { id: 'left', label: '停靠到左侧', icon: PanelLeft },
  { id: 'right', label: '停靠到右侧', icon: PanelRight },
  { id: 'bottom', label: '停靠到底部', icon: PanelBottom },
] as const;
const stepVisuals = {
  waiting: { label: '未执行', icon: Circle },
  running: { label: '执行中', icon: LoaderCircle },
  done: { label: '已完成', icon: Check },
  failed: { label: '失败', icon: X },
  partial: { label: '部分完成', icon: TriangleAlert },
  skipped: { label: '已跳过', icon: Minus },
};

export function MessageBar({ messages, refreshPairs, refreshError, selectionError, selectionBusy, selectionOverride, selectionDisabled,
  onPairSelection, iosInventory, iosChecking, onIosRefresh, country, tab, onTab, dock, expanded, onDock, onToggle }: {
  messages: SystemMessage[];
  refreshPairs?: RefreshPair[];
  refreshError?: string;
  selectionError?: string;
  selectionBusy: string[];
  selectionOverride: Record<string,boolean>;
  selectionDisabled: boolean;
  onPairSelection: (pairId:string,enabled:boolean)=>void;
  iosInventory?: IosDeviceInventory;
  iosChecking: boolean;
  onIosRefresh: () => void;
  country: string;
  tab: MessageTab;
  onTab: (tab: MessageTab) => void;
  dock: Dock;
  expanded: boolean;
  onDock: (dock: Dock) => void;
  onToggle: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const origin = useRef<{ x: number; y: number } | null>(null);
  const [drag, setDrag] = useState<{ target: Dock; x: number; y: number } | null>(null);
  const importCount = messages.filter(message => message.status === 'running').length;
  const importFailed = messages.some(message => message.status === 'failed' || message.status === 'partial');
  const pairs = refreshPairs ?? [];
  const refreshCount = pairs.filter(pair => pair.refresh && !pair.refresh.finishedAt).length;
  const refreshFailed = Boolean(refreshError) || pairs.some(({ occupancy, refresh }) =>
    occupancy?.state === 'pending-verification' || refresh?.status.phase === 'failed' || refresh?.resultSaveFailed);
  const orderedPairs = pairs.toSorted((a, b) => refreshPriority(b) - refreshPriority(a) ||
    (b.refresh?.finishedAt ?? b.refresh?.startedAt ?? 0) - (a.refresh?.finishedAt ?? a.refresh?.startedAt ?? 0) || a.row - b.row);
  const CollapseIcon = dock === 'left' ? ChevronLeft : dock === 'right' ? ChevronRight : ChevronDown;
  const ExpandIcon = dock === 'left' ? ChevronRight : dock === 'right' ? ChevronLeft : ChevronUp;

  function startDrag(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    origin.current = { x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function dockAt(x: number, y: number): Dock {
    const bounds = panel.current!.parentElement!.getBoundingClientRect();
    const horizontal = Math.max(0, Math.min(1, (x - bounds.left) / bounds.width));
    const vertical = Math.max(0, Math.min(1, (y - bounds.top) / bounds.height));
    if (1 - vertical < Math.min(horizontal, 1 - horizontal)) return 'bottom';
    return horizontal < .5 ? 'left' : 'right';
  }

  function moveDrag(event: PointerEvent<HTMLButtonElement>) {
    if (!origin.current) return;
    const { clientX: x, clientY: y } = event;
    if (!drag && Math.hypot(x - origin.current.x, y - origin.current.y) < 6) return;
    const bounds = panel.current!.parentElement!.getBoundingClientRect();
    setDrag({ target: dockAt(x, y), x: Math.max(bounds.left, Math.min(x, bounds.right - 135)),
      y: Math.max(bounds.top, Math.min(y, bounds.bottom - 44)) });
  }

  function endDrag(event: PointerEvent<HTMLButtonElement>) {
    if (origin.current && Math.hypot(event.clientX - origin.current.x, event.clientY - origin.current.y) >= 6) {
      onDock(dockAt(event.clientX, event.clientY));
    }
    clearDrag();
  }

  function clearDrag() {
    origin.current = null;
    setDrag(null);
  }

  return <aside ref={panel} className="message-bar" aria-label="消息栏">
    <header className="message-bar-header">
      <button className="message-icon-button message-grip" type="button" aria-label="拖动消息栏，按方向键停靠" title="拖动消息栏"
        onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={clearDrag} onLostPointerCapture={clearDrag}
        onKeyDown={event => {
          const target = { ArrowLeft: 'left', ArrowRight: 'right', ArrowDown: 'bottom' }[event.key] as Dock | undefined;
          if (target) { event.preventDefault(); onDock(target); }
        }}>
        <Grip size={17} aria-hidden="true" />
      </button>
      <button className="message-bar-title" type="button" aria-expanded={expanded} aria-controls="message-content"
        aria-label={expanded ? '收起消息栏' : '展开消息栏'} onClick={onToggle}>
        <span className="message-bar-symbol"><Activity size={17} aria-hidden="true" /></span>
        <span className="message-bar-name">消息栏</span>
        {!expanded && <TabIndicators count={importCount + refreshCount} failed={importFailed || refreshFailed} />}
        <span className="message-toggle-icon">{expanded ? <CollapseIcon size={16} /> : <ExpandIcon size={16} />}</span>
      </button>
      {expanded && <div className="message-docks">
        {docks.map(({ id, label, icon: Icon }) => <button key={id} type="button" className="message-icon-button"
          title={label} aria-label={label} aria-pressed={dock === id} onClick={() => onDock(id)}><Icon size={16} /></button>)}
      </div>}
    </header>
    <div id="message-content" className="message-content" hidden={!expanded}>
      <Tabs className="message-tabs" value={tab} onChange={value => { if (value === 'ip-refresh' || value === 'email-import' || value === 'ios-devices') onTab(value); }}>
        <Tabs.List className="message-tab-list" aria-label="消息类型">
          <Tabs.Tab className="message-tab" value="ip-refresh">刷新 IP<TabIndicators count={refreshCount} failed={refreshFailed} /></Tabs.Tab>
          <Tabs.Tab className="message-tab" value="email-import">导入邮箱<TabIndicators count={importCount} failed={importFailed} /></Tabs.Tab>
          <Tabs.Tab className="message-tab" value="ios-devices">iOS 设备</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="ip-refresh" className="message-tab-panel">
          <div className="refresh-list" aria-label="刷新 IP 配置列表">
            {orderedPairs.length > 0 && <p className="refresh-selection-hint">勾选的配置对可分配给账号</p>}
            {refreshError && <p className="message-empty" role="status">{refreshError}</p>}
            {selectionError && <p className="message-empty" role="alert">{selectionError}</p>}
            {orderedPairs.map(pair => <RefreshEntry key={pair.id??pair.key} pair={pair}
              selectionBusy={selectionBusy.includes(country+':'+pair.id)} selectionDisabled={selectionDisabled}
              selected={selectionOverride[country+':'+pair.id]??pair.enabled}
              onPairSelection={onPairSelection} showDetails={expanded && tab === 'ip-refresh'} />)}
            {!refreshError && !orderedPairs.length && <p className="message-empty">{refreshPairs ? '暂无已配置的刷新链接' : '正在读取刷新链接'}</p>}
          </div>
        </Tabs.Panel>
        <Tabs.Panel value="email-import" className="message-tab-panel">
          <ImportMessages messages={messages} />
        </Tabs.Panel>
        <Tabs.Panel value="ios-devices" className="message-tab-panel">
          <IosDevices key={country} inventory={iosInventory} checking={iosChecking} onRefresh={onIosRefresh} country={country} />
        </Tabs.Panel>
      </Tabs>
    </div>
    {drag && <>
      <span className="message-dock-preview" data-target={drag.target} aria-hidden="true" />
      <span className="message-drag-label" aria-hidden="true" style={{ left: drag.x, top: drag.y }}>
        <Grip size={16} />{docks.find(candidate => candidate.id === drag.target)?.label}
      </span>
    </>}
  </aside>;
}

function ImportMessages({ messages }: { messages: SystemMessage[] }) {
  const [selection, setSelection] = useState<{ latest: string; id: string } | null>(null);
  const latest = messages[0];
  const active = (selection && selection.latest === latest?.id ? messages.find(message => message.id === selection.id) : undefined) ?? latest;
  return <div className="message-import-panel">
      {active ? <>
        <div className="message-list" aria-label="执行记录">
          {messages.map(message => {
            const visual = stepVisuals[message.status];
            return <button key={message.id} className="message-choice" type="button" data-kind={message.kind} aria-pressed={message.id === active.id}
              onClick={() => setSelection({ latest: latest.id, id: message.id })}>
              <span className="message-choice-line">
                <span className="message-step-icon" data-status={message.status}><visual.icon size={13} aria-hidden="true" /></span>
                <span>{message.title}</span>
                <span className="message-time">{message.time}</span>
              </span>
              <span className="message-subject" title={message.subject}>{message.subject}</span>
            </button>;
          })}
        </div>
        <section className="message-detail" aria-label="执行详情">
          <div className="message-detail-heading">
            <div>
              <h2>{active.title}</h2>
              <p className="message-filename">{active.subject}</p>
            </div>
            <span className="message-status" data-status={active.status}>{stepVisuals[active.status].label}</span>
          </div>
          <div className="message-context">{active.context} · {active.time}</div>
          {active.summary && <p className="message-summary" role="status">{active.summary}</p>}
          <ol className="message-steps">
            {active.steps.map(step => {
              const visual = stepVisuals[step.status];
              return <li key={step.id} data-step={step.id} data-status={step.status} aria-current={step.status === 'running' ? 'step' : undefined}>
                <span className="message-step-icon" data-status={step.status}><visual.icon size={14} aria-hidden="true" /></span>
                <div className="message-step-body">
                  <div className="message-step-heading"><span>{step.label}</span><span className="message-status" data-status={step.status}>{visual.label}</span></div>
                  {step.detail && <p>{step.detail}</p>}
                </div>
              </li>;
            })}
          </ol>
        </section>
      </> : <p className="message-empty">暂无邮箱导入记录</p>}
  </div>;
}

function TabIndicators({ count, failed }: { count: number; failed: boolean }) {
  return <>
    {count > 0 && <span className="message-count" role="img" aria-label={`${count} 项正在执行`}>{count}</span>}
    {failed && <span className="message-failure-dot" role="img" aria-label="有异常记录" title="有异常记录" />}
  </>;
}

const refreshLabels = {
  waiting: '等待刷新', cooldown: '等待冷却', running: '刷新中', changed: '刷新成功', observed: '跨地址族，无法比较', failed: '刷新失败',
};

function refreshPriority(pair: RefreshPair) {
  if (pair.refresh && !pair.refresh.finishedAt) return 2;
  return pair.occupancy ? 1 : 0;
}

function RefreshEntry({ pair, showDetails, selectionBusy, selectionDisabled, selected, onPairSelection }: {
  pair: RefreshPair; showDetails: boolean; selectionBusy: boolean; selectionDisabled: boolean; selected:boolean;
  onPairSelection:(pairId:string,enabled:boolean)=>void;
}) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const { occupancy, refresh } = pair;
  const status = refresh?.status;
  const inProgress = refresh && !refresh.finishedAt;
  const phase = status?.phase ?? 'waiting';
  const verifiedChange = status?.phase === 'changed' && status.before && status.after && status.before !== status.after;
  const pendingVerification = occupancy?.state === 'pending-verification';
  const accountRow = occupancy?.row ?? (inProgress ? refresh.row : undefined);
  const tone = phase === 'changed' || phase === 'observed' ? 'done' : phase === 'cooldown' ? 'waiting' : phase;
  const Icon = stepVisuals[tone].icon;
  const time = refresh ? new Date(refresh.finishedAt ?? refresh.startedAt) : undefined;
  const lastChecked = occupancy?.lastCheckedAt ? new Date(occupancy.lastCheckedAt) : undefined;
  const readyAt = Math.max(pair.readyAt ?? 0, status && 'readyAt' in status ? status.readyAt ?? 0 : 0);
  return <article className="refresh-entry" data-pair-row={pair.row} data-enabled={pair.enabled}>
    <label className="refresh-selection" title={pair.enabled?'取消勾选后停止新分配':'勾选后允许分配给账号'}>
      <input type="checkbox" aria-label={`配置对 ${pair.row} 允许分配给账号`} checked={selected}
        disabled={!pair.id||selectionBusy||selectionDisabled}
        onChange={event=>{if(pair.id)onPairSelection(pair.id,event.currentTarget.checked);}} />
    </label>
    <button className="message-choice" type="button" aria-expanded={open} aria-controls={detailsId} onClick={() => setOpen(value => !value)}>
      <span className="refresh-entry-line">
        {open ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronRight size={15} aria-hidden="true" />}
        <span className="refresh-subject">配置对 {pair.row}{pair.note && <span className="refresh-pair-note" title={pair.note}>{pair.note}</span>}</span>
        <span className="refresh-occupancy" data-busy={Boolean(occupancy)}>{occupancy ? '占用' : '空闲'}</span>
      </span>
      {status && time && <span className="refresh-entry-meta">
        <span className="message-status refresh-result" data-status={tone}>
          <Icon size={13} aria-hidden="true" />{verifiedChange ? 'IP 已更换' : refreshLabels[status.phase]}
        </span>
        <time dateTime={time.toISOString()}>{time.toLocaleTimeString('zh-CN', { hour12: false })} {status.phase === 'failed' ? '失败' : inProgress ? '开始' : '完成'}</time>
      </span>}
      <span className="refresh-entry-meta">
        {pendingVerification && <span className="message-status" data-status="partial">占用待核实</span>}
        {!pair.complete && <span>待补全配置</span>}
        {!pair.enabled && <span>已停用新分配</span>}
        {accountRow !== undefined && <span>账号行 {accountRow}</span>}
        {occupancy?.windowSeq && <span>窗口 #{occupancy.windowSeq}</span>}
        {occupancy?.windowId && !occupancy.windowSeq && <span className="refresh-window" title={occupancy.windowId}>窗口 {occupancy.windowId}</span>}
        {readyAt > 0 && <RefreshCountdown key={readyAt} readyAt={readyAt} />}
      </span>
    </button>
    <div id={detailsId} hidden={!open}>
      {showDetails && open && <div className="refresh-details">
        {occupancy && <>
          {occupancy.deviceName && <div>占用设备 {occupancy.deviceName}</div>}
          {occupancy.deviceId && <div>设备标识 <code>{occupancy.deviceId}</code></div>}
          {occupancy.row && <div>账号 ID {occupancy.row}</div>}
          {occupancy.windowId && <div>窗口 ID <code>{occupancy.windowId}</code></div>}
          <div>最后核实 {lastChecked
            ? <time dateTime={lastChecked.toISOString()} title={lastChecked.toISOString()}>{lastChecked.toLocaleString('zh-CN', { hour12: false })}</time>
            : '暂无记录'}</div>
          {pendingVerification && <div>等待所属设备确认窗口状态，配置暂不可用。</div>}
        </>}
        {time && refresh ? <div>{refresh.finishedAt ? '最近一次刷新' : '本次刷新'} · 账号行 {refresh.row} · <time dateTime={time.toISOString()}>{time.toLocaleString('zh-CN', { hour12: false })}</time></div> :
          <div>{pair.complete ? '暂无 IP 刷新结果' : '请在系统配置中补全 SOCKS5'}</div>}
        {status && <RefreshDetails status={status} />}
        {refresh?.resultSaveFailed && <div role="status">刷新结果未能保存</div>}
      </div>}
    </div>
  </article>;
}

function RefreshDetails({ status }: { status: RefreshEvent['status'] }) {
  if (status.phase === 'waiting') return <div>等待配置对开始本次刷新。</div>;
  const { before, after, valid, detail, elapsed } = status;
  return <>
    {valid !== undefined && <div>{valid ? '链接有效' : '链接无效'}</div>}
    {before && <div>刷新前 {before.includes(':') ? 'IPv6' : 'IPv4'} <code>{before}</code></div>}
    {after && <div>刷新后 {after.includes(':') ? 'IPv6' : 'IPv4'} <code>{after}</code></div>}
    {elapsed !== undefined && <div>用时 {elapsed} 秒</div>}
    {detail && <div>{detail}</div>}
    {status.phase === 'running' && !before && valid === undefined && <div>正在等待刷新服务响应。</div>}
    {status.phase === 'changed' && !after && <div>服务已确认刷新成功，响应未提供刷新前后的 IP。</div>}
  </>;
}

function RefreshCountdown({ readyAt }: { readyAt: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (readyAt <= Date.now()) return;
    const timer = window.setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= readyAt) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [readyAt]);
  const seconds = Math.max(0, Math.ceil((readyAt - now) / 1000));
  return seconds > 0 ? <span>{Math.floor(seconds / 60)} 分 {seconds % 60} 秒后可再次更换</span> : null;
}
