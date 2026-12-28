import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { app } from 'electron';
import { getIosDevices } from './ios-devices.js';
import { nativeUiPython } from './windows-clients.js';
export class IosTaskOne {
    recorder;
    active = new Map();
    latest = new Map();
    constructor(recorder) {
        this.recorder = recorder;
    }
    get busy() { return this.active.size > 0; }
    async start(udid) {
        const inventory = await getIosDevices();
        const device = inventory.devices.find(row => row.udid.toLowerCase() === udid?.toLowerCase());
        if (inventory.status !== 'ok' || !device || device.osVersion !== '18.5' || device.productType !== 'iPhone12,1') {
            throw new Error('请选择已连接、iOS 18.5 的 iPhone 11。');
        }
        if (this.active.has(device.udid.toLowerCase()))
            throw new Error('该设备已有 iOS 任务在执行。');
        const python = nativeUiPython();
        if (!python)
            throw new Error('找不到桌面端共用的 Python。');
        await this.recorder.checkWritable();
        const endpoint = await this.recorder.connection();
        const root = app.isPackaged
            ? path.join(process.resourcesPath, 'ios-automation')
            : path.join(app.getAppPath(), 'ios_automation');
        const script = path.join(root, 'run_task_one.py');
        const tools = path.join(process.resourcesPath, 'ios-tools');
        const key = device.udid.toLowerCase();
        const child = spawn(python, ['-I', '-B', script, device.udid], {
            cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
            env: { ...process.env, VINTED_TEST_DB_URL: endpoint.url,
                AUTOVINTED_RECORDER_KEY: endpoint.key ?? '', PYTHONIOENCODING: 'utf-8',
                ...(app.isPackaged ? {
                    APPIUM_HOME: path.join(tools, 'appium-home'),
                    VINTED_TESSERACT: path.join(tools, 'ocr', 'tesseract.exe'),
                    PATH: tools + path.delimiter + (process.env.PATH ?? ''),
                } : {}) },
        });
        this.active.set(key, child);
        child.once('close', () => this.active.delete(key));
        child.stderr.resume();
        const lines = createInterface({ input: child.stdout });
        const started = new Promise((resolve, reject) => {
            let acknowledged = false;
            const timer = setTimeout(() => reject(new Error('真机任务未能启动。')), 90000);
            lines.on('line', line => {
                let event;
                try {
                    event = JSON.parse(line);
                }
                catch {
                    return;
                }
                if (event.type === 'started' && event.runId) {
                    acknowledged = true;
                    clearTimeout(timer);
                    this.latest.set(key, event.runId);
                    resolve(event.runId);
                }
                if (event.type === 'error') {
                    clearTimeout(timer);
                    reject(new Error(event.detail || '真机任务失败。'));
                }
            });
            child.once('error', reject);
            child.once('close', code => {
                clearTimeout(timer);
                if (!acknowledged)
                    reject(new Error(`真机任务提前退出（${code}）。`));
            });
        });
        return { runId: await started };
    }
    async read(udid) {
        let id = this.latest.get(udid.toLowerCase());
        if (!id) {
            const deviceId = createHash('sha256').update(udid.toLowerCase()).digest('hex').slice(0, 24);
            const runs = await this.recorder.request('GET', '/runs?flow_name=' + encodeURIComponent('Vinted uninstall/reinstall') + '&limit=100');
            id = runs.find(run => run.device_id === deviceId)?.id;
            if (id)
                this.latest.set(udid.toLowerCase(), id);
        }
        if (!id)
            return null;
        const run = await this.recorder.request('GET', '/runs/' + id);
        const steps = await this.recorder.request('GET', '/steps?run_id=' + id);
        if (run.id !== id || run.flow_name !== 'Vinted uninstall/reinstall' || !Array.isArray(steps)) {
            throw new Error('Recorder 回执与任务一不匹配。');
        }
        return { run, steps };
    }
    async drain() {
        await Promise.all([...this.active.values()].map(child => new Promise(resolve => child.once('close', () => resolve()))));
    }
}
