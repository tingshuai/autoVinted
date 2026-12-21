export class BitBrowserApi {
  constructor(readonly base = process.env.BITBROWSER_API_URL ?? 'http://127.0.0.1:54345', readonly timeout = Number(process.env.BITBROWSER_TIMEOUT_MS ?? 15000)) {}
  async post(route: string, payload: unknown) {
    const response = await fetch(`${this.base}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(this.timeout) });
    if (!response.ok) throw new Error(`BitBrowser ${route} returned HTTP ${response.status}`);
    const result = await response.json() as any;
    if (result.success === false) throw new Error(`BitBrowser ${route} rejected the request`);
    return result;
  }
  async list() { const result = await this.post('/browser/list', { page: 0, pageSize: 100 }); return result.data?.list ?? result.data ?? []; }
  async detail(id: string) { const result = await this.post('/browser/detail', { id }); return result.data; }
  async pids(id: string) { const result = await this.post('/browser/pids/alive', { ids: [id] }); return result.data?.[id] ?? null; }
  async open(id: string) { return this.post('/browser/open', { id }); }
  async close(id: string) { return this.post('/browser/close', { id }); }
}
export async function refreshIp(url: string, timeout = 15000) {
  const target = new URL(url);
  if (target.protocol !== 'https:' && target.hostname !== '127.0.0.1' && target.hostname !== 'localhost') throw new Error('IP 刷新链接必须使用 HTTPS');
  const response = await fetch(target, { redirect: 'error', signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw new Error(`IP 刷新 HTTP ${response.status}`);
  const body = await response.text();
  if (!/success|成功|ok|刷新/i.test(body)) throw new Error('IP 刷新响应未包含可核验的成功标记');
}
export class XinlanMailbox {
  constructor(readonly url: string, readonly key: string, readonly timeout = 15000) {}
  async codeFor(email: string) {
    const response = await fetch(this.url, { method: 'POST', headers: { Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ email }), signal: AbortSignal.timeout(this.timeout) });
    if (!response.ok) throw new Error(`心蓝邮箱助手 HTTP ${response.status}`);
    const data: any = await response.json();
    if (data.email !== email || !/^[\w.+-]+@[\w.-]+$/.test(data.email)) throw new Error('邮件邮箱与当前账号不匹配');
    const codes = String(data.code ?? data.body ?? '').match(/\b\d{4,8}\b/g) ?? [];
    if (codes.length !== 1) throw new Error('未找到唯一验证码');
    return codes[0];
  }
}
export async function fillBoundVerificationCode(page: any, mailbox: XinlanMailbox, email: string) {
  const input = page.locator('input[autocomplete="one-time-code"], input[name="code"], input[aria-label*="verification code" i]');
  if (await input.count() !== 1 || !await input.isVisible()) return { filled: false };
  const code = await mailbox.codeFor(email);
  await input.fill(code);
  return { filled: true };
}
