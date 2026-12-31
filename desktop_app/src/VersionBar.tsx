import { useCallback, useEffect, useRef, useState } from 'react';
import { Popover } from '@mantine/core';
import { X } from 'lucide-react';
import type { UpdateBridge, UpdateState } from '../src-electron/update-types';
import './VersionBar.css';

type Command = 'getUpdateState' | 'checkUpdate' | 'startUpdate' | 'deferUpdate';

function versionText(version?: string) {
  return version ? `v${version}` : '…';
}

function describe(state: UpdateState) {
  const version = versionText(state.targetVersion);
  switch (state.phase) {
    case 'idle': return '可手动检查新版本。';
    case 'checking': return '正在检查正式版更新…';
    case 'current': return '已是最新版本。';
    case 'available': return `可更新至 ${version}。下载完成并等当前任务收尾后，应用会自动重启。`;
    case 'downloading': return `正在下载 ${version}。当前任务可继续运行，安装完成后自动重启。`;
    case 'waiting': return `${version} 已下载。下列任务结束后将开始安装，也可以稍后安装。`;
    case 'deferred': return `${version} 已下载，可在方便时继续安装。`;
    case 'installing': return '主窗口即将关闭。安装进度会显示在独立的更新窗口中，新版将自动打开。';
    case 'updated': return `已更新至 ${versionText(state.currentVersion)}。`;
    case 'error': return state.checkError ? '检查更新失败。' : '更新失败。';
  }
}

function railText(state: UpdateState) {
  switch (state.phase) {
    case 'downloading': return `正在下载 ${versionText(state.targetVersion)} · ${Math.round(state.percent ?? 0)}%`;
    case 'waiting': return '正在等待任务收尾';
    case 'installing':
      if (state.installStep === 'verifying') return '正在校验安装包';
      if (state.installStep === 'preparing') return '正在保存任务队列';
      return '正在打开更新窗口';
    case 'deferred': return '更新已就绪';
    case 'updated': return `已更新至 ${versionText(state.currentVersion)}`;
    case 'error': if (!state.checkError) return '更新失败';
  }
  return `当前版本 ${versionText(state.currentVersion)}`;
}

export function VersionBar() {
  const [state, setState] = useState<UpdateState>();
  const [opened, setOpened] = useState(false);
  const [ipcError, setIpcError] = useState('');
  const [busy, setBusy] = useState<Command>();
  const executing = useRef<Command | undefined>(undefined);
  const receive = useCallback((next: UpdateState) => {
    setState(previous => previous && previous.revision > next.revision ? previous : next);
    setIpcError('');
  }, []);

  useEffect(() => {
    let mounted = true;
    const bridge: UpdateBridge = window.desktop;
    const unsubscribe = bridge.onUpdateState?.(snapshot => { if (mounted) receive(snapshot); });
    void Promise.resolve().then(() => bridge.getUpdateState()).then(snapshot => { if (mounted) receive(snapshot); })
      .catch(() => { if (mounted) setIpcError('无法读取更新状态。'); });
    return () => { mounted = false; unsubscribe?.(); };
  }, [receive]);

  async function run(command: Command) {
    if (executing.current) return;
    executing.current = command;
    setBusy(command);
    if (command === 'startUpdate') setOpened(true);
    try {
      receive(await window.desktop[command]());
    } catch (error) {
      setIpcError(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '更新服务暂时不可用。');
      setOpened(true);
    } finally {
      executing.current = undefined;
      setBusy(undefined);
    }
  }

  const phase = state?.phase;
  const checkError = phase === 'error' && state?.checkError;
  const railAction = phase === 'available' ? '更新' : phase === 'deferred' ? '安装'
    : phase === 'error' && !checkError ? '重试' : phase === 'waiting' ? '详情' : undefined;
  const primaryLabel = phase === 'available' ? '立即更新' : phase === 'deferred' ? '继续安装'
    : phase === 'error' ? '重试' : phase === 'checking' ? '正在检查…' : '检查更新';
  const canCheck = !state || ['idle', 'current', 'checking', 'updated'].includes(state.phase) || checkError;
  const percent = Math.round(Math.max(0, Math.min(100, state?.percent ?? 0)));
  const summary = state ? railText(state) : ipcError ? '版本信息不可用' : '正在读取版本';
  return <div className="version-rail" data-phase={phase} aria-label="版本与更新">
    <Popover opened={opened} onChange={setOpened} position="right-end" offset={12} width={320}
      shadow="md" radius="md" trapFocus returnFocus withArrow>
      <Popover.Target>
        <button type="button" className="version-summary" onClick={() => setOpened(value => !value)}
          title={`${summary} · 查看版本详情`} aria-label={`${summary}，查看版本详情`}>
          {summary}
        </button>
      </Popover.Target>
      <Popover.Dropdown className="version-details" aria-label="版本详情">
        <div className="version-heading">
          <h3>版本与更新</h3>
          <button type="button" className="version-close" onClick={() => setOpened(false)} aria-label="关闭版本详情"><X size={16} /></button>
        </div>
        {state && <p className="version-installed">当前版本 <strong>{versionText(state.currentVersion)}</strong></p>}
        {phase === 'installing' && <div className="version-install-status" role="status">
          <strong>{summary}</strong>
          <progress aria-label={summary} />
        </div>}
        <p role={phase === 'installing' ? undefined : 'status'}>{state ? describe(state) : '正在读取版本信息…'}</p>
        {state?.message && <p className="version-message">{state.message}</p>}
        {ipcError && <p role="alert" className="version-message">{ipcError}</p>}
        {phase === 'waiting' && !!state?.blockers?.length && <ul className="version-blockers">
          {state.blockers.map((blocker, index) => <li key={index}>{blocker}</li>)}
        </ul>}
        {phase === 'downloading' && <div className="version-download"><progress value={percent} max={100} aria-label="下载进度" /><span>{percent}%</span></div>}
        {(canCheck || railAction) && <div className="version-actions">
          {phase === 'waiting'
            ? <button type="button" disabled={!!busy} onClick={() => void run('deferUpdate')}>稍后安装</button>
            : <button type="button" disabled={!!busy || phase === 'checking'} onClick={() =>
                void run(!state ? 'getUpdateState' : canCheck ? 'checkUpdate' : 'startUpdate')}>{!state ? '重新读取' : primaryLabel}</button>}
        </div>}
      </Popover.Dropdown>
    </Popover>
    {railAction && <button type="button" className="version-action" disabled={!!busy}
      title={phase === 'available' ? `更新至 ${versionText(state?.targetVersion)}，任务收尾后自动重启` : undefined}
      onClick={() => phase === 'waiting' ? setOpened(true) : void run('startUpdate')}>{railAction}</button>}
    {phase === 'downloading' && <progress className="version-track" value={percent} max={100} aria-label="更新下载进度" />}
  </div>;
}
