import { Buffer } from 'node:buffer';
import { requestBudgets } from './request-budgets.js';
function encode(value) {
    if (Buffer.isBuffer(value))
        return { __autovintedType: 'bytea', base64: value.toString('base64') };
    // PostgreSQL accepts ISO timestamps as parameters. The online API tags dates only in results.
    if (value instanceof Date)
        return value.toISOString();
    if (Array.isArray(value))
        return value.map(encode);
    return value;
}
function decode(value) {
    if (Array.isArray(value))
        return value.map(decode);
    if (value && typeof value === 'object') {
        const item = value;
        if (item.__autovintedType === 'bytea' && typeof item.base64 === 'string')
            return Buffer.from(item.base64, 'base64');
        if (item.__autovintedType === 'date' && typeof item.value === 'string')
            return new Date(item.value);
        return Object.fromEntries(Object.entries(item).map(([key, nested]) => [key, decode(nested)]));
    }
    return value;
}
export class RemotePool {
    token = '';
    tokenExpiresAt = 0;
    renewing = null;
    baseUrl;
    constructor(baseUrl) {
        if (!baseUrl.startsWith('https://'))
            throw new Error('线上数据接口必须使用 HTTPS');
        this.baseUrl = baseUrl.replace(/\/$/, '');
    }
    get authenticated() { return Boolean(this.token); }
    async request(path, method = 'GET', body, timeoutMs = requestBudgets.online) {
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
            const payload = await response.json();
            if (!response.ok) {
                if (response.status === 401 && this.token === requestToken) {
                    this.token = '';
                    this.tokenExpiresAt = 0;
                }
                const message = typeof payload.error === 'string' ? payload.error : `线上数据服务返回 ${response.status}`;
                const error = new Error(message);
                if (typeof payload.code === 'string')
                    error.code = payload.code;
                throw error;
            }
            return payload;
        }
        catch (error) {
            if (error instanceof Error && error.name === 'AbortError')
                throw new Error('线上数据服务连接超时');
            throw error;
        }
        finally {
            clearTimeout(timeout);
        }
    }
    async login(username, password) {
        if (!username || !password)
            throw new Error('请输入线上账号和密码');
        this.token = '';
        const result = await this.request('/sessions', 'POST', { username, password });
        if (!result.token)
            throw new Error('线上数据服务未返回登录凭据');
        this.token = result.token;
        this.tokenExpiresAt = Date.parse(result.expiresAt) || Date.now() + 14 * 60_000;
        await this.query('SELECT 1 AS ready');
    }
    async ensureSession() {
        if (!this.token)
            throw new Error('请先登录线上数据服务');
        if (Date.now() < this.tokenExpiresAt - 60_000)
            return;
        this.renewing ??= (async () => {
            const result = await this.request('/sessions/refresh', 'POST', {});
            if (!result.token)
                throw new Error('线上登录续期失败');
            this.token = result.token;
            this.tokenExpiresAt = Date.parse(result.expiresAt) || Date.now() + 14 * 60_000;
        })().finally(() => { this.renewing = null; });
        await this.renewing;
    }
    async ping() {
        if (!this.token)
            throw new Error('请先登录线上数据服务');
        await this.query('SELECT 1 AS ready');
    }
    async xinlanRequest(path, method = 'GET', body) {
        if (!/^\/xinlan\/(?:profiles|tasks)(?:\/[a-zA-Z0-9-]+)*(?:\/(?:check|code))?$/.test(path)) {
            throw new Error('心蓝服务请求路径无效');
        }
        await this.ensureSession();
        return this.request(path, method, body, requestBudgets.xinlan);
    }
    async query(sql, values = []) {
        await this.ensureSession();
        const result = await this.request('/sql/query', 'POST', { sql, values: values.map(encode) });
        return { rows: result.rows.map(row => decode(row)), rowCount: result.rowCount };
    }
    async connect() {
        await this.ensureSession();
        const { connectionId } = await this.request('/sql/connections', 'POST', {});
        let released = false;
        return {
            query: async (sql, values = []) => {
                if (released)
                    throw new Error('线上数据库连接已释放');
                await this.ensureSession();
                const result = await this.request('/sql/query', 'POST', { sql, values: values.map(encode), connectionId });
                return { rows: result.rows.map(row => decode(row)), rowCount: result.rowCount };
            },
            release: () => { released = true; void this.request(`/sql/connections/${encodeURIComponent(connectionId)}`, 'DELETE').catch(() => { }); },
        };
    }
    async end() { this.token = ''; this.tokenExpiresAt = 0; }
}
