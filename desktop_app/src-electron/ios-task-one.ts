import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { app } from 'electron';
import { getIosDevices } from './ios-devices.js';
import { nativeUiPython } from './windows-clients.js';
import type { RecorderService } from './recorder-service.js';

type Run = { id: string; status: string; flow_name: string; device_id?: string; summary?: string };
type Step = { seq: number; action: string; status: string; error_message?: string };
export type IosTaskOneReceipt = { run: Run; steps: Step[] };

export class IosTaskOne {
  private active = new Map<string, ChildProcess>();
  private completions = new Map<string, Promise<void>>();
  private outcomes = new Map<string, {status: string; phase?: string; exitCode?: number}>();
  private latest = new Map<string, string>();
  private latestTwo = new Map<string, string>();

  constructor(private recorder: RecorderService) {}
  get busy() { return this.active.size > 0; }
  isDeviceBusy(udid: string) { return this.active.has(udid.toLowerCase()); }

  async start(udid: string) {
    return this.startAction(udid, 'run_task_one.py');
  }

  async startTwo(udid: string, refresh: () => Promise<{state: string; cooldown: number}>) {
    return this.startAction(udid, 'run_task_two.py', refresh);
  }

  async startThree(udid: string, cycleId: string, country: string, accountId: number,
    rpc: (method: string, payload: Record<string, unknown>) => Promise<unknown>,
    onEvent: (event: {type?: string; phase?: string; runId?: string; status?: string}) => void) {
    return this.startAction(udid, 'run_task_three.py', undefined, {
      args: [cycleId, country, String(accountId)], rpc, onEvent,
    });
  }

  private async startAction(udid: string, scriptName: string,
    refresh?: () => Promise<{state: string; cooldown: number}>,
    options?: {args: string[]; rpc: (method: string, payload: Record<string, unknown>) => Promise<unknown>;
      onEvent: (event: {type?: string; phase?: string; runId?: string; status?: string}) => void}) {
    const inventory = await getIosDevices();
    if (inventory.status !== 'ok') throw new Error(inventory.detail ?? '无法读取 iOS 设备。');
    const device = inventory.devices.find(row => row.udid.toLowerCase() === udid?.toLowerCase());
    if (!device || device.osVersion !== '18.5' || device.productType !== 'iPhone12,1') {
      throw new Error('请选择已连接、iOS 18.5 的 iPhone 11。');
    }
    if (this.active.has(device.udid.toLowerCase())) throw new Error('该设备已有 iOS 任务在执行。');
    const python = nativeUiPython();
    if (!python) throw new Error('找不到桌面端共用的 Python。');
    await this.recorder.checkWritable();
    const endpoint = await this.recorder.connection();
    const root = app.isPackaged
      ? path.join(process.resourcesPath, 'ios-automation')
      : path.join(app.getAppPath(), 'ios_automation');
    const script = path.join(root, scriptName);
    const tools = path.join(process.resourcesPath, 'ios-tools');
    const key = device.udid.toLowerCase();
    const child = spawn(python, ['-I', '-X', 'utf8', '-B', script, device.udid, ...(options?.args ?? [])], {
      cwd: root, windowsHide: true, stdio: [refresh || options ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      env: { ...process.env, VINTED_TEST_DB_URL: endpoint.url,
        AUTOVINTED_RECORDER_KEY: endpoint.key ?? '', PYTHONIOENCODING: 'utf-8',
        AUTOVINTED_IOS_CHECKPOINT_DIR: path.join(app.getPath('userData'), 'ios-checkpoints'),
        ...(app.isPackaged ? {
          APPIUM_HOME: path.join(tools, 'appium-home'),
          VINTED_TESSERACT: path.join(tools, 'ocr', 'tesseract.exe'),
          PATH: tools + path.delimiter + (process.env.PATH ?? ''),
        } : {}) },
    });
    this.active.set(key, child);
    this.outcomes.delete(key);
    this.completions.set(key, new Promise<void>(resolve => child.once('close', code => {
      this.active.delete(key);
      const outcome = this.outcomes.get(key) ?? {status: code === 0 ? 'unknown' : 'failed'};
      this.outcomes.set(key, {...outcome, exitCode: code ?? undefined});
      resolve();
    })));
    child.stderr!.resume();
    const lines = createInterface({ input: child.stdout! });
    const started = new Promise<string>((resolve, reject) => {
      let acknowledged = false;
      const timer = setTimeout(() => reject(new Error('真机任务未能启动。')), 90000);
      lines.on('line', line => {
        let event: { type?: string; runId?: string; detail?: string; requestId?: string;
          method?: string; payload?: Record<string, unknown>; status?: string; phase?: string };
        try { event = JSON.parse(line); } catch { return; }
        options?.onEvent(event);
        if (event.type === 'rpc' && options?.rpc && event.requestId && event.method) {
          const requestId = event.requestId;
          void options.rpc(event.method, event.payload ?? {}).then(result => {
            child.stdin?.write(JSON.stringify({requestId, result}) + '\n');
          }, error => {
            const detail = error instanceof Error ? error.message : '桌面操作失败';
            child.stdin?.write(JSON.stringify({requestId, error: detail,
              errorCode: event.method === 'code' && /未找到匹配|尚未返回结果|时间无效|未收到|业务码 [57]/.test(detail)
                ? 'no_fresh_code' : undefined}) + '\n');
          });
        }
        if (event.type === 'refresh' && refresh && event.requestId) {
          const requestId = event.requestId;
          void refresh().then(result => {
            child.stdin?.write(JSON.stringify({requestId, ...result}) + '\n');
          }, error => {
            child.stdin?.write(JSON.stringify({requestId, state: 'error', detail: error instanceof Error ? error.message : '刷新失败'}) + '\n');
          });
        }
        if (event.type === 'started' && event.runId) {
          acknowledged = true;
          clearTimeout(timer);
          if (event.phase === 'task-one' || !refresh && !options) this.latest.set(key, event.runId);
          if (event.phase === 'task-two' || refresh) this.latestTwo.set(key, event.runId);
          resolve(event.runId);
        }
        if (event.type === 'result' && event.status) this.outcomes.set(key, {status:event.status,phase:event.phase});
        if (event.type === 'error') {
          this.outcomes.set(key, {status:'failed',phase:event.phase});
          clearTimeout(timer);
          reject(new Error(event.detail || '真机任务失败。'));
        }
      });
      child.once('error', reject);
      child.once('close', code => {
        clearTimeout(timer);
        if (!acknowledged) reject(new Error(`真机任务提前退出（${code}）。`));
      });
    });
    return { runId: await started };
  }

  waitForDevice(udid: string) {
    return this.completions.get(udid.toLowerCase()) ?? Promise.resolve();
  }

  outcome(udid: string) {
    return this.outcomes.get(udid.toLowerCase());
  }

  async readTwo(udid: string): Promise<IosTaskOneReceipt | null> {
    return this.readAction(udid, this.latestTwo, 'Environment refresh');
  }

  async read(udid: string): Promise<IosTaskOneReceipt | null> {
    return this.readAction(udid, this.latest, 'Vinted uninstall/reinstall');
  }

  private async readAction(udid: string, latest: Map<string, string>, flowName: string): Promise<IosTaskOneReceipt | null> {
    let id = latest.get(udid.toLowerCase());
    if (!id) {
      const deviceId = createHash('sha256').update(udid.toLowerCase()).digest('hex').slice(0, 24);
      const runs = await this.recorder.request<Run[]>('GET',
        '/runs?flow_name=' + encodeURIComponent(flowName) + '&limit=100');
      id = runs.find(run => run.device_id === deviceId)?.id;
      if (id) latest.set(udid.toLowerCase(), id);
    }
    if (!id) return null;
    const run = await this.recorder.request<Run>('GET', '/runs/' + id);
    const steps = await this.recorder.request<Step[]>('GET', '/steps?run_id=' + id);
    if (run.id !== id || run.flow_name !== flowName || !Array.isArray(steps)) {
      throw new Error('Recorder 回执与所选任务不匹配。');
    }
    return { run, steps };
  }

  async drain() {
    await Promise.all([...this.active.values()].map(child => new Promise<void>(resolve => child.once('close', () => resolve()))));
  }
}
