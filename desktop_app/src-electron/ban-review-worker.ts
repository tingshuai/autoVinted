import { chromium, type Browser } from 'playwright';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { reviewPublicMember } from './ban-review-page.js';
import type { BanReviewJob } from './ban-review.js';
import type { RegistrationStepRunner } from './registration.js';
import { nativeUiPython, packagedResources } from './windows-clients.js';
import { writeRecorder } from './recorder-worker.js';

const base = process.env.VINTED_TEST_DB_URL ?? 'http://127.0.0.1:8765';
const managed = process.argv.includes('--managed-recorder');
async function record(method: 'GET' | 'POST' | 'PATCH', route: string, payload?: object) {
  if (managed && method !== 'GET' && payload) return writeRecorder(method, route, payload);
  const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json' },
    body: payload === undefined ? undefined : JSON.stringify(payload), signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`Recorder ${route}: HTTP ${response.status}`);
  const recorded=payload as {id?:string;status?:string}|undefined;
  if(method==='POST'&&route==='/runs'&&recorded?.id)process.send?.({type:'recorder-run',id:recorded.id,active:true});
  if(method==='PATCH'&&/^\/runs\/[^/]+$/.test(route)&&recorded?.status&&recorded.status!=='running')process.send?.({type:'recorder-run',id:route.split('/').at(-1),active:false});
}
async function ensureRecorder() {
  try { await record('GET', '/health'); return; } catch { /* restore local service */ }
  if (base !== 'http://127.0.0.1:8765') throw new Error('配置的 Recorder 服务不可用');
  const child = spawn(nativeUiPython(), ['-B', packagedResources ? path.join(packagedResources, 'recorder/local_service.py') : path.resolve(import.meta.dirname, '../../db/local_service.py')], {
    detached: true, stdio: 'ignore', windowsHide: true,
    env: { ...process.env, VINTED_TEST_DB: process.env.VINTED_TEST_DB ?? 'D:\\CodexData\\CodexDownloads\\vinted-test-db\\vinted-tests.sqlite3' },
  });
  child.unref();
  for (let n = 0; n < 40; n++) {
    await new Promise(resolve => setTimeout(resolve, 250));
    try { await record('GET', '/health'); return; } catch { /* wait */ }
  }
  throw new Error('Recorder 恢复失败');
}
const waiters = new Map<string, { resolve: () => void; reject: (e: Error) => void }>();
process.on('message', async (message: any) => {
  if (message.type === 'ban-review-ack') {
    const waiter = waiters.get(message.requestId);
    waiters.delete(message.requestId);
    if (message.error) waiter?.reject(new Error(message.error)); else waiter?.resolve();
    return;
  }
  if (message.type !== 'ban-review') return;
  const job = message.job as BanReviewJob;
  const runId = randomUUID();
  let browser: Browser | undefined, anchor: import('playwright').Page | undefined;
  let openedRun = false, errorMessage: string | undefined, seq = 0;
  const step: RegistrationStepRunner = async (action, operation, evidence) => {
    const id = randomUUID(), started = Date.now();
    await record('POST', '/steps', { id, run_id: runId, seq: ++seq, action, status: 'running',
      started_at: new Date(started).toISOString(), metadata_json: { country: job.country_code, account_row: job.account_id,
        registration_route: job.route ?? 'bit', review_subject: job.window_id, minute: job.minute } });
    try {
      const result = await operation();
      await record('PATCH', `/steps/${id}`, { status: 'passed', ended_at: new Date().toISOString(), duration_ms: Date.now() - started,
        evidence_json: { ...evidence, ...(result && typeof result === 'object' && 'screenshot' in result ? result : {}) } });
      return result;
    } catch (error) {
      await record('PATCH', `/steps/${id}`, { status: 'failed', ended_at: new Date().toISOString(), duration_ms: Date.now() - started,
        error_type: error instanceof Error ? error.name : 'Error', error_message: error instanceof Error ? error.message : '复查异常' });
      throw error;
    }
  };
  try {
    if (!managed) await ensureRecorder();
    await record('POST', '/runs', { id: runId, project: 'Vinted BitBrowser Desktop', flow_name: '注册后公开会员搜索复查',
      flow_version: 'public-member-review-v2', status: 'running', app_name: 'AutoVinted Desktop',
      metadata_json: { country: job.country_code, account_row: job.account_id, registration_route: job.route ?? 'bit',
        review_subject: job.window_id, registration_submitted_at: new Date(job.submitted_at).toISOString(),
        minute: job.minute, workflow_version: job.version, node: process.version, os: process.platform } });
    openedRun = true;
    await step('打开独立的未登录公开浏览器', async () => {
      browser = await chromium.launch({ channel: 'chrome', headless: true });
      anchor = await browser.newPage();
    });
    const fields = Object.fromEntries(Object.entries(job.fields).map(([k, v]) => [k, v?.value ?? null]));
    const result = await reviewPublicMember(anchor!, job.platform_url, fields.shop_name ?? '', step);
    await step('保存公开搜索结果与完整页面证据', () => new Promise<void>((resolve, reject) => {
      const requestId = randomUUID();
      const timer = setTimeout(() => { waiters.delete(requestId); reject(new Error('复查结果保存超时')); }, 10000);
      waiters.set(requestId, { resolve: () => { clearTimeout(timer); resolve(); }, reject: error => { clearTimeout(timer); reject(error); } });
      process.send?.({ type: 'ban-review-save', requestId, result });
    }));
  } catch (error) { errorMessage = error instanceof Error ? error.message : '定时复查失败'; }
  finally {
    await anchor?.close().catch(() => {});
    await browser?.close().catch(() => {});
    if (openedRun) await record('PATCH', `/runs/${runId}`, { status: errorMessage ? 'failed' : 'passed', ended_at: new Date().toISOString(), summary: errorMessage ?? '定时复查完成' }).catch(() => { errorMessage ??= 'Recorder最终状态保存失败'; });
    process.send?.({ type: 'ban-review-complete', error: errorMessage }, () => process.disconnect?.());
  }
});
