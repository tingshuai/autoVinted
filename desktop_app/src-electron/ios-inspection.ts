import { randomUUID } from 'node:crypto';
import type { IosDevice, IosDeviceInventory, IosInspectionReceipt } from './ios-devices.js';
import type { RecorderService } from './recorder-service.js';

const project = 'AutoVinted-bit-ios';
const flow = 'iOS USB 连接核验';
const action = '核对所选 USB 设备';
const isUdid = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:[a-f\d]{40}|[a-f\d]{8}-?[a-f\d]{16})$/i.test(value);
type Run = { id: string; project: string; flow_name: string; status: string; ended_at: string; summary: string };
type Step = { run_id: string; seq: number; action: string; target: string; status: string; ended_at: string; evidence_json: string };

export class IosInspection {
  private active = new Map<string, Promise<IosInspectionReceipt>>();

  constructor(private recorder: Pick<RecorderService, 'request'>, private devices: () => Promise<IosDeviceInventory>) {}

  inspect(udid: string): Promise<IosInspectionReceipt> {
    if (!isUdid(udid)) throw new Error('请选择有效的 USB 设备编号。');
    const key = udid.toLowerCase();
    const current = this.active.get(key);
    if (current) return current;
    const result = this.record(udid).finally(() => this.active.delete(key));
    this.active.set(key, result);
    return result;
  }

  async drain() {
    await Promise.allSettled(this.active.values());
  }

  private async record(udid: string) {
    const id = randomUUID();
    const started = new Date().toISOString();
    await this.recorder.request('POST', '/runs', {
      id, project, flow_name: flow, flow_version: '1', status: 'running', started_at: started,
      metadata_json: { selected_udid: udid },
    });
    let inventory: IosDeviceInventory;
    try {
      inventory = await this.devices();
    } catch {
      inventory = { status: 'unavailable', devices: [], checkedAt: new Date().toISOString(), detail: '本次 USB 设备读取异常。' };
    }
    const device = inventory.status === 'ok' ? inventory.devices.find(item => item.udid.toLowerCase() === udid.toLowerCase()) : undefined;
    const status = device ? 'passed' : 'failed';
    const detail = device ? '已从本机 USB 清单读回所选设备。'
      : inventory.detail || '本次 USB 清单中没有所选设备。';
    const evidence = device ?? { udid, name: '所选设备', osVersion: null, productType: null };
    try {
      await this.recorder.request('POST', '/steps', {
        id: randomUUID(), run_id: id, seq: 1, action, target: udid, started_at: started,
        ended_at: inventory.checkedAt, status, evidence_json: evidence,
        ...(device ? {} : { error_message: detail }),
      });
      await this.recorder.request('PATCH', '/runs/' + id, { status, ended_at: inventory.checkedAt, summary: detail });
    } catch (error) {
      throw new Error(`运行 ${id} 的 Recorder 写入未获确认。${error instanceof Error ? error.message : ''}`);
    }
    const run = await this.recorder.request<Run>('GET', '/runs/' + id);
    if (run.id !== id || run.status !== status || run.summary !== detail) throw new Error('Recorder 运行记录与本次核验不一致。');
    const receipt = await this.receipt(run);
    if (receipt.udid !== evidence.udid || receipt.name !== evidence.name || receipt.osVersion !== evidence.osVersion ||
        receipt.productType !== evidence.productType || receipt.checkedAt !== inventory.checkedAt) {
      throw new Error('Recorder 设备记录与本次 USB 读数不一致。');
    }
    return receipt;
  }

  async last() {
    const runs = await this.recorder.request<Run[]>('GET', '/runs?flow_name=' + encodeURIComponent(flow) + '&limit=1');
    if (!Array.isArray(runs)) throw new Error('Recorder 运行列表格式异常。');
    return runs.length ? this.receipt(runs[0]) : null;
  }

  private async receipt(run: Run): Promise<IosInspectionReceipt> {
    if (run.project !== project || run.flow_name !== flow || !/^[a-f\d-]{36}$/i.test(run.id)) {
      throw new Error('Recorder 核验记录归属不符。');
    }
    if ((run.status !== 'passed' && run.status !== 'failed') || !Number.isFinite(Date.parse(run.ended_at)) || !run.summary) {
      throw new Error('最近一次设备核验尚无完整的 Recorder 结果。');
    }
    const steps = await this.recorder.request<Step[]>('GET', '/steps?run_id=' + run.id);
    const step = steps[0];
    if (steps.length !== 1 || step.run_id !== run.id || step.seq !== 1 || step.action !== action ||
        step.status !== run.status || !isUdid(step.target) || step.ended_at !== run.ended_at) {
      throw new Error('Recorder 核验步骤不完整。');
    }
    const device = JSON.parse(step.evidence_json) as IosDevice | null;
    if (!device || !isUdid(device.udid) || device.udid.toLowerCase() !== step.target.toLowerCase() ||
        typeof device.name !== 'string' || (device.osVersion !== null && typeof device.osVersion !== 'string') ||
        (device.productType !== null && typeof device.productType !== 'string')) {
      throw new Error('Recorder 缺少对应设备的证据。');
    }
    return { id: run.id, udid: device.udid, name: device.name, osVersion: device.osVersion,
      productType: device.productType, checkedAt: run.ended_at, status: run.status, detail: run.summary };
  }
}
