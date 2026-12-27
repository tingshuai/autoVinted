export const countries = {
  GB: ['英国', 'www.vinted.co.uk'], US: ['美国', 'www.vinted.com'], FR: ['法国', 'www.vinted.fr'],
  DE: ['德国', 'www.vinted.de'], IT: ['意大利', 'www.vinted.it'], ES: ['西班牙', 'www.vinted.es'],
  NL: ['荷兰', 'www.vinted.nl'], BE: ['比利时', 'www.vinted.be'], PL: ['波兰', 'www.vinted.pl'], PT: ['葡萄牙', 'www.vinted.pt'],
} as const;
export type Country = keyof typeof countries;

export const actions = {
  'vinted.reinstall': { label: '官方重装', hint: '从 App Store 重装 Vinted', account: false, requiresDevice: true },
  'environment.refresh': { label: '更新环境', hint: '核对代理、刷新链接和 AMG 备份', account: false, requiresDevice: false },
  'vinted.google_register': { label: 'App 注册', hint: '在 Vinted App 注册所选账号', account: true, requiresDevice: false },
  'vinted.safari_register': { label: 'Safari 注册', hint: '在 Safari 隐身模式注册所选账号', account: true, requiresDevice: false },
  'vinted.password_number': { label: '密码与编号', hint: '维护所选账号及 AMG 当前备份', account: true, requiresDevice: true },
  'vinted.account_review': { label: 'App 账号复查', hint: '核对指定 iPhone 当前登录的店铺、验证状态和支付服务商', account: true, requiresDevice: true },
  'vinted.appeal_receipt': { label: '申诉回执复查', hint: '在指定 iPhone 核对官方通知中的已有申诉回执', account: true, requiresDevice: true },
  'vinted.appeal_open': { label: '打开官方申诉', hint: '核对原通知并在指定 iPhone 打开对应的官方申诉页', account: true, requiresDevice: true },
} as const;
export type Action = keyof typeof actions;
export type JobStatus = 'queued' | 'running' | 'passed' | 'failed' | 'blocked' | 'cancelled';
export const jobStatusLabels: Record<JobStatus, string> = {
  queued: '待运行', running: '运行中', passed: '已完成', failed: '失败', blocked: '待处理', cancelled: '已取消',
};
export const publicReviewLabels = { visible: '公开可见', 'not-found': '公开未找到', unverified: '未核实' };
export type Account = {
  id: number; email: string; enabled: number; import_id: number; filename: string; created_at: string;
  shop_name: string | null; device_number: string | null; shop_status: string; registration_state: string;
  xinlan_group: string | null; xinlan_inventory_confirmed: boolean; payment_method: string | null; review_result: string | null;
  latest_public_check: (PublicReviewResult & { source: 'manual' | 'scheduled' }) | null;
  next_public_review_at: number | null;
  mobile_reviewed_at: string | null; registration_ui_submitted_at: string | null;
  first_ban_detected_at: string | null;
  official_ban_notice_at: string | null;
  appeal_receipt_at: string | null;
  appeal_opened_at: string | null;
  appeal_handoff_job_id: string | null;
};
export const accountCopyFields = {
  shop_email: '店铺邮箱', shop_email_password: '邮箱密码', shop_password: '店铺密码',
  two_factor_auth: '2FA', login_credentials: 'OAuth2 令牌', recovery_email: '辅助邮箱',
  shop_verification_phone: '店铺接码电话', email_verification_phone: '邮箱接码电话',
} as const;
export type AccountCopyField = keyof typeof accountCopyFields;
export type AccountCopyOptions = Pick<Account, 'id' | 'email' | 'filename' | 'shop_name' | 'device_number' | 'shop_status'> & {
  copy_fields: AccountCopyField[];
};
export type AccountHistoryKind = 'public' | 'mobile' | 'task';
export type AccountHistoryCursor = [number, AccountHistoryKind, string];
export type AccountHistoryEntry = {
  kind: AccountHistoryKind; event_id: string; happened_at: string; state: string | null;
  source: 'manual' | 'scheduled' | null; username: string | null; summary: string | null;
  action: Action | null; payment_method: string | null; job_id: string | null; recorder_id: string | null;
  has_evidence: boolean;
};
export type AccountHistoryPage = {
  account: Pick<Account, 'id' | 'email'>; entries: AccountHistoryEntry[]; next: AccountHistoryCursor | null;
};
export type Device = { id: string; ios: string | null; label: string; ready: boolean; reason: string };
export type Job = { id: string; action: Action; country?: Country; account_id: number | null;
  recorder_id: string | null; detail: string | null; device: string | null; link_id: string | null;
  status: JobStatus; started_at: string | null; ended_at: string | null; pending_verification?: boolean; has_evidence?: boolean };
export type Link = { id: string; label: string; ready_after: number; cooldown_seconds: number; result: string | null;
  device: string | null; job_id: string | null; pending_verification: boolean; configured: boolean;
  lastCheck?: RefreshCheck };
export type Batch = { id: number; filename: string; created_at: string; count: number };
export type Step = { seq: number; action: string; status: string; duration_ms: number | null };
export const refreshCheckLabels = {
  pending: '刷新待核实', verified: '刷新已确认', 'not-sent': '未发送刷新请求', inspected: '链接状态已核实',
} as const;
export type RefreshCheck = { status: keyof typeof refreshCheckLabels; at: number };
export type SharedRefreshLink = { id: string; country: Country; publisher: string; observedAt: string; stale: boolean;
  state: 'available' | 'busy' | 'cooldown' | 'pending' | 'unknown'; remainingSeconds: number;
  lastCheck?: RefreshCheck };
export type SharedRefreshStatus = { publisher: string | null; links: SharedRefreshLink[]; error: string | null };
export type Snapshot = { accounts: Account[]; jobs: Job[]; links: Link[]; imports: Batch[];
  devices: Device[]; deviceError: string | null; xinlan: boolean; sharedRefresh: SharedRefreshStatus };
export type Region = 'mainland' | 'hongkong';
export type XinlanClient = { path: string; version: string; running: boolean | null };
export type PublicReviewResult = { state: 'visible' | 'not-found' | 'unverified'; checkedAt: string; reason?: string | null };
export type EmailImportResult = { added: number; skipped: number; xinlanStatus?: string } | { formatError: string };

export interface Desktop {
  snapshot(country: Country): Promise<Snapshot>;
  accountCopyOptions(country: Country, id: number): Promise<AccountCopyOptions>;
  accountHistory(country: Country, id: number, before?: AccountHistoryCursor): Promise<AccountHistoryPage>;
  copyAccountField(country: Country, id: number, field: AccountCopyField): Promise<void>;
  importFile(country: Country): Promise<EmailImportResult | null>;
  importDroppedFile(country: Country, filename: string, contents: ArrayBuffer): Promise<EmailImportResult>;
  enqueue(country: Country, action: Action, ids: number[], device?: string, linkId?: string, reviewCandidate?: string): Promise<string[]>;
  enqueueAppealReceipt(country: Country, id: number, device: string, noticeUrl: string, body: string): Promise<string[]>;
  enqueueAppealOpen(country: Country, id: number, device: string, noticeUrl: string): Promise<string[]>;
  releaseAppealHandoff(country: Country, jobId: string): Promise<void>;
  cancelQueue(country: Country): Promise<void>;
  enable(country: Country, id: number, enabled: boolean): Promise<void>;
  deleteAccount(country: Country, id: number): Promise<boolean>;
  steps(id: string): Promise<Step[]>;
  openJobEvidence(country: Country, jobId: string): Promise<void>;
  connectXinlan(region: Region, uid: string, sign: string): Promise<void>;
  findXinlanClient(): Promise<XinlanClient | null>;
  chooseXinlanClient(): Promise<XinlanClient | null>;
  launchXinlanClient(): Promise<string>;
  resumeXinlanBatch(country: Country, importId: number): Promise<string>;
  syncXinlan(country: Country, ids: number[]): Promise<string>;
  review(country: Country, id: number): Promise<PublicReviewResult>;
  addLink(country: Country, label: string, url: string, socks5: string, cooldown: number): Promise<void>;
  savedNetworkPair(country: Country, id: string): Promise<{ refresh_url: string | null; socks5: string | null }>;
  updateLink(country: Country, id: string, label: string, url: string, socks5: string, cooldown: number): Promise<void>;
  removeLink(country: Country, id: string): Promise<boolean>;
  connectRefreshStatus(server: string, token: string): Promise<void>;
  stopRefreshStatus(): Promise<void>;
  syncRefreshStatus(): Promise<void>;
}
