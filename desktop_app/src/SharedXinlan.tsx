import { useEffect, useRef, useState } from 'react';
import { Badge, Button, Group, Modal, NavLink, Paper, Stack, Switch, Text, TextInput } from '@mantine/core';
import { Mail } from 'lucide-react';
import type { SharedXinlanProfile } from '../src-electron/shared-xinlan-types';
import './SharedXinlan.css';

const healthLabels: Record<SharedXinlanProfile['health'], string> = {
  available: '可用', offline: '客户端离线', authorization_error: '授权异常', unknown: '待核实',
};
const errorText = (error: unknown) => error instanceof Error
  ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '无法读取共享心蓝，请重试。';
const checkedTime = (value: string | null) => {
  const time = value && Date.parse(value);
  return time && Number.isFinite(time) ? new Date(time).toLocaleString() : '尚未核实';
};

export function SharedXinlan() {
  const [opened, setOpened] = useState(false);
  const [profiles, setProfiles] = useState<SharedXinlanProfile[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [name, setName] = useState('');
  const [rename, setRename] = useState<{ id: string; name: string } | null>(null);
  const reading = useRef(false);
  const mutating = useRef(false);
  const mounted = useRef(true);
  const visible = useRef(false);
  visible.current = opened;

  async function refresh(initial = false) {
    if (reading.current || mutating.current) return;
    reading.current = true;
    if (initial) setLoading(true);
    try {
      const response = await window.desktop.listSharedXinlan();
      if (mounted.current && visible.current && !mutating.current) {
        setProfiles(response.profiles);
        setError('');
      }
    } catch (reason) {
      if (mounted.current && visible.current) setError(errorText(reason));
    } finally {
      reading.current = false;
      if (mounted.current) setLoading(false);
    }
  }

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (!opened) return;
    void refresh(true);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, 10000);
    return () => window.clearInterval(timer);
  }, [opened]);

  async function change(key: string, operation: () => Promise<{ profile: SharedXinlanProfile }>, success: string) {
    if (mutating.current) return;
    mutating.current = true;
    setBusy(key);
    setError('');
    setNotice('');
    try {
      const { profile } = await operation();
      if (!mounted.current) return;
      setProfiles(current => [...current.filter(item => item.id !== profile.id), profile]);
      setNotice((key === 'connect' || key.startsWith('reconnect:')) && profile.health !== 'available'
        ? `共享配置已保存，当前${healthLabels[profile.health]}。${profile.failureReason ?? ''}` : success);
      if (key === 'connect') setName('');
      if (key.startsWith('rename:')) setRename(null);
    } catch (reason) {
      if (mounted.current) setError(errorText(reason));
    } finally {
      mutating.current = false;
      if (mounted.current) setBusy('');
    }
  }

  return <>
    <NavLink className="rail-link" label="共享心蓝" aria-label="共享心蓝" leftSection={<Mail size={19} />}
      onClick={() => setOpened(true)} />
    <Modal opened={opened} onClose={() => setOpened(false)} title="共享心蓝" centered size="min(760px, 95vw)"
      classNames={{ body: 'shared-xinlan' }}>
      <Stack gap="md">
        <Text>连接一次，所有已登录 AutoVinted 的电脑都可使用。任务会自动选择已启用且可用的心蓝。</Text>
        <Paper withBorder p="md" radius="md">
          <Stack gap="sm">
            <Text fw={600}>添加共享心蓝</Text>
            <Text c="dimmed">在已经登录心蓝的 Windows 电脑上连接，应用会自动读取授权并核实可用区域。</Text>
            <TextInput label="名称（可选）" placeholder="便于区分多个心蓝账号" maxLength={100} value={name}
              disabled={!!busy} onChange={event => setName(event.currentTarget.value)} />
            <Group justify="flex-end">
              <Button loading={busy === 'connect'} disabled={!!busy && busy !== 'connect'}
                onClick={() => void change('connect', () => window.desktop.connectSharedXinlan({ name: name.trim() || undefined }), '心蓝已共享，其他电脑可直接使用。')}>连接并共享心蓝</Button>
            </Group>
          </Stack>
        </Paper>
        {loading && <Text role="status">正在读取共享配置…</Text>}
        {error && <Text role="alert" c="red">{error}</Text>}
        {notice && <Text role="status" c="green">{notice}</Text>}
        <Group justify="space-between"><Text fw={600}>共享账号 · {profiles.length}</Text>
          <Button variant="subtle" loading={loading} disabled={!!busy} onClick={() => void refresh(true)}>刷新列表</Button></Group>
        {!loading && !profiles.length && <Text c="dimmed">暂无共享心蓝。连接后，其他电脑无需安装心蓝即可使用。</Text>}
        {profiles.map(profile => <Paper key={profile.id} withBorder radius="md" p="md" className="shared-xinlan-card">
          <Stack gap="sm">
            <Group justify="space-between" align="start">
              <Group gap="sm"><Text fw={600}>{profile.name}</Text>
                <Badge color={profile.health === 'available' ? 'green' : profile.health === 'unknown' ? 'gray' : 'red'}>{healthLabels[profile.health]}</Badge></Group>
              <Switch label={profile.enabled ? '已启用' : '已停用'} aria-label={`${profile.name} 启用`} checked={profile.enabled} disabled={!!busy}
                onChange={event => { const enabled = event.currentTarget.checked; void change(`toggle:${profile.id}`, () => window.desktop.updateSharedXinlan(profile.id, { enabled }), enabled ? '已启用，后续任务可自动使用。' : '已停用，不再分配新任务。'); }} />
            </Group>
            <div className="shared-xinlan-metadata">
              <span>区域：{profile.region === 'hongkong' ? '香港' : '内地'}</span>
              <span>当日已用：{profile.used ?? '—'} / {profile.limit ?? '—'}</span>
              <span>最近核实：{checkedTime(profile.lastCheckedAt)}</span>
            </div>
            {profile.failureReason && <Text c="red">{profile.failureReason}</Text>}
            {rename?.id === profile.id ? <Group align="end" className="shared-xinlan-rename">
              <TextInput label="名称" value={rename.name} maxLength={100} disabled={!!busy}
                onChange={event => setRename({ id: profile.id, name: event.currentTarget.value })} />
              <Button loading={busy === `rename:${profile.id}`} disabled={!!busy || !rename.name.trim()}
                onClick={() => void change(`rename:${profile.id}`, () => window.desktop.updateSharedXinlan(profile.id, { name: rename.name.trim() }), '名称已更新。')}>保存</Button>
              <Button variant="subtle" disabled={!!busy} onClick={() => setRename(null)}>取消</Button>
            </Group> : <Group gap="xs">
              <Button variant="default" loading={busy === `check:${profile.id}`} disabled={!!busy && busy !== `check:${profile.id}`}
                onClick={() => void change(`check:${profile.id}`, () => window.desktop.checkSharedXinlan(profile.id), '已更新实际可用状态。')}>检测可用性</Button>
              <Button variant="default" loading={busy === `reconnect:${profile.id}`} disabled={!!busy && busy !== `reconnect:${profile.id}`}
                onClick={() => void change(`reconnect:${profile.id}`, () => window.desktop.connectSharedXinlan({ profileId: profile.id }), '已更新原共享配置的心蓝授权。')}>重新连接心蓝</Button>
              <Button variant="subtle" disabled={!!busy} onClick={() => setRename({ id: profile.id, name: profile.name })}>重命名</Button>
            </Group>}
          </Stack>
        </Paper>)}
        <Text c="dimmed">换电脑登录后，先等待自动恢复。仅在授权确实变化时，在新电脑对原配置点击「重新连接心蓝」。</Text>
      </Stack>
    </Modal>
  </>;
}
