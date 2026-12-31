import { randomUUID } from 'node:crypto';
/** The UI and remote adapter share the existing business entry points. This
 * gate coordinates dispatch only; it never releases phones or network leases. */
export class TaskService {
    gate;
    local = new Map();
    remote = new Map();
    constructor(gate) {
        this.gate = gate;
    }
    get busyCountries() { return [...new Set([...this.local.keys(), ...this.remote.keys()])]; }
    hasLocal(country) { return this.local.has(country); }
    async enterLocal(country) {
        if (this.remote.has(country))
            throw new Error('该国家有远程批次正在执行，请先在远程批次中暂停派发并等待结束。');
        let entry = this.local.get(country);
        if (entry?.closing) {
            await entry.closing;
            return this.enterLocal(country);
        }
        if (!entry) {
            const token = randomUUID();
            entry = { token, refs: 0, ready: this.gate(country, token, 'acquire') };
            this.local.set(country, entry);
        }
        entry.refs++;
        try {
            await entry.ready;
        }
        catch (error) {
            if (--entry.refs === 0)
                this.local.delete(country);
            throw error;
        }
        const current = entry;
        let released = false;
        return async () => {
            if (released)
                return;
            released = true;
            if (--current.refs)
                return;
            current.closing = this.gate(country, current.token, 'release').finally(() => {
                if (this.local.get(country) === current)
                    this.local.delete(country);
            });
            await current.closing;
        };
    }
    async runRemote(country, operation) {
        if (this.local.has(country))
            throw new Error('本机当前国家已有任务，远程任务不能接管本地队列。');
        this.remote.set(country, (this.remote.get(country) ?? 0) + 1);
        try {
            return await operation();
        }
        finally {
            const count = (this.remote.get(country) ?? 1) - 1;
            if (count)
                this.remote.set(country, count);
            else
                this.remote.delete(country);
        }
    }
}
