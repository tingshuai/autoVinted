import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { app } from 'electron';
import { getIosDevices, supportedIosDevice, compatibleIosNetworkDevice, iosDeviceRoute } from './ios-devices.js';
import { nativeUiPython } from './windows-clients.js';
import { legacyIosTool } from './ios-connection.js';
export class IosTaskOne {
    recorder;
    active = new Map();
    starting = new Set();
    completions = new Map();
    outcomes = new Map();
    latest = new Map();
    latestTwo = new Map();
    draining = false;
    constructor(recorder) {
        this.recorder = recorder;
    }
    get busy() { return this.active.size > 0 || this.starting.size > 0; }
    isDeviceBusy(udid) { return this.active.has(udid.toLowerCase()) || this.starting.has(udid.toLowerCase()); }
    abortCleanup(udid, token) {
        const child = this.active.get(udid.toLowerCase());
        if (child?.spawnargs.some(arg => arg.endsWith('run_network_cleanup.py')) && child.spawnargs.includes(token))
            child.kill();
    }
    async start(udid) {
        return this.startAction(udid, 'run_task_one.py');
    }
    async startTwo(udid, cycleId, rpc, onEvent) {
        return this.startAction(udid, 'run_task_two.py', undefined, { args: [cycleId], rpc, onEvent });
    }
    async cleanupNetwork(udid, cycleId, rpc, onEvent) {
        return this.startAction(udid, 'run_network_cleanup.py', undefined, { args: [cycleId], rpc, onEvent });
    }
    async startThree(udid, cycleId, country, accountId, rpc, onEvent) {
        return this.startAction(udid, 'run_task_three.py', undefined, {
            args: [cycleId, country, String(accountId)], rpc, onEvent,
        });
    }
    async startEmailVerification(udid, cycleId, country, accountId, rpc, onEvent) {
        return this.startAction(udid, 'run_email_verification.py', undefined, {
            args: [cycleId, country, String(accountId)], rpc, onEvent,
        });
    }
    async startLogin(udid, cycleId, country, accountId, rpc, onEvent) {
        return this.startAction(udid, 'run_vinted_login.py', undefined, {
            args: [cycleId, country, String(accountId)], rpc, onEvent,
        });
    }
    async startAction(udid, scriptName, refresh, options) {
        if (typeof udid !== 'string' || !udid)
            throw new Error('请选择有效的 iOS 设备。');
        if (this.draining)
            throw new Error('桌面端正在退出，不能启动新的 iOS 任务。');
        const startingKey = udid.toLowerCase();
        if (this.isDeviceBusy(udid))
            throw new Error('该设备已有 iOS 任务在执行。');
        this.starting.add(startingKey);
        try {
            const inventory = await getIosDevices();
            if (inventory.status !== 'ok')
                throw new Error(inventory.detail ?? '无法读取 iOS 设备。');
            const device = inventory.devices.find(row => row.udid.toLowerCase() === udid?.toLowerCase());
            const supports = scriptName === 'run_network_cleanup.py' || scriptName === 'run_task_two.py' ? compatibleIosNetworkDevice : supportedIosDevice;
            if (!device || !supports(device)) {
                throw new Error('请选择已连接且在当前流程支持范围内的 iOS 设备。');
            }
            if (device.connection && device.connection.state !== 'ready')
                throw new Error(device.connection.detail);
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
            const script = path.join(root, scriptName);
            const tools = path.join(process.resourcesPath, 'ios-tools');
            const key = device.udid.toLowerCase();
            if (this.draining)
                throw new Error('桌面端正在退出，不能启动新的 iOS 任务。');
            const child = spawn(python, ['-I', '-X', 'utf8', '-B', script, device.udid, ...(options?.args ?? [])], {
                cwd: root, windowsHide: true, stdio: [refresh || options ? 'pipe' : 'ignore', 'pipe', 'pipe'],
                env: { ...process.env, VINTED_TEST_DB_URL: endpoint.url,
                    AUTOVINTED_IOS_ROUTE: iosDeviceRoute(device),
                    AUTOVINTED_RECORDER_KEY: endpoint.key ?? '', PYTHONIOENCODING: 'utf-8',
                    AUTOVINTED_IOS_CHECKPOINT_DIR: path.join(app.getPath('userData'), 'ios-checkpoints'),
                    ...(app.isPackaged ? {
                        APPIUM_HOME: path.join(tools, 'appium-home'),
                        VINTED_TESSERACT: path.join(tools, 'ocr', 'tesseract.exe'),
                        VINTED_GO_IOS_EXECUTABLE: legacyIosTool(),
                        PATH: tools + path.delimiter + (process.env.PATH ?? ''),
                    } : {}) },
            });
            this.active.set(key, child);
            let stopping = false;
            child.stdin?.on('error', () => { });
            this.starting.delete(startingKey);
            this.outcomes.delete(key);
            this.completions.set(key, new Promise(resolve => child.once('close', code => {
                this.active.delete(key);
                const outcome = this.outcomes.get(key) ?? { status: code === 0 ? 'unknown' : 'failed' };
                this.outcomes.set(key, { ...outcome, exitCode: code ?? undefined });
                resolve();
            })));
            child.stderr.resume();
            const lines = createInterface({ input: child.stdout });
            const reply = (value) => {
                if (stopping || !child.stdin?.writable || child.stdin.destroyed)
                    return;
                child.stdin.write(JSON.stringify(value) + '\n');
            };
            const started = new Promise((resolve, reject) => {
                let acknowledged = false;
                let currentPhase;
                const timer = setTimeout(() => {
                    stopping = true;
                    const detail = '真机任务启动超时，已请求停止本次 Worker；手机和网络占用保留待核实。';
                    this.outcomes.set(key, { status: 'failed', phase: currentPhase, detail });
                    try {
                        child.kill();
                    }
                    catch { /* Keep the device busy until its real exit. */ }
                    reject(new Error(detail));
                }, 90000);
                lines.on('line', line => {
                    if (stopping)
                        return;
                    let event;
                    try {
                        event = JSON.parse(line);
                    }
                    catch {
                        return;
                    }
                    if (event.type === 'stage' && ['task-one', 'task-two', 'task-three', 'email-verification', 'login', 'appeal'].includes(event.phase ?? ''))
                        currentPhase = event.phase;
                    // RPC payloads can contain account credentials; event observers only
                    // need lifecycle metadata and must never receive the payload.
                    options?.onEvent({ type: event.type, phase: event.phase, runId: event.runId, status: event.status });
                    if (event.type === 'rpc' && options?.rpc && event.requestId && event.method) {
                        const requestId = event.requestId;
                        void options.rpc(event.method, event.payload ?? {}).then(result => {
                            reply({ requestId, result });
                        }, error => {
                            const detail = error instanceof Error ? error.message : '桌面操作失败';
                            reply({ requestId, error: detail,
                                errorCode: error?.code === 'XINLAN_QUOTA_EXHAUSTED' ? 'XINLAN_QUOTA_EXHAUSTED' :
                                    event.method === 'code' && /未找到匹配|尚未返回结果|时间无效|未收到|业务码 [57]/.test(detail.split('（心蓝：', 1)[0]) ? 'no_fresh_code' : undefined,
                                ...(error?.code === 'XINLAN_QUOTA_EXHAUSTED' ? { quotaScope: error.quotaScope } : {}) });
                        });
                    }
                    if (event.type === 'refresh' && refresh && event.requestId) {
                        const requestId = event.requestId;
                        void refresh().then(result => {
                            reply({ requestId, ...result });
                        }, error => {
                            reply({ requestId, state: 'error', detail: error instanceof Error ? error.message : '刷新失败' });
                        });
                    }
                    if (event.type === 'started' && event.runId) {
                        acknowledged = true;
                        clearTimeout(timer);
                        if (event.phase === 'task-one' || !refresh && !options)
                            this.latest.set(key, event.runId);
                        if (event.phase === 'task-two' || refresh)
                            this.latestTwo.set(key, event.runId);
                        resolve(event.runId);
                    }
                    if (event.type === 'result' && event.status)
                        this.outcomes.set(key, { ...this.outcomes.get(key), status: event.status, phase: event.phase, detail: event.detail });
                    if (event.type === 'error') {
                        this.outcomes.set(key, { status: 'failed', phase: event.phase ?? currentPhase, detail: event.detail });
                        clearTimeout(timer);
                        reject(new Error(event.detail || '真机任务失败。'));
                    }
                    if (event.type === 'cleanup-error') {
                        this.outcomes.set(key, { ...(this.outcomes.get(key) ?? { status: 'unknown', phase: currentPhase }), cleanupDetail: event.detail });
                        if (!acknowledged && scriptName === 'run_network_cleanup.py')
                            reject(new Error(event.detail || '网络收尾未能启动。'));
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
        finally {
            this.starting.delete(startingKey);
        }
    }
    waitForDevice(udid) {
        return this.completions.get(udid.toLowerCase()) ?? Promise.resolve();
    }
    outcome(udid) {
        return this.outcomes.get(udid.toLowerCase());
    }
    async readTwo(udid) {
        return this.readAction(udid, this.latestTwo, 'Environment refresh');
    }
    async read(udid) {
        return this.readAction(udid, this.latest, 'Vinted uninstall/reinstall');
    }
    async readAction(udid, latest, flowName) {
        let id = latest.get(udid.toLowerCase());
        if (!id) {
            const deviceId = createHash('sha256').update(udid.toLowerCase()).digest('hex').slice(0, 24);
            const runs = await this.recorder.request('GET', '/runs?flow_name=' + encodeURIComponent(flowName) + '&limit=100');
            id = runs.find(run => run.device_id === deviceId)?.id;
            if (id)
                latest.set(udid.toLowerCase(), id);
        }
        if (!id)
            return null;
        const run = await this.recorder.request('GET', '/runs/' + id);
        const steps = await this.recorder.request('GET', '/steps?run_id=' + id);
        if (run.id !== id || run.flow_name !== flowName || !Array.isArray(steps)) {
            throw new Error('Recorder 回执与所选任务不匹配。');
        }
        return { run, steps };
    }
    async drain() {
        this.draining = true;
        await Promise.all([...this.completions.values()]);
    }
}
