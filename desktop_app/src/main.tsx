import { useEffect, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { Activity, ChevronRight, Copy, FolderDown, HardDrive, ListTodo, Mail, RefreshCw, Settings, Smartphone } from 'lucide-react';
import { accountCopyFields, actions, countries, jobStatusLabels, publicReviewLabels, refreshCheckLabels } from '../src-electron/model';
import type { Account, AccountCopyField, AccountCopyOptions, AccountHistoryPage, Action, Country, Desktop, Device, Job, Link, PublicReviewResult, RefreshCheck, Region, SharedRefreshLink, Snapshot, Step, XinlanClient } from '../src-electron/model';
import { emailImportMaxBytes, emailImportSizeError } from '../src-electron/email-import-format';
import { AccountFilterBar, accountPageSize, emptyAccountFilters, filterAccounts } from './account-filters';
import { AccountHistoryDialog } from './account-history';
import './style.css';

declare global { interface Window { desktop: Desktop } }
const empty: Snapshot = { accounts: [], devices: [], jobs: [], links: [], imports: [], deviceError: null, xinlan: false,
  sharedRefresh: { publisher: null, links: [], error: null } };
type View = 'workbench' | 'accounts' | 'imports' | 'settings';
const navigation = [
  { id: 'workbench', title: '工作台', icon: Activity },
  { id: 'accounts', title: '邮箱账号', icon: Mail },
  { id: 'imports', title: '导入记录', icon: FolderDown },
  { id: 'settings', title: '系统配置', icon: Settings },
] as const;
const actionKeys = Object.keys(actions) as Action[];
const clock = (value: string) => new Date(value).toLocaleString('zh-CN', { hour12: false });
const deviceVersion = (device: Device) => device.ios ? `iOS ${device.ios}` : 'iOS 版本待核实';
const sharedLabels: Record<SharedRefreshLink['state'], string> = {
  available: '空闲', busy: '占用中', cooldown: '冷却中', pending: '待核实', unknown: '状态过期',
};
const refreshCheckText = (check: RefreshCheck) =>
  `${refreshCheckLabels[check.status]} · ${clock(new Date(check.at * 1000).toISOString())}`;

function reviewLabel(value: string | null) {
  if (!value) return '—';
  const review = JSON.parse(value) as PublicReviewResult;
  const label = publicReviewLabels[review.state] ?? '未核实';
  return `${label} · ${clock(review.checkedAt)}`;
}

function banTiming(account: Account, noticeAt?: string) {
  if (!account.registration_ui_submitted_at) return noticeAt ? ' · 缺少注册提交时间' : '';
  const elapsed = Date.parse(noticeAt ?? account.first_ban_detected_at ?? '') - Date.parse(account.registration_ui_submitted_at);
  if (!Number.isFinite(elapsed) || elapsed < 0) return noticeAt ? ' · 间隔待核实' : '';
  if (noticeAt) {
    const seconds = Math.floor(elapsed / 1000);
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor(seconds % 86400 / 3600);
    const minutes = Math.floor(seconds % 3600 / 60);
    const duration = [days && `${days} 天`, hours && `${hours} 小时`, minutes && `${minutes} 分`,
      `${seconds % 60} 秒`].filter(Boolean).join(' ');
    return ` · 距提交 ${duration}`;
  }
  const minutes = Math.floor(elapsed / 60000);
  if (minutes < 1) return ' · 距提交不足 1 分钟';
  if (minutes < 60) return ` · 距提交约 ${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return ` · 距提交约 ${hours} 小时 ${minutes % 60} 分钟`;
  return ` · 距提交约 ${Math.floor(hours / 24)} 天 ${hours % 24} 小时`;
}

function ImportFormatDialog({ reason, onClose }: { reason: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="import-format" aria-labelledby="import-format-title" onClose={onClose}>
    <h2 id="import-format-title">导入格式示例</h2>
    {reason && <p className="import-error">{reason}</p>}
    <p>保存为 UTF-8 文本，每行一个账号，无需表头。三列依次为邮箱、邮箱密码和 2FA、辅助邮箱或 OAuth2 令牌中的一项。</p>
    <div><h3>TXT / LOG</h3><p>用至少 4 个英文连字符分隔。</p>
      <pre>demo@example.com----ExamplePass123----EXAMPLE2FA</pre></div>
    <div><h3>CSV</h3><p>用英文逗号分隔。包含逗号或双引号的字段用英文双引号包住，字段内的双引号写两次。</p>
      <pre>{'demo@example.com,"Example,Pass123",EXAMPLE2FA'}</pre></div>
    <form method="dialog"><button autoFocus>知道了</button></form>
  </dialog>;
}

type EditableNetwork = Link & { refresh_url: string | null; socks5: string | null };

function RefreshLinkEditor({ link, pending, onSave, onClose }: {
  link: EditableNetwork; pending: boolean;
  onSave: (label: string, url: string, socks5: string, cooldown: number) => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [label, setLabel] = useState(link.label);
  const [interval, setInterval] = useState(String(Math.max(1, Math.ceil(link.cooldown_seconds / 60))));
  const [url, setUrl] = useState(link.refresh_url ?? '');
  const [proxy, setProxy] = useState(link.socks5 ?? '');
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="import-format refresh-link-editor" aria-labelledby="refresh-link-edit-title" onClose={onClose}>
    <h2 id="refresh-link-edit-title">编辑网络配置</h2>
    <form onSubmit={event => { event.preventDefault(); onSave(label, url, proxy, Number(interval) * 60); }}>
      <label>显示名称<input value={label} maxLength={80} required onChange={event => setLabel(event.target.value)}/></label>
      <label>授权刷新链接<input type="password" autoComplete="off" value={url} required onChange={event => setUrl(event.target.value)}/></label>
      <label>SOCKS5<input type="password" autoComplete="off" value={proxy} required onChange={event => setProxy(event.target.value)}/></label>
      <label>刷新间隔（分钟）<input type="number" min="1" max="1440" required value={interval}
        onChange={event => setInterval(event.target.value)}/></label>
      <div className="refresh-link-editor-actions">
        <button type="button" disabled={pending} onClick={() => dialog.current?.close()}>取消</button>
        <button className="primary" disabled={pending || !label.trim() || !url.trim() || !proxy.trim()}>保存配置</button>
      </div>
    </form>
  </dialog>;
}

function AccountDetailsDialog({ details, copyField, onClose }: {
  details: AccountCopyOptions;
  copyField: (field: AccountCopyField) => Promise<void>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [copying, setCopying] = useState(false);
  const [feedback, setFeedback] = useState('');
  useEffect(() => { dialog.current?.showModal(); }, []);

  async function copy(field: AccountCopyField) {
    setCopying(true);
    setFeedback('');
    try {
      await copyField(field);
      setFeedback(`已复制${accountCopyFields[field]}。`);
    } catch (error) {
      setFeedback(stripIpcError(error));
    } finally { setCopying(false); }
  }

  return <dialog ref={dialog} className="import-format account-details" aria-labelledby="account-details-title" onClose={onClose}>
    <h2 id="account-details-title">账号资料</h2>
    <dl>
      <dt>账号 ID</dt><dd>{details.id}</dd>
      <dt>店铺名</dt><dd>{details.shop_name || '—'}</dd>
      <dt>店铺状态</dt><dd>{details.shop_status}</dd>
      <dt>AD/手机编号</dt><dd>{details.device_number || '—'}</dd>
      <dt>来源文件</dt><dd>{details.filename}</dd>
    </dl>
    <dl>
      {(Object.entries(accountCopyFields) as [AccountCopyField, string][]).map(([field, label]) =>
        <div key={field}><dt>{label}</dt>
          <dd>{field === 'shop_email' && details.email}
            {details.copy_fields.includes(field) ? <button className="text-button" disabled={copying} type="button"
              onClick={() => void copy(field)}><Copy size={15}/> 复制{label}</button> : '—'}
          </dd>
        </div>)}
    </dl>
    <div className="account-details-footer">
      <p role="status">{feedback}</p>
      <form method="dialog"><button autoFocus>关闭</button></form>
    </div>
  </dialog>;
}

function App() {
  const [country, setCountry] = useState<Country>('GB');
  const [view, setView] = useState<View>('workbench');
  const [data, setData] = useState<Snapshot>(empty);
  const [selected, setSelected] = useState<number[]>([]);
  const [accountFilters, setAccountFilters] = useState(emptyAccountFilters);
  const [accountPage, setAccountPage] = useState(1);
  const [importFormat, setImportFormat] = useState<string | null>(null);
  const [draggingFile, setDraggingFile] = useState(false);
  const [action, setAction] = useState<Action>('vinted.google_register');
  const [accountDevice, setAccountDevice] = useState('');
  const [reviewCandidate, setReviewCandidate] = useState<{ accountId: number; value: string } | null>(null);
  const [appealNotice, setAppealNotice] = useState('');
  const [appealBody, setAppealBody] = useState('');
  const [reinstallDevice, setReinstallDevice] = useState('');
  const [refreshLink, setRefreshLink] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState(false);
  const [job, setJob] = useState<Job | null>(null);
  const [accountDetails, setAccountDetails] = useState<AccountCopyOptions | null>(null);
  const [accountHistory, setAccountHistory] = useState<AccountHistoryPage | null>(null);
  const [editingLink, setEditingLink] = useState<EditableNetwork | null>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const [region, setRegion] = useState<Region>('mainland');
  const [uid, setUid] = useState('');
  const [key, setKey] = useState('');
  const [xinlanClient, setXinlanClient] = useState<XinlanClient | null>(null);
  const [statusServer, setStatusServer] = useState('');
  const [statusToken, setStatusToken] = useState('');
  const [refreshUrl, setRefreshUrl] = useState('');
  const [socks5, setSocks5] = useState('');
  const [refreshDevice, setRefreshDevice] = useState('');
  const [registrationLink, setRegistrationLink] = useState('');
  const [linkLabel, setLinkLabel] = useState('');
  const [refreshInterval, setRefreshInterval] = useState(5);
  const currentCountry = useRef(country);
  const dragDepth = useRef(0);
  const importing = useRef(false);
  const countriesList = Object.entries(countries) as [Country, (typeof countries)[Country]][];

  async function refresh(scope: Country) {
    const snapshot = await window.desktop.snapshot(scope);
    if (currentCountry.current === scope) setData(snapshot);
  }

  useEffect(() => {
    const tick = () => { void refresh(country).catch(error => setNotice(stripIpcError(error))); };
    tick();
    const clockId = setInterval(tick, 2500);
    return () => clearInterval(clockId);
  }, [country]);

  useEffect(() => {
    setAppealNotice('');
    setAppealBody('');
  }, [selected, country, action]);

  useEffect(() => {
    const runId = data.jobs.find(item => item.id === job?.id)?.recorder_id || job?.recorder_id;
    if (!runId) return;
    let mounted = true;
    const read = () => void window.desktop.steps(runId).then(items => {
      if (mounted) setSteps(items);
    }).catch(() => { if (mounted) setSteps([]); });
    read();
    const timer = setInterval(read, 1800);
    return () => { mounted = false; clearInterval(timer); };
  }, [job, data.jobs.find(item => item.id === job?.id)?.recorder_id]);

  async function perform(operation: () => Promise<string | void>) {
    setPending(true);
    try {
      setNotice(await operation() || '');
      await refresh(country);
    } catch (error) {
      setNotice(stripIpcError(error));
    } finally {
      setPending(false);
    }
  }

  async function importEmail(file?: File) {
    if (pending || importing.current) return;
    importing.current = true;
    try {
      await perform(async () => {
        const result = file
          ? file.size > emailImportMaxBytes ? { formatError: emailImportSizeError }
            : await window.desktop.importDroppedFile(country, file.name, await file.arrayBuffer())
          : await window.desktop.importFile(country);
        if (!result) return;
        if ('formatError' in result) {
          setImportFormat(result.formatError);
          return result.formatError;
        }
        return `新增 ${result.added} 个账号，跳过 ${result.skipped} 条重复记录。${result.xinlanStatus ?? ''}`;
      });
    } finally { importing.current = false; }
  }

  function dropEmailFile(event: DragEvent<HTMLElement>) {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDraggingFile(false);
    if (view !== 'accounts' || pending || importing.current) return;
    const files = event.dataTransfer.files;
    if (files.length !== 1) {
      const reason = '每次请选择一个 TXT、CSV 或 LOG 文件。';
      setNotice(reason);
      setImportFormat(reason);
      return;
    }
    void importEmail(files[0]);
  }

  function changeCountry(value: Country) {
    currentCountry.current = value;
    setData(empty);
    setCountry(value);
    setSelected([]);
    setAccountDevice('');
    setReviewCandidate(null);
    setReinstallDevice('');
    setRefreshLink('');
    setAccountFilters(emptyAccountFilters);
    setAccountPage(1);
    setNotice('');
    setJob(null);
    setAccountDetails(null);
    setAccountHistory(null);
    setEditingLink(null);
  }

  function openAccountDetails(id: number) {
    void perform(async () => {
      const details = await window.desktop.accountCopyOptions(country, id);
      if (currentCountry.current !== country) return;
      setJob(null);
      setAccountDetails(details);
    });
  }

  function openAccountHistory(id: number) {
    void perform(async () => {
      const history = await window.desktop.accountHistory(country, id);
      if (currentCountry.current === country) setAccountHistory(history);
    });
  }

  function updateAccountFilters(changes: Partial<typeof emptyAccountFilters>) {
    setAccountFilters(filters => ({ ...filters, ...changes }));
    setSelected([]);
    setAccountPage(1);
  }

  function locateTaskAccount(id: number) {
    updateAccountFilters({ ...emptyAccountFilters, id: String(id) });
    setJob(null);
    setView('accounts');
  }

  function checkAccount(row: Account, checked: boolean) {
    setSelected(current => checked ? [...new Set([...current, row.id])] : current.filter(id => id !== row.id));
  }

  const filtered = filterAccounts(data.accounts, accountFilters);
  const pageCount = Math.max(1, Math.ceil(filtered.length / accountPageSize));
  const shownPage = Math.min(accountPage, pageCount);
  const visibleAccounts = filtered.slice((shownPage - 1) * accountPageSize, shownPage * accountPageSize);
  const selectable = visibleAccounts.filter(row => row.enabled).map(row => row.id);
  const selectedRows = data.accounts.filter(item => selected.includes(item.id) && item.enabled);
  const xinlanBatches = new Map<number, { enabled: number; verified: number }>();
  for (const account of data.accounts) {
    if (!account.enabled) continue;
    const batch = xinlanBatches.get(account.import_id) ?? { enabled: 0, verified: 0 };
    batch.enabled++;
    if (account.xinlan_inventory_confirmed && account.xinlan_group) batch.verified++;
    xinlanBatches.set(account.import_id, batch);
  }
  const readyDevices = data.devices.filter(device => device.ready);
  const networkPairs = data.links.filter(link => link.configured);
  const registering = action === 'vinted.google_register' || action === 'vinted.safari_register';
  const selectedRegistrationLink = networkPairs.length === 1 ? networkPairs[0].id :
    networkPairs.find(link => link.id === registrationLink)?.id;
  const reviewingInApp = action === 'vinted.account_review';
  const awaitingShop = reviewingInApp && country === 'GB' && selectedRows.length === 1 &&
    selectedRows[0].registration_state === 'review' && !selectedRows[0].shop_name;
  const candidate = awaitingShop && reviewCandidate?.accountId === selectedRows[0].id ? reviewCandidate.value : '';
  const openingAppeal = action === 'vinted.appeal_open';
  const checkingReceipt = action === 'vinted.appeal_receipt';
  const usingAppeal = openingAppeal || checkingReceipt;
  const requiresAccountDevice = actions[action].requiresDevice || registering && readyDevices.length > 1;
  const canEnqueue = selectedRows.length > 0 && (!reviewingInApp || (country === 'GB' && selectedRows.length === 1 &&
    Boolean(selectedRows[0].shop_name || candidate.trim()))) && (!usingAppeal || (country === 'GB' && selectedRows.length === 1 &&
    selectedRows[0].shop_status === '已封禁' && Boolean(selectedRows[0].first_ban_detected_at) &&
    Boolean(appealNotice.trim()) && (!checkingReceipt || Boolean(appealBody.trim())))) &&
    (!requiresAccountDevice || readyDevices.some(device => device.id === accountDevice)) &&
    (!registering || networkPairs.length < 2 || Boolean(selectedRegistrationLink));
  const counts = {
    ready: readyDevices.length,
    queued: data.jobs.filter(item => item.status === 'queued').length,
    running: data.jobs.filter(item => item.status === 'running').length,
    completed: data.jobs.filter(item => item.status === 'passed').length,
  };
  const focusedJob = data.jobs.find(item => item.id === job?.id) || job;
  const selectedRefresh = networkPairs.find(link => link.id === refreshLink);
  const selectedRefreshDevice = readyDevices.length === 1 ? readyDevices[0] : readyDevices.find(device => device.id === refreshDevice);
  const selectedReinstall = readyDevices.find(device => device.id === reinstallDevice);

  return <div className="workspace">
    <aside className="sidebar">
      <div className="brand">
        <img alt="VT ios" src="./VT-ios/ui/on-dark.svg" />
        <strong>AutoVinted</strong>
      </div>
      <nav aria-label="主导航">{navigation.map(({ id, title, icon: Icon }) =>
        <button key={id} className={view === id ? 'nav selected' : 'nav'} onClick={() => {
          dragDepth.current = 0;
          setDraggingFile(false);
          setView(id);
        }}>
          <Icon size={18}/>{title}<ChevronRight size={15} className="nav-arrow"/>
        </button>)}</nav>
      <div className="sidebar-status"><span className="dot"/><span>本机数据库</span></div>
    </aside>
    <div className="body">
      <header className="topbar">
        <div className="breadcrumbs">AutoVinted-iOS <ChevronRight size={15}/> {navigation.find(item => item.id === view)?.title}</div>
        <label className="country">国家站点 <select value={country} onChange={event => changeCountry(event.target.value as Country)}>
          {countriesList.map(([code, [label]]) => <option key={code} value={code}>{label} · {code}</option>)}
        </select></label>
      </header>
      <main className={view === 'accounts' && draggingFile ? 'import-dragging' : undefined}
        onDragEnter={event => {
          if (view !== 'accounts' || !event.dataTransfer.types.includes('Files')) return;
          dragDepth.current++;
          setDraggingFile(true);
        }}
        onDragLeave={() => {
          if (dragDepth.current > 0 && --dragDepth.current === 0) setDraggingFile(false);
        }}
        onDragOver={event => {
          if (!event.dataTransfer.types.includes('Files')) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = view === 'accounts' && !pending ? 'copy' : 'none';
        }}
        onDrop={dropEmailFile}>
        {notice && <div className="notice" role="status"><span>{notice}</span><button className="text-button" onClick={() => setNotice('')}>关闭</button></div>}
        {view === 'workbench' && <>
          <div className="page-title"><div><h1>工作台</h1><p>查看真机、任务队列和执行记录</p></div>
            <button onClick={() => setView('accounts')}>选择账号 <ChevronRight size={16}/></button></div>
          <div className="metrics">
            {[['真机已就绪', counts.ready], ['待运行', counts.queued], ['运行中', counts.running], ['已完成', counts.completed]]
              .map(([label, value]) => <div key={label} className="metric"><span>{label}</span><strong>{value}</strong></div>)}
          </div>
          <section className="panel"><div className="section-head"><h2><Smartphone size={18}/> 已连接的 iPhone</h2></div>
            {data.deviceError ? <p className="empty">{data.deviceError}</p> : data.devices.length
              ? <div className="device-list">{data.devices.map(device => <article className="device" key={device.id}>
                <div className="device-icon"><Smartphone size={20}/></div><div><strong>{device.label}</strong><span>{deviceVersion(device)}</span></div>
                <span className={device.ready ? 'tag success' : 'tag'}>{device.reason}</span>
              </article>)}</div> : <p className="empty">暂无通过 USBMUX 识别的 iPhone</p>}
          </section>
          <section className="panel"><div className="section-head"><h2><ListTodo size={18}/> 独立任务</h2></div>
            <div className="task-options">{actionKeys.map(id => {
              const task = actions[id];
              const refreshTask = id === 'environment.refresh';
              const target = refreshTask ? selectedRefresh : selectedReinstall;
              return <article className={task.account ? 'task' : 'task task-with-target'} key={id}>
                <div><strong>{task.label}</strong><p>{task.hint}</p></div>
                {task.account ? <button disabled={pending} onClick={() => {
                  setAction(id); setAccountDevice(''); setView('accounts');
                }}>选账号</button> : <div className="task-target-controls">
                  {refreshTask ?
                    <select aria-label="环境更新刷新链接" value={selectedRefresh?.id || ''} onChange={event => setRefreshLink(event.target.value)}>
                      <option value="">选择网络配置</option>
                      {networkPairs.map(link => <option value={link.id} key={link.id}>{link.label}</option>)}
                    </select> :
                    <select aria-label="重装用 iPhone" value={selectedReinstall?.id || ''} onChange={event => setReinstallDevice(event.target.value)}>
                      <option value="">选择要重装的 iPhone</option>
                      {readyDevices.map(device => <option value={device.id} key={device.id}>{device.label} · {deviceVersion(device)}</option>)}
                    </select>}
                  {refreshTask && readyDevices.length > 1 && <select aria-label="环境更新用 iPhone"
                    value={selectedRefreshDevice?.id ?? ''} onChange={event => setRefreshDevice(event.target.value)}>
                    <option value="">选择本次使用的 iPhone</option>
                    {readyDevices.map(device => <option key={device.id} value={device.id}>{device.label}</option>)}
                  </select>}
                  <button disabled={pending || !target || (refreshTask && !selectedRefreshDevice)} onClick={() => void perform(async () => {
                    if (!target) return;
                    const jobs = await window.desktop.enqueue(country, id, [], refreshTask ? selectedRefreshDevice?.id : target.id,
                      refreshTask ? target.id : undefined);
                    return jobs.length ? `${target.label} 已加入队列。` : `${target.label} 已有待运行或正在运行的任务。`;
                  })}>{refreshTask ? '更新所选链接' : '排队重装'}</button>
                </div>}
              </article>;
            })}</div>
          </section>
          <section className="panel"><div className="section-head"><h2>任务队列</h2>
            <button disabled={pending || !counts.queued} onClick={() => void perform(async () => {
              await window.desktop.cancelQueue(country); return '已取消待运行任务。';
            })}>取消待运行</button></div>
            <div className="table-scroll"><table><thead><tr><th>任务</th><th>账号</th><th>执行目标</th><th>状态</th><th>开始时间</th><th>详情</th></tr></thead>
              <tbody>{data.jobs.map(item => <tr key={item.id}>
                <td>{actions[item.action].label}</td><td>{item.account_id === null ? '—' :
                  <button type="button" className="text-button" aria-label={`定位账号 ${item.account_id}`}
                    onClick={() => locateTaskAccount(item.account_id!)}>{item.account_id}</button>}</td>
                <td>{[item.device ? data.devices.find(device => device.id === item.device)?.label || '设备待连接' : '',
                  data.links.find(link => link.id === item.link_id)?.label].filter(Boolean).join(' · ') || '—'}</td>
                <td><span className={`tag ${item.pending_verification ? 'blocked' : item.status}`}>
                  {item.pending_verification ? '待核实' : jobStatusLabels[item.status]}</span></td>
                <td>{item.started_at ? clock(item.started_at) : '—'}</td>
                <td><button className="text-button" onClick={() => { setSteps([]); setJob(item); }}>查看</button></td>
              </tr>)}</tbody></table></div>
            {!data.jobs.length && <p className="empty">暂无任务记录</p>}
          </section>
        </>}
        {view === 'accounts' && <>
          <div className="page-title"><div><h1>邮箱账号</h1><p>{data.accounts.length} 个账号 · 已选 {selectedRows.length} 个</p></div>
            <div className="import-controls">
              <span>可拖放 TXT、CSV 或 LOG 文件</span>
              <button className="text-button" onClick={() => setImportFormat('')}>格式示例</button>
              <button className="primary" disabled={pending} onClick={() => void importEmail()}><FolderDown size={18}/> 导入账号</button>
            </div></div>
          <section className="panel">
          <AccountFilterBar key={country} accounts={data.accounts} sources={data.imports} filters={accountFilters}
            update={updateAccountFilters} clear={() => updateAccountFilters(emptyAccountFilters)}/>
          <div className="toolbar">
            <button disabled={pending || !selectedRows.length || !data.xinlan} onClick={() => void perform(() =>
              window.desktop.syncXinlan(country, selectedRows.map(row => row.id)))}>同步心蓝</button>
            <select aria-label="选择任务" value={action} onChange={e => { setAction(e.target.value as Action); setAccountDevice(''); }}>
              {actionKeys.filter(id => actions[id].account).map(id => <option key={id} value={id}
                disabled={['vinted.account_review', 'vinted.appeal_open', 'vinted.appeal_receipt'].includes(id) && country !== 'GB'}>{actions[id].label}</option>)}
            </select>
            {requiresAccountDevice && <select aria-label={openingAppeal ? '申诉用 iPhone'
              : checkingReceipt ? '回执复查用 iPhone' : reviewingInApp ? '复查用 iPhone' : registering ? '注册用 iPhone' : '密码与编号用 iPhone'}
              value={accountDevice} onChange={e => setAccountDevice(e.target.value)}>
              <option value="">{registering ? '选择本次使用的 iPhone' : '选择已登录对应店铺的 iPhone'}</option>
              {readyDevices.map(device => <option key={device.id} value={device.id}>
                {device.label} · {deviceVersion(device)}</option>)}
            </select>}
            {registering && networkPairs.length > 1 && <select aria-label="注册用网络配置"
              value={selectedRegistrationLink ?? ''} onChange={event => setRegistrationLink(event.target.value)}>
              <option value="">选择本次使用的网络配置</option>
              {networkPairs.map(link => <option key={link.id} value={link.id}>{link.label}</option>)}
            </select>}
            <button className="primary" disabled={pending || !canEnqueue} onClick={() => void perform(async () => {
              if (openingAppeal) {
                const jobs = await window.desktop.enqueueAppealOpen(country, selectedRows[0].id, accountDevice, appealNotice.trim());
                setAppealNotice('');
                return `新增 ${jobs.length} 项申诉入口任务。`;
              }
              if (checkingReceipt) {
                const jobs = await window.desktop.enqueueAppealReceipt(country, selectedRows[0].id, accountDevice,
                  appealNotice.trim(), appealBody.trim());
                setAppealNotice('');
                setAppealBody('');
                return `新增 ${jobs.length} 项回执复查。`;
              }
              const jobs = await window.desktop.enqueue(country, action, selectedRows.map(row => row.id),
                requiresAccountDevice ? accountDevice : undefined, registering ? selectedRegistrationLink : undefined,
                awaitingShop ? candidate.trim() : undefined);
              if (awaitingShop) setReviewCandidate(null);
              return `新增 ${jobs.length} 项任务。`;
            })}>加入队列</button>
          </div>
          {awaitingShop && <div className="appeal-fields">
            <label>待核实店铺名<input value={candidate} maxLength={100} onChange={event =>
              setReviewCandidate({ accountId: selectedRows[0].id, value: event.target.value })}/></label>
            <p>请填写所选 iPhone 个人主页显示的店铺名。只有店铺名和已验证邮箱均匹配时，才确认注册结果。</p>
          </div>}
          {usingAppeal && <div className="appeal-fields">
            <label>官方封禁通知或申诉链接<input value={appealNotice} maxLength={2048} onChange={event => setAppealNotice(event.target.value)}/></label>
            {checkingReceipt && <label>已提交的完整申诉正文<textarea value={appealBody} maxLength={10000} rows={3}
              onChange={event => setAppealBody(event.target.value)}/></label>}
          </div>}
          <div className="table-scroll"><table><thead><tr><th><input type="checkbox" aria-label="全选可见账号"
            checked={selectable.length > 0 && selectable.every(id => selected.includes(id))}
            disabled={!selectable.length}
            ref={input => {
              if (input) input.indeterminate = !input.checked && selectable.some(id => selected.includes(id));
            }}
            onChange={event => {
              const checked = event.target.checked;
              setSelected(current => checked ? [...new Set([...current, ...selectable])] : current.filter(id => !selectable.includes(id)));
            }}/></th><th>ID</th><th>邮箱</th><th>店铺名</th><th>店铺状态</th><th>AD/手机编号</th><th>支付方式</th><th>心蓝</th><th>来源</th><th>导入时间</th><th>公开复查</th><th>启用</th><th>资料</th></tr></thead>
            <tbody>{visibleAccounts.map(row => <tr key={row.id} data-selectable={Boolean(row.enabled)} data-selected={selected.includes(row.id)}
              onClick={event => {
                if (!row.enabled || (event.target as Element).closest('button,input,select,textarea,label,a') ||
                    window.getSelection()?.toString()) return;
                checkAccount(row, !selected.includes(row.id));
              }}><td><input type="checkbox" aria-label={`选择 ${row.email}`}
              checked={selected.includes(row.id)} disabled={!row.enabled} onChange={event => checkAccount(row, event.target.checked)}/></td>
              <td>{row.id}</td><td>{row.email}</td><td>{row.shop_name || '—'}</td><td><span className="tag">{row.shop_status}</span>
                {row.official_ban_notice_at && <div>
                  官方封禁通知{banTiming(row, row.official_ban_notice_at)}
                  <br/><time dateTime={row.official_ban_notice_at}>{clock(row.official_ban_notice_at)}</time>
                </div>}
                {row.first_ban_detected_at ? <div title={clock(row.first_ban_detected_at)}>
                  首次发现封禁{!row.official_ban_notice_at && banTiming(row)}</div>
                  : row.mobile_reviewed_at && <div title={clock(row.mobile_reviewed_at)}>已核对 App 店铺</div>}
                {row.appeal_handoff_job_id && <button className="text-button" disabled={pending} onClick={() => void perform(async () => {
                  await window.desktop.releaseAppealHandoff(country, row.appeal_handoff_job_id!);
                  return '已释放申诉用 iPhone。';
                })}>结束手动处理</button>}
                {row.appeal_receipt_at ? <div title={clock(row.appeal_receipt_at)}>官方申诉回执已核实</div>
                  : row.appeal_opened_at && <div title={clock(row.appeal_opened_at)}>已打开官方申诉页</div>}</td>
              <td>{row.device_number || '—'}</td><td>{row.payment_method || '—'}</td>
              <td title={row.xinlan_group ?? undefined}>{row.xinlan_group ? '已核对'
                : row.xinlan_inventory_confirmed ? '待归组' : '待同步'}</td><td>{row.filename}</td><td>{clock(row.created_at)}</td>
              <td>{row.review_result ? <span title={reviewLabel(row.review_result)}>{reviewLabel(row.review_result)}</span> : '—'}
                {row.latest_public_check?.state === 'unverified' && <div title={
                  [clock(row.latest_public_check.checkedAt), row.latest_public_check.reason].filter(Boolean).join(' · ')
                }>{row.latest_public_check.source === 'manual' ? '手动复查待核实' : '定时复查待核实'}</div>}
                {row.next_public_review_at !== null && <div>下次复查 · {clock(new Date(row.next_public_review_at * 1000).toISOString())}</div>}
                {row.shop_name && <button className="text-button" disabled={pending} onClick={() => void perform(async () => {
                  const result = await window.desktop.review(country, row.id);
                  if (result.state === 'unverified') return result.reason || '公开复查待核实。';
                  return result.state === 'visible' ? '公开会员搜索可见。' : '公开会员搜索未找到，店铺封禁状态待复核。';
                })}>复查</button>}</td>
              <td><input type="checkbox" aria-label={`启用 ${row.email}`} checked={Boolean(row.enabled)} disabled={pending}
                onChange={event => void perform(() => window.desktop.enable(country, row.id, event.target.checked))}/></td>
              <td><button className="text-button" disabled={pending} aria-label={`查看 ${row.email} 的账号资料`}
                onClick={() => openAccountDetails(row.id)}>查看资料</button>
                <button className="text-button" disabled={pending} aria-label={`查看 ${row.email} 的账号记录`}
                  onClick={() => openAccountHistory(row.id)}>记录</button>
                <button className="text-button" disabled={pending} aria-label={`删除 ${row.email}`}
                  onClick={() => void perform(async () => {
                    if (!await window.desktop.deleteAccount(country, row.id)) return;
                    setSelected(current => current.filter(id => id !== row.id));
                    return `已删除邮箱账号 ${row.email}。`;
                  })}>删除</button></td>
            </tr>)}</tbody></table></div>
            {!filtered.length && <p className="empty">{data.accounts.length ? '没有符合筛选条件的账号' : '从 TXT、CSV 或 LOG 导入账号'}</p>}
            {filtered.length > 0 && <nav className="toolbar account-pagination" aria-label="账号分页">
              <span>{filtered.length} 个匹配账号 · 第 {shownPage} / {pageCount} 页</span>
              <div className="spacer"/>
              <button type="button" disabled={shownPage <= 1} onClick={() => setAccountPage(shownPage - 1)}>上一页</button>
              <button type="button" disabled={shownPage >= pageCount} onClick={() => setAccountPage(shownPage + 1)}>下一页</button>
            </nav>}
          </section>
        </>}
        {view === 'imports' && <>
          <div className="page-title"><div><h1>导入记录</h1><p>按国家查看来源文件和账号批次</p></div></div>
          <section className="panel"><div className="table-scroll"><table>
            <thead><tr><th>批次</th><th>来源文件</th><th>账号数</th><th>导入时间</th><th>心蓝</th></tr></thead>
            <tbody>{data.imports.map(batch => {
              const counts = xinlanBatches.get(batch.id);
              return <tr key={batch.id}><td>{batch.id}</td><td>{batch.filename}</td><td>{batch.count}</td><td>{clock(batch.created_at)}</td>
                <td>{!data.xinlan ? '未连接' : !counts ? '无启用账号' : `已核对 ${counts.verified}/${counts.enabled}`}
                  {data.xinlan && counts && counts.verified < counts.enabled &&
                    <button className="text-button" disabled={pending} onClick={() => void perform(() =>
                      window.desktop.resumeXinlanBatch(country, batch.id))}>继续同步</button>}
                </td></tr>;
            })}</tbody></table></div>
            {!data.imports.length && <p className="empty">暂无导入记录</p>}
          </section>
        </>}
        {view === 'settings' && <>
          <div className="page-title"><div><h1>系统配置</h1><p>配置心蓝以及当前国家的授权刷新链接</p></div></div>
          <div className="settings-layout">
            <section className="panel settings"><div className="section-head"><h2><Mail size={18}/> 心蓝邮箱助手</h2>
              <span className={data.xinlan ? 'tag success' : 'tag'}>{data.xinlan ? '已连接' : '未连接'}</span></div>
              <div className="settings-inner xinlan-client">
                <p title={xinlanClient?.path}>{xinlanClient
                  ? `本机客户端 ${xinlanClient.version} · ${xinlanClient.running ? '已运行' : xinlanClient.running === null ? '位置待核对' : '未运行'}`
                  : '本机客户端未核验'}</p>
                <div className="xinlan-client-buttons">
                  <button type="button" disabled={pending} onClick={() => void perform(async () => {
                    const client = await window.desktop.findXinlanClient();
                    setXinlanClient(client);
                    return client ? '已核验本机心蓝客户端。' : '未找到心蓝邮箱助手，请选择程序。';
                  })}>查找客户端</button>
                  <button type="button" disabled={pending} onClick={() => void perform(async () => {
                    const client = await window.desktop.chooseXinlanClient();
                    if (client) { setXinlanClient(client); return '已保存本机心蓝客户端位置。'; }
                  })}>选择程序</button>
                  <button type="button" disabled={pending} onClick={() => void perform(() => window.desktop.launchXinlanClient())}>打开心蓝</button>
                </div>
              </div>
              <form onSubmit={event => { event.preventDefault(); void perform(async () => {
                await window.desktop.connectXinlan(region, uid, key); setUid(''); setKey(''); return '已核实心蓝授权。';
              }); }}>
                <label>登录区域<select value={region} onChange={event => setRegion(event.target.value as Region)}>
                  <option value="mainland">中国大陆</option><option value="hongkong">中国香港</option></select></label>
                <label>授权 ID<input required value={uid} onChange={event => setUid(event.target.value)} /></label>
                <label>API Key<input required type="password" value={key} onChange={event => setKey(event.target.value)} /></label>
                <button className="primary" disabled={pending}>核验并连接</button>
              </form>
            </section>
            <section className="panel settings"><div className="section-head"><h2><RefreshCw size={18}/> 网络配置</h2></div>
              <div className="settings-inner"><p>每条配置保存一条刷新链接和对应的 SOCKS5，供一台设备运行任务时使用。</p>
                <form onSubmit={event => { event.preventDefault(); void perform(async () => {
                  await window.desktop.addLink(country, linkLabel, refreshUrl, socks5, refreshInterval * 60);
                  setRefreshUrl(''); setLinkLabel(''); setSocks5(''); return '网络配置已保存。';
                }); }}>
                  <label>授权刷新链接<input type="password" autoComplete="off" required value={refreshUrl}
                    onChange={event => setRefreshUrl(event.target.value)}/></label>
                  <label>显示名称<input required value={linkLabel} onChange={event => setLinkLabel(event.target.value)}/></label>
                  <label>SOCKS5<input type="password" autoComplete="off" required value={socks5} onChange={event => setSocks5(event.target.value)}/></label>
                  <label>刷新间隔（分钟）<input type="number" min={1} max={1440} value={refreshInterval}
                    required onChange={event => setRefreshInterval(Number(event.target.value))}/></label>
                  <button className="primary" disabled={pending || !refreshUrl.trim() || !socks5.trim()}>保存网络配置</button>
                </form>
              </div>
              <div className="link-list">{data.links.map(link => <div key={link.id}>
                <div><strong>{link.label}</strong>{link.lastCheck && <div>{refreshCheckText(link.lastCheck)}</div>}</div>
                {link.device && <span>{data.devices.find(device => device.id === link.device)?.label ?? '任务设备'}</span>}
                <span className="tag">{link.pending_verification ? '待核实' : !link.configured ? '待配置' : link.job_id ? '占用中' : link.ready_after * 1000 > Date.now()
                  ? `冷却至 ${clock(new Date(link.ready_after * 1000).toISOString())}` : '空闲'}</span>
                <button className="text-button" disabled={pending || !!link.job_id || link.pending_verification}
                  aria-label={`编辑 ${link.label}`} onClick={() => void perform(async () => {
                    const pair = await window.desktop.savedNetworkPair(country, link.id);
                    setEditingLink({ ...link, ...pair });
                    return '';
                  })}>编辑</button>
                <button className="text-button" disabled={pending || !!link.job_id || link.pending_verification || link.ready_after * 1000 > Date.now()}
                  aria-label={`移除 ${link.label}`} onClick={() => void perform(async () => {
                    if (await window.desktop.removeLink(country, link.id)) return '已移除网络配置。';
                  })}>移除</button>
              </div>)}</div>
            </section>
            <section className="panel settings shared-refresh">
              <div className="section-head"><h2><RefreshCw size={18}/> 刷新状态同步</h2>
                <span className="tag">{data.sharedRefresh.error ? '同步待核实'
                  : data.sharedRefresh.publisher ? `已连接 · ${data.sharedRefresh.publisher}` : '未连接'}</span></div>
              {!data.sharedRefresh.publisher && <form onSubmit={event => {
                event.preventDefault();
                void perform(async () => {
                  try {
                    await window.desktop.connectRefreshStatus(statusServer, statusToken);
                    return '已连接独立 iOS 刷新状态服务。';
                  } finally {
                    setStatusToken('');
                  }
                });
              }}>
                <label>状态服务地址<input required type="url" value={statusServer} onChange={event => setStatusServer(event.target.value)}/></label>
                <label>此电脑的连接密钥<input required type="password" value={statusToken} onChange={event => setStatusToken(event.target.value)}/></label>
                <button className="primary" disabled={pending}>连接状态服务</button>
              </form>}
              {data.sharedRefresh.publisher && <>
                <div className="toolbar">
                  <button disabled={pending} onClick={() => void perform(async () => {
                    await window.desktop.syncRefreshStatus();
                    return '已更新线上刷新状态。';
                  })}>立即同步</button>
                  <button disabled={pending} onClick={() => void perform(async () => {
                    await window.desktop.stopRefreshStatus();
                    return '已停用本机状态同步。';
                  })}>停用同步</button>
                  {data.sharedRefresh.error && <p>{data.sharedRefresh.error}</p>}
                </div>
                <div className="table-scroll"><table><thead><tr><th>发布端</th><th>链接标识</th><th>线上状态</th><th>最近一次核实</th><th>更新时间</th></tr></thead>
                  <tbody>{data.sharedRefresh.links.filter(link => link.country === country).map(link =>
                    <tr key={`${link.publisher}-${link.id}`}><td>{link.publisher}</td><td>{link.id.slice(0, 8)}</td>
                      <td>{data.sharedRefresh.error ? '待更新' : sharedLabels[link.state]}
                        {!data.sharedRefresh.error && link.state === 'cooldown' && ` · ${link.remainingSeconds} 秒`}</td>
                      <td>{link.lastCheck ? refreshCheckText(link.lastCheck) : '—'}</td>
                      <td>{clock(link.observedAt)}</td></tr>)}</tbody></table></div>
                {!data.sharedRefresh.links.some(link => link.country === country) && <p className="empty">当前站点暂无同步状态</p>}
              </>}
            </section>
          </div>
        </>}
      </main>
      {importFormat !== null && <ImportFormatDialog reason={importFormat} onClose={() => setImportFormat(null)}/>}
      {accountDetails && <AccountDetailsDialog details={accountDetails} onClose={() => setAccountDetails(null)}
        copyField={field => window.desktop.copyAccountField(country, accountDetails.id, field)}/>}
      {accountHistory && <AccountHistoryDialog country={country} firstPage={accountHistory} close={() => setAccountHistory(null)}/>}
      {editingLink && <RefreshLinkEditor link={editingLink} pending={pending}
        onClose={() => setEditingLink(null)} onSave={(label, url, proxy, cooldown) => void perform(async () => {
          await window.desktop.updateLink(country, editingLink.id, label, url, proxy, cooldown);
          setEditingLink(null);
          return '已更新网络配置。';
        })}/>}
    </div>
    {focusedJob && <aside className="detail" aria-label="任务详情">
      <div className="section-head"><h2><HardDrive size={18}/> 任务详情</h2><button onClick={() => setJob(null)}>关闭</button></div>
      <div className="detail-body"><h3>{actions[focusedJob.action].label}</h3><p>{jobStatusLabels[focusedJob.status]}</p>
        {focusedJob.detail && <p>{focusedJob.detail}</p>}
        {focusedJob.recorder_id && <p className="run-id">{focusedJob.recorder_id}</p>}
        {focusedJob.has_evidence && <button disabled={pending} onClick={() => void perform(async () => {
          await window.desktop.openJobEvidence(country, focusedJob.id);
        })}>查看原始截图</button>}
        {steps.length ? <ol className="steps">{steps.map(step => <li key={step.seq}><span>{step.action}</span>
          <small>{step.status}{step.duration_ms == null ? '' : ` · ${step.duration_ms} ms`}</small></li>)}</ol>
          : <p>暂无步骤记录</p>}
      </div>
    </aside>}
  </div>;
}

function stripIpcError(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': Error: /, '');
}

createRoot(document.getElementById('root')!).render(<App/>);
