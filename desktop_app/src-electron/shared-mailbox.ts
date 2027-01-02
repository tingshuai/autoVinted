import { randomUUID } from 'node:crypto';
import type { BhMailerAccountInput } from './bhmailer-api.js';
import type { parseVintedCodeMail } from './vinted-mail.js';

type Receipt = ReturnType<typeof parseVintedCodeMail> & {purpose?:'login-activity';expiresAt?:string};
export function assertMailReceiptValidity(receipt: Partial<Receipt> | undefined, now = Date.now(), reserveMs = 0) {
  const expires = Date.parse(receipt?.expiresAt ?? '');
  if (!Number.isFinite(expires)) throw Object.assign(new Error('验证码邮件有效期无法确认'), {code:'XINLAN_CODE_VALIDITY_UNKNOWN'});
  if (receipt?.purpose !== 'login-activity' && (receipt?.validitySource !== 'mail-body'
      || receipt.expiryBasis !== 'request-time-conservative' || !Number.isInteger(receipt.validForSeconds)
      || receipt.validForSeconds! < 60 || receipt.validForSeconds! > 3600
      || expires !== Date.parse(receipt.requestedAfter ?? '') + receipt.validForSeconds! * 1000)) {
    throw Object.assign(new Error('验证码邮件期限依据不完整或不一致'), {code:'XINLAN_CODE_VALIDITY_UNKNOWN'});
  }
  if (expires <= now + reserveMs) throw Object.assign(new Error('验证码已过期或不足以完成本次输入提交'), {code:'XINLAN_CODE_EXPIRED'});
}
type Verification = {
  platformUrl?: string; requestedAfter?: number;
  onReceipt?: (receipt: Receipt) => Promise<void>;
  checkPage?: () => Promise<void>;
  onDiagnostic?: (event: Record<string, unknown>) => Promise<void>;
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
    let lastDiagnostic = '';
    const diagnostic = async (phase: string, fields: Record<string, unknown> = {}) => {
      await verification.onDiagnostic?.({at:new Date().toISOString(),taskId:id,phase,...fields});
    };
    await diagnostic('mail_wait_started',{requestedAfter:new Date(verification.requestedAfter!).toISOString(),
      waitBudgetMs:this.timeoutMs,syncBudgetMs:this.syncTimeoutMs});
    while (Date.now() < syncDeadline) {
      if (Date.now() >= deadline) syncing = true;
      // Keep observing the bound page while the one remote operation is in flight.
      // Stopping observation never sends another vendor request.
      // An incomplete sync or uncertain transport must not authorize a site resend.
      const started=Date.now();
      let result: any;
      try {
        result=await this.observeRequest({ operation: 'code', taskId: id, requestedAfter: verification.requestedAfter,
          ...(syncing ? {sync:true} : {}) }, verification.checkPage, syncDeadline);
      } catch(error) {
        await diagnostic('mail_operation_failed',{elapsedMs:Date.now()-started,syncing,
          reasonCode:typeof (error as {code?:unknown})?.code==='string'?(error as {code:string}).code:'MAIL_OPERATION_FAILED'});
        throw error;
      }
      const observed=result?.diagnostic;
      const marker=JSON.stringify([result?.status,observed?.phase,observed?.attempts,observed?.nextReadAt,syncing]);
      if(marker!==lastDiagnostic){
        await diagnostic('mail_operation_observed',{elapsedMs:Date.now()-started,syncing,
          status:['pending','received','empty'].includes(result?.status)?result.status:'invalid',
          ...(Number.isInteger(observed?.attempts)?{attempts:observed.attempts}:{}),
          ...(Number.isFinite(observed?.nextReadAt)?{nextReadAt:observed.nextReadAt}:{})});
        lastDiagnostic=marker;
      }
      if (result?.status === 'received') {
        const receipt = result.receipt as Receipt;
        const sender = 'no-reply@' + new URL(verification.platformUrl ?? 'https://www.vinted.co.uk/').hostname.replace(/^www\./, '');
        const codePattern=this.purpose==='login-activity'?/^\d{4}$/:/^\d{6}$/;
        try {
        if (!receipt || !codePattern.test(receipt.code) || receipt.email !== address || receipt.recipient !== address
          || receipt.sender !== sender || Date.parse(receipt.receivedAt) <= verification.requestedAfter!
          || Date.parse(receipt.receivedAt) > Date.now() + 60000
          || Date.parse(receipt.requestedAfter) !== verification.requestedAfter
          || !Number.isFinite(Date.parse(receipt.receivedAt))) throw Object.assign(new Error('服务端验证码回执与本次账号请求不匹配'),{code:'XINLAN_RECEIPT_IDENTITY_MISMATCH'});
        if (this.purpose==='login-activity' && (receipt.purpose!=='login-activity'
            || !Number.isFinite(Date.parse(receipt.expiresAt??'')) || Date.parse(receipt.expiresAt!)<=Date.now())) {
          throw Object.assign(new Error('登录验证码用途或有效期与本次登录不匹配'),{code:'XINLAN_PURPOSE_OR_VALIDITY_MISMATCH'});
        }
        if(this.purpose==='email-verification' && receipt.purpose==='login-activity') {
          throw Object.assign(new Error('登录活动验证码不能用于邮箱验证'),{code:'XINLAN_PURPOSE_OR_VALIDITY_MISMATCH'});
        }
        assertMailReceiptValidity(receipt);
        } catch(error) {
          await diagnostic('mail_receipt_rejected',{reasonCode:(error as {code?:string}).code??'MAIL_RECEIPT_INVALID'});
          throw error;
        }
        await diagnostic('mail_receipt_accepted',{receivedAt:receipt.receivedAt,expiresAt:receipt.expiresAt,
          validForSeconds:receipt.validForSeconds,validitySource:receipt.validitySource,
          messageAgeMs:Date.now()-Date.parse(receipt.receivedAt)});
        await verification.onReceipt?.(receipt);
        return receipt.code;
      }
      if (syncing && result?.status === 'empty') {
        await diagnostic('mail_wait_finished',{outcome:'empty_after_sync'});
        throw new Error(`本次共享心蓝取码超时，同步一次并复查后仍未收到本轮验证码${result.reason ? '：' + result.reason : ''}`);
      }
      if (result?.status !== 'pending') throw new Error('共享心蓝返回了无效取码状态');
      await this.wait(3000);
    }
    await diagnostic('mail_wait_finished',{outcome:'wait_budget_exhausted',syncing});
    throw new Error(this.purpose==='login-activity'?'本轮登录活动验证码等待超时，保留原任务，未重发或提交':'共享心蓝同步复查未完成，保留原任务，停止重发');
  }
}
