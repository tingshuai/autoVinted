import { randomUUID } from 'node:crypto';
import type { BhMailerAccountInput } from './bhmailer-api.js';
import type { parseVintedCodeMail } from './vinted-mail.js';

type Receipt = ReturnType<typeof parseVintedCodeMail> & {purpose?:'login-activity';expiresAt?:string};
type Verification = {
  platformUrl?: string; requestedAfter?: number;
  onReceipt?: (receipt: Receipt) => Promise<void>;
  checkPage?: () => Promise<void>;
};
export interface VerificationMailbox {
  prepare?(email: string, checkPage?: () => Promise<void>): Promise<void | {taskId: string; profileId?: string}>;
  codeFor(email: string, credentials?: Omit<BhMailerAccountInput, 'email' | 'groups'>, verification?: Verification): Promise<string>;
}

/** Only task identifiers cross Worker IPC. BHMailer secrets stay on the server. */
export class SharedXinlanMailbox implements VerificationMailbox {
  private tasks = new Map<string, { requestId: string; id?: string; profileId?: string }>();
  constructor(private request: (payload: Record<string, unknown>) => Promise<any>,
    private wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
    private timeoutMs = 20 * 60000,
    private syncTimeoutMs = 2 * 60000,
    private purpose:'email-verification'|'login-activity'='email-verification') {}

  private async observeRequest(payload: Record<string, unknown>, checkPage?: () => Promise<void>, deadline = Date.now() + this.timeoutMs) {
    await checkPage?.();
    let settled = false;
    const pending = this.request(payload).finally(() => { settled = true; });
    while (!settled) {
      await Promise.race([pending.then(() => {}, () => {}), this.wait(1000)]);
      await checkPage?.();
      if (!settled && Date.now() >= deadline) throw new Error('共享心蓝服务响应超时');
    }
    return pending;
  }

  async prepare(email: string, checkPage?: () => Promise<void>) {
    const address = email.trim().toLowerCase();
    if (!address) throw new Error('目标邮箱缺失');
    let task = this.tasks.get(address);
    if (task?.id) return {taskId: task.id, profileId: task.profileId};
    if (!task) { task = { requestId: randomUUID() }; this.tasks.set(address, task); }
    const result = await this.observeRequest({ operation: 'prepare', email: address, taskRequestId: task.requestId,
      ...(this.purpose==='login-activity'?{purpose:this.purpose}:{}) }, checkPage);
    if (!result?.ready || typeof result.id !== 'string') throw new Error('共享心蓝尚未准备好目标邮箱');
    task.id = result.id;
    task.profileId = result.profileId;
    return {taskId: result.id as string, profileId: result.profileId as string | undefined};
  }

  async codeFor(email: string, _credentials: Omit<BhMailerAccountInput, 'email' | 'groups'> = {}, verification: Verification = {}) {
    const address = email.trim().toLowerCase();
    const id = this.tasks.get(address)?.id;
    if (!id) throw new Error('必须先准备心蓝邮箱，再请求站点验证码');
    if (!Number.isFinite(verification.requestedAfter)) throw new Error('缺少本次验证码请求时间');
    const deadline = Date.now() + this.timeoutMs;
    const syncDeadline = deadline + this.syncTimeoutMs;
    let syncing = false;
    while (Date.now() < syncDeadline) {
      if (Date.now() >= deadline) syncing = true;
      // Keep observing the bound page while the one remote operation is in flight.
      // Stopping observation never sends another vendor request.
      // An incomplete sync or uncertain transport must not authorize a site resend.
      const result = await this.observeRequest({ operation: 'code', taskId: id, requestedAfter: verification.requestedAfter,
        ...(syncing ? {sync:true} : {}) }, verification.checkPage, syncDeadline);
      if (result?.status === 'received') {
        const receipt = result.receipt as Receipt;
        const sender = 'no-reply@' + new URL(verification.platformUrl ?? 'https://www.vinted.co.uk/').hostname.replace(/^www\./, '');
        const codePattern=this.purpose==='login-activity'?/^\d{4}$/:/^\d{6}$/;
        if (!receipt || !codePattern.test(receipt.code) || receipt.email !== address || receipt.recipient !== address
          || receipt.sender !== sender || Date.parse(receipt.receivedAt) <= verification.requestedAfter!
          || Date.parse(receipt.receivedAt) > Date.now() + 60000
          || Date.parse(receipt.requestedAfter) !== verification.requestedAfter
          || !Number.isFinite(Date.parse(receipt.receivedAt))) throw new Error('服务端验证码回执与本次账号请求不匹配');
        if (this.purpose==='login-activity' && (receipt.purpose!=='login-activity'
            || !Number.isFinite(Date.parse(receipt.expiresAt??'')) || Date.parse(receipt.expiresAt!)<=Date.now())) {
          throw new Error('登录验证码用途或有效期与本次登录不匹配');
        }
        await verification.onReceipt?.(receipt);
        return receipt.code;
      }
      if (syncing && result?.status === 'empty') {
        throw new Error(`本次共享心蓝取码超时，同步一次并复查后仍未收到本轮验证码${result.reason ? '：' + result.reason : ''}`);
      }
      if (result?.status !== 'pending') throw new Error('共享心蓝返回了无效取码状态');
      await this.wait(3000);
    }
    throw new Error(this.purpose==='login-activity'?'本轮登录活动验证码等待超时，保留原任务，未重发或提交':'共享心蓝同步复查未完成，保留原任务，停止重发');
  }
}
