import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
const phases = new Set(['dispatch', 'prepare', 'task-one', 'task-two', 'task-three',
    'registration', 'email-verification', 'appeal', 'network-cleanup', 'finished']);
/** Delivery is journaled before acknowledging permission and before running.
 * An ambiguous response can therefore never cause a business-action retry. */
export class ExecutorClient {
    options;
    instanceId = randomUUID();
    file;
    journal;
    registered = false;
    registerPending;
    flushing;
    stopped = false;
    ticking = false;
    timer;
    lastHeartbeat = 0;
    lastConnectedAt;
    error;
    running = new Set();
    batches = [];
    wdaSupported = false;
    wdaPoll;
    wdaReceipt;
    constructor(options) {
        this.options = options;
        this.file = path.join(options.directory, 'remote-executor.json');
        this.journal = { version: 1, enabled: false, deliveries: [], events: [], releases: [], gates: [] };
        try {
            const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
            if (saved.version !== 1 || typeof saved.enabled !== 'boolean' || !Array.isArray(saved.deliveries)
                || !Array.isArray(saved.events) || !Array.isArray(saved.releases))
                throw new Error('invalid journal');
            this.journal = saved;
            this.journal.gates ??= [];
            // Previous-process records are evidence, not instructions to reexecute.
            for (const entry of saved.deliveries)
                if (entry.stage !== 'finished') {
                    if (entry.stage === 'received')
                        entry.neverAuthorized = true;
                    entry.stage = 'uncertain';
                }
            this.save();
        }
        catch (error) {
            if (error.code !== 'ENOENT') {
                this.error = '远程执行记录无法恢复，已停止远程领取；请保留原记录。';
                this.stopped = true;
            }
        }
    }
    save() {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        const staged = this.file + '.' + randomUUID() + '.tmp';
        fs.writeFileSync(staged, JSON.stringify(this.journal), { flag: 'wx', mode: 0o600 });
        try {
            fs.renameSync(staged, this.file);
        }
        finally {
            fs.rmSync(staged, { force: true });
        }
    }
    status() {
        return { enabled: this.journal.enabled, registered: this.registered,
            state: this.error ? 'offline' : !this.journal.enabled ? 'disabled' : this.registered ? 'ready' : 'connecting',
            deviceId: this.options.deviceId, instanceId: this.instanceId, lastConnectedAt: this.lastConnectedAt, error: this.error,
            activeItems: this.journal.deliveries.filter(row => row.stage !== 'finished').map(({ item, phase, stage }) => ({
                itemId: item.itemId, batchId: item.batchId, country: item.country, accountId: item.accountId, route: item.route,
                phase: stage === 'uncertain' ? '执行中断待核实' : phase,
            })), batches: this.batches };
    }
    get busy() { return this.ticking || this.running.size > 0; }
    start() {
        if (this.timer || this.stopped)
            return;
        this.timer = setInterval(() => void this.tick(), 5000);
        this.timer.unref();
        void this.tick();
    }
    async setEnabled(enabled) {
        if (this.stopped)
            throw new Error(this.error ?? '远程执行器已停止。');
        this.journal.enabled = enabled;
        this.save();
        this.lastHeartbeat = 0;
        await this.tick();
        return this.status();
    }
    async request(action, body = {}) {
        const result = await this.options.pool.controlRequest(action, {
            deviceId: this.options.deviceId, instanceId: this.instanceId, ...body,
        });
        this.lastConnectedAt = new Date().toISOString();
        return result;
    }
    async register() {
        if (this.registered)
            return;
        this.registerPending ??= (async () => {
            const registration = await this.request('register', { name: this.options.name, version: this.options.version,
                enabled: this.journal.enabled && !this.options.paused(), capabilities: await this.options.snapshot() });
            this.wdaSupported = registration.wdaMaintenance === true;
            this.registered = true;
            await this.recoverPreviousProcess();
        })().finally(() => { this.registerPending = undefined; });
        await this.registerPending;
    }
    async gate(country, token, action) {
        // The feature remains opt-in and old servers keep ordinary local launches.
        if (!this.journal.enabled && !this.registered && !this.journal.gates.length && !this.journal.deliveries.length)
            return;
        if (action === 'acquire') {
            await this.register();
            await this.flush();
            this.journal.gates.push({ country, token, instanceId: this.instanceId, ownerPid: process.pid });
            this.save();
            try {
                await this.request('gate', { country, token, action });
            }
            catch (error) {
                this.journal.releases.push({ country, token, instanceId: this.instanceId });
                this.save();
                await this.flush().catch(() => { });
                throw error;
            }
        }
        else {
            this.journal.releases.push({ country, token, instanceId: this.instanceId });
            this.save();
            await this.flush();
        }
    }
    processStopped(pid) {
        if (!Number.isSafeInteger(pid) || !pid || pid < 1 || pid === process.pid)
            return false;
        try {
            process.kill(pid, 0);
            return false;
        }
        catch (error) {
            return error.code === 'ESRCH';
        }
    }
    async recoverPreviousProcess() {
        for (const entry of this.journal.deliveries) {
            if (entry.instanceId === this.instanceId || entry.stage === 'finished' || !this.processStopped(entry.ownerPid))
                continue;
            if (entry.neverAuthorized) {
                entry.stage = 'finished';
                this.save();
                continue;
            }
            const result = await this.request('recover', { itemId: entry.item.itemId,
                previousInstanceId: entry.instanceId, claimToken: entry.item.claimToken, previousProcessStopped: true });
            if (result.resolved) {
                entry.stage = 'finished';
                this.journal.events = this.journal.events.filter(event => event.itemId !== entry.item.itemId);
                this.save();
            }
        }
        for (const gate of [...this.journal.gates]) {
            if (gate.instanceId === this.instanceId || !this.processStopped(gate.ownerPid))
                continue;
            const result = await this.request('gate', { country: gate.country, token: gate.token,
                action: 'recover', previousProcessStopped: true });
            if (result.released) {
                this.journal.gates.splice(this.journal.gates.indexOf(gate), 1);
                this.journal.releases = this.journal.releases.filter(row => row.token !== gate.token);
                this.save();
            }
        }
    }
    observe(taskId, phase) {
        if (!taskId || typeof phase !== 'string' || !phases.has(phase))
            return;
        const entry = this.journal.deliveries.find(row => row.item.taskId === taskId && row.stage === 'running');
        if (!entry || entry.phase === phase)
            return;
        this.enqueue(entry, phase, 'running', 'started');
    }
    enqueue(entry, phase, state, code) {
        entry.phase = phase;
        this.journal.events.push({ itemId: entry.item.itemId, claimToken: entry.item.claimToken,
            instanceId: entry.instanceId, eventId: randomUUID(), phase, state, code });
        this.save();
    }
    flush() {
        this.flushing ??= this.flushPending().finally(() => { this.flushing = undefined; });
        return this.flushing;
    }
    async flushPending() {
        for (const event of [...this.journal.events]) {
            // Never impersonate a previous process. Cloud reconciles its original task.
            if (event.instanceId !== this.instanceId)
                continue;
            try {
                await this.request('event', event);
            }
            catch (error) {
                // Waiting notices have no start permission and may become obsolete when
                // the user cancels or pauses before delivery. No business result is lost.
                const code = error.code;
                if (event.state !== 'waiting_resources' || !['TASK_CLAIM_CHANGED', 'TASK_NOT_STARTED'].includes(code ?? ''))
                    throw error;
            }
            this.journal.events.splice(this.journal.events.indexOf(event), 1);
            this.save();
        }
        for (const release of [...this.journal.releases]) {
            if (release.instanceId !== this.instanceId)
                continue;
            await this.request('gate', { ...release, action: 'release' });
            this.journal.releases.splice(this.journal.releases.indexOf(release), 1);
            this.journal.gates = this.journal.gates.filter(row => row.token !== release.token);
            this.save();
        }
    }
    launch(entry) {
        if (this.running.has(entry.item.itemId))
            return;
        this.running.add(entry.item.itemId);
        void (async () => {
            try {
                await this.options.execute(entry.item);
                this.enqueue(entry, 'finished', 'finished', 'completed');
            }
            catch {
                // No exception strings are exported: they may contain credentials.
                const absent = await this.options.taskExists(entry.item).then(exists => !exists, () => false);
                this.enqueue(entry, 'finished', absent ? 'rejected' : 'interrupted', absent ? 'start_rejected' : 'failed');
            }
            finally {
                entry.stage = 'finished';
                this.running.delete(entry.item.itemId);
                this.save();
            }
        })().catch(() => {
            this.error = '本机远程执行记录保存失败，已停止新任务。';
            this.stopped = true;
        });
    }
    pollWda() {
        if (this.wdaPoll || !this.wdaSupported)
            return;
        this.wdaPoll = (async () => {
            if (!this.wdaReceipt) {
                if (!this.journal.enabled || this.options.paused() || this.stopped)
                    return;
                const { job } = await this.request('wdaclaim');
                if (!job)
                    return;
                let result = { code: 'executor_paused' };
                if (this.journal.enabled && !this.options.paused() && !this.stopped) {
                    result = await this.options.maintainWda(job).catch(() => ({ code: 'executor_error' }));
                }
                this.wdaReceipt = { requestId: job.requestId, result };
            }
            // A missing reply only repeats this receipt, never the phone operation.
            await this.request('wdafinish', this.wdaReceipt);
            this.wdaReceipt = undefined;
        })().catch(error => {
            if (['WDA_CLAIM_CHANGED', 'WDA_RECEIPT_CONFLICT', 'EXECUTOR_INSTANCE_CHANGED'].includes(error?.code ?? '')) {
                this.wdaReceipt = undefined;
            }
        }).finally(() => { this.wdaPoll = undefined; });
    }
    async tick() {
        if (this.ticking || this.stopped || !this.options.pool.authenticated)
            return;
        if (!this.journal.enabled && !this.registered && !this.journal.deliveries.length)
            return;
        this.ticking = true;
        try {
            await this.register();
            await this.recoverPreviousProcess();
            await this.flush();
            const paused = this.options.paused();
            if (Date.now() - this.lastHeartbeat >= 15_000) {
                const heartbeat = await this.request('heartbeat', { name: this.options.name, version: this.options.version,
                    enabled: this.journal.enabled && !paused, capabilities: await this.options.snapshot() });
                this.wdaSupported = heartbeat.wdaMaintenance === true;
                this.lastHeartbeat = Date.now();
            }
            this.pollWda();
            const status = await this.request('status');
            this.batches = status.batches ?? [];
            const claimed = new Set((status.items ?? []).map(item => item.itemId));
            this.journal.deliveries = this.journal.deliveries.filter(entry => entry.instanceId !== this.instanceId || entry.stage !== 'received' || claimed.has(entry.item.itemId));
            // A lost claim response is recoverable only within the same process and
            // only before any authorization request was journaled.
            for (const item of status.items ?? [])
                if (!this.journal.deliveries.some(row => row.item.itemId === item.itemId)) {
                    this.journal.deliveries.push({ item, instanceId: this.instanceId, ownerPid: process.pid, phase: 'dispatch', stage: 'received' });
                    this.save();
                }
            if (!this.journal.enabled || paused) {
                this.error = undefined;
                return;
            }
            const capacity = Math.max(0, 16 - this.running.size - this.journal.deliveries.filter(row => row.stage === 'received').length);
            if (capacity > 0) {
                const { items } = await this.request('claim', { capacity });
                for (const item of items)
                    if (!this.journal.deliveries.some(row => row.item.itemId === item.itemId)) {
                        this.journal.deliveries.push({ item, instanceId: this.instanceId, ownerPid: process.pid, phase: 'dispatch', stage: 'received' });
                    }
                this.save();
            }
            for (const entry of [...this.journal.deliveries]) {
                if (entry.instanceId !== this.instanceId || entry.stage !== 'received')
                    continue;
                // This callback only reads readiness and eligibility; it never allocates
                // resources, requests codes, refreshes a network, or opens a window.
                const ready = await this.options.prepare(entry.item).catch(() => false);
                if (!ready) {
                    if (!entry.readinessBlocked) {
                        entry.readinessBlocked = true;
                        this.enqueue(entry, 'dispatch', 'waiting_resources', 'resource_unavailable');
                    }
                    continue;
                }
                entry.readinessBlocked = false;
                if (this.options.paused() || this.stopped || !this.journal.enabled)
                    break;
                entry.stage = 'authorizing';
                this.save();
                let permission;
                try {
                    permission = await this.request('start', entry.item);
                }
                catch {
                    entry.stage = 'uncertain';
                    this.save();
                    throw new Error('authorization uncertain');
                }
                if (!permission.authorized) {
                    if (permission.reason === 'delivery_uncertain') {
                        entry.stage = 'uncertain';
                        this.save();
                        continue;
                    }
                    this.journal.deliveries.splice(this.journal.deliveries.indexOf(entry), 1);
                    this.save();
                    continue;
                }
                if (this.options.paused() || this.stopped) {
                    entry.stage = 'uncertain';
                    this.enqueue(entry, 'dispatch', 'interrupted', 'delivery_uncertain');
                    continue;
                }
                entry.stage = 'running';
                this.save();
                this.enqueue(entry, 'prepare', 'running', 'started');
                this.launch(entry);
            }
            // Retain unresolved records; completed delivery receipts have cloud history.
            if (this.journal.deliveries.length > 200) {
                const pending = new Set(this.journal.events.map(row => row.itemId));
                this.journal.deliveries = this.journal.deliveries.filter(row => row.stage !== 'finished' || pending.has(row.item.itemId));
                this.save();
            }
            this.error = undefined;
        }
        catch {
            this.error = '远程服务暂不可用或任务待核实，已停止本轮领取；现有任务按原流程处理。';
        }
        finally {
            this.ticking = false;
        }
    }
    async stop() {
        this.stopped = true;
        if (this.timer)
            clearInterval(this.timer);
        await this.wdaPoll;
        if (this.registered && this.options.pool.authenticated) {
            await this.request('heartbeat', { name: this.options.name, version: this.options.version, enabled: false,
                capabilities: await this.options.snapshot() }).catch(() => { });
            await this.flush().catch(() => { });
        }
    }
}
