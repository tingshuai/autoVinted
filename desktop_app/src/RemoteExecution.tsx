import { useEffect, useRef, useState } from 'react';
import { Badge, Button, Group, Modal, NavLink, Paper, Stack, Switch, Text } from '@mantine/core';
import { Radio } from 'lucide-react';
import type { RemoteExecutionStatus } from '../src-electron/remote-control-types';

const connectionLabels: Record<RemoteExecutionStatus['state'], string> = {
  disabled: '已关闭', connecting: '连接中', ready: '已连接', offline: '离线',
};
const phaseLabels: Record<string, string> = {
  dispatch: '等待派发', prepare: '准备', 'task-one': '任务一', 'task-two': '任务二',
  'task-three': '任务三', registration: '注册', 'email-verification': '邮箱验证',
  appeal: '申诉', 'network-cleanup': '网络收尾', finished: '已结束',
};
const batchLabels: Record<string, string> = {
  pending: '待领取', queued: '待领取', running: '派发中', paused: '已暂停',
  completed: '已结束', finished: '已结束', cancelled: '已取消', interrupted: '待核实',
};
const wrap = { overflowWrap: 'anywhere' } as const;

export function RemoteExecution() {
  const [opened, setOpened] = useState(false);
  const [status, setStatus] = useState<RemoteExecutionStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(false);
  const loading = useRef(false);
  const changing = useRef(false);
  const revision = useRef(0);

  async function refresh() {
    if (loading.current || changing.current) return;
    loading.current = true;
    const startedAt = revision.current;
    try {
      const next = await window.desktop.remoteExecutionStatus();
      if (mounted.current && startedAt === revision.current) {
        setStatus(next);
        setError('');
      }
    } catch {
      if (mounted.current && startedAt === revision.current) setError('无法读取远程执行状态，请稍后重试。');
    } finally { loading.current = false; }
  }

  useEffect(() => {
    mounted.current = true;
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 5000);
    return () => { mounted.current = false; window.clearInterval(timer); };
  }, []);

  async function changeEnabled(enabled: boolean) {
    if (changing.current) return;
    changing.current = true;
    revision.current++;
    setBusy(true);
    setError('');
    try {
      const next = await window.desktop.setRemoteExecution(enabled);
      if (mounted.current) setStatus(next);
    } catch {
      if (mounted.current) setError('未能保存远程执行设置，请重试。');
    } finally {
      changing.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const label = status ? connectionLabels[status.state] : '读取中';
  const connectedAt = status?.lastConnectedAt && Number.isFinite(Date.parse(status.lastConnectedAt))
    ? new Date(status.lastConnectedAt).toLocaleString('zh-CN', { hour12: false }) : '尚未连接';

  return <>
    <NavLink className="rail-link" label="远程执行" leftSection={<Radio size={19} />}
      rightSection={<Text size="13px" c="inherit">{label}</Text>}
      onClick={() => { setOpened(true); void refresh(); }} />
    <Modal opened={opened} onClose={() => setOpened(false)} title="远程执行" centered size={620}
      styles={{ title: { fontSize: 16, fontWeight: 600 }, body: { fontSize: 13 } }}>
      <Stack gap="md">
        <Switch label="允许 ChatGPT 下达任务" checked={status?.enabled ?? false}
          disabled={busy || !status} onChange={event => { void changeEnabled(event.currentTarget.checked); }}
          styles={{ label: { fontSize: 14 }, description: { fontSize: 13 } }}
          description="开启后，本机可领取分配给它的远程任务。关闭后停止领取新任务，已启动任务继续执行和收尾。" />
        <Paper withBorder p="md">
          <Stack gap="xs">
            <Group justify="space-between">
              <Text size="14px" fw={600}>本机执行器</Text>
              <Badge color={status?.state === 'ready' ? 'green' : status?.state === 'offline' ? 'orange' : 'gray'}
                styles={{ label: { fontSize: 13 } }}>{label}</Badge>
            </Group>
            <Text size="13px" c="dimmed" style={wrap}>设备编号：{status?.deviceId || '正在读取'}</Text>
            <Text size="13px" c="dimmed">最近连接：{connectedAt}</Text>
            <Text size="13px" c="dimmed">绑定状态：{status?.registered ? '已绑定线上账号' : '尚未绑定'}</Text>
          </Stack>
        </Paper>
        <Text size="13px" c="dimmed">
          请保持本机 AutoVinted 已登录并运行，执行所需客户端和手机保持连接。远程任务沿用本机的业务流程及设备支持范围。
        </Text>
        <Stack gap="xs">
          <Group justify="space-between">
            <Text size="14px" fw={600}>当前远程任务</Text>
            <Button variant="subtle" size="sm" disabled={busy} styles={{ label: { fontSize: 13 } }}
              onClick={() => { void refresh(); }}>刷新</Button>
          </Group>
          {status?.activeItems.length ? status.activeItems.map(item => <Paper key={item.itemId} withBorder p="sm">
            <Stack gap={5}>
              <Group gap="sm">
                <Badge variant="light" styles={{ label: { fontSize: 13 } }}>来源 ChatGPT</Badge>
                <Text size="13px" fw={600}>账号 #{item.accountId} · {item.country} · {item.route === 'ios' ? 'iOS' : '比特'}</Text>
              </Group>
              <Text size="13px">{phaseLabels[item.phase] ?? item.phase}</Text>
              <Text size="13px" c="dimmed" style={wrap}>批次：{item.batchId}</Text>
            </Stack>
          </Paper>) : <Text size="13px" c="dimmed">当前没有已领取的远程任务。</Text>}
        </Stack>
        {!!status?.batches?.length && <Stack gap="xs">
          <Text size="14px" fw={600}>关联批次</Text>
          {status.batches.map(batch => <Paper key={batch.id} withBorder p="sm">
            <Text size="13px">{batch.country} · {batch.route === 'ios' ? 'iOS' : '比特'} · {batchLabels[batch.status] ?? batch.status}</Text>
            <Text size="13px" c="dimmed" style={wrap}>{batch.id}</Text>
          </Paper>)}
        </Stack>}
        {(error || status?.error) && <Text size="13px" c="red" role="alert" style={wrap}>{error || status?.error}</Text>}
      </Stack>
    </Modal>
  </>;
}
