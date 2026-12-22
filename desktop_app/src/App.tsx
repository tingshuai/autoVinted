import { useEffect, useMemo, useState } from 'react';
import './App.css';
import { FIELD_DEFINITIONS } from '../src-electron/shared';
import { Activity, Mail } from 'lucide-react';
import {
  AppShell, Alert, Badge, Button, FileButton, Group, NavLink, Paper,
  ScrollArea, Select, SimpleGrid, Stack, Table, Text, Title,
} from '@mantine/core';

type Row = { row: number; fields: Record<string, string | null>; refreshUrl: string; status: string; detail?: string; windowId?: string; windowSeq?: number };
type ImportResult = { rows: Row[]; errors: { row: number; message: string }[]; totalLines: number };
declare global {
  interface Window {
    desktop: {
      importTxt: (text: string) => Promise<ImportResult>;
      listEmailAccounts: () => Promise<{imports: {id:number;filename:string;imported_at:string;email_count:number}[];emails:{id:number;email:string;filename:string;imported_at:string}[]}>;
      importEmailFile: (filename:string, contents:string) => Promise<{imported:number}>;
      start: (rows: Row[], concurrency: number) => Promise<unknown>;
      stop: () => Promise<unknown>;
      restartWorker: () => Promise<unknown>;
      closeWindow: (id: string) => Promise<unknown>;
      onEvent: (fn: (e: any) => void) => () => void;
    };
  }
}

const fields = FIELD_DEFINITIONS;

export default function App() {
  const [rows, setRows] = useState<Row[]>([]);
  const [errors, setErrors] = useState<ImportResult['errors']>([]);
  const [queue, setQueue] = useState('idle');
  const [concurrency, setConcurrency] = useState('1');
  const [tab, setTab] = useState<'queue'|'json'>('queue');
  const [notice, setNotice] = useState('导入 TXT 后为每个账号绑定独立 IP 刷新链接。');
  const [page, setPage] = useState<'status'|'mail'>('status');
  const [mail, setMail] = useState<{imports:{id:number;filename:string;imported_at:string;email_count:number}[];emails:{id:number;email:string;filename:string;imported_at:string}[]}>({imports:[],emails:[]});
  const [dbStatus, setDbStatus] = useState('连接中');
  useEffect(() => { void window.desktop.listEmailAccounts().then(value => {setMail(value);setDbStatus('已连接');}).catch(() => setDbStatus('连接失败')); }, []);
  useEffect(() => window.desktop.onEvent(event => {
    if (event.type === 'account') setRows(current => current.map(row => row.row === event.account.row ? { ...row, ...event.account } : row));
    if (event.type === 'queue') setQueue(event.status);
    if (event.type === 'window-closed') setNotice(`窗口 ${event.windowId} 已关闭；PID 状态已复核。`);
    if (event.type === 'code-ready') setNotice(`第 ${event.row} 行收到当前邮箱匹配验证码；已关联窗口 ${event.windowId}。`);
  }), []);
  const totals = useMemo(() => rows.reduce<Record<string, number>>((a, r) => (a[r.status] = (a[r.status] ?? 0) + 1, a), {}), [rows]);
  const json = useMemo(() => rows.map(row => row.fields), [rows]);
  async function load(file: File | null) {
    if (!file) return;
    const parsed = await window.desktop.importTxt(await file.text());
    setRows(parsed.rows); setErrors(parsed.errors);
    setNotice(`读取 ${parsed.totalLines} 行：${parsed.rows.length} 行有效，${parsed.errors.length} 行错误。`);
  }
  function edit(rowNumber: number, value: string) { setRows(items => items.map(row => row.row === rowNumber ? { ...row, refreshUrl: value } : row)); }
  const running = queue === 'running' || queue === 'stopping';

  return <AppShell className="app-shell" navbar={{ width: 216, breakpoint: 0 }} padding={0}>
    <AppShell.Navbar className="rail">
      <div className="rail-brand"><img className="brand-mark" src="./auto-vinted-mark.svg" alt="" /><Text className="brand-name">AutoVinted</Text></div>
      <NavLink className="rail-link" active={page === 'status'} aria-label="工作台" label="工作台" leftSection={<Activity size={19} strokeWidth={1.9} />} onClick={() => setPage('status')} />
      <NavLink className="rail-link" active={page === 'mail'} aria-label="邮箱账号" label="邮箱账号" leftSection={<Mail size={19} strokeWidth={1.9} />} onClick={() => setPage('mail')} />
      <div className="rail-spacer" />
      <Text className="rail-footnote">LOCAL WORKSPACE</Text>
    </AppShell.Navbar>
    <AppShell.Main className="main-area">
      <Stack className="dashboard" gap="md">
        <Group className="page-header" justify="space-between" align="center" wrap="nowrap">
          <div>
            <Text className="eyebrow">BITBROWSER DESKTOP / ACCOUNT OPERATIONS</Text>
            <Title order={1}>AutoVinted</Title>
            <Text c="dimmed">{page === 'status' ? '账号调度、运行状态与系统概览' : '导入邮箱文件，集中查看并保存邮箱账号'}</Text>
          </div>
          <Paper className="worker-pill" withBorder radius="md" p="xs">
            <Group gap="xs" wrap="nowrap"><span className={`worker-dot ${queue === 'running' ? 'pulse' : ''}`} /><Text fw={600}>Worker {queue === 'running' ? '运行中' : '就绪'}</Text>
              <Button variant="subtle" size="sm" disabled={running} onClick={async () => { await window.desktop.restartWorker(); setNotice('独立 Worker 已重启。'); }}>重启 Worker</Button>
            </Group>
          </Paper>
        </Group>

        {page === 'status' ? <Alert className="notice" variant="light" color="green" title={null}>{notice}</Alert> : <Alert className="notice" variant="light" color={dbStatus === '已连接' ? 'green' : 'red'} title={null}>本地 PostgreSQL · {dbStatus} · 邮箱列表自动存档</Alert>}

        {page === 'mail' ? <>
          <Group className="toolbar" justify="space-between"><div><Title order={2}>邮箱账号</Title><Text c="dimmed">支持 TXT、CSV 等文本文件；识别到的邮箱会保存到本地数据库。</Text></div><Group gap="sm"><FileButton onChange={file => void load(file)} accept=".txt,text/plain">{props => <Button color="dark" {...props}>导入 TXT</Button>}</FileButton><Button variant="default" onClick={() => setTab(tab === 'queue' ? 'json' : 'queue')}>{tab === 'queue' ? '查看完整 JSON 映射' : '返回任务队列'}</Button><FileButton accept=".txt,.csv,.log,text/plain,text/csv" onChange={async file => { if (!file) return; try { const result=await window.desktop.importEmailFile(file.name, await file.text()); const fresh=await window.desktop.listEmailAccounts(); setMail(fresh); setDbStatus('已连接'); setNotice(`成功存档 ${result.imported} 个邮箱。`); } catch(error) {setNotice(error instanceof Error ? error.message : '导入失败');setDbStatus('连接失败');} }}>{props=><Button variant="default" {...props}>导入邮箱文件</Button>}</FileButton></Group></Group>
          {tab === 'json' && <Paper className="panel" withBorder radius="lg"><Group className="panel-head" justify="space-between"><Title order={2}>结构化字段映射</Title><Text className="count">{fields.length} FIELDS</Text></Group><ScrollArea className="table-scroll"><Table className="accounts-table" verticalSpacing="xs" horizontalSpacing="sm"><Table.Thead><Table.Tr><Table.Th>数据库字段</Table.Th><Table.Th>中文名称</Table.Th></Table.Tr></Table.Thead><Table.Tbody>{fields.map(field => <Table.Tr key={field.key}><Table.Td>{field.key}</Table.Td><Table.Td>{field.label}</Table.Td></Table.Tr>)}</Table.Tbody></Table></ScrollArea><ScrollArea className="json-scroll"><pre className="json">{JSON.stringify(json.length ? json : [Object.fromEntries(fields.map(f => [f.key, null]))], null, 2)}</pre></ScrollArea></Paper>}
          <SimpleGrid className="metrics" cols={3} spacing="sm"><Metric label="邮箱总数" value={mail.emails.length} tone="green"/><Metric label="导入批次" value={mail.imports.length}/><Metric label="数据库" value={dbStatus === '已连接' ? 1 : 0}/></SimpleGrid>
          <Paper className="panel" withBorder radius="lg"><Group className="panel-head" justify="space-between"><div><Title order={2}>邮箱列表</Title><Text c="dimmed">邮箱内容及导入来源保存在本机 Docker PostgreSQL。</Text></div><Text className="count">{mail.emails.length} EMAILS</Text></Group><ScrollArea className="table-scroll"><Table className="accounts-table" verticalSpacing="md" horizontalSpacing="lg" highlightOnHover><Table.Thead><Table.Tr><Table.Th>序号</Table.Th><Table.Th>邮箱地址</Table.Th><Table.Th>来源文件</Table.Th><Table.Th>导入时间</Table.Th></Table.Tr></Table.Thead><Table.Tbody>{mail.emails.map((item,index)=><Table.Tr key={item.id}><Table.Td>{index+1}</Table.Td><Table.Td fw={600}>{item.email}</Table.Td><Table.Td>{item.filename}</Table.Td><Table.Td>{new Date(item.imported_at).toLocaleString()}</Table.Td></Table.Tr>)}{!mail.emails.length&&<Table.Tr><Table.Td colSpan={4} className="empty">导入邮箱文件后，邮箱账号会显示在这里并存入数据库。</Table.Td></Table.Tr>}</Table.Tbody></Table></ScrollArea></Paper>
        </> : <>

        <Group className="toolbar" justify="flex-end" wrap="nowrap" gap="sm">
          <Group gap="sm" wrap="nowrap">
            <Select aria-label="并发上限" label="并发上限" value={concurrency} onChange={value => value && setConcurrency(value)} data={[1,2,3,4,5,6,7,8].map(n => String(n))} allowDeselect={false} w={112} />
            <Button variant="default" disabled={running || !rows.length} onClick={() => void window.desktop.start(rows, Number(concurrency))}>启动队列</Button>
            <Button color="red" variant="light" disabled={queue !== 'running'} onClick={() => void window.desktop.stop()}>停止调度</Button>
          </Group>
        </Group>

        <SimpleGrid className="metrics" cols={5} spacing="sm">
          <Metric label="账号总数" value={rows.length} tone="green" />
          <Metric label="等待处理" value={totals['待处理'] ?? 0} />
          <Metric label="执行中" value={rows.filter(x => /中$/.test(x.status)).length} />
          <Metric label="成功 / 暂停" value={(totals['成功'] ?? 0) + (totals['等待人工指示'] ?? 0)} />
          <Metric label="失败 / 解析错误" value={(totals['失败'] ?? 0) + errors.length} tone="red" />
        </SimpleGrid>

        <Paper className="panel" withBorder radius="lg">
          <Group className="panel-head" justify="space-between" align="center">
            <div><Title order={2}>{tab === 'queue' ? '账号任务' : '结构化字段映射'}</Title><Text c="dimmed">{tab === 'queue' ? 'IP 刷新链接按账号单独绑定，任务详情持续更新。' : 'JSON 使用稳定英文字段；此映射表决定界面显示的中文名称。'}</Text></div>
            <Text className="count">{tab === 'queue' ? `${rows.length} ACCOUNTS` : `${fields.length} FIELDS`}</Text>
          </Group>
          {tab === 'queue' ? <ScrollArea className="table-scroll" type="auto" scrollbarSize={10}>
            <Table className="accounts-table" verticalSpacing="md" horizontalSpacing="sm" highlightOnHover>
              <Table.Thead><Table.Tr><Table.Th>行</Table.Th><Table.Th>邮箱账号</Table.Th><Table.Th>IP 刷新链接</Table.Th><Table.Th>当前状态</Table.Th><Table.Th>BitBrowser 窗口</Table.Th><Table.Th>执行详情</Table.Th><Table.Th>恢复 / 回收</Table.Th></Table.Tr></Table.Thead>
              <Table.Tbody>{rows.map(row => <Table.Tr key={row.row}>
                <Table.Td className="row-num">{row.row}</Table.Td>
                <Table.Td><Text fw={600}>{row.fields['shop_email']}</Text><Text size="sm" c="dimmed">2FA {row.fields['two_factor_auth'] ? '已导入' : '未提供'}</Text></Table.Td>
                <Table.Td><input className="url-input" value={row.refreshUrl} onChange={e => edit(row.row, e.target.value)} placeholder="https://…（仅本账号）" /></Table.Td>
                <Table.Td><Badge variant="light" color={row.status === '失败' ? 'red' : row.status === '等待人工指示' ? 'yellow' : row.status.includes('已') ? 'green' : 'gray'}>{row.status}</Badge></Table.Td>
                <Table.Td>{row.windowId ? <><Text fw={600}>#{row.windowSeq || '—'}</Text><Text size="sm" c="dimmed">{row.windowId}</Text></> : '—'}</Table.Td>
                <Table.Td className="detail">{row.detail ?? '等待调度'}</Table.Td>
                <Table.Td>{row.status === '失败' && <Button variant="subtle" size="sm" disabled={running} onClick={() => { setRows(current => current.map(item => item.row === row.row ? { ...item, status: '待处理', detail: undefined } : item)); void window.desktop.start([{ ...row, status: '待处理', detail: undefined }], 1); }}>重试</Button>}{row.windowId && <Button variant="subtle" size="sm" onClick={() => void window.desktop.closeWindow(row.windowId!)}>关闭</Button>}</Table.Td>
              </Table.Tr>)}{!rows.length && <Table.Tr><Table.Td colSpan={7} className="empty">选择 TXT 文件，预览有效行和错误位置。</Table.Td></Table.Tr>}</Table.Tbody>
            </Table>
          </ScrollArea> : <>
            <Table className="accounts-table" verticalSpacing="xs" horizontalSpacing="sm">
              <Table.Thead><Table.Tr><Table.Th>数据库字段</Table.Th><Table.Th>中文名称</Table.Th></Table.Tr></Table.Thead>
              <Table.Tbody>{fields.map(field => <Table.Tr key={field.key}><Table.Td>{field.key}</Table.Td><Table.Td>{field.label}</Table.Td></Table.Tr>)}</Table.Tbody>
            </Table>
            <ScrollArea className="json-scroll"><pre className="json">{JSON.stringify(json.length ? json : [Object.fromEntries(fields.map(f => [f.key, null]))], null, 2)}</pre></ScrollArea>
          </>}
        </Paper>

        {errors.length > 0 && <Paper className="errors" withBorder radius="md" p="md"><Title order={3}>解析错误 <Badge color="red">{errors.length}</Badge></Title>{errors.map(e => <Text key={e.row} mt="xs"><Text span fw={700} c="red">第 {e.row} 行</Text>　{e.message}</Text>)}</Paper>}
        </>}
        <Group className="footer" justify="space-between"><Text>LOCAL WORKER · {dbStatus === '已连接' ? 'POSTGRESQL READY' : 'LOCAL DATABASE'}</Text><Text>{page === 'status' ? 'WORKSPACE' : 'EMAIL ARCHIVE'}</Text></Group>
      </Stack>
    </AppShell.Main>
  </AppShell>;
}

function Metric({ label, value, tone = '' }: { label: string; value: number; tone?: string }) {
  return <Paper className={`metric ${tone}`} withBorder radius="md" p="md"><Text c="dimmed">{label}</Text><Title order={2}>{value}</Title></Paper>;
}
