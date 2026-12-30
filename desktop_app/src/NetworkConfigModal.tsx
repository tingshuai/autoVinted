import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button, Modal } from '@mantine/core';
import { Plus, Settings, SlidersHorizontal, Trash2 } from 'lucide-react';
import type { NetworkPair } from '../src-electron/network-pair-types';
import './NetworkConfigModal.css';

type Props = {
  country: string;
  countryName: string;
  onSaved: () => void;
};

export function NetworkConfigModal({ country, countryName, onSaved }: Props) {
  const [opened, setOpened] = useState(false);
  const [pairs, setPairs] = useState<NetworkPair[]>([]);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [readAttempt, setReadAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const focusPair = useRef<string | null>(null);
  const list = useRef<HTMLDivElement>(null);

  function openConfig() {
    setLoadState('loading');
    setSaveError('');
    setReadAttempt(value => value + 1);
    setOpened(true);
  }

  useEffect(() => {
    if (!opened) return;
    let current = true;
    window.desktop.getNetworkPairs(country).then(config => {
      if (!current) return;
      setPairs(config.map(pair => ({ ...pair, id: pair.id ?? crypto.randomUUID() })));
      setLoadState('ready');
    }).catch(() => { if (current) setLoadState('error'); });
    return () => { current = false; };
  }, [opened, country, readAttempt]);

  useLayoutEffect(() => {
    if (!focusPair.current) return;
    list.current?.querySelector<HTMLInputElement>(`[data-pair-id="${CSS.escape(focusPair.current)}"] input`)?.focus();
    focusPair.current = null;
  }, [pairs]);

  function update(index: number, change: Partial<NetworkPair>) {
    setPairs(current => current.map((pair, row) => row === index ? { ...pair, ...change } : pair));
  }

  function insert(at: number) {
    const pair = { id: crypto.randomUUID(), refreshUrl: '', socks5: '', intervalMinutes: 5, note: '' };
    focusPair.current = pair.id;
    setPairs(current => [...current.slice(0, at), pair, ...current.slice(at)]);
  }

  function remove(index: number) {
    if (pairs.length < 2) return;
    focusPair.current = (pairs[index + 1] ?? pairs[index - 1]).id ?? null;
    setPairs(current => current.filter((_, row) => row !== index));
  }

  async function save() {
    setSaving(true);
    setSaveError('');
    try {
      await window.desktop.setNetworkPairs(pairs, country);
      setOpened(false);
      onSaved();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : '系统配置保存失败');
    } finally {
      setSaving(false);
    }
  }

  return <>
    <Button variant="default" leftSection={<Settings size={16} />} onClick={openConfig}>系统配置</Button>
    <Modal opened={opened} onClose={() => { if (!saving) setOpened(false); }} centered size="min(1140px, 96vw)"
    closeButtonProps={{ 'aria-label': '关闭', disabled: saving }}
    classNames={{ content: 'network-config-dialog', header: 'network-config-header', body: 'network-config-body' }}
    title={<span className="network-config-title">
      <span className="network-config-mark"><SlidersHorizontal size={22} aria-hidden="true" /></span>
      <span><strong>系统配置</strong><span className="network-config-context">{countryName} · 网络配置对{loadState === 'ready' && `（${pairs.length} 组）`}</span></span>
    </span>}>
    {loadState !== 'ready' ? <div className="network-config-feedback">
      {loadState === 'loading' ? <span role="status">正在读取系统配置…</span> : <>
        <span role="alert">系统配置读取失败，请重试。</span>
        <Button variant="default" onClick={openConfig}>重试</Button>
      </>}
    </div> : <>
      <div className="network-config-list" ref={list}>
        <table aria-label="网络配置对" className="network-config-table">
          <colgroup>
            <col className="pair-index-col" /><col className="pair-url-col" /><col />
            <col className="pair-interval-col" /><col className="pair-note-col" /><col className="pair-actions-col" />
          </colgroup>
          <thead><tr>
            <th scope="col">序号</th><th scope="col">刷新链接</th><th scope="col">SOCKS5 配置</th>
            <th scope="col">刷新间隔</th><th scope="col">配置对备注 <span className="pair-optional">选填</span></th><th scope="col">操作</th>
          </tr></thead>
          <tbody>{pairs.map((pair, index) => <tr key={pair.id} data-pair-id={pair.id}>
            <th scope="row" className="pair-index"><span aria-label={`配置对 ${index + 1}`}>{String(index + 1).padStart(2, '0')}</span></th>
            <td><label><span className="pair-field-label">刷新链接</span>
              <input aria-label="刷新链接" value={pair.refreshUrl} disabled={saving} spellCheck={false}
                placeholder="https://…" onChange={event => update(index, { refreshUrl: event.target.value })} /></label></td>
            <td><label><span className="pair-field-label">SOCKS5 配置</span>
              <input aria-label="SOCKS5 配置" value={pair.socks5} disabled={saving} spellCheck={false}
                placeholder="host:port:user:password" onChange={event => update(index, { socks5: event.target.value })} /></label></td>
            <td><label><span className="pair-field-label">刷新间隔</span><span className="pair-interval">
              <input aria-label="刷新间隔（分钟）" type="number" min={1} max={1440} value={pair.intervalMinutes || ''} disabled={saving}
                onChange={event => update(index, { intervalMinutes: Number(event.target.value) })} /><span aria-hidden="true">分钟</span>
            </span></label></td>
            <td><label><span className="pair-field-label">配置对备注（选填）</span>
              <input aria-label="配置对备注" value={pair.note ?? ''} placeholder="添加备注" disabled={saving}
                onChange={event => update(index, { note: event.target.value })} /></label></td>
            <td className="pair-actions"><div>
              <button type="button" title="在下方插入一组" aria-label={`在第 ${index + 1} 行后添加配置`} disabled={saving}
                onClick={() => insert(index + 1)}><Plus size={17} /></button>
              <button type="button" title={pairs.length === 1 ? '至少保留一组配置' : '删除这组配置'} aria-label={`删除第 ${index + 1} 行配置`}
                disabled={saving || pairs.length === 1} onClick={() => remove(index)}><Trash2 size={16} /></button>
            </div></td>
          </tr>)}</tbody>
        </table>
      </div>
      {saveError && <div className="network-config-error" role="alert">{saveError}</div>}
      <div className="network-config-footer">
        <Button variant="subtle" color="teal" leftSection={<Plus size={16} />} disabled={saving} onClick={() => insert(pairs.length)}>添加配置对</Button>
        <div><Button variant="default" disabled={saving} onClick={() => setOpened(false)}>取消</Button>
          <Button color="#246044" loading={saving} onClick={() => void save()}>保存</Button></div>
      </div>
    </>}
    </Modal>
  </>;
}
