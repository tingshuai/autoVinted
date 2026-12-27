/** Official BHMailer HTTP API client. Secrets stay in memory and are never logged. */
import fs from 'node:fs';
import path from 'node:path';
import { readSavedXinlanCredentials } from './xinlan-credential-store.js';

export type BhMailerConfig = {
  base: string;
  uid: string;
  sign: string;
  timeoutMs?: number;
};

export type BhMailerAccountInput = {
  email: string;
  pass?: string;
  tfakey?: string;
  clientid?: string;
  refreshtoken?: string;
  proofemail?: string;
  groups?: string;
};

export type BhMailerResponse = {
  code: number;
  msg?: string;
  data?: { result?: string; id?: string; time?: number; email?: string; total?: number; [key: string]: unknown };
};

export class BhMailerGroupListError extends Error {
  constructor(readonly code: number) {
    super(code === 4 ? '心蓝客户端未在线，请登录心蓝后重试。' : '心蓝分组清单读取失败');
  }
}

function envConfig(): BhMailerConfig | null {
  const base = (process.env.XINLAN_BHMAILER_BASE
    ?? process.env.VINTED_BHMAILER_BASE_URL
    ?? 'https://bsh.bhdata.com:30015/bhmailer').replace(/\/$/, '');
  const uid = process.env.XINLAN_BHMAILER_UID ?? process.env.VINTED_BHMAILER_UID ?? '';
  const sign = process.env.XINLAN_BHMAILER_SIGN ?? process.env.VINTED_BHMAILER_SIGN ?? '';
  if (!uid || !sign) return null;
  return { base, uid, sign, timeoutMs: Number(process.env.XINLAN_BHMAILER_TIMEOUT_MS ?? 45000) };
}

export function loadBhMailerConfig(): BhMailerConfig | null {
  const saved = readSavedXinlanCredentials();
  if (saved) return saved;
  const fromEnv = envConfig();
  if (fromEnv) return fromEnv;
  try {
    const appData = process.env.AUTOVINTED_APP_DATA;
    const file = process.env.XINLAN_BHMAILER_CREDENTIALS ?? (appData && path.join(appData, 'xinlan-api.json'));
    if (!file || !fs.existsSync(file)) return null;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<BhMailerConfig>;
    if (!raw.uid || !raw.sign) return null;
    return {
      base: (raw.base ?? 'https://bsh.bhdata.com:30015/bhmailer').replace(/\/$/, ''),
      uid: String(raw.uid),
      sign: String(raw.sign),
      timeoutMs: Number(raw.timeoutMs ?? 45000),
    };
  } catch {
    return null;
  }
}

export class BhMailerApi {
  constructor(readonly config: BhMailerConfig) {}

  static fromEnv(): BhMailerApi | null {
    const config = loadBhMailerConfig();
    return config ? new BhMailerApi(config) : null;
  }

  private async call(act: string, params: Record<string, string> = {}): Promise<BhMailerResponse> {
    const query = new URLSearchParams({
      uid: this.config.uid,
      sign: this.config.sign,
      t: String(Date.now()),
      ...Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined && value !== '')),
    });
    // Prefer the path style verified by the paid API retest; fall back to act= query.
    const urls = [
      `${this.config.base}/${act}?${query}`,
      `${this.config.base}?act=${encodeURIComponent(act)}&${query}`,
    ];
    let lastError: Error | undefined;
    for (const url of urls) {
      try {
        const response = await fetch(url, {
          method: 'GET',
          headers: { 'User-Agent': 'AutoVinted-Desktop-BHMailer' },
          signal: AbortSignal.timeout(this.config.timeoutMs ?? 45000),
          redirect: 'error',
        });
        if (!response.ok) throw new Error(`心蓝 HTTP ${response.status}`);
        return await response.json() as BhMailerResponse;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
      }
    }
    throw lastError ?? new Error('心蓝 API 请求失败');
  }

  async getApiInfo() {
    return this.call('getApiInfo');
  }

  async accountRecords(): Promise<Map<string, Record<string, unknown>>> {
    const emails = new Map<string, Record<string, unknown>>();
    let total: number | undefined;
    for (let page = 1; ; page++) {
      const response = await this.call('accountList', { page: String(page), top: '1000' });
      const rows = response.data?.value;
      const count = response.data?.total;
      if (response.code !== 0 || !Array.isArray(rows) || typeof count !== 'number' ||
          !Number.isSafeInteger(count) || count < 0 || (total !== undefined && count !== total)) {
        throw new Error('心蓝账号清单读取失败');
      }
      total = count;
      for (const row of rows) {
        const address = typeof row?.email === 'string' ? row.email.trim().toLowerCase() : '';
        if (!address || emails.has(address)) throw new Error('心蓝账号清单无法核实');
        emails.set(address, { ...row, email: address });
      }
      if (emails.size === total) return emails;
      if (!rows.length || emails.size > total) throw new Error('心蓝账号清单不完整');
    }
  }

  async accountEmails(): Promise<Set<string>> {
    return new Set((await this.accountRecords()).keys());
  }

  async groups(): Promise<Array<{ id: number; parentId: number; name: string; readOnly: boolean }>> {
    const groups = new Map<number, { id: number; parentId: number; name: string; readOnly: boolean }>();
    let total: number | undefined;
    for (let page = 1; ; page++) {
      const response = await this.call('groupList', { page: String(page), top: '1000' });
      const rows = response.data?.value;
      const count = response.data?.total;
      if (response.code !== 0) throw new BhMailerGroupListError(response.code);
      if (!Array.isArray(rows) || typeof count !== 'number' || !Number.isSafeInteger(count)
          || count < 0 || (total !== undefined && total !== count)) throw new Error('心蓝分组清单读取失败');
      total = count;
      for (const row of rows) {
        if (!Number.isSafeInteger(row.id) || !Number.isSafeInteger(row.parentId) || typeof row.name !== 'string'
            || !row.name || groups.has(row.id)) throw new Error('心蓝分组清单无法唯一核实');
        groups.set(row.id, row);
      }
      if (groups.size === total) return [...groups.values()];
      if (!rows.length || groups.size > total) throw new Error('心蓝分组清单不完整');
    }
  }

  async getAccount(email: string, includePass = false) {
    return this.call('getAccount', { email, pass: includePass ? '1' : '0' });
  }

  async setAccount(input: BhMailerAccountInput) {
    const params: Record<string, string> = { email: input.email };
    if (input.pass) params.pass = input.pass;
    if (input.tfakey) params.tfakey = input.tfakey;
    if (input.clientid) params.clientid = input.clientid;
    if (input.refreshtoken) params.refreshtoken = input.refreshtoken;
    if (input.proofemail) params.proofemail = input.proofemail;
    if (input.groups) params.groups = input.groups;
    let result = await this.call('accountSet', params);
    if (result.code === 1) result = await this.call('setAccount', params);
    return result;
  }

  async findMail(email: string, options: { title: string; from: string; sent: string; fields: string }) {
    return this.call('mailFind', { email, ...options });
  }

  async checkMail(email: string, options: {
    title?: string;
    from?: string;
    sent?: string;
    fields?: string;
    pass?: string;
    tfakey?: string;
    clientid?: string;
    refreshtoken?: string;
    proofemail?: string;
  } = {}) {
    const params: Record<string, string> = {
      email,
      title: options.title ?? process.env.XINLAN_BHMAILER_TITLE ?? 'Vinted',
      from: options.from ?? process.env.XINLAN_BHMAILER_FROM ?? '',
      sent: options.sent ?? process.env.XINLAN_BHMAILER_SENT ?? `-${Number(process.env.XINLAN_BHMAILER_MAX_AGE_MINUTES ?? 10) * 60}`,
      fields: options.fields ?? process.env.XINLAN_BHMAILER_FIELDS ?? String.raw`$BODYTEXT-R|\d{6}$`,
      exmode: '1',
    };
    if (options.pass) params.pass = options.pass;
    if (options.tfakey) params.tfakey = options.tfakey;
    if (options.clientid) params.clientid = options.clientid;
    if (options.refreshtoken) params.refreshtoken = options.refreshtoken;
    if (options.proofemail) params.proofemail = options.proofemail;
    let result = await this.call('checkMail', params);
    if (result.code === 5 && result.msg) {
      const taskId = result.msg;
      for (let attempt = 0; attempt < 8; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 3000));
        result = await this.call('getResult', { id: taskId });
        if (result.code !== 5) break;
      }
    }
    return result;
  }
}

export function parseMailboxOAuth(value: string | null | undefined): { clientid?: string; refreshtoken?: string } {
  const raw = (value ?? '').trim();
  if (!raw) return {};
  const uuid = raw.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0];
  if (raw.startsWith('M.C') || raw.length >= 120) {
    return {
      refreshtoken: uuid ? raw.replace(new RegExp(`----+${uuid}$`), '').replace(/----+$/, '') : raw,
      clientid: uuid ?? process.env.XINLAN_OAUTH_CLIENT_ID ?? undefined,
    };
  }
  return {};
}
