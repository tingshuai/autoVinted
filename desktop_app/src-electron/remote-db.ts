import { Buffer } from 'node:buffer';
import { requestBudgets } from './request-budgets.js';
import {readExistingMsQuota,matchedMsQuotaError} from './xinlan-ms-quota.js';

type QueryResult<Row = Record<string, unknown>> = { rows: Row[]; rowCount: number | null };
type QueryValue = unknown;

function encode(value: QueryValue): QueryValue {
  if (Buffer.isBuffer(value)) return { __autovintedType: 'bytea', base64: value.toString('base64') };
  // PostgreSQL accepts ISO timestamps as parameters. The online API tags dates only in results.
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(encode);
  return value;
}

function decode(value: QueryValue): QueryValue {
  if (Array.isArray(value)) return value.map(decode);
  if (value && typeof value === 'object') {
    const item = value as Record<string, unknown>;
    if (item.__autovintedType === 'bytea' && typeof item.base64 === 'string') return Buffer.from(item.base64, 'base64');
    if (item.__autovintedType === 'date' && typeof item.value === 'string') return new Date(item.value);
    return Object.fromEntries(Object.entries(item).map(([key, nested]) => [key, decode(nested)]));
  }
  return value;
}

export class RemotePool {
  private token = '';
  private tokenExpiresAt = 0;
  private renewing: Promise<void> | null = null;
  private xinlanTaskProfiles=new Map<string,string>();
  private readonly baseUrl: string;

  constructor(baseUrl: string) {
    if (!baseUrl.startsWith('https://')) throw new Error('线上数据接口必须使用 HTTPS');
    this.baseUrl = baseUrl.replace(/\/$/, '');
  }

  get authenticated(): boolean { return Boolean(this.token); }

  private async request<T>(path: string, method = 'GET', body?: unknown, timeoutMs: number = requestBudgets.online): Promise<T> {
    const controller = new AbortController();
    const requestToken = this.token;
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(requestToken ? { Authorization: `Bearer ${requestToken}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
        cache: 'no-store',
      });
      const payload = await response.json() as Record<string, unknown>;
      if (!response.ok) {
        if (response.status === 401 && this.token === requestToken) {
          this.token = '';
          this.tokenExpiresAt = 0;
        }
        const message = typeof payload.error === 'string' ? payload.error : `线上数据服务返回 ${response.status}`;
        const error = new Error(message) as Error & { code?: string;quotaScope?:string };
        if (typeof payload.code === 'string') error.code = payload.code;
        if(payload.code==='XINLAN_QUOTA_EXHAUSTED'&&['ms_helper','http_api','unknown'].includes(String(payload.quotaScope)))error.quotaScope=String(payload.quotaScope);
        throw error;
      }
      return payload as T;
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw new Error('线上数据服务连接超时');
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  async login(username: string, password: string): Promise<void> {
    if (!username || !password) throw new Error('请输入线上账号和密码');
    this.token = '';
    const result = await this.request<{ token: string; expiresAt: string }>('/sessions', 'POST', { username, password });
    if (!result.token) throw new Error('线上数据服务未返回登录凭据');
    this.token = result.token;
    this.tokenExpiresAt = Date.parse(result.expiresAt) || Date.now() + 14 * 60_000;
    await this.query('SELECT 1 AS ready');
  }

  private async ensureSession(): Promise<void> {
    if (!this.token) throw new Error('请先登录线上数据服务');
    if (Date.now() < this.tokenExpiresAt - 60_000) return;
    this.renewing ??= (async () => {
      const result = await this.request<{ token: string; expiresAt: string }>('/sessions/refresh', 'POST', {});
      if (!result.token) throw new Error('线上登录续期失败');
      this.token = result.token;
      this.tokenExpiresAt = Date.parse(result.expiresAt) || Date.now() + 14 * 60_000;
    })().finally(() => { this.renewing = null; });
    await this.renewing;
  }

  async ping(): Promise<void> {
    if (!this.token) throw new Error('请先登录线上数据服务');
    await this.query('SELECT 1 AS ready');
  }

  async controlRequest<T>(action: string, body: Record<string, unknown>): Promise<T> {
    if (!['register','heartbeat','claim','start','event','status','gate','recover','wdaclaim','wdafinish'].includes(action)) {
      throw new Error('远程执行接口无效');
    }
    await this.ensureSession();
    return this.request<T>('/control/executor/'+action,'POST',body);
  }

  async xinlanRequest<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    if (!/^\/xinlan\/(?:profiles|tasks)(?:\/[a-zA-Z0-9-]+)*(?:\/(?:check|code))?$/.test(path)) {
      throw new Error('心蓝服务请求路径无效');
    }
    await this.ensureSession();
    const result=await this.request<T>(path, method, body, requestBudgets.xinlan);
    const info=result as {id?:string;profileId?:string;ready?:boolean;status?:string;reason?:string};
    if(path==='/xinlan/tasks'&&method==='POST'&&info?.ready&&typeof info.id==='string'&&typeof info.profileId==='string'){
      this.xinlanTaskProfiles.set(info.id,info.profileId);
      if(this.xinlanTaskProfiles.size>500)this.xinlanTaskProfiles.delete(this.xinlanTaskProfiles.keys().next().value!);
    }
    const task=path.match(/^\/xinlan\/tasks\/([a-f\d-]{36})\/code$/i);
    const profile=task?this.xinlanTaskProfiles.get(task[1]):undefined;
    if(method==='POST'&&profile&&info?.status==='pending'&&info.reason){
      const observation=await readExistingMsQuota();
      if(observation){const quota=await matchedMsQuotaError(this,profile,observation);if(quota)throw quota;}
    }
    return result;
  }

  async query<Row = Record<string, unknown>>(sql: string, values: QueryValue[] = []): Promise<QueryResult<Row>> {
    await this.ensureSession();
    const result = await this.request<{ rows: Row[]; rowCount: number | null }>('/sql/query', 'POST',
      { sql, values: values.map(encode) });
    return { rows: result.rows.map(row => decode(row) as Row), rowCount: result.rowCount };
  }

  async connect() {
    await this.ensureSession();
    const { connectionId } = await this.request<{ connectionId: string }>('/sql/connections', 'POST', {});
    let released = false;
    return {
      query: async <Row = Record<string, unknown>>(sql: string, values: QueryValue[] = []): Promise<QueryResult<Row>> => {
        if (released) throw new Error('线上数据库连接已释放');
        await this.ensureSession();
        const result = await this.request<{ rows: Row[]; rowCount: number | null }>('/sql/query', 'POST',
          { sql, values: values.map(encode), connectionId });
        return { rows: result.rows.map(row => decode(row) as Row), rowCount: result.rowCount };
      },
      release: () => { released = true; void this.request(`/sql/connections/${encodeURIComponent(connectionId)}`, 'DELETE').catch(() => {}); },
    };
  }

  async end(): Promise<void> { this.token = ''; this.tokenExpiresAt = 0; }
}
