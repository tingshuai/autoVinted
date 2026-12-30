import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isIP, BlockList } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { parseSocks5Config } from './adapters.js';
const phoneSource = (exit) => ['phone-safari-ipinfo', 'phone-safari-ipwhois'].includes(exit.source ?? '');
const canonicalIp = (address) => isIP(address) === 6 ? new URL('http://[' + address + ']/').hostname.slice(1, -1) : address;
const excludedIps = new BlockList();
for (const [address, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
    ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16],
    ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]])
    excludedIps.addSubnet(address, prefix, 'ipv4');
excludedIps.addSubnet('2001:db8::', 32, 'ipv6');
export function validatePhoneExit(value, country) {
    const exit = value;
    if (!exit || !isIP(exit.ip) || exit.country !== country || typeof exit.city !== 'string' || !exit.city ||
        exit.family !== isIP(exit.ip))
        throw new Error('手机出口 IP、国家、城市或地址族证据不完整。');
    if (excludedIps.check(exit.ip, exit.family === 4 ? 'ipv4' : 'ipv6') || exit.family === 6 && !/^[23][a-f\d]{3}:/i.test(exit.ip)) {
        throw new Error('手机出口必须是可核实的公网地址。');
    }
    return { ...exit, ip: canonicalIp(exit.ip) };
}
export function comparePhoneExits(before, after, country) {
    const first = validatePhoneExit(before, country), second = validatePhoneExit(after, country);
    if (first.family !== second.family || first.ip === second.ip)
        throw new Error('手机刷新前后未核实同地址族的不同出口 IP。');
    for (const exit of [first, second])
        if (!phoneSource(exit) || !Number.isFinite(Date.parse(exit.observed_at ?? ''))) {
            throw new Error('出口结果缺少本次手机 Safari 的读取证据。');
        }
    if (Date.parse(second.observed_at) <= Date.parse(first.observed_at))
        throw new Error('手机出口证据时间顺序无效。');
    return { before: first, after: second };
}
export async function probeAssignedProxy(socks5, country, family = 6, strict = false) {
    const proxy = parseSocks5Config(socks5);
    const quote = (value) => '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
    if ([proxy.host, proxy.proxyUserName, proxy.proxyPassword].some(value => /[\r\n\0]/.test(value)))
        throw new Error('代理配置包含无效控制字符。');
    const host = proxy.host.includes(':') ? '[' + proxy.host + ']' : proxy.host;
    const config = [`proxy = ${quote(`socks5h://${host}:${proxy.port}`)}`,
        ...(proxy.proxyUserName ? [`proxy-user = ${quote(proxy.proxyUserName + ':' + proxy.proxyPassword)}`] : [])].join('\n');
    const text = await new Promise((resolve, reject) => {
        const child = spawn(process.platform === 'win32' ? 'curl.exe' : 'curl', ['-q', '--config', '-', '--noproxy', '', '--silent', '--show-error', '--fail',
            '--connect-timeout', '10', '--max-time', '25', (family === 6 ? 'https://v6.ipinfo.io/json' : 'https://ipinfo.io/json') + '?autovinted=' + Date.now()], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        let stdout = '';
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', value => { stdout += value; if (stdout.length > 65536)
            child.kill(); });
        child.stderr.resume();
        child.once('error', () => reject(new Error('无法启动 SOCKS5 出口核验。')));
        child.once('close', code => code === 0 ? resolve(stdout) : reject(new Error(`分配 SOCKS5 的 IPv${family} 出口核验失败（curl ${code}）。`)));
        child.stdin.on('error', () => { });
        child.stdin.end(config + '\n');
    }).catch(async (error) => {
        if (family === 6 && !strict)
            return JSON.stringify(await probeAssignedProxy(socks5, country, 4));
        throw error;
    });
    let parsed;
    try {
        parsed = JSON.parse(text);
    }
    catch {
        throw new Error('分配代理的 IPinfo 响应不是有效 JSON。');
    }
    return validatePhoneExit({ ...parsed, family: isIP(parsed.ip) }, country);
}
/** One instance belongs to exactly one immutable job/phone/pair snapshot. */
export class IosNetwork {
    db;
    job;
    recorder;
    publish;
    tail = Promise.resolve();
    record;
    client;
    constructor(db, job, recorder, publish) {
        this.db = db;
        this.job = job;
        this.recorder = recorder;
        this.publish = publish;
    }
    report(status) {
        if (!this.record)
            return;
        if (JSON.stringify(this.record.status) === JSON.stringify(status))
            return;
        this.record = { ...this.record, status, ...(['changed', 'failed'].includes(status.phase) ? { finishedAt: Date.now() } : {}) };
        const current = { ...this.record };
        this.publish(current);
        this.tail = this.tail.then(async () => {
            await this.db.query(`INSERT INTO desktop_network_refresh_results(country_code,pair_key,event) VALUES($1,$2,$3)
        ON CONFLICT(country_code,pair_key) DO UPDATE SET event=excluded.event
        WHERE (desktop_network_refresh_results.event->>'startedAt')::bigint <= (excluded.event->>'startedAt')::bigint`, [this.job.country, this.job.pairKey, current]);
        });
        // Avoid an unhandled rejection while preserving failure for the awaited tail.
        void this.tail.catch(() => { });
    }
    async check(cleanup = false) {
        const { rows: [row] } = await this.db.query(`SELECT status,network_state FROM desktop_ios_jobs
      WHERE id=$1 AND country_code=$2 AND lower(udid)=lower($3) AND pair_key=$4`, [this.job.id, this.job.country, this.job.udid, this.job.pairKey]);
        if (!row || (!cleanup && row.status !== 'running') || row.network_state === 'released')
            throw new Error('本次手机网络占用已失效。');
    }
    async request(method, payload) {
        await this.check(method === 'network-cleanup-wait' || method === 'network-disconnected');
        if (method === 'network-config') {
            const proxy = parseSocks5Config(this.job.pair.socks5);
            return { country: this.job.country, pairKey: this.job.pairKey, row: this.job.pairRow,
                proxy: { host: proxy.host, port: proxy.port, username: proxy.proxyUserName, password: proxy.proxyPassword } };
        }
        if (method === 'network-reference')
            return probeAssignedProxy(this.job.pair.socks5, this.job.country);
        if (method === 'refresh') {
            if (this.job.kind === 'email-verification')
                throw new Error('继续邮箱验证不刷新 IP 或重建环境。');
            this.record = { type: 'ip-refresh', id: this.job.id, country: this.job.country, runId: this.job.id,
                row: this.job.accountId ?? 'iOS', pairRow: this.job.pairRow ?? 0, startedAt: Date.now(), status: { phase: 'waiting' } };
            const { rows: [saved] } = await this.db.query('SELECT ready_at FROM desktop_network_refreshes WHERE pair_key=$1', [this.job.pairKey]);
            const readyAt = saved?.ready_at ? +new Date(saved.ready_at) : 0;
            if (readyAt > Date.now()) {
                this.report({ phase: 'cooldown', valid: true, readyAt });
                await this.tail;
                while (Date.now() < readyAt) {
                    await delay(Math.min(5000, readyAt - Date.now()));
                    await this.check();
                }
            }
            try {
                this.client ??= new (await import('./ip-refresh.js')).IpRefresh(status => this.report(status), true);
                const result = await this.client.run(this.job.pair.refreshUrl);
                await this.tail;
                const retainUntil = Math.max(Date.now() + this.job.pair.intervalMinutes * 60000, result.readyAt ?? 0);
                await this.db.query(`INSERT INTO desktop_network_refreshes(pair_key,ready_at) VALUES($1,$2)
          ON CONFLICT(pair_key) DO UPDATE SET ready_at=GREATEST(desktop_network_refreshes.ready_at,excluded.ready_at)`, [this.job.pairKey, new Date(retainUntil)]);
                await this.db.query('UPDATE desktop_ios_jobs SET retain_until=$2 WHERE id=$1', [this.job.id, new Date(retainUntil)]);
                const family = payload.family;
                if (family !== 4 && family !== 6)
                    throw new Error('缺少刷新前手机出口的地址族，停止本轮网络核验。');
                const reference = await probeAssignedProxy(this.job.pair.socks5, this.job.country, family, true);
                if (result.after && isIP(result.after) === reference.family && canonicalIp(result.after) !== reference.ip) {
                    throw new Error('刷新服务回执与本次分配 SOCKS5 的实际出口不一致。');
                }
                return { state: 'verified', cooldown: Math.ceil((retainUntil - Date.now()) / 1000), retainUntil,
                    before: result.before, after: result.after, reference };
            }
            catch (error) {
                this.report({ ...this.record?.status, phase: 'failed', detail: error instanceof Error ? error.message : '手机网络刷新未通过' });
                await this.tail;
                throw error;
            }
        }
        if (method === 'network-evidence') {
            const proof = comparePhoneExits(payload.before, payload.after, this.job.country);
            const final = validatePhoneExit(payload.final, this.job.country);
            if (final.ip !== proof.after.ip || final.family !== proof.after.family || !phoneSource(final))
                throw new Error('AMG 后手机出口与本轮刷新出口不一致。');
            const runId = String(payload.runId);
            await this.verifyRun(runId, 'Environment refresh');
            const steps = await this.recorder.request('GET', '/steps?run_id=' + runId);
            for (const [phase, exit] of [['before-refresh', proof.before], ['after-refresh', proof.after], ['after-amg', final]]) {
                const step = steps.find(step => step.action === 'Read actual phone proxy exit ' + phase && step.status === 'passed');
                const evidence = JSON.parse(step?.evidence_json ?? '{}');
                if (evidence.pair_key !== this.job.pairKey || evidence.ip !== exit.ip || evidence.country !== exit.country ||
                    evidence.observed_at !== exit.observed_at || !evidence.nonce)
                    throw new Error('手机出口缺少对应本轮步骤的 Recorder 证据。');
            }
            if (!steps.some(step => step.action === 'Configure assigned Shadowrocket SOCKS5 node' && step.status === 'passed' &&
                JSON.parse(step.evidence_json ?? '{}').pair_key === this.job.pairKey))
                throw new Error('手机节点配置缺少本轮 Recorder 证据。');
            await this.db.query(`UPDATE desktop_ios_jobs SET evidence=evidence || jsonb_build_object('phone_network',$2::jsonb)
        WHERE id=$1 AND status='running'`, [this.job.id, JSON.stringify({ ...proof, final, verifiedAt: new Date().toISOString() })]);
            this.report({ ...this.record?.status, phase: 'changed', valid: true, before: proof.before.ip, after: proof.after.ip });
            await this.tail;
            return { saved: true };
        }
        if (method === 'network-cleanup-wait') {
            const { rows: [row] } = await this.db.query('SELECT retain_until FROM desktop_ios_jobs WHERE id=$1', [this.job.id]);
            await this.db.query("UPDATE desktop_ios_jobs SET network_state='releasing' WHERE id=$1", [this.job.id]);
            return { retainUntil: row?.retain_until ? +new Date(row.retain_until) : 0 };
        }
        if (method === 'network-disconnected') {
            const runId = String(payload.runId);
            await this.verifyRun(runId, 'iOS proxy disconnect', true);
            const steps = await this.recorder.request('GET', '/steps?run_id=' + runId);
            if (!steps.some(step => step.status === 'passed' && step.action === 'Disconnect assigned phone proxy before releasing network' &&
                JSON.parse(step.evidence_json || '{}').disconnected === true))
                throw new Error('手机代理断开证据不完整。');
            await this.db.query(`UPDATE desktop_ios_jobs SET evidence=evidence || jsonb_build_object('network_cleanup',
        jsonb_build_object('disconnected',true,'runId',$2::text,'checkedAt',$3::text,'cleanupToken',$4::text)) WHERE id=$1`, [this.job.id, runId, new Date().toISOString(), this.job.cleanupToken ?? null]);
            return { saved: true };
        }
        throw new Error('未知手机网络请求。');
    }
    async verifyRun(runId, flow, finished = false) {
        if (!/^[a-f\d-]{36}$/i.test(runId))
            throw new Error('手机网络 Recorder 编号无效。');
        const run = await this.recorder.request('GET', '/runs/' + runId);
        const labels = typeof run.labels_json === 'string' ? JSON.parse(run.labels_json) : run.labels_json;
        if (run.flow_name !== flow || !(finished ? ['passed'] : ['running', 'passed']).includes(run.status) ||
            run.device_id !== createHash('sha256').update(this.job.udid.toLowerCase()).digest('hex').slice(0, 24) ||
            !labels?.includes('cycle:' + (this.job.cleanupToken ?? this.job.id)))
            throw new Error('手机网络证据与本次设备或任务不匹配。');
    }
}
