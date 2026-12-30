import { assertRegistrationEligible } from './registration-eligibility.js';
import { canAutomaticallyStartRegistration } from './registration-retry.js';

export type Account = {
  row: number; fields: Record<string, string | null>; refreshUrl: string;
  status: string; windowId?: string; windowSeq?: number; detail?: string;
};
export const FIELD_DEFINITIONS = [
  { key: 'shop_type', label: '店铺类型' },
  { key: 'ad_phone_number', label: 'AD/手机编号' },
  { key: 'country', label: '国家' },
  { key: 'shop_name', label: '店铺名' },
  { key: 'registration_date', label: '注册日期' },
  { key: 'shop_password', label: '店铺密码' },
  { key: 'shop_email', label: '店铺邮箱' },
  { key: 'shop_email_password', label: '店铺邮箱密码' },
  { key: 'two_factor_auth', label: '2FA' },
  { key: 'login_credentials', label: 'OAuth2令牌' },
  { key: 'recovery_email', label: '辅助邮箱' },
  { key: 'shop_verification_phone', label: '店铺接码电话' },
  { key: 'email_verification_phone', label: '邮箱接码电话' },
  { key: 'ip_address', label: 'IP' },
  { key: 'ip_expires_at', label: 'IP到期时间' },
  { key: 'shop_status', label: '店铺状态' },
  { key: 'public_review_result', label: '复查时间/结果' },
  { key: 'ban_interval', label: '封禁间隔' },
  { key: 'payment_method', label: '支付方式' },
  { key: 'registration_remark', label: '备注' },
] as const;
export const JSON_FIELDS = FIELD_DEFINITIONS.map(field => field.key);

export type StructuredField = { label: string; value: string | null };
export type StructuredAccount = Record<typeof FIELD_DEFINITIONS[number]['key'], StructuredField>;

export function toStructuredAccount(values: Record<string, string | null>): StructuredAccount {
  return Object.fromEntries(FIELD_DEFINITIONS.map(field => [field.key, {
    label: field.label,
    value: field.key === 'shop_status' ? (values[field.key] ?? '未注册') : (values[field.key] ?? null),
  }])) as StructuredAccount;
}

export function browserBinding(account: Pick<Account, 'row' | 'fields'>, country = 'GB') {
  const email = (account.fields.shop_email ?? '').trim().toLowerCase();
  let emailHash = 2166136261;
  for (let index = 0; index < email.length; index++) emailHash = Math.imul(emailHash ^ email.charCodeAt(index), 16777619);
  const emailKey = email ? (emailHash >>> 0).toString(16).padStart(8, '0') : `row${account.row}`;
  const key = country === 'GB' ? emailKey : `${country}-${emailKey}`;
  return { name: `Vinted-${key}`, remark: `vinted-account:${key}` };
}

export function accountForRegistration(requested: unknown, saved?: {
  id: number | string;
  fields?: Record<string, { value?: string | null } | null> | null;
  ip_refresh_url?: string | null;
  bitbrowser_window_id?: string | null;
  bitbrowser_window_seq?: string | null;
}): Account {
  const input = requested && typeof requested === 'object' ? requested as Record<string, unknown> : {};
  const row = Number(input.row);
  if (!Number.isSafeInteger(row) || row < 1) throw new Error('邮箱账号行无效');
  if (!saved || Number(saved.id) !== row) throw new Error('邮箱账号不存在');
  if (!saved.bitbrowser_window_id || String(input.windowId ?? '') !== String(saved.bitbrowser_window_id)) throw new Error('请求窗口与该邮箱账号已保存的阶段一绑定不一致');
  const fields = Object.fromEntries(Object.entries(saved.fields ?? {}).map(([key, value]) => [key, value?.value ?? null]));
  assertRegistrationEligible(fields);
  if (!canAutomaticallyStartRegistration(fields)) throw new Error('历史失败须通过“启动”选择路线后重试');
  const windowSeq = Number(saved.bitbrowser_window_seq ?? 0) || undefined;
  return { row, fields, refreshUrl: saved.ip_refresh_url ?? '', status: '注册处理中', windowId: String(saved.bitbrowser_window_id), windowSeq };
}

export async function runQueue<T>(items: T[], concurrency: number, execute: (item: T, index: number) => Promise<void>, isStopped: () => boolean = () => false) {
  const limit = Math.max(1, Math.floor(Number(concurrency) || 1));
  let next = 0;
  const loop = async () => { while (!isStopped()) { const index = next++; if (index >= items.length) return; await execute(items[index], index); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, loop));
}

const emailAddress = /^[^\s@,;"<>]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
const loginCredential = /^(?:M\.C\d+_(?:SN|BAY|BL)\d+\.\d+\.UMsaArtifacts\.|.{120,})/is;

function parseAccountRows(text: string, split: (line: string) => string[] | null, separatorHint: string) {
  const rows: Account[] = [], errors: { row: number; message: string }[] = [];
  text.split(/\r\n|\n|\r/).forEach((line, index) => {
    if (!line.trim()) return;
    const parts = split(line)?.map(value => value.trim());
    if (parts?.length !== 3 || parts.some(value => !value)) {
      errors.push({ row: index + 1, message: separatorHint });
      return;
    }
    if (!emailAddress.test(parts[0])) {
      errors.push({ row: index + 1, message: '第一列的邮箱地址格式不正确' });
      return;
    }
    const [email, password, third] = parts;
    const fields = Object.fromEntries(JSON_FIELDS.map(field => [field, null])) as Record<string, string | null>;
    fields['shop_email'] = email;
    fields['shop_email_password'] = password;
    if (emailAddress.test(third)) fields['recovery_email'] = third;
    else if (loginCredential.test(third)) fields['login_credentials'] = third;
    else fields['two_factor_auth'] = third;
    rows.push({ row: index + 1, fields, refreshUrl: '', status: '待处理' });
  });
  return { rows, errors, totalLines: rows.length + errors.length };
}

export function parseTxt(text: string) {
  return parseAccountRows(text, line => {
    const separator = /-{4,}/g;
    const first = separator.exec(line);
    const second = separator.exec(line);
    if (!first || !second) return null;
    const third = line.slice(separator.lastIndex).trim();
    if (/-{4,}/.test(third) && !loginCredential.test(third)) return null;
    return [line.slice(0, first.index), line.slice(first.index + first[0].length, second.index), third];
  }, '需要以至少 4 个英文连字符（----）分隔 3 个非空字段');
}

export function parseCsv(text: string) {
  return parseAccountRows(text, line => {
    const columns: string[] = [];
    const field = /(?:[ \t]*"((?:[^"]|"")*)"[ \t]*|([^",]*))(,|$)/y;
    for (let index = 0; index < 3; index++) {
      const match = field.exec(line);
      if (!match || Boolean(match[3]) !== (index < 2)) return null;
      columns.push(match[1]?.replaceAll('""', '"') ?? match[2]);
    }
    return columns;
  }, '需要以英文逗号分隔 3 个非空字段，包含逗号或双引号的字段请加英文双引号');
}
