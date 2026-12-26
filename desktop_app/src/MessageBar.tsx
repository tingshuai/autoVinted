import { useRef, useState, type PointerEvent } from 'react';
import { Activity, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Circle, Grip, LoaderCircle, Minus, PanelBottom, PanelLeft, PanelRight, TriangleAlert, X } from 'lucide-react';
import type { ImportStepStatus } from '../src-electron/import-progress';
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

export function MessageBar({ messages, dock, expanded, onDock, onToggle }: {
  messages: SystemMessage[];
  dock: Dock;
  expanded: boolean;
  onDock: (dock: Dock) => void;
  onToggle: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const origin = useRef<{ x: number; y: number } | null>(null);
  const [drag, setDrag] = useState<{ target: Dock; x: number; y: number } | null>(null);
  const [selection, setSelection] = useState<{ latest: string; id: string } | null>(null);
  const latest = messages[0];
  const active = (selection && selection.latest === latest?.id ? messages.find(message => message.id === selection.id) : undefined) ?? latest;
  const count = messages.filter(message => message.status === 'running').length;
  const latestVisual = latest ? stepVisuals[latest.status] : undefined;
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
        {count > 0 && <span className="message-count" aria-label={`${count} 项正在执行`}>{count}</span>}
        {!expanded && count === 0 && latestVisual && <span className="message-step-icon"
          data-status={latest.status} title={latestVisual.label} role="img" aria-label={latestVisual.label}><latestVisual.icon size={14} /></span>}
        <span className="message-toggle-icon">{expanded ? <CollapseIcon size={16} /> : <ExpandIcon size={16} />}</span>
      </button>
      {expanded && <div className="message-docks">
        {docks.map(({ id, label, icon: Icon }) => <button key={id} type="button" className="message-icon-button"
          title={label} aria-label={label} aria-pressed={dock === id} onClick={() => onDock(id)}><Icon size={16} /></button>)}
      </div>}
    </header>
    <div id="message-content" className="message-content" hidden={!expanded}>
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
      </> : <p className="message-empty">暂无执行记录</p>}
    </div>
    {drag && <>
      <span className="message-dock-preview" data-target={drag.target} aria-hidden="true" />
      <span className="message-drag-label" aria-hidden="true" style={{ left: drag.x, top: drag.y }}>
        <Grip size={16} />{docks.find(candidate => candidate.id === drag.target)?.label}
      </span>
    </>}
  </aside>;
}
