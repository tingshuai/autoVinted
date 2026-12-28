import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
class RecorderHttpError extends Error {
    status;
    constructor(status) {
        super(status === 503 ? '本机 Recorder 无法写入或读回证据库' : `本机 Recorder 返回 HTTP ${status}`);
        this.status = status;
    }
}
export class RecorderService {
    options;
    child;
    endpoint;
    starting;
    probing;
    stopping = false;
    requests = 0;
    get busy() { return this.requests > 0; }
    constructor(options) {
        this.options = options;
    }
    start() {
        if (this.stopping)
            return Promise.reject(new Error('本机 Recorder 正在退出'));
        if ('url' in this.options)
            return Promise.resolve({ url: this.options.url.replace(/\/$/, '') });
        if (this.endpoint)
            return Promise.resolve(this.endpoint);
        if (this.starting)
            return this.starting;
        const { python, script, database } = this.options;
        if (!existsSync(python) || !existsSync(script)) {
            return Promise.reject(new Error('安装目录缺少 Recorder 或随包 Python，请重新安装'));
        }
        const key = randomUUID();
        const child = spawn(python, ['-B', script], {
            stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
            env: { ...process.env, AUTOVINTED_RECORDER_KEY: key, VINTED_TEST_DB: database, VINTED_TEST_DB_HOST: '127.0.0.1' },
        });
        this.child = child;
        child.stdin.on('error', () => { });
        const output = createInterface({ input: child.stdout });
        this.starting = new Promise((resolve, reject) => {
            const timer = setTimeout(() => fail(new Error('本机 Recorder 启动超时')), 8000);
            const fail = (error) => {
                clearTimeout(timer);
                reject(error);
                child.kill();
            };
            child.once('error', () => fail(new Error('无法启动随包 Recorder 进程')));
            child.once('close', () => {
                clearTimeout(timer);
                if (this.child === child) {
                    this.child = undefined;
                    this.endpoint = undefined;
                }
                reject(new Error('本机 Recorder 进程退出，请检查本机证据库是否可访问'));
            });
            output.once('line', line => {
                clearTimeout(timer);
                try {
                    const { port } = JSON.parse(line);
                    if (!Number.isInteger(port) || port < 1 || port > 65535)
                        throw new Error();
                    const endpoint = { url: `http://127.0.0.1:${port}`, key };
                    this.endpoint = endpoint;
                    resolve(endpoint);
                }
                catch {
                    fail(new Error('无法确认本机 Recorder 监听地址'));
                }
            });
        }).finally(() => { this.starting = undefined; });
        return this.starting;
    }
    async request(method, route, value) {
        this.requests++;
        try {
            return await this.send(method, route, value);
        }
        finally {
            this.requests--;
        }
    }
    connection() {
        return this.start();
    }
    async send(method, route, value) {
        const { url, key } = await this.start();
        let response;
        try {
            response = await fetch(url + route, {
                method, redirect: 'error', signal: AbortSignal.timeout(2500),
                headers: { 'Content-Type': 'application/json', ...(key ? { 'X-AutoVinted-Recorder': key } : {}) },
                body: value === undefined ? undefined : JSON.stringify(value),
            });
        }
        catch {
            throw new Error('无法连接本机 Recorder');
        }
        if (!response.ok)
            throw new RecorderHttpError(response.status);
        return response.json();
    }
    checkWritable() {
        return this.probing ??= this.probe().finally(() => { this.probing = undefined; });
    }
    async status() {
        if ('url' in this.options) {
            await this.request('GET', '/health');
            return;
        }
        await this.checkWritable();
    }
    async probe() {
        try {
            const ready = await this.request('GET', '/ready');
            if (ready.status !== 'ok')
                throw new Error('本机 Recorder 未确认写入及读回');
        }
        catch (error) {
            if (!('url' in this.options) || !(error instanceof RecorderHttpError) || error.status !== 404)
                throw error;
            // Existing development recorders predate /ready.
            const id = randomUUID();
            await this.request('POST', '/runs', { id, project: 'Vinted BitBrowser Desktop', flow_name: 'Recorder readiness', status: 'passed' });
            const saved = await this.request('GET', `/runs/${id}`);
            if (saved.id !== id || saved.status !== 'passed')
                throw new Error('本机 Recorder 写入读回不一致');
        }
    }
    async stop() {
        this.stopping = true;
        const child = this.child;
        if (!child || child.exitCode !== null || child.signalCode !== null)
            return;
        const exited = new Promise(resolve => child.once('close', () => resolve()));
        child.stdin?.end();
        await exited;
    }
}
