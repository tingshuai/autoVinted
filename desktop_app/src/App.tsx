import { Fragment, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import './App.css';
import type { NetworkAvailability, NetworkPair } from '../src-electron/network-pair-types';
import type { WindowsClient } from '../src-electron/windows-clients';
import { canAutomaticallyStartRegistration, classifyRegistrationRetry } from '../src-electron/registration-retry';
import { canContinueIosEmailVerification } from '../src-electron/ios-verification-eligibility';
import { FIELD_DEFINITIONS } from '../src-electron/shared';
import { emailImportExtensions, emailImportFileType, EmailImportFormatError, validateEmailImport } from '../src-electron/email-import-format';
import { importSteps, type ImportProgress, type ImportResult } from '../src-electron/import-progress';
import type { SharedXinlanBridge } from '../src-electron/shared-xinlan-types';
import { SharedXinlan } from './SharedXinlan';
import { MessageBar, type Dock, type MessageTab, type SystemMessage } from './MessageBar';
import type { IosDeviceInventory, IosInspectionReceipt } from '../src-electron/ios-devices';
import { useIosDevices } from './IosDevices';
import { VersionBar } from './VersionBar';
import { NetworkConfigModal } from './NetworkConfigModal';
import type { UpdateBridge } from '../src-electron/update-types';
import { sortRemarkEntriesNewestFirst } from './remark-order';
import { Activity, CalendarDays, ChevronDown, CircleCheck, CircleX, FileUp, Layers, Link, Mail, Monitor, RefreshCw, Settings } from 'lucide-react';
import {
  AppShell, Badge, Button, Checkbox, CloseButton, FileButton, Group, NavLink, Notification, Paper, Switch,
  Menu, Modal, PasswordInput, Portal, ScrollArea, SegmentedControl, Select, SimpleGrid, Stack, Table, Text, TextInput, Title, Tooltip,
} from '@mantine/core';
import { DatePickerInput } from '@mantine/dates';

type Row = {
  row: number | string;
  route?: 'bit' | 'ios';
  runId?: string;
  fields: Record<string, string | null>;
  refreshUrl: string;
  status: string;
  detail?: string;
  launchAccount?: boolean;
  windowId?: string;
  windowSeq?: number;
  recordingStatus?: 'failed' | 'saved';
  recordingDetail?: string;
  cleanupStatus?: 'closed' | 'skipped' | 'failed' | 'kept' | 'deleted';
  cleanupDetail?: string;
};
type ServiceHealth = {
  worker?: { state: 'ready' | 'unavailable'; detail?: string };
  recorder: { state: 'ready' | 'unavailable'; detail?: string };
  online: { state: 'ready' | 'unavailable' | 'local'; detail?: string };
};
const cleanupLabels: Record<NonNullable<Row['cleanupStatus']>, string> = {
  closed: '已关闭', skipped: '无需关闭', failed: '关闭失败', kept: '已保留',
  deleted: '已删除并解绑',
};

function ServiceIndicator({ name, health }: { name: string; health?: ServiceHealth[keyof ServiceHealth] }) {
  const labels = { ready: '就绪', unavailable: '不可用', local: '本地模式' };
  return <span className="service-indicator" data-state={health?.state ?? 'checking'} title={health?.detail}>
    <span className="worker-dot" aria-hidden="true" />{name} {health ? labels[health.state] : '检查中'}
  </span>;
}

function TaskDetails({ row }: { row: Row }) {
  return <>
    <div>{row.detail ?? (['待处理', '待执行'].includes(row.status) ? '等待调度' : '—')}</div>
    {row.recordingStatus && <div className="task-outcome" data-failed={row.recordingStatus === 'failed'}>
      <strong>证据</strong> {row.recordingStatus === 'saved' ? '已保存' : '保存失败'}
      {row.recordingDetail && <span> · {row.recordingDetail}</span>}
    </div>}
    {row.cleanupStatus && <div className="task-outcome" data-failed={row.cleanupStatus === 'failed'}>
      <strong>窗口</strong> {cleanupLabels[row.cleanupStatus]}
      {row.cleanupDetail && <span> · {row.cleanupDetail}</span>}
    </div>}
  </>;
}

const emptyNetwork: NetworkAvailability = { total: 0, free: 0, occupiedAccounts: [], blockedAccounts: [], refreshPairs: [] };
const rowSelectionExclusions = 'button, a, input, label, select, textarea, summary, [contenteditable], [role="button"], [role="link"], [role="checkbox"], [role="switch"], [data-row-selection-ignore]';
function formatRemarkLines(value: string) {
  return value.split('\n').map((line, index) => {
    const match = line.match(/^(\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\])(.*)$/);
    return <span className="remark-line" key={index}>{match ? <><strong className="remark-timestamp">{match[1]}</strong>{match[2]}</> : line}</span>;
  });
}
function RemarkCell({ value }: { value?: string | null }) {
  if (!value?.trim()) return '—';
  const ordered = sortRemarkEntriesNewestFirst(value);
  return <Tooltip label={formatRemarkLines(ordered)} multiline maw={480} withArrow withinPortal interactive closeDelay={250} events={{ hover: true, focus: true, touch: false }} classNames={{ tooltip: 'remark-tooltip' }} styles={{ tooltip: { fontSize: 13, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 'min(60vh, 480px)', overflowY: 'auto' } }}><span className="mail-remark" tabIndex={0} data-row-selection-ignore>{ordered}</span></Tooltip>;
}
const shopStatusColors: Readonly<Record<string, string>> = {
  '未注册': 'gray',
  '已注册': 'cyan',
  '正常': 'green',
  '复查正常': 'green',
  '已封禁': 'red',
  '已申诉': 'blue',
  '注册失败': 'orange',
  '待验证邮箱': 'yellow',
  '验证邮箱失败': 'red',
  '待验证手机号': 'teal',
  '待验证身份ID': 'grape',
  '未核实': 'yellow',
  '未知': 'violet',
  'session blocked': 'red',
};

declare global {
  interface Window {
    desktop: UpdateBridge & SharedXinlanBridge & {
      getWindowsClients: () => Promise<Partial<Record<WindowsClient, string>>>;
      pickWindowsClient: (client: WindowsClient) => Promise<Partial<Record<WindowsClient, string>>>;
      resetWindowsClient: (client: WindowsClient) => Promise<Partial<Record<WindowsClient, string>>>;
      onlineStatus: () => Promise<{required:boolean;authenticated:boolean}>;
      getIosDevices: () => Promise<IosDeviceInventory>;
      startIosTaskOne: (udid: string) => Promise<{runId:string}>;
      readIosTaskOne: (udid: string) => Promise<{run:{id:string;status:string;summary?:string};steps:{seq:number;action:string;status:string;error_message?:string}[]} | null>;
      startIosTaskTwo: (udid: string, country?: string) => Promise<{runId:string}>;
      readIosTaskTwo: (udid: string) => Promise<{run:{id:string;status:string;summary?:string};steps:{seq:number;action:string;status:string;error_message?:string}[]} | null>;
      startIosTaskThree: (udid: string, accountId: number, country?: string) => Promise<{jobId:string}>;
      startIosAccount: (accountId: number, country?: string) => Promise<{jobId:string}>;
      continueIosEmailVerification: (accountId:number,country?:string)=>Promise<{jobId:string}>;
      startIosQueue: (country?: string,concurrency?:number) => Promise<{accepted:boolean}>;
      readIosTaskThree: (jobId: string) => Promise<{job:{id:string;account_id:number;phase:string;status:string;kind?:'registration'|'email-verification';detail?:string;network_pair_row?:number|null;network_state?:'held'|'releasing'|'blocked'|'released';evidence?:{network_pair_row?:number;mailbox_quota?:{message:string;registrationConfirmed:boolean;emailPending?:boolean;handled?:boolean}}};runs:Record<string,{run:{id:string;status:string;summary?:string;result_code?:string};steps:{seq:number;action:string;status:string;error_message?:string}[]}>} | null>;
      lastIosTaskThree: (udid: string, country?: string) => Promise<string | null>;
      inspectIosDevice: (udid: string) => Promise<IosInspectionReceipt>;
      readLastIosInspection: () => Promise<IosInspectionReceipt | null>;
      serviceStatus: () => Promise<ServiceHealth>;
      rememberedLogin: () => Promise<{remember:boolean;username:string;password:string}>;
      setRememberLogin: (remember:boolean) => Promise<void>;
      onlineLogin: (username:string,password:string,remember?:boolean) => Promise<{required:boolean;authenticated:boolean;warning?:string}>;
      listCountries: () => Promise<{code:string;name:string}[]>;
      getCountryEvents: (country:string) => Promise<any[]>;
      getSystemConfig: (country?:string) => Promise<{refreshUrl:string;socks5:string}>;
      getNetworkPairs: (country?:string) => Promise<NetworkPair[]>;
      getNetworkAvailability: (country?:string) => Promise<NetworkAvailability>;
      setNetworkPairs: (pairs: NetworkPair[], country?:string) => Promise<NetworkPair[]>;
      setNetworkPairEnabled: (pairId:string,enabled:boolean,country?:string) => Promise<{id:string;enabled:boolean}>;
      setSystemConfig: (config:{refreshUrl:string;socks5:string},country?:string) => Promise<{refreshUrl:string;socks5:string}>;
      setEmailEnabled: (id:number,enabled:boolean,country?:string) => Promise<{id:number;enabled:boolean}>;
      setShopStatus: (id:number,shopStatus:string,country?:string) => Promise<{id:number;fields:Record<string,{label:string;value:string|null}>}>;
      updateRefreshUrl: (id:number,refreshUrl:string,country?:string) => Promise<{id:number;ip_refresh_url:string|null}>;
      deleteEmailAccount: (id:number,country?:string) => Promise<{ok:boolean}>;
      listEmailAccounts: (country?:string) => Promise<{imports: {id:number;filename:string;imported_at:string;email_count:number;imported_here:boolean}[];emails:{id:number;email:string;import_id:number;filename:string;imported_at:string;enabled:boolean;ip_refresh_url:string|null;bitbrowser_window_id:string|null;bitbrowser_window_seq:string|null;registration_route:'bit'|'ios'|'review'|null;ios_device_udid:string|null;network_config_row:number|'missing'|null;fields: Record<string,{label:string;value:string|null}>}[]}>;
      getHistoricalNetworkRows: (ids: string[], country?:string) => Promise<Record<string, number>>;
      beginEmailImport: (id: string, country: string) => Promise<void>;
      endEmailImport: (id: string) => Promise<void>;
      importEmailFile: (filename:string, contents:string | ArrayBuffer, country?:string, id?:string) => Promise<ImportResult>;
      onImportProgress: (callback: (progress: ImportProgress) => void) => () => void;
      addToWorkbenchQueue: (ids: string[],country:string) => Promise<{added:number;skipped:number}>;
      clearWorkbenchQueue: (country:string) => Promise<{cleared:boolean}>;
      startWorkbenchQueue: (concurrency:number,country:string) => Promise<unknown>;
      start: (rows: Row[], concurrency: number,country?:string,launchAccount?:boolean,source?:'account-row') => Promise<unknown>;
      startAppeal: (id: number, country?: string) => Promise<unknown>;
      startRegistration: (account: Row,country?:string) => Promise<unknown>;
      stop: (country?:string) => Promise<unknown>;
      restartWorker: (country?:string) => Promise<unknown>;
      closeWindow: (id: string,country?:string) => Promise<unknown>;
      openBoundWindow: (id: number,country?:string) => Promise<{ outcome: 'opened' | 'unregistered-cleanup' } | void>;
      onEvent: (fn: (e: any) => void) => () => void;
    };
  }
}

const localClients = { xinlan: '心蓝邮箱助手', bitbrowser: '比特浏览器' } as const;

function LocalClients() {
  const [opened, setOpened] = useState(false);
  const [clients, setClients] = useState<Partial<Record<WindowsClient, string>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function update(load: () => Promise<Partial<Record<WindowsClient, string>>>) {
    setBusy(true);
    setError('');
    try { setClients(await load()); }
    catch (reason) { setError(reason instanceof Error ? reason.message : '无法读取本机客户端配置。'); }
    finally { setBusy(false); }
  }
  return <>
    <NavLink className="rail-link" label="本机客户端" leftSection={<Settings size={19} />}
      onClick={() => { setOpened(true); void update(() => window.desktop.getWindowsClients()); }} />
    <Modal opened={opened} onClose={() => setOpened(false)} title="本机客户端" centered>
      <Stack>
        {(Object.keys(localClients) as WindowsClient[]).map(client => <Stack key={client} gap="xs">
          <Text fw={600}>{localClients[client]}</Text>
          <Text size="sm" c="dimmed" style={{ overflowWrap: 'anywhere' }}>{clients[client] ?? '自动查找'}</Text>
          <Group>
            <Button size="sm" variant="default" disabled={busy} onClick={() => void update(() => window.desktop.pickWindowsClient(client))}>选择程序</Button>
            {clients[client] && <Button size="sm" variant="subtle" disabled={busy} onClick={() => void update(() => window.desktop.resetWindowsClient(client))}>恢复自动查找</Button>}
          </Group>
        </Stack>)}
        {error && <Text role="alert" c="red">{error}</Text>}
      </Stack>
    </Modal>
  </>;
}

const fields = FIELD_DEFINITIONS;
const emptyMailFilters = { id: '', windowNumber: '', startDate: '', endDate: '', paymentMethod: '', shopStatus: '', importId: '' };
type MailScope = 'all' | 'local';
const mailDatePickerProps = {
  locale: 'zh-cn',
  valueFormat: 'YYYY-MM-DD',
  monthLabelFormat: 'YYYY年 M月',
  clearable: true,
  highlightToday: true,
  popoverProps: { position: 'bottom-start', classNames: { dropdown: 'mail-date-popover' } },
  ariaLabels: {
    previousMonth: '上个月', nextMonth: '下个月', monthLevelControl: '选择月份',
    previousYear: '上一年', nextYear: '下一年', yearLevelControl: '选择年份',
    previousDecade: '上一个十年', nextDecade: '下一个十年',
  },
} as const;
type MailAccount = Awaited<ReturnType<typeof window.desktop.listEmailAccounts>>['emails'][number];
const routeLabel = (item: MailAccount) => {
  if (item.registration_route === 'bit') return '比特浏览器';
  if (item.registration_route === 'ios') return 'iOS';
  return item.registration_route === null ? '未绑定' : '待核实';
};
const allowsBit = (item: MailAccount) => item.registration_route === null || item.registration_route === 'bit';
const windowNumberFor = (item: MailAccount) => item.registration_route === 'ios'
  ? item.ios_device_udid?.trim() ?? '' : String(item.fields?.ad_phone_number?.value ?? '').trim();
const paymentMethodFor = (item: MailAccount) => item.fields?.payment_method?.value?.trim() || '未记录';
const shopStatusFor = (item: MailAccount) => item.fields?.shop_status?.value?.trim() || '未注册';
const taskActionLabels: Record<string, string> = {
  launch: '启动账号', prepare: '准备窗口', open: '打开窗口', registration: '邮箱注册', appeal: '申诉',
  'ios-launch':'iOS 启动',
  'ios-email-verification':'继续邮箱验证',
};
const copyableMailFields = new Set([
  'shop_email',
  'shop_email_password',
  'shop_password',
  'two_factor_auth',
  'login_credentials',
  'recovery_email',
  'shop_verification_phone',
  'email_verification_phone',
  'ip_address',
]);

type PendingEmailImport = { id: string; country: string; filename: string; contents: ArrayBuffer };

function carriesFiles(event: { dataTransfer: DataTransfer | null }) {
  return event.dataTransfer?.types.includes('Files');
}

function ImportFormatDialog({ reason, onClose }: { reason: string; onClose: () => void }) {
  return <Modal opened onClose={onClose} title="导入格式示例" size={600} centered closeButtonProps={{ 'aria-label': '关闭导入格式示例' }}>
    <Stack gap="md">
      {reason && <Text className="import-format-reason">{reason}</Text>}
      <Text size="sm">请保存为 UTF-8 文本，每行填写一个账号，无需表头。三列依次为邮箱地址、邮箱密码和 2FA／辅助邮箱／OAuth2 令牌（三选一）。</Text>
      <div className="import-format-example">
        <Text component="h3" fw={700}>TXT / LOG</Text>
        <Text size="sm">用至少 4 个英文连字符分隔。</Text>
        <pre>demo@example.com----ExamplePass123----EXAMPLE2FA</pre>
      </div>
      <div className="import-format-example">
        <Text component="h3" fw={700}>CSV</Text>
        <Text size="sm">用英文逗号分隔。字段含逗号或双引号时用英文双引号包住，字段内的双引号写两次。</Text>
        <pre>{'demo@example.com,"Example,Pass123",EXAMPLE2FA'}</pre>
      </div>
      <Group justify="flex-end"><Button data-autofocus onClick={onClose}>知道了</Button></Group>
    </Stack>
  </Modal>;
}

export default function App() {
  const [onlineStatus, setOnlineStatus] = useState<{required:boolean;authenticated:boolean}|null>(null);
  const [onlineUsername, setOnlineUsername] = useState('');
  const [onlinePassword, setOnlinePassword] = useState('');
  const [rememberLogin, setRememberLogin] = useState(true);
  const [onlineError, setOnlineError] = useState('');
  const [onlineBusy, setOnlineBusy] = useState(false);
  const [loginRevision, setLoginRevision] = useState(0);
  const [country, setCountry] = useState('GB');
  const [countries, setCountries] = useState([{ code: 'GB', name: '英国' }]);
  const [messages, setMessages] = useState<(SystemMessage & { country: string })[]>([]);
  const [network, setNetwork] = useState<{ country: string; availability?: NetworkAvailability; failed?: boolean }>();
  const [pairSelectionBusy, setPairSelectionBusy] = useState<string[]>([]);
  const [pairSelectionOverride, setPairSelectionOverride] = useState<Record<string,boolean>>({});
  const [pairSelectionError, setPairSelectionError] = useState<{country:string;message:string;retryOnRead?:boolean}|null>(null);
  const iosInventory = useIosDevices(onlineStatus?.authenticated === true);
  const [messageTab, setMessageTab] = useState<MessageTab>('ip-refresh');
  const [dock, setDock] = useState<Dock>('right');
  const [expanded, setExpanded] = useState(false);
  const [importingMail, setImportingMail] = useState(false);
  const [importRevision, setImportRevision] = useState<Record<string, number>>({});
  const [importMessage, setImportMessage] = useState<{ text: string; label?: string }>();
  const [formatHelp, setFormatHelp] = useState<{ reason: string }>();
  const activeImport = useRef<string | null>(null);
  const reservedImport = useRef<string | null>(null);
  useEffect(() => {
    let active = true;
    async function loadLogin() {
      const status = await window.desktop.onlineStatus();
      if (!active) return;
      if (status.required && !status.authenticated) {
        try {
          const saved = await window.desktop.rememberedLogin();
          if (!active) return;
          setRememberLogin(saved.remember);
          setOnlineUsername(saved.username);
          setOnlinePassword(saved.password);
        } catch {
          if (!active) return;
          setOnlineError('无法读取已记住的账号密码，请手动填写。');
        }
      }
      setOnlineStatus(status);
    }
    void loadLogin().catch(error => { if (active) setOnlineError(String(error)); });
    return () => { active = false; };
  }, [loginRevision]);
  useEffect(() => {
    if (!onlineStatus?.authenticated) return;
    void window.desktop.listCountries().then(setCountries).catch(() => {});
    return window.desktop.onImportProgress(progress => {
      setMessages(current => current.map(message => message.id === progress.id ? {
        ...message,
        steps: message.steps.map(step => step.id === progress.step ? { ...step, status: progress.status, detail: progress.detail } : step),
      } : message));
    });
  }, [onlineStatus?.authenticated]);

  useEffect(() => {
    if (!importMessage) return;
    const timer = window.setTimeout(() => setImportMessage(undefined), 5000);
    return () => window.clearTimeout(timer);
  }, [importMessage]);

  useEffect(() => {
    const preventFileNavigation = (event: globalThis.DragEvent) => {
      const { dataTransfer } = event;
      if (!dataTransfer || !carriesFiles(event)) return;
      if (event.type === 'dragover' && !event.defaultPrevented) dataTransfer.dropEffect = 'none';
      event.preventDefault();
    };
    window.addEventListener('dragover', preventFileNavigation);
    window.addEventListener('drop', preventFileNavigation);
    return () => {
      window.removeEventListener('dragover', preventFileNavigation);
      window.removeEventListener('drop', preventFileNavigation);
    };
  }, []);

  useEffect(() => {
    if (!onlineStatus?.authenticated) return;
    let active = true;
    let reading = false;
    let queued = false;
    const read = async () => {
      if (reading) { queued = true; return; }
      reading = true;
      try {
        const availability = await window.desktop.getNetworkAvailability(country);
        if (active) {
          setNetwork({ country, availability });
          setPairSelectionError(current=>current?.country===country&&current.retryOnRead?null:current);
        }
      } catch {
        if (!active) return;
        const session = await window.desktop.onlineStatus().catch(() => null);
        if (!active) return;
        if (session?.required && !session.authenticated) {
          active = false;
          setOnlineStatus(null);
          setOnlinePassword('');
          setNetwork(undefined);
          setOnlineError('登录已过期，请重新登录。');
          setLoginRevision(revision => revision + 1);
          return;
        }
        if (active) setNetwork(current => ({ country, availability: current?.country === country ? current.availability : undefined, failed: true }));
      } finally {
        reading = false;
        if (active && queued) { queued = false; void read(); }
      }
    };
    const unsubscribe = window.desktop.onEvent(event => {
      if (event.country === country && ['network-pairs-saved', 'ip-refresh', 'window-binding-complete', 'window-closed'].includes(event.type)) void read();
    });
    void read();
    const timer = window.setInterval(() => { if (!reading) void read(); }, 1500);
    return () => { active = false; unsubscribe(); window.clearInterval(timer); };
  }, [country, onlineStatus?.authenticated]);

  async function changePairSelection(pairId:string,enabled:boolean) {
    const selectedCountry=country;
    const token=selectedCountry+':'+pairId;
    if(pairSelectionBusy.includes(token))return;
    setPairSelectionOverride(current=>({...current,[token]:enabled}));
    setPairSelectionBusy(current=>[...current,token]);
    setPairSelectionError(null);
    let saved=false;
    try {
      await window.desktop.setNetworkPairEnabled(pairId,enabled,selectedCountry);
      saved=true;
      const availability=await window.desktop.getNetworkAvailability(selectedCountry);
      setNetwork(current=>current?.country===selectedCountry?{country:selectedCountry,availability}:current);
    }catch(error){
      if(saved)setNetwork(current=>current?.country===selectedCountry?{...current,failed:true,
        availability:current.availability&&{...current.availability,
          refreshPairs:current.availability.refreshPairs.map(pair=>pair.id===pairId?{...pair,enabled}:pair)}}:current);
      setPairSelectionError({country:selectedCountry,retryOnRead:saved,message:saved?'选择已保存，列表状态读取失败，将自动重试':
        error instanceof Error?error.message:'刷新链接选择状态保存失败'});
    }
    finally{
      setPairSelectionOverride(current=>{const next={...current};delete next[token];return next;});
      setPairSelectionBusy(current=>current.filter(value=>value!==token));
    }
  }

  async function changeRememberLogin(checked: boolean) {
    setOnlineBusy(true);
    setOnlineError('');
    setRememberLogin(checked);
    try {
      await window.desktop.setRememberLogin(checked);
    } catch {
      setRememberLogin(!checked);
      setOnlineError('未能更新记住账号密码的选择，请重试。');
    }
    finally { setOnlineBusy(false); }
  }

  async function loginOnline(event: React.FormEvent) {
    event.preventDefault();
    if (onlineBusy) return;
    setOnlineBusy(true);
    setOnlineError('');
    try {
      const status = await window.desktop.onlineLogin(onlineUsername.trim(), onlinePassword, rememberLogin);
      if (status.warning) setImportMessage({ text: status.warning, label: '关闭凭据保存提示' });
      setOnlineStatus(status);
      setOnlinePassword('');
    } catch (error) {
      setOnlineError(error instanceof Error ? error.message : '线上数据服务登录失败');
    } finally { setOnlineBusy(false); }
  }

  async function importEmail(files: File[], hasFolder = false) {
    if (activeImport.current) {
      setImportMessage({ text: '已有文件正在导入，请等本次导入结束。' });
      return;
    }
    if (hasFolder || files.length !== 1) {
      setImportMessage({ text: hasFolder ? '请选择文件夹内的文件，每次导入一个文件。' : '每次只能导入一个文件，请重新选择。' });
      return;
    }
    const [file] = files;
    const id = crypto.randomUUID();
    activeImport.current = id;
    setImportingMail(true);
    setImportMessage(undefined);
    let contents: ArrayBuffer;
    try {
      emailImportFileType(file.name);
      await window.desktop.beginEmailImport(id, country);
      reservedImport.current = id;
      contents = await file.arrayBuffer();
      validateEmailImport(file.name, contents);
    } catch (error) {
      if (error instanceof EmailImportFormatError) {
        setImportMessage({ text: error.message });
        setFormatHelp({ reason: error.message });
      } else if (reservedImport.current !== id) {
        setImportMessage({ text: error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '无法开始导入。' });
      } else {
        setImportMessage({ text: '无法读取文件，请确认文件仍在原位置且可以打开。' });
      }
      finishEmailImport(id);
      return;
    }
    setExpanded(true);
    setMessages(current => [{
      id, country, kind: 'email-import', title: '导入邮箱', subject: file.name,
      context: countries.find(item => item.code === country)?.name ?? country,
      time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      status: 'running',
      steps: importSteps.map(step => ({ ...step, status: step.id === 'prepare' ? 'running' : 'waiting' })),
    }, ...current]);
    await continueEmailImport({ id, country, filename: file.name, contents });
  }

  function finishEmailImport(id: string, reason?: string) {
    if (reason) setMessages(current => current.map(message => message.id === id ? {
      ...message,
      status: 'failed',
      summary: reason,
      steps: message.steps.map(step => step.status === 'running' ? { ...step, status: 'failed', detail: reason } : step),
    } : message));
    if (reservedImport.current === id) {
      reservedImport.current = null;
      void window.desktop.endEmailImport(id).catch(() => setImportMessage({ text: '未能确认导入任务已收尾，请查看版本详情。' }));
    }
    activeImport.current = null;
    setImportingMail(false);
  }

  async function continueEmailImport(task: PendingEmailImport) {
    const { id, country, filename, contents } = task;
    try {
      const result = await window.desktop.importEmailFile(filename, contents, country, id);
      const count = `新增 ${result.imported} 个邮箱，跳过 ${result.skipped} 条重复记录。`;
      const summary = !result.imported
        ? `${count}${result.importId ? ` 原批次 #${result.importId} 已存在。` : ''}`
        : `${count}线上保存并读回完成。`;
      setMessages(current => current.map(message => message.id === id ? {
        ...message,
        status: 'done',
        summary,
      } : message));
      setImportRevision(current => ({ ...current, [country]: (current[country] ?? 0) + 1 }));
      finishEmailImport(id);
    } catch (error) {
      const reason = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '导入失败';
      setImportMessage({ text: reason });
      finishEmailImport(id, reason);
    }
  }

  if (!onlineStatus?.authenticated) return <main style={{ height: '100vh', display: 'grid', placeItems: 'center', background: '#f3f6f4', padding: 24 }}>
    <Paper withBorder shadow="sm" radius="lg" p="xl" style={{ width: 'min(100%, 440px)' }}>
      <form onSubmit={event => void loginOnline(event)}>
        <Stack gap="md">
          <Title order={2}>连接线上数据</Title>
          <Text size="sm" c="dimmed">登录后才能读取和保存 AutoVinted 数据。</Text>
          <TextInput label="账号" disabled={!onlineStatus || onlineBusy} value={onlineUsername} onChange={event => setOnlineUsername(event.currentTarget.value)} autoComplete="username" required styles={{ input: { fontSize: 14 }, label: { fontSize: 14 } }} />
          <PasswordInput label="密码" disabled={!onlineStatus || onlineBusy} value={onlinePassword} onChange={event => setOnlinePassword(event.currentTarget.value)} autoComplete="current-password" required styles={{ input: { fontSize: 14 }, label: { fontSize: 14 } }} />
          <Checkbox label="记住账号密码" checked={rememberLogin} disabled={!onlineStatus || onlineBusy}
            onChange={event => void changeRememberLogin(event.currentTarget.checked)} styles={{ label: { fontSize: 14 } }} />
          {onlineError && <Text c="red" size="sm">{onlineError}</Text>}
          <Button type="submit" loading={onlineBusy} disabled={!onlineStatus?.required}>登录</Button>
        </Stack>
      </form>
    </Paper>
    <div className="login-version"><VersionBar /></div>
  </main>;
  const currentNetwork = network?.country === country ? network : undefined;
  const availability = currentNetwork?.availability;
  const networkReadState = currentNetwork?.failed ? 'error' : availability ? 'ready' : 'loading';
  const refreshError = networkReadState === 'error'
    ? availability ? '无法读取刷新链接状态，以下为上次读取结果' : '无法读取刷新链接状态'
    : availability?.refreshResultsUnavailable ? '无法读取已保存的刷新结果' : undefined;
  return <>
    <CountryWorkspace key={country} country={country} countries={countries} setCountry={setCountry}
    networkAvailability={availability ?? emptyNetwork} networkReadState={networkReadState}
    importingMail={importingMail} importEmail={importEmail} showImportFormat={() => setFormatHelp({ reason: '' })}
    importRevision={importRevision[country] ?? 0}
    messagePanel={{
      dock, expanded,
      showIosDevices: () => { setMessageTab('ios-devices'); setExpanded(true); },
      content: <MessageBar messages={messages.filter(message => message.country === country)}
        refreshPairs={availability?.refreshPairs} refreshError={refreshError}
        selectionError={pairSelectionError?.country===country?pairSelectionError.message:undefined}
        selectionBusy={pairSelectionBusy} selectionOverride={pairSelectionOverride}
        onPairSelection={(pairId,enabled)=>void changePairSelection(pairId,enabled)}
        selectionDisabled={networkReadState!=='ready'} iosInventory={iosInventory} country={country}
        tab={messageTab} onTab={setMessageTab}
        dock={dock} expanded={expanded} onDock={setDock} onToggle={() => setExpanded(value => !value)} />,
    }} />
    {formatHelp && <ImportFormatDialog reason={formatHelp.reason} onClose={() => setFormatHelp(undefined)} />}
    {importMessage && <Portal>
      <div className="import-message" role="alert">
        <CircleX size={17} aria-hidden="true" />
        <span>{importMessage.text}</span>
        <CloseButton aria-label={importMessage.label ?? '关闭导入错误提示'} onClick={() => setImportMessage(undefined)} />
      </div>
    </Portal>}

  </>;
}

function CountryWorkspace({ country, countries, setCountry, importingMail, importEmail, showImportFormat, importRevision, messagePanel, networkAvailability, networkReadState }: {
  country: string;
  countries: { code: string; name: string }[];
  setCountry: (country: string) => void;
  importingMail: boolean;
  importEmail: (files: File[], hasFolder?: boolean) => Promise<void>;
  showImportFormat: () => void;
  importRevision: number;
  messagePanel: { dock: Dock; expanded: boolean; showIosDevices: () => void; content: React.ReactNode };
  networkAvailability: NetworkAvailability;
  networkReadState: 'loading' | 'ready' | 'error';
}) {
  const [taskRows, setRows] = useState<Row[]>([]);
  const [queue, setQueue] = useState('idle');
  const [workbench, setWorkbench] = useState<{status:'idle'|'running'|'stopping';pending:string[]}>({status:'idle',pending:[]});
  const [checkedAccounts, setCheckedAccounts] = useState<string[]>([]);
  const [addingToQueue,setAddingToQueue] = useState(false);
  const [queueCommand,setQueueCommand] = useState<'start'|'stop'|null>(null);
  const [queueFailure, setQueueFailure] = useState('');
  const [clearingQueue,setClearingQueue] = useState(false);
  const [pendingActions, setPendingActions] = useState<Record<number,string>>({});
  const [accountTasks,setAccountTasks] = useState<Record<string,{runId:string;action:string}>>({});
  const rowActions:Record<string,string>={...pendingActions,
    ...Object.fromEntries(taskRows.filter(row=>row.route==='ios' && row.status==='执行中').map(row=>[row.row,'ios-launch'])),
    ...Object.fromEntries(Object.entries(accountTasks).map(([row,task])=>[row,task.action]))};
  const rows = useMemo(() => {
    const pending = new Set(workbench.pending);
    const byId = new Map(taskRows.map(row => [String(row.row), row]));
    const waiting = workbench.pending.map((id): Row => {
      const task = byId.get(id);
      if (task && (task.route==='ios' && task.status==='执行中' || accountTasks[id]?.action==='launch')) return task;
      return {row:id,fields:task?.fields??{},refreshUrl:task?.refreshUrl??'',status:'待执行',launchAccount:true};
    });
    return [...taskRows.filter(row => !pending.has(String(row.row))), ...waiting];
  }, [taskRows, workbench.pending, accountTasks]);
  async function runRowAction(id: number, action: string, operation: () => Promise<unknown>, _background = false) {
    setPendingActions(current => ({...current,[id]:action}));
    try { await operation(); }
    catch(error) {
      const message = (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
      if (action === 'launch') setToast({ message, success: false, duration: 6000 });
      else setNotice(message);
    }
    finally { setPendingActions(current=>{const next={...current};delete next[id];return next;}); }
  }
  const [concurrency, setConcurrency] = useState<string | null>(null);
  const pairCount = networkAvailability.total;
  const canUseNetwork = (id: number) => !networkAvailability.blockedAccounts?.includes(Number(id)) &&
    (networkAvailability.free > 0 || networkAvailability.occupiedAccounts.includes(Number(id)));
  const mustFinishUnregisteredCleanup = (item:(typeof mail.emails)[number]) =>
    item.fields?.registration_unregistered_confirmed?.value==='true' &&
    ['pending','failed'].includes(item.fields?.registration_cleanup_state?.value??'');
  const effectiveConcurrency = Math.min(Number(concurrency ?? pairCount), pairCount);
  const [schemaHelpOpen, setSchemaHelpOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [page, setPage] = useState<'status'|'mail'>('status');
  const [services, setServices] = useState<ServiceHealth>();
  useEffect(() => {
    if (page !== 'status') return;
    let active = true;
    let timer: number;
    async function checkServices() {
      try {
        const result = await window.desktop.serviceStatus();
        if (active) setServices(result);
      } catch {
        if (active) setServices({
          worker: { state: 'unavailable', detail: '无法读取 Worker 状态' },
          recorder: { state: 'unavailable', detail: '无法读取 Recorder 状态' },
          online: { state: 'unavailable', detail: '无法读取线上 API 状态' },
        });
      } finally {
        if (active) timer = window.setTimeout(checkServices, 5000);
      }
    }
    void checkServices();
    return () => { active = false; window.clearTimeout(timer); };
  }, [page]);
  const [mail, setMail] = useState<Awaited<ReturnType<typeof window.desktop.listEmailAccounts>>>({imports:[],emails:[]});
  const [mailFilters, setMailFilters] = useState(emptyMailFilters);
  const [mailScope, setMailScope] = useState<MailScope>('all');
  const [missingTaskAccount, setMissingTaskAccount] = useState('');
  const [mailDateDraft, setMailDateDraft] = useState<string | null>(null);
  const mailIdInput = useRef<HTMLInputElement>(null);
  const mailWindowNumberInput = useRef<HTMLInputElement>(null);
  const mailDateInput = useRef<HTMLButtonElement>(null);
  const [requestedMailPage, setMailPage] = useState(1);
  const [dbStatus, setDbStatus] = useState('连接中');
  const [refreshingMail, setRefreshingMail] = useState(false);
  const importPickerReset = useRef<() => void>(null);
  const dragDepth = useRef(0);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const resetFileDrag = () => { dragDepth.current = 0; setDraggingFiles(false); };
  useEffect(() => {
    window.addEventListener('drop', resetFileDrag);
    window.addEventListener('dragend', resetFileDrag);
    window.addEventListener('blur', resetFileDrag);
    return () => {
      window.removeEventListener('drop', resetFileDrag);
      window.removeEventListener('dragend', resetFileDrag);
      window.removeEventListener('blur', resetFileDrag);
    };
  }, []);
  function isMailFileDrag(event: DragEvent<HTMLDivElement>) {
    return page === 'mail' && event.target instanceof Node && event.currentTarget.contains(event.target) && carriesFiles(event);
  }
  function dropEmailFile(event: DragEvent<HTMLDivElement>) {
    if (!isMailFileDrag(event)) return;
    event.preventDefault();
    const hasFolder = Array.from(event.dataTransfer.items).some(item => item.webkitGetAsEntry?.()?.isDirectory);
    resetFileDrag();
    void importEmail(Array.from(event.dataTransfer.files), hasFolder);
  }
  const [toast, setToast] = useState<{ message: string; success: boolean; duration?: number } | null>(null);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), toast.duration ?? (toast.success ? 2400 : 3200));
    return () => window.clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 4500);
    return () => window.clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    let current = true;
    void window.desktop.listEmailAccounts(country).then(value => {
      if (!current) return;
      setMail(value);
      setMailFilters(filters => filters.importId ? { ...filters, importId: '' } : filters);
      setMailPage(1);
      setDbStatus('已连接');
    }).catch(() => { if (current) setDbStatus('连接失败'); });
    return () => { current = false; };
  }, [country, importRevision]);
  useEffect(() => {
    let active = true;
    let latestAccountReload = 0;
    const seen=new Set<string>();
    const eventKey=(event:any)=>event.type==='task-state'?'task:'+event.row:event.type==='account'?'account:'+event.account.row:event.type;
    const applyEvent = (event: any) => {
      if (event.type === 'ip-refresh') return;
      if(event.type==='task-state') {
        setAccountTasks(current=>{
          const next={...current};
          if(event.active)next[String(event.row)]={runId:event.runId,action:event.action};
          else if(next[String(event.row)]?.runId===event.runId)delete next[String(event.row)];
          return next;
        });
        if (event.active && event.action === 'launch') setRows(current=>{
          const prior=current.find(row=>String(row.row)===String(event.row));
          if(prior && prior.runId===event.runId)return current;
          const row:Row={row:event.row,runId:event.runId,route:'bit',status:'执行中',fields:prior?.fields??{},refreshUrl:prior?.refreshUrl??''};
          return prior?current.map(item=>item===prior?row:item):[...current,row];
        });
      }
      if (event.type === 'account') setRows(current => {
        const update: Partial<Row> & Pick<Row, 'row'> = event.account;
        const previous = current.find(item => String(item.row) === String(update.row));
        const route = update.route ?? 'bit';
        const row = previous && (previous.route ?? 'bit')===route ? previous : undefined;
        const merged: Row = { ...row, ...update, route, runId:event.runId??row?.runId,
          fields: update.fields ?? row?.fields ?? {}, refreshUrl: update.refreshUrl ?? row?.refreshUrl ?? '',
          status: update.status ?? row?.status ?? '待处理',
          detail: update.status === undefined ? row?.detail : update.detail };
        return previous ? current.map(item => item === previous ? merged : item) : [...current, merged];
      });
      if (['window-binding-complete', 'registration-saved', 'appeal-saved', 'network-pairs-saved', 'ios-account-updated'].includes(event.type)) {
        const reload = ++latestAccountReload;
        void window.desktop.listEmailAccounts(country).then(accounts => {
          if (active && reload === latestAccountReload) setMail(accounts);
        }).catch(() => {
          if (active && reload === latestAccountReload) setNotice('已保存，邮箱列表刷新失败');
        });
        if (event.status === '正常') setNotice('店铺状态已更新为正常。');
        if (event.status === '已申诉') setNotice('Vinted 已收到申诉。');
      }
      if (event.type === 'appeal-error') setNotice(event.detail ?? '申诉失败');
      if (event.type === 'ios-queue-error') setNotice(event.detail ?? 'iOS 队列执行受阻');
      if(event.type==='ios-mailbox-quota')setNotice(event.detail??'心蓝额度不足，充值后继续邮箱验证。');
      if(event.type==='xinlan-mailbox-quota')setNotice(event.detail??'心蓝额度不足，充值后继续邮箱验证。');
      if (event.type === 'queue') setQueue(event.status);
      if (event.type === 'workbench-queue') {
        setWorkbench({status:event.status,pending:event.pending});
      }
      if (event.type === 'window-closed') setNotice(`窗口 ${event.windowId} 已关闭；PID 状态已复核。`);
      if (event.type === 'code-ready') setNotice(`第 ${event.row} 行收到当前邮箱匹配验证码；已关联窗口 ${event.windowId}。`);
    };
    const unsubscribe = window.desktop.onEvent(event => {
      if (event.country !== country) return;
      seen.add(eventKey(event));
      applyEvent(event);
    });
    void window.desktop.getCountryEvents(country).then(events => {
      if(active)events.filter(event=>!seen.has(eventKey(event))).forEach(applyEvent);
    }).catch(() => {});
    return () => { active = false; unsubscribe(); };
  }, [country]);
  const totals = useMemo(() => rows.reduce<Record<string, number>>((a, r) => (a[r.status] = (a[r.status] ?? 0) + 1, a), {}), [rows]);
  const running = queue === 'running' || workbench.status !== 'idle' || queueCommand !== null;
  const { id: mailId, windowNumber: windowNumberFilter, startDate, endDate, paymentMethod, shopStatus, importId } = mailFilters;
  const hasMailFilters = Object.values(mailFilters).some(Boolean);
  const localImports = useMemo(() => mail.imports.filter(batch => batch.imported_here), [mail.imports]);
  const localImportIds = useMemo(() => new Set(localImports.map(batch => String(batch.id))), [localImports]);
  const scopedImports = mailScope === 'local' ? localImports : mail.imports;
  const scopedEmails = useMemo(() => mailScope === 'local'
    ? mail.emails.filter(item => localImportIds.has(String(item.import_id)))
    : mail.emails, [mailScope, mail.emails, localImportIds]);
  const paymentMethods = useMemo(() => [...new Set([...scopedEmails.map(paymentMethodFor), paymentMethod].filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'zh-CN')), [scopedEmails, paymentMethod]);
  const shopStatuses = useMemo(() => [...new Set([
    ...Object.keys(shopStatusColors), ...scopedEmails.map(shopStatusFor), shopStatus,
  ].filter(Boolean))], [scopedEmails, shopStatus]);
  const selectedEmails = useMemo(() => {
    const id = mailId.trim();
    const windowNumber = windowNumberFilter.trim();
    const startTime = startDate ? new Date(`${startDate}T00:00:00`).getTime() : -Infinity;
    const end = endDate ? new Date(`${endDate}T00:00:00`) : null;
    const endTime = end ? end.setDate(end.getDate() + 1) : Infinity;
    return scopedEmails.filter(item => {
      if (importId && String(item.import_id) !== importId) return false;
      if (id && String(item.id) !== id) return false;
      if (windowNumber && windowNumberFor(item) !== windowNumber) return false;
      if (paymentMethod && paymentMethodFor(item) !== paymentMethod) return false;
      if (shopStatus && shopStatusFor(item) !== shopStatus) return false;
      if (!startDate && !endDate) return true;
      const importedAt = new Date(item.imported_at).getTime();
      return importedAt >= startTime && importedAt < endTime;
    });
  }, [scopedEmails, importId, mailId, windowNumberFilter, startDate, endDate, paymentMethod, shopStatus]);
  const mailPageCount = Math.max(1, Math.ceil(selectedEmails.length / 20));
  const mailPage = Math.min(requestedMailPage, mailPageCount);
  if (requestedMailPage > mailPageCount) setMailPage(mailPageCount);
  const visibleEmails = useMemo(() => selectedEmails.slice((mailPage - 1) * 20, mailPage * 20), [selectedEmails, mailPage]);
  const [historicalNetwork, setHistoricalNetwork] = useState<{
    country: string; emails: typeof visibleEmails; rows: Record<string, number>;
  }>();
  useEffect(() => {
    if (page !== 'mail') return;
    const ids = visibleEmails.filter(item => item.network_config_row === null && item.bitbrowser_window_id).map(item => String(item.id));
    if (!ids.length) return;
    let active = true;
    void window.desktop.getHistoricalNetworkRows(ids, country).then(rows => {
      if (active) setHistoricalNetwork({ country, emails: visibleEmails, rows });
    }).catch(() => {
      if (active) setHistoricalNetwork(undefined);
    });
    return () => { active = false; };
  }, [page, country, visibleEmails]);
  const historicalRows = historicalNetwork?.country === country && historicalNetwork.emails === visibleEmails
    ? historicalNetwork.rows : undefined;
  const eligibleForQueue = (item: (typeof mail.emails)[number]) =>
    item.enabled && !rowActions[item.id] && classifyRegistrationRetry(item.fields)==='eligible';
  const retryableIds = new Set(mail.emails.filter(eligibleForQueue).map(item => String(item.id)));
  const pendingVerification = networkAvailability.refreshPairs.filter(pair => pair.enabled && pair.occupancy?.state === 'pending-verification').length;
  let queueStartReason = '';
  if (networkReadState === 'loading') queueStartReason = '正在读取网络配置状态';
  else if (networkReadState === 'error') queueStartReason = '无法读取线上网络配置状态';
  else if (!pairCount) queueStartReason = networkAvailability.refreshPairs.some(pair=>pair.complete)
    ? '请在刷新 IP 列表中勾选至少一对配置' : '请在系统配置中补全刷新链接和 SOCKS5';
  else if (!networkAvailability.free) {
    if (!pendingVerification) queueStartReason = '所有配置对均被占用';
    else if (pendingVerification === pairCount) queueStartReason = `${pendingVerification} 对配置待核实`;
    else queueStartReason = `${pairCount - pendingVerification} 对占用中，${pendingVerification} 对待核实`;
  } else if (workbench.status === 'running') queueStartReason = '队列正在调度';
  else if (workbench.status === 'stopping') queueStartReason = '已开始的任务正在收尾';
  else if (queueCommand) queueStartReason = '正在处理调度请求';
  else if (!workbench.pending.length && !mail.emails.some(item=>allowsBit(item) && item.enabled && !rowActions[item.id] && canAutomaticallyStartRegistration(item.fields))) {
    if (dbStatus === '连接中') queueStartReason = '正在读取邮箱账号';
    else if (dbStatus === '连接失败') queueStartReason = '无法读取邮箱账号';
    else queueStartReason = '暂无可启动账号';
  }
  const queuedIds = new Set(workbench.pending);
  const canSelect = (item: (typeof mail.emails)[number]) => eligibleForQueue(item) && !queuedIds.has(String(item.id));
  const selectableIds = visibleEmails.filter(canSelect).map(item=>String(item.id));
  const selectedCount = selectableIds.filter(id=>checkedAccounts.includes(id)).length;
  const selectedForQueue = scopedEmails.filter(item=>checkedAccounts.includes(String(item.id)) && canSelect(item)).map(item=>String(item.id));

  function changeMailScope(scope: MailScope) {
    setMissingTaskAccount('');
    setMailScope(scope);
    setMailPage(1);
    if (scope === 'local') {
      if (importId && !localImportIds.has(importId)) setMailFilters(filters => ({ ...filters, importId: '' }));
      const localIds = new Set(mail.emails.filter(item => localImportIds.has(String(item.import_id))).map(item => String(item.id)));
      setCheckedAccounts(current => current.filter(id => localIds.has(id)));
    }
  }

  // A task from another desktop may have arrived since this country's list was read.
  useEffect(() => {
    if (!missingTaskAccount || page !== 'mail' || mailId !== missingTaskAccount) return;
    let active = true;
    void window.desktop.listEmailAccounts(country).then(fresh => {
      if (!active) return;
      setMail(fresh);
      setDbStatus('已连接');
      const target = fresh.emails.find(item => String(item.id) === missingTaskAccount);
      if (target && !fresh.imports.some(batch => batch.imported_here && String(batch.id) === String(target.import_id))) {
        setMailScope('all');
      }
      if (!target) setNotice('当前国家找不到这个邮箱账号。');
    }).catch(() => { if (active) setNotice('无法读取目标邮箱账号，请刷新重试。'); })
      .finally(() => { if (active) setMissingTaskAccount(''); });
    return () => { active = false; };
  }, [country, missingTaskAccount, mailId, page]);

  function updateMailFilters(changes: Partial<typeof emptyMailFilters>) {
    setMissingTaskAccount('');
    setMailFilters(filters => ({ ...filters, ...changes }));
    setMailPage(1);
  }

  function showEmailAccount(id: Row['row']) {
    setMailDateDraft(null);
    updateMailFilters({ ...emptyMailFilters, id: String(id) });
    const target = mail.emails.find(item => String(item.id) === String(id));
    if (!target) setMissingTaskAccount(String(id));
    else if (mailScope === 'local' && !localImportIds.has(String(target.import_id))) setMailScope('all');
    setPage('mail');
  }

  function toggleQueueAccount(id: string) {
    setCheckedAccounts(current => current.includes(id) ? current.filter(value => value !== id) : [...current, id]);
  }

  async function addSelectedAccounts() {
    setAddingToQueue(true);
    try {
      const result=await window.desktop.addToWorkbenchQueue(selectedForQueue,country);
      setCheckedAccounts(current=>current.filter(id=>!selectedForQueue.includes(id)));
      setNotice(`已加入队列 ${result.added} 条${result.skipped ? `，${result.skipped} 条已失去资格` : ''}。`);
    } catch(error) { setNotice(String(error)); }
    finally { setAddingToQueue(false); }
  }

  async function runQueueCommand(command: 'start'|'stop') {
    setQueueCommand(command);
    setQueueFailure('');
    try {
      if (command==='start') await window.desktop.startWorkbenchQueue(effectiveConcurrency,country);
      else await window.desktop.stop(country);
    } catch(error) {
      const message = error instanceof Error ? error.message : String(error);
      setQueueFailure(message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ''));
    }
    finally { setQueueCommand(null); }
  }

  async function retryTask(row: Row) {
    const pending: Row = { ...row, status: '待处理', detail: undefined,
      recordingStatus: undefined, recordingDetail: undefined, cleanupStatus: undefined, cleanupDetail: undefined };
    const replaceRow = (value: Row) => setRows(current => current.map(item =>
      String(item.row) === String(value.row) ? value : item));
    replaceRow(pending);
    try { await window.desktop.start([pending], 1, country, true); }
    catch (error) { replaceRow(row); setNotice(String(error)); }
  }

  async function clearWorkbenchQueue() {
    setClearingQueue(true);
    try {
      await window.desktop.clearWorkbenchQueue(country);
      setCheckedAccounts([]);
      setNotice('待执行队列已清空；已开始的账号任务继续运行。');
    } catch(error) { setNotice(String(error)); }
    finally { setClearingQueue(false); }
  }

  async function updateRefreshUrl(itemId:number, value:string) {
    try {
      const result = await window.desktop.updateRefreshUrl(itemId, value, country);
      setMail(current => ({...current, emails: current.emails.map(email => email.id === itemId ? {...email, ip_refresh_url: result.ip_refresh_url} : email)}));
    } catch (error) { setNotice(error instanceof Error ? error.message : 'IP 刷新链接保存失败'); }
  }
  async function copyMailValue(value: string, message = '已复制') {
    try {
      await navigator.clipboard.writeText(value);
      setToast({ message, success: true });
    } catch {
      setToast({ message: '复制失败，请检查剪贴板权限', success: false });
    }
  }
  async function refreshEmailAccounts() {
    setRefreshingMail(true);
    try {
      const fresh = await window.desktop.listEmailAccounts(country);
      setMail(fresh);
      setDbStatus('已连接');
      setNotice('当前邮箱列表已刷新。');
    } catch (error) {
      setDbStatus('连接失败');
      setNotice(error instanceof Error ? error.message : '邮箱列表刷新失败');
    } finally {
      setRefreshingMail(false);
    }
  }
  async function openAccountWindow(item: (typeof mail.emails)[number]) {
    try {
      const result = await window.desktop.openBoundWindow(item.id,country);
      setToast({ message: result?.outcome === 'unregistered-cleanup' ? '已删除本次未注册窗口并解除绑定' : '已打开绑定的比特浏览器窗口', success: true, duration: 4500 });
    } catch (error) {
      setToast({ message: error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '打开绑定窗口失败', success: false, duration: 4500 });
    }
  }
  async function startAccount(item: (typeof mail.emails)[number]) {
    const fields = Object.fromEntries(Object.entries(item.fields).map(([key, field]) => [key, field.value]));
    const row: Row = {row:item.id,fields,refreshUrl:item.ip_refresh_url ?? '',status:'待处理',launchAccount:true};
    setRows(current => current.some(existing => existing.row === row.row) ? current.map(existing => existing.row === row.row ? row : existing) : [...current, row]);
    try {
      await window.desktop.start([row], 1, country, true, 'account-row');
      setPage('status');
    } catch (error) { throw error; }
  }
  async function startRegistration(item: (typeof mail.emails)[number]) {
    if (!item.bitbrowser_window_id) { setNotice('阶段二只接收阶段一已绑定的窗口；请先完成阶段一。'); return; }
    const fields = Object.fromEntries(Object.entries(item.fields).map(([key, field]) => [key, field.value]));
    const row: Row = {row:item.id,fields,refreshUrl:item.ip_refresh_url ?? '',status:'注册处理中',windowId:item.bitbrowser_window_id,windowSeq:Number(item.bitbrowser_window_seq ?? 0)};
    setRows(current => current.some(existing => existing.row === row.row) ? current.map(existing => existing.row === row.row ? row : existing) : [...current, row]);
    setPage('status'); setNotice('阶段二只接入该账号阶段一已绑定的 BitBrowser 窗口。');
    await window.desktop.startRegistration(row,country);
  }

  return <AppShell className="app-shell" navbar={{ width: 216, breakpoint: 0 }} padding={0}>
    <AppShell.Navbar className="rail">
      <div className="rail-brand"><img className="brand-mark" src="./VT-bit/ui/on-dark.svg" alt="" /><Text className="brand-name">AutoVinted</Text></div>
      <Select aria-label="国家" mx="sm" mb="sm" value={country}
        data={countries.map(item => ({ value: item.code, label: item.name }))}
        allowDeselect={false} onChange={value => { if (value) setCountry(value); }} />
      <NavLink className="rail-link" active={page === 'status'} aria-label="工作台" label="工作台" leftSection={<Activity size={19} strokeWidth={1.9} />} onClick={() => setPage('status')} />
      <NavLink className="rail-link" active={page === 'mail'} aria-label="邮箱账号" label="邮箱账号" leftSection={<Mail size={19} strokeWidth={1.9} />} onClick={() => setPage('mail')} />
      <div className="rail-spacer" />
      <SharedXinlan />
      <LocalClients />
      <VersionBar />
    </AppShell.Navbar>
    <AppShell.Main className="main-area">
      <div className="message-layout" data-dock={messagePanel.dock} data-expanded={messagePanel.expanded}>
      <Stack className="dashboard" gap="md"
        onDragEnter={event => {
          if (!isMailFileDrag(event)) return;
          event.preventDefault();
          dragDepth.current++;
          setDraggingFiles(true);
        }}
        onDragOver={event => {
          if (!isMailFileDrag(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = importingMail ? 'none' : 'copy';
        }}
        onDragLeave={event => {
          if (dragDepth.current && event.target instanceof Node && event.currentTarget.contains(event.target) &&
            --dragDepth.current === 0) resetFileDrag();
        }}
        onDrop={dropEmailFile}>
        {notice && <Notification className="notice-notification" color={notice.includes('额度不足')?'yellow':'green'} withCloseButton onClose={() => setNotice('')} aria-live="polite">{notice}</Notification>}
        <div className="copy-toast-region" role="status">
          {toast && <div className="copy-toast" data-success={toast.success}>
            {toast.success ? <CircleCheck size={16} aria-hidden="true" /> : <CircleX size={16} aria-hidden="true" />}
            {toast.message}
          </div>}
        </div>

        {page === 'status' && <Text size="sm" c="dimmed">全部国家统计 · 待接入</Text>}
        {page === 'mail' ? <>
          <Group className="toolbar mail-toolbar" justify="space-between" align="end">
            <div>
              <Title order={2}>邮箱账号</Title>
              <Group gap="xs" className="mail-import-hint">
                <Text size="sm" c="dimmed">拖放 TXT、CSV 或 LOG 文件到此页</Text>
                <button className="import-format-link" type="button" onClick={showImportFormat}>格式示例</button>
              </Group>
              {Object.keys(rowActions).length > 0 && <Text role="status" c="dimmed">{Object.keys(rowActions).length} 个账号任务正在执行或排队。</Text>}
            </div>
            <Group gap="md" align="end">
              <Group className="mail-stats" gap="md"><Text><span>邮箱总数</span> <b>{scopedEmails.length}</b></Text><Text><span>导入批次</span> <b>{scopedImports.length}</b></Text><Text><span>数据库</span> <b>{dbStatus === '已连接' ? 1 : 0}</b></Text></Group>
              <Button variant="default" onClick={() => setSchemaHelpOpen(true)}>查看完整 JSON 映射</Button>
              <FileButton accept={emailImportExtensions} resetRef={importPickerReset} onChange={file => {
                if (file) void importEmail([file]);
                importPickerReset.current?.();
              }}>{props => <Button leftSection={<FileUp size={16} aria-hidden="true" />} loading={importingMail} {...props}>导入 TXT</Button>}</FileButton>
            </Group>
          </Group>
          {draggingFiles && <div className="mail-drop-overlay" data-busy={importingMail}>
            <div className="mail-drop-prompt" role="status">
              <FileUp size={28} aria-hidden="true" />
              <strong>{importingMail ? '正在导入，请稍候' : '松开文件开始导入'}</strong>
              <span>{importingMail ? '当前文件处理完毕后可继续导入。' : 'TXT、CSV 或 LOG · 每次一个文件'}</span>
            </div>
          </div>}
          <Modal opened={schemaHelpOpen} onClose={() => setSchemaHelpOpen(false)} title="结构化 JSON 格式说明" size="xl" centered>
            <Text mb="sm">最外层对象以来源文件名为键，每个文件对应一个账号数组。每个账号包含以下固定字段；字段值统一使用 label 和 value。导入文件未提供的值为 null。</Text>
            <ScrollArea className="json-scroll" h="55vh" type="auto" scrollbarSize={10}><pre className="json">{JSON.stringify({ 'accounts-a.txt': [Object.fromEntries(fields.map(field => [field.key, { label: field.label, value: field.key === 'country' ? country : field.key === 'shop_email' ? 'account-a@example.com' : field.key === 'shop_email_password' ? 'example-password' : field.key === 'two_factor_auth' ? 'example-2fa' : null }]))] }, null, 2)}</pre></ScrollArea>
            <Text mt="sm">切换文件下拉选项会筛选对应文件的邮箱；选择“全部”会显示所有文件中的邮箱。示例邮箱、密码和 2FA 均为占位内容。</Text>
          </Modal>
          <Group className="mail-filter-bar" gap="xs" role="group" aria-label="邮箱账号筛选和操作">
            <SegmentedControl<MailScope> aria-label="账号导入范围" value={mailScope} onChange={changeMailScope}
              className="mail-scope" color="#245c40" radius={8} withItemsBorders={false}
              data={[
                { value: 'all', label: <><Layers size={16} aria-hidden="true" />全部</> },
                { value: 'local', label: <><Monitor size={16} aria-hidden="true" />本机</> },
              ]} />
            <TextInput className="mail-id-filter" ref={mailIdInput} aria-label="邮箱账号 ID" placeholder="输入完整 ID" inputMode="numeric" value={mailId}
              onChange={event => updateMailFilters({ id: event.currentTarget.value })}
              rightSection={mailId && <CloseButton aria-label="清除邮箱账号 ID" onClick={() => {
                updateMailFilters({ id: '' });
                mailIdInput.current?.focus();
              }} />} />
            <TextInput className="mail-window-number-filter" ref={mailWindowNumberInput} aria-label="窗口编号" placeholder="窗口编号" value={windowNumberFilter}
              onChange={event => updateMailFilters({ windowNumber: event.currentTarget.value })}
              rightSection={windowNumberFilter && <CloseButton aria-label="清除窗口编号" onClick={() => {
                updateMailFilters({ windowNumber: '' });
                mailWindowNumberInput.current?.focus();
              }} />} />
            <DatePickerInput {...mailDatePickerProps} className="mail-date-range" ref={mailDateInput} type="range"
              aria-label="导入日期范围" placeholder="导入日期范围" labelSeparator=" 至 "
              numberOfColumns={2} columnsToScroll={1} allowSingleDateInRange hideOutsideDates
              leftSection={<CalendarDays size={15} aria-hidden="true" />}
              value={mailDateDraft ? [mailDateDraft, null] : [startDate || null, endDate || null]}
              onChange={([start, end]) => {
                setMailDateDraft(end ? null : start);
                if (start && end) updateMailFilters({ startDate: start, endDate: end });
              }}
              onDropdownClose={() => setMailDateDraft(null)}
              clearButtonProps={{ 'aria-label': '清除导入日期范围', onClick: () => {
                setMailDateDraft(null);
                updateMailFilters({ startDate: '', endDate: '' });
                mailDateInput.current?.focus();
              } }} />
            <Select className="mail-category-filter" aria-label="按支付方式筛选" placeholder="支付方式" data={paymentMethods} value={paymentMethod || null}
              searchable clearable clearButtonProps={{ 'aria-label': '清除支付方式筛选', 'aria-hidden': false, tabIndex: 0 }}
              classNames={{ option: 'mail-filter-option', empty: 'mail-filter-option' }}
              nothingFoundMessage="没有匹配的支付方式" onChange={value => updateMailFilters({ paymentMethod: value ?? '' })} />
            <Select className="mail-category-filter" aria-label="按店铺状态筛选" placeholder="店铺状态" data={shopStatuses} value={shopStatus || null}
              searchable clearable clearButtonProps={{ 'aria-label': '清除店铺状态筛选', 'aria-hidden': false, tabIndex: 0 }}
              classNames={{ option: 'mail-filter-option', empty: 'mail-filter-option' }}
              nothingFoundMessage="没有匹配的店铺状态" onChange={value => updateMailFilters({ shopStatus: value ?? '' })} />
            <Select className="mail-source-filter" aria-label="选择导入文件" withCheckIcon={false}
              classNames={{ dropdown: 'import-file-dropdown', option: 'import-file-option' }}
              comboboxProps={{ width: 'max-content', position: 'bottom-start' }}
              scrollAreaProps={{ scrollbars: 'y', styles: { content: { minWidth: 0 } } }}
              renderOption={({ option }) => <span className="import-file-label" title={option.label}>{option.label}</span>}
              value={importId} clearable={Boolean(importId)} clearButtonProps={{ 'aria-label': '清除来源文件筛选', 'aria-hidden': false, tabIndex: 0 }}
              onChange={value => updateMailFilters({ importId: value ?? '' })}
              data={[{ value: '', label: '全部来源文件' }, ...scopedImports.map(item => ({
                value: String(item.id), label: `${item.filename} · ${item.email_count} 个账号`,
              }))]} />
            <Group className="mail-filter-actions" gap="xs">
              <Button variant="subtle" color="gray" disabled={!hasMailFilters} onClick={() => {
                setMailDateDraft(null);
                updateMailFilters(emptyMailFilters);
              }}>清除筛选</Button>
              <Button variant="default" leftSection={<RefreshCw size={16} />} loading={refreshingMail} onClick={() => void refreshEmailAccounts()}>刷新</Button>
              <Button disabled={!selectedForQueue.length} loading={addingToQueue} onClick={() => void addSelectedAccounts()}>加入队列</Button>
            </Group>
          </Group>
          <Paper className="panel" withBorder radius="lg"><ScrollArea className="table-scroll" type="auto"><Table className="accounts-table mail-accounts-table" verticalSpacing="sm" horizontalSpacing="sm" highlightOnHover><Table.Thead><Table.Tr><Table.Th className="mail-index"><Checkbox aria-label="选择当前页可入队账号" disabled={!selectableIds.length}
            checked={selectableIds.length>0 && selectedCount===selectableIds.length} indeterminate={selectedCount>0 && selectedCount<selectableIds.length}
            onChange={event=>{const checked=event.currentTarget.checked;setCheckedAccounts(current=>checked?[...new Set([...current,...selectableIds])]:current.filter(id=>!selectableIds.includes(id)));}} /></Table.Th><Table.Th className="mail-id">ID</Table.Th><Table.Th className="shop-status-column">店铺状态</Table.Th><Table.Th>备注</Table.Th><Table.Th>注册路线</Table.Th>{['ad_phone_number','shop_name','shop_password','shop_email','shop_email_password','payment_method'].map(key => { const field = fields.find(entry => entry.key === key); return field ? <Table.Th key={field.key}>{field.key === 'ad_phone_number' ? '窗口编号' : field.label}</Table.Th> : null; })}<Table.Th>复查时间/结果</Table.Th>{fields.filter(field => !['shop_status','public_review_result','registration_remark','ad_phone_number','shop_name','shop_password','shop_email','shop_email_password','payment_method'].includes(field.key)).map(field=>field.key === 'country' ? <Fragment key={field.key}><Table.Th>网络配置</Table.Th><Table.Th>{field.label}</Table.Th></Fragment> : <Table.Th key={field.key}>{field.label}</Table.Th>)}<Table.Th>IP 刷新链接</Table.Th><Table.Th>来源文件</Table.Th><Table.Th>导入时间</Table.Th><Table.Th className="mail-actions">操作</Table.Th></Table.Tr></Table.Thead><Table.Tbody>{visibleEmails.map(item => {
            const id = String(item.id);
            const selectable = canSelect(item);
            const status = shopStatusFor(item);
            const selectionReason = !item.enabled ? '账号已停用' : rowActions[item.id] ? '该账号正在执行任务' :
              queuedIds.has(id) ? '该账号已在待执行队列中' : item.registration_route==='review' && classifyRegistrationRetry(item.fields)!=='eligible' ? '注册路线待人工核实' :
              classifyRegistrationRetry(item.fields)==='registered' ? '已确认注册，不能重新注册' :
              classifyRegistrationRetry(item.fields)==='review' ? '注册结果或失败原因未确认，查看备注并人工核实' : '';
            return <Table.Tr key={id} className={selectable ? 'mail-selectable-row' : undefined} onClick={selectable ? event => {
              const target = event.target;
              // A portaled tooltip can bubble through React without being inside this row.
              if (target instanceof Element && event.currentTarget.contains(target) && !target.closest(rowSelectionExclusions)) {
                toggleQueueAccount(id);
              }
            } : undefined}><Table.Td className="mail-index"><span title={selectionReason}><Checkbox aria-label={`选择账号 ${id}`} disabled={!selectable}
              checked={selectable && checkedAccounts.includes(id)} onChange={() => toggleQueueAccount(id)} /></span></Table.Td><Table.Td className="mail-id">{item.id}</Table.Td>
            <Table.Td className="shop-status-column"><Badge aria-label={`${item.email} 店铺状态`} className="shop-status-badge" color={shopStatusColors[status] ?? 'violet'} variant="light">{status}</Badge></Table.Td>
            <Table.Td><RemarkCell value={item.fields?.registration_remark?.value} /></Table.Td>
            <Table.Td>{routeLabel(item)}</Table.Td>
            {['ad_phone_number','shop_name','shop_password','shop_email','shop_email_password','payment_method'].map(key => { const field = fields.find(entry => entry.key === key); if (!field) return null;
            const storedValue = item.fields?.[field.key]?.value;
            const displayValue = field.key === 'ad_phone_number' ? windowNumberFor(item) || undefined : storedValue;
            if (field.key === 'ad_phone_number' && item.registration_route === 'ios' && displayValue) {
              return <Table.Td key={field.key}><button type="button" className="mail-copy-value mail-device-id"
                title={displayValue} aria-label={`复制设备编号 ${displayValue}`}
                onClick={() => void copyMailValue(displayValue, '设备编号已复制')}>{displayValue}</button></Table.Td>;
            }
            return <Table.Td key={field.key} className={field.key === 'shop_email' ? 'mail-primary' : undefined}>{copyableMailFields.has(field.key) ? storedValue?.trim() ? <button type="button" className="mail-copy-value" title="点击复制" onClick={() => void copyMailValue(storedValue)}>{storedValue}</button> : '—' : displayValue ?? '—'}</Table.Td>;
          })}<Table.Td>{item.fields?.public_review_result?.value ?? '—'}</Table.Td>{fields.filter(field => !['shop_status','public_review_result','registration_remark','ad_phone_number','shop_name','shop_password','shop_email','shop_email_password','payment_method'].includes(field.key)).map(field => {
            const storedValue = item.fields?.[field.key]?.value;
            if (field.key === 'country') return <Fragment key={field.key}>
              <Table.Td>{typeof item.network_config_row === 'number' ? `第 ${item.network_config_row} 行` :
              item.network_config_row === 'missing' ? '原配置已移除' :
              historicalRows?.[item.id] ? `第 ${historicalRows[item.id]} 行（历史匹配）` : '未绑定'}</Table.Td>
              <Table.Td>{countries.find(entry => entry.code === storedValue)?.name ?? storedValue ?? '—'}</Table.Td>
            </Fragment>;
            const displayValue = field.key === 'ad_phone_number' ? storedValue || undefined : storedValue;
            const className = field.key === 'shop_email' ? 'mail-primary' : undefined;
            if (copyableMailFields.has(field.key)) {
              return <Table.Td key={field.key} className={className}>
                {storedValue?.trim() ? <button type="button" className="mail-copy-value" title="点击复制" onClick={() => void copyMailValue(storedValue)}>{storedValue}</button> : '—'}
              </Table.Td>;
            }
            return <Table.Td key={field.key} className={className}>{displayValue ?? '—'}</Table.Td>;
          })}<Table.Td>{item.ip_refresh_url ? <button type="button" className="refresh-link" title="点击复制 IP 刷新链接" aria-label={`${item.email} IP 刷新链接，点击复制`} onClick={() => void copyMailValue(item.ip_refresh_url!, 'IP 刷新链接已复制')}><Link size={18} aria-hidden="true" /></button> : <input className="url-input" aria-label={`${item.email} IP 刷新链接`} defaultValue="" placeholder="HTTPS 刷新链接" onBlur={event => {
            const value = event.currentTarget.value.trim();
            if (value) void updateRefreshUrl(item.id, value);
          }} />}</Table.Td><Table.Td>{item.filename}</Table.Td><Table.Td>{new Date(item.imported_at).toLocaleString()}</Table.Td><Table.Td className="mail-actions"><div className="mail-action-controls">{allowsBit(item) || classifyRegistrationRetry(item.fields) === 'eligible' ? <>
            {item.registration_route === null || classifyRegistrationRetry(item.fields) === 'eligible' ? <Menu position="bottom-start" withinPortal>
              <Menu.Target><Button variant="default" size="sm" rightSection={<ChevronDown size={14} />}>启动</Button></Menu.Target>
              <Menu.Dropdown>
                <Menu.Item disabled={!!rowActions[item.id] || !canUseNetwork(item.id) || classifyRegistrationRetry(item.fields) !== 'eligible'}
                  onClick={() => void runRowAction(item.id, 'launch', () => startAccount(item), true)}>比特启动</Menu.Item>
                <Menu.Item disabled={!!rowActions[item.id] || country !== 'GB' || classifyRegistrationRetry(item.fields) !== 'eligible'}
                  onClick={() => void runRowAction(item.id, 'ios-launch', () => window.desktop.startIosAccount(Number(item.id), country), true)}>iOS 启动</Menu.Item>
              </Menu.Dropdown>
            </Menu> : <Button variant="default" size="sm" disabled={!!rowActions[item.id] || !canUseNetwork(item.id) || classifyRegistrationRetry(item.fields) !== 'eligible'} loading={rowActions[item.id] === 'launch'} onClick={()=>void runRowAction(item.id, 'launch', () => startAccount(item), true)}>启动</Button>}
            {allowsBit(item) && <><Button variant="default" size="sm" disabled={!!rowActions[item.id] || (!canUseNetwork(item.id) && !mustFinishUnregisteredCleanup(item)) || !item.bitbrowser_window_id?.trim()} loading={rowActions[item.id] === 'open'} onClick={()=>void runRowAction(item.id, 'open', () => openAccountWindow(item))}>打开</Button><Button variant="default" size="sm" disabled={!!rowActions[item.id] || !canUseNetwork(item.id) || !item.bitbrowser_window_id || !canAutomaticallyStartRegistration(item.fields)} loading={rowActions[item.id] === 'registration'} onClick={()=>void runRowAction(item.id, 'registration', () => startRegistration(item), true)}>邮箱注册</Button><Button variant="default" size="sm" title={rowActions[item.id] ? '本账号正在执行任务，结束后恢复操作；其他账号可正常操作' : country !== 'GB' ? '该国家尚未配置申诉流程' : !item.bitbrowser_window_id ? '尚未绑定窗口' : item.fields?.shop_status?.value !== '已封禁' ? '仅已封禁账号可申诉' : '提交申诉或恢复核对已有回执'} disabled={!!rowActions[item.id] || !canUseNetwork(item.id) || country !== 'GB' || !item.bitbrowser_window_id?.trim() || item.fields?.shop_status?.value !== '已封禁'} loading={rowActions[item.id] === 'appeal'} onClick={() => void runRowAction(item.id, 'appeal', () => window.desktop.startAppeal(item.id,country), true)}>申诉</Button></>}</> : item.registration_route === 'ios' ? canContinueIosEmailVerification(item) ? <Button size="sm" variant="default" disabled={!!rowActions[item.id] || country !== 'GB'} loading={rowActions[item.id] === 'ios-email-verification'} onClick={() => void runRowAction(item.id, 'ios-email-verification', () => window.desktop.continueIosEmailVerification(Number(item.id),country), true)}>继续邮箱验证</Button> : <Button size="sm" variant="default" disabled={!!rowActions[item.id] || country !== 'GB' || classifyRegistrationRetry(item.fields) !== 'eligible'} loading={rowActions[item.id] === 'ios-launch'} onClick={() => void runRowAction(item.id, 'ios-launch', () => window.desktop.startIosAccount(Number(item.id), country), true)}>启动</Button> : <span>路线待核实</span>}<Switch className="mail-enabled-switch" aria-label={`${item.email} 启用`} onLabel="启用" offLabel="停用" checked={item.enabled} onChange={async event=>{const enabled=event.currentTarget.checked;try {await window.desktop.setEmailEnabled(item.id,enabled,country);setMail(current=>({...current,emails:current.emails.map(email=>email.id===item.id?{...email,enabled}:email)}));}catch(error){setNotice(error instanceof Error?error.message:'状态更新失败');}}} /><Button color="red" variant="light" size="xs" aria-label={`删除 ${item.email}`} onClick={async()=>{try{await window.desktop.deleteEmailAccount(item.id,country);const fresh=await window.desktop.listEmailAccounts(country);setMail(fresh);setNotice(`已删除邮箱账号 ${item.email}。`);}catch(error){setNotice(error instanceof Error?error.message:'删除失败');}}}>删除</Button></div></Table.Td></Table.Tr>;
          })}{!visibleEmails.length&&<Table.Tr><Table.Td colSpan={fields.length+9} className="empty">{dbStatus === '连接中' ? '正在读取邮箱账号…' : dbStatus === '连接失败' ? '无法读取邮箱账号。' : mailScope === 'local' && !scopedEmails.length ? '当前国家暂无本机导入的邮箱账号。' : hasMailFilters ? '没有符合筛选条件的邮箱账号。' : '导入邮箱文件后，邮箱账号会显示在这里并存入数据库。'}</Table.Td></Table.Tr>}</Table.Tbody></Table></ScrollArea><Group className="pagination" justify="space-between"><Text c="dimmed">{hasMailFilters ? '匹配账号' : '邮箱总数'} {selectedEmails.length} · 第 {mailPage} / {mailPageCount} 页 · 每页 20 条</Text><Group gap="xs"><Button variant="default" size="sm" disabled={mailPage<=1} onClick={()=>setMailPage(p=>p-1)}>上一页</Button><Button variant="default" size="sm" disabled={mailPage>=mailPageCount} onClick={()=>setMailPage(p=>p+1)}>下一页</Button></Group></Group></Paper>
        </> : <>

        <div className="workbench-header">
          <div className="workbench-services" role="group" aria-label="服务状态">
            {queue === 'running'
              ? <div className="worker-pill"><span className="worker-dot pulse" aria-hidden="true" /><Text fw={600}>Worker 运行中</Text></div>
              : <ServiceIndicator name="Worker" health={services?.worker} />}
            <ServiceIndicator name="Recorder" health={services?.recorder} />
            <ServiceIndicator name="线上 API" health={services?.online} />
          </div>
          <div className="workbench-controls">
            <div className="workbench-actions" role="group" aria-label="系统操作">
              <Button variant="default" disabled={running} onClick={async () => { await window.desktop.restartWorker(country); setNotice('独立 Worker 已重启。'); }}>重启 Worker</Button>
              <NetworkConfigModal country={country} countryName={countries.find(item => item.code === country)?.name ?? country}
                onSaved={() => { setConcurrency(null); setNotice('系统配置已保存到数据库。'); }} />
            </div>
            <div className="workbench-actions" role="group" aria-label="队列调度">
              <Select className="concurrency-control" label="并发上限" value={String(effectiveConcurrency)} onChange={setConcurrency} data={pairCount ? Array.from({ length: pairCount }, (_, index) => String(index + 1)) : ['0']} disabled={!pairCount} allowDeselect={false} />
              <Button variant="filled" color="green" disabled={Boolean(queueStartReason) || !effectiveConcurrency}
                aria-describedby={queueFailure || services?.recorder.state === 'unavailable' ? 'queue-network-status queue-recorder-status' : 'queue-network-status'}
                onClick={()=>void runQueueCommand('start')}>比特启动</Button>
            <Button variant="default" disabled={country !== 'GB'} onClick={() => {
              void window.desktop.startIosQueue(country,effectiveConcurrency).then(() => {
                messagePanel.showIosDevices();
                setNotice('iOS 队列已启动。');
              }).catch(error => setNotice(error instanceof Error ? error.message : String(error)));
            }}>iOS 启动</Button>
              <Button color="red" variant="light" disabled={workbench.status!=='running' || queueCommand!==null}
                onClick={()=>void runQueueCommand('stop')}>停止调度</Button>
              <Button color="red" variant="light" disabled={!workbench.pending.length || queueCommand!==null || clearingQueue}
                loading={clearingQueue} onClick={()=>void clearWorkbenchQueue()}>清空队列</Button>
            </div>
          </div>
          {queueFailure && <Text id="queue-recorder-status" className="queue-network-status" role="alert" data-unavailable="true">{queueFailure}</Text>}
          {!queueFailure && services?.recorder.state === 'unavailable' && <Text id="queue-recorder-status" className="queue-network-status" role="status" data-unavailable="true">
            {services.recorder.detail ?? '本机 Recorder 不可用'}。启动队列时将重新检查证据写入。
          </Text>}
          <Text id="queue-network-status" className="queue-network-status" role="status"
            data-unavailable={networkReadState === 'error' || (networkReadState === 'ready' && !networkAvailability.free)}>
            {networkReadState === 'ready' && <strong>{networkAvailability.free}/{pairCount} 可用</strong>}
            {networkReadState === 'ready' && queueStartReason && ' · '}{queueStartReason}
          </Text>
        </div>

        <SimpleGrid className="metrics" cols={5} spacing="sm">
          <Metric label="账号总数" value={rows.length} tone="green" />
          <Metric label="等待处理" value={(totals['待处理'] ?? 0)+(totals['待执行'] ?? 0)} />
          <Metric label="执行中" value={rows.filter(x => rowActions[x.row] && x.status!=='待执行').length} />
          <Metric label="成功 / 暂停" value={rows.filter(row=>!rowActions[row.row] && ['已完成','注册成功，未封禁','待验证邮箱','待验证手机号','待验证身份ID','已申诉','已封禁','待复核'].includes(row.status)).length} />
          <Metric label="失败" value={(totals['失败'] ?? 0) + (totals['session blocked'] ?? 0)} tone="red" />
        </SimpleGrid>

        <Paper className="panel" withBorder radius="lg">
          <Group className="panel-head" justify="space-between" align="center">
            <Title order={2}>账号任务</Title>
            <Text className="count">{rows.length} ACCOUNTS</Text>
          </Group>
          <ScrollArea className="table-scroll" type="auto" scrollbarSize={10}>
            <Table className="accounts-table" verticalSpacing="md" horizontalSpacing="sm" highlightOnHover>
              <Table.Thead><Table.Tr><Table.Th>行</Table.Th><Table.Th>ID</Table.Th><Table.Th>本次路线</Table.Th><Table.Th>当前任务</Table.Th><Table.Th>业务状态</Table.Th><Table.Th>BitBrowser 窗口</Table.Th><Table.Th>执行详情</Table.Th><Table.Th>重试 / 关闭</Table.Th></Table.Tr></Table.Thead>
              <Table.Tbody>{rows.map(row => <Table.Tr key={row.row}>
                <Table.Td className="row-num">{row.row}</Table.Td>
                <Table.Td><button type="button" className="task-account-id" aria-label={`查看邮箱账号 ID ${row.row}`}
                  onClick={() => showEmailAccount(row.row)}>{row.row}</button></Table.Td>
                <Table.Td>{row.route==='ios'?'iOS':row.status==='待执行'?'—':'比特浏览器'}</Table.Td>
                <Table.Td>{rowActions[row.row] ? taskActionLabels[rowActions[row.row]] ?? '执行中' : '—'}</Table.Td>
                <Table.Td><Badge className="task-status-badge" variant="light" color={['失败', 'session blocked'].includes(row.status) ? 'red' : ['等待人工指示', '待复核'].includes(row.status) ? 'yellow' : row.status.includes('已') ? 'green' : 'gray'}>{row.status}</Badge></Table.Td>
                <Table.Td>{row.windowId ? <><Text fw={600}>#{row.windowSeq || '—'}</Text><Text size="sm" c="dimmed">{row.windowId}</Text></> : '—'}</Table.Td>
                <Table.Td className="detail"><TaskDetails row={row} /></Table.Td>
                <Table.Td>
                  {row.route !== 'ios' && row.status === '失败' && retryableIds.has(String(row.row)) && <Button variant="subtle" size="sm" onClick={() => void retryTask(row)}>重试</Button>}
                  {row.windowId && row.cleanupStatus !== 'closed' && <Button variant="subtle" size="sm" onClick={() => void window.desktop.closeWindow(row.windowId!,country)}>关闭</Button>}
                </Table.Td>
              </Table.Tr>)}{!rows.length && <Table.Tr><Table.Td colSpan={8} className="empty">从「比特启动」「iOS 启动」或邮箱账号启动任务。</Table.Td></Table.Tr>}</Table.Tbody>
            </Table>
          </ScrollArea>
        </Paper>

        </>}
      </Stack>
        {messagePanel.content}
      </div>
    </AppShell.Main>
  </AppShell>;
}

function Metric({ label, value, tone = '' }: { label: string; value: number; tone?: string }) {
  return <Paper className={`metric ${tone}`} withBorder radius="md"><Text c="dimmed">{label}</Text><Text className="metric-value">{value}</Text></Paper>;
}
