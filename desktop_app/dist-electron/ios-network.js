import { createHash } from 'node:crypto';
import { isIP, BlockList } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { parseSocks5Config } from './adapters.js';
import { executeRefreshAttempt, prepareRefreshAttempt, refreshTarget } from './ios-refresh-attempt.js';
const phoneSource = (exit)=>exit.source === 'phone-native-https' && exit.native_version === 'autovinted-native-https-v1';
const canonicalIp = (address)=>isIP(address) === 6 ? new URL('http://[' + address + ']/').hostname.slice(1, -1) : address;
const excludedIps = new BlockList();
for (const [address, prefix] of [
    [
        '0.0.0.0',
        8
    ],
    [
        '10.0.0.0',
        8
    ],
    [
        '100.64.0.0',
        10
    ],
    [
        '127.0.0.0',
        8
    ],
    [
        '169.254.0.0',
        16
    ],
    [
        '172.16.0.0',
        12
    ],
    [
        '192.0.0.0',
        24
    ],
    [
        '192.0.2.0',
        24
    ],
    [
        '192.168.0.0',
        16
    ],
    [
        '198.18.0.0',
        15
    ],
    [
        '198.51.100.0',
        24
    ],
    [
        '203.0.113.0',
        24
    ],
    [
        '224.0.0.0',
        4
    ],
    [
        '240.0.0.0',
        4
    ]
])excludedIps.addSubnet(address, prefix, 'ipv4');
excludedIps.addSubnet('2001:db8::', 32, 'ipv6');
export function validatePhoneExit(value, _country) {
    const exit = value;
    if (!exit || !isIP(exit.ip) || !(exit.country === null || typeof exit.country === 'string') || !(exit.city === null || typeof exit.city === 'string') || exit.family !== isIP(exit.ip)) throw new Error('手机出口 IP、国家、城市或地址族证据不完整。');
    if (excludedIps.check(exit.ip, exit.family === 4 ? 'ipv4' : 'ipv6') || exit.family === 6 && !/^[23][a-f\d]{3}:/i.test(exit.ip)) {
        throw new Error('手机出口必须是可核实的公网地址。');
    }
    return {
        ...exit,
        ip: canonicalIp(exit.ip)
    };
}
export function comparePhoneExits(before, after, country) {
    const first = validatePhoneExit(before, country), second = validatePhoneExit(after, country);
    for (const exit of [
        first,
        second
    ])if (!phoneSource(exit) || !Number.isFinite(Date.parse(exit.observed_at ?? ''))) {
        throw new Error('出口结果缺少本次手机原生 HTTPS 读取证据。');
    }
    if (Date.parse(second.observed_at) <= Date.parse(first.observed_at)) throw new Error('手机出口证据时间顺序无效。');
    const comparison = first.family !== second.family ? 'cross-family' : first.ip === second.ip ? 'unchanged' : 'changed';
    return {
        before: first,
        after: second,
        comparison,
        ipChangedConfirmed: comparison === 'changed',
        canContinue: comparison !== 'unchanged'
    };
}
export class IosNetwork {
    db;
    job;
    recorder;
    publish;
    standaloneValidation;
    tail = Promise.resolve();
    record;
    constructor(db, job, recorder, publish, standaloneValidation = false){
        this.db = db;
        this.job = job;
        this.recorder = recorder;
        this.publish = publish;
        this.standaloneValidation = standaloneValidation;
    }
    report(status) {
        if (!this.record) return;
        if (JSON.stringify(this.record.status) === JSON.stringify(status)) return;
        this.record = {
            ...this.record,
            status,
            ...[
                'changed',
                'observed',
                'failed'
            ].includes(status.phase) ? {
                finishedAt: Date.now()
            } : {}
        };
        const current = {
            ...this.record
        };
        this.publish(current);
        this.tail = this.tail.then(async ()=>{
            await this.db.query(`INSERT INTO desktop_network_refresh_results(country_code,pair_key,event) VALUES($1,$2,$3)
        ON CONFLICT(country_code,pair_key) DO UPDATE SET event=excluded.event
        WHERE (desktop_network_refresh_results.event->>'startedAt')::bigint <= (excluded.event->>'startedAt')::bigint`, [
                this.job.country,
                this.job.pairKey,
                current
            ]);
        });
        void this.tail.catch(()=>{});
    }
    async check(cleanup = false) {
        const { rows: [row] } = await this.db.query(`SELECT status,network_state FROM desktop_ios_jobs
      WHERE id=$1 AND country_code=$2 AND lower(udid)=lower($3) AND pair_key=$4`, [
            this.job.id,
            this.job.country,
            this.job.udid,
            this.job.pairKey
        ]);
        if (!row || !cleanup && row.status !== 'running' || row.network_state === 'released') throw new Error('本次手机网络占用已失效。');
    }
    async request(method, payload) {
        await this.check(method === 'network-cleanup-wait' || method === 'network-disconnected');
        if (method === 'network-config') {
            const proxy = parseSocks5Config(this.job.pair.socks5);
            return {
                country: this.job.country,
                pairKey: this.job.pairKey,
                row: this.job.pairRow,
                udid: this.job.udid,
                taskId: this.job.id,
                ...this.standaloneValidation ? {
                    standaloneValidation: true
                } : {},
                proxy: {
                    host: proxy.host,
                    port: proxy.port,
                    username: proxy.proxyUserName,
                    password: proxy.proxyPassword
                }
            };
        }
        if (method === 'network-reference') throw new Error('iOS 出口只接受本机手机进程的原生 HTTPS 观测。');
        if (method === 'refresh') {
            if (this.job.kind === 'email-verification') throw new Error('继续邮箱验证不刷新 IP 或重建环境。');
            this.record = {
                type: 'ip-refresh',
                id: this.job.id,
                country: this.job.country,
                runId: this.job.id,
                row: this.job.accountId ?? 'iOS',
                pairRow: this.job.pairRow ?? 0,
                startedAt: Date.now(),
                status: {
                    phase: 'waiting'
                }
            };
            const { rows: [saved] } = await this.db.query('SELECT ready_at FROM desktop_network_refreshes WHERE pair_key=$1', [
                this.job.pairKey
            ]);
            const readyAt = saved?.ready_at ? +new Date(saved.ready_at) : 0;
            if (readyAt > Date.now()) {
                this.report({
                    phase: 'cooldown',
                    valid: true,
                    readyAt
                });
                await this.tail;
                while(Date.now() < readyAt){
                    await delay(Math.min(5000, readyAt - Date.now()));
                    await this.check();
                }
            }
            try {
                const url = refreshTarget(this.job.pair.refreshUrl), attempt = prepareRefreshAttempt(url);
                let retainUntil = Date.now() + this.job.pair.intervalMinutes * 60000;
                const claimed = await this.db.query(`UPDATE desktop_ios_jobs SET evidence=evidence || jsonb_build_object('refresh_attempt',$2::jsonb),
          retain_until=$3 WHERE id=$1 AND status='running' AND NOT (evidence ? 'refresh_attempt') RETURNING id`, [
                    this.job.id,
                    JSON.stringify(attempt),
                    new Date(retainUntil)
                ]);
                if (!claimed.rows.length) throw new Error('本次任务已有刷新尝试；仅可核实原请求，禁止重复刷新。');
                this.report({
                    phase: 'running',
                    detail: '刷新接口单次调用中'
                });
                await this.tail;
                const result = await executeRefreshAttempt(url, attempt);
                retainUntil = Math.max(retainUntil, Date.now() + this.job.pair.intervalMinutes * 60000, result.readyAt ?? 0);
                await this.db.query(`UPDATE desktop_ios_jobs SET evidence=evidence || jsonb_build_object('refresh_attempt',$2::jsonb),retain_until=$3
          WHERE id=$1 AND evidence->'refresh_attempt'->>'id'=$4`, [
                    this.job.id,
                    JSON.stringify(result),
                    new Date(retainUntil),
                    attempt.id
                ]);
                await this.db.query(`INSERT INTO desktop_network_refreshes(pair_key,ready_at) VALUES($1,$2)
          ON CONFLICT(pair_key) DO UPDATE SET ready_at=GREATEST(desktop_network_refreshes.ready_at,excluded.ready_at)`, [
                    this.job.pairKey,
                    new Date(retainUntil)
                ]);
                await this.db.query('UPDATE desktop_ios_jobs SET retain_until=$2 WHERE id=$1', [
                    this.job.id,
                    new Date(retainUntil)
                ]);
                this.report({
                    phase: result.outcome === 'success' ? 'running' : 'failed',
                    detail: result.detail
                });
                await this.tail;
                return {
                    state: result.outcome,
                    cooldown: Math.max(0, Math.ceil((retainUntil - Date.now()) / 1000)),
                    retainUntil,
                    attempt: result,
                    before: result.before,
                    after: result.after
                };
            } catch (error) {
                this.report({
                    ...this.record?.status,
                    phase: 'failed',
                    detail: error instanceof Error ? error.message : '手机网络刷新未通过'
                });
                await this.tail;
                throw error;
            }
        }
        if (method === 'network-evidence') {
            const proof = comparePhoneExits(payload.before, payload.after, this.job.country);
            const final = payload.final ? validatePhoneExit(payload.final, this.job.country) : null;
            if (final && !phoneSource(final)) throw new Error('AMG 后手机出口缺少原生 HTTPS 证据。');
            const runId = String(payload.runId);
            await this.verifyRun(runId, 'Environment refresh');
            const steps = await this.recorder.request('GET', '/steps?run_id=' + runId);
            const checkpoints = [
                [
                    'before-refresh',
                    proof.before
                ],
                [
                    'after-refresh',
                    proof.after
                ]
            ];
            if (final) checkpoints.push([
                'after-amg',
                final
            ]);
            const nonces = new Set();
            for (const [phase, exit] of checkpoints){
                const step = steps.find((step)=>step.action === 'Read actual phone proxy exit ' + phase && step.status === 'passed');
                const evidence = JSON.parse(step?.evidence_json ?? '{}');
                const context = exit.context;
                if (evidence.pair_key !== this.job.pairKey || evidence.ip !== exit.ip || evidence.country !== exit.country || evidence.observed_at !== exit.observed_at || evidence.nonce !== exit.nonce || !exit.nonce || nonces.has(exit.nonce) || !context || context.udid.toLowerCase() !== this.job.udid.toLowerCase() || context.pairKey !== this.job.pairKey || context.taskId !== this.job.id || context.runId !== runId || context.phase !== phase || context.nonce !== exit.nonce || Object.entries(context).some(([key, value])=>evidence.context?.[key] !== value)) throw new Error('手机出口缺少对应本轮设备、任务及步骤的 Recorder 证据。');
                nonces.add(exit.nonce);
            }
            if (final && Date.parse(final.observed_at ?? '') <= Date.parse(proof.after.observed_at ?? '')) throw new Error('AMG 后出口观测时间顺序无效。');
            if (!steps.some((step)=>step.action === 'Configure assigned Shadowrocket SOCKS5 node' && step.status === 'passed' && JSON.parse(step.evidence_json ?? '{}').pair_key === this.job.pairKey)) throw new Error('手机节点配置缺少本轮 Recorder 证据。');
            await this.db.query(`UPDATE desktop_ios_jobs SET evidence=evidence || jsonb_build_object('phone_network',$2::jsonb)
        WHERE id=$1 AND status='running'`, [
                this.job.id,
                JSON.stringify({
                    ...proof,
                    final,
                    amg: final ? 'observed' : 'not_yet_observed',
                    amgExitChanged: final ? final.ip !== proof.after.ip : null,
                    amgFamilyChanged: final ? final.family !== proof.after.family : null,
                    recordedAt: new Date().toISOString()
                })
            ]);
            const { rows: [saved] } = await this.db.query('SELECT evidence FROM desktop_ios_jobs WHERE id=$1', [
                this.job.id
            ]);
            const receipt = saved?.evidence?.refresh_attempt;
            const accepted = receipt?.outcome === 'success' && proof.canContinue;
            this.report({
                ...this.record?.status,
                phase: !accepted ? 'failed' : final ? proof.ipChangedConfirmed ? 'changed' : 'observed' : 'running',
                valid: true,
                before: proof.before.ip,
                after: proof.after.ip,
                detail: !proof.canContinue ? '同地址族，IP 未改变' : !accepted ? receipt?.detail ?? '刷新接口结果不明' : proof.comparison === 'cross-family' ? '跨地址族，无法比较' : undefined
            });
            await this.tail;
            return {
                saved: true,
                accepted,
                comparison: proof.comparison,
                refreshOutcome: receipt?.outcome ?? 'unknown'
            };
        }
        if (method === 'network-cleanup-wait') {
            const { rows: [row] } = await this.db.query('SELECT retain_until FROM desktop_ios_jobs WHERE id=$1', [
                this.job.id
            ]);
            await this.db.query("UPDATE desktop_ios_jobs SET network_state='releasing' WHERE id=$1", [
                this.job.id
            ]);
            return {
                retainUntil: row?.retain_until ? +new Date(row.retain_until) : 0
            };
        }
        if (method === 'network-disconnected') {
            const runId = String(payload.runId);
            await this.verifyRun(runId, 'iOS proxy disconnect', true);
            const steps = await this.recorder.request('GET', '/steps?run_id=' + runId);
            if (!steps.some((step)=>step.status === 'passed' && step.action === 'Disconnect assigned phone proxy before releasing network' && JSON.parse(step.evidence_json || '{}').disconnected === true)) throw new Error('手机代理断开证据不完整。');
            await this.db.query(`UPDATE desktop_ios_jobs SET evidence=evidence || jsonb_build_object('network_cleanup',
        jsonb_build_object('disconnected',true,'runId',$2::text,'checkedAt',$3::text,'cleanupToken',$4::text)) WHERE id=$1`, [
                this.job.id,
                runId,
                new Date().toISOString(),
                this.job.cleanupToken ?? null
            ]);
            return {
                saved: true
            };
        }
        throw new Error('未知手机网络请求。');
    }
    async verifyRun(runId, flow, finished = false) {
        if (!/^[a-f\d-]{36}$/i.test(runId)) throw new Error('手机网络 Recorder 编号无效。');
        const run = await this.recorder.request('GET', '/runs/' + runId);
        const labels = typeof run.labels_json === 'string' ? JSON.parse(run.labels_json) : run.labels_json;
        if (run.flow_name !== flow || !(finished ? [
            'passed'
        ] : [
            'running',
            'passed'
        ]).includes(run.status) || run.device_id !== createHash('sha256').update(this.job.udid.toLowerCase()).digest('hex').slice(0, 24) || !labels?.includes('cycle:' + (this.job.cleanupToken ?? this.job.id))) throw new Error('手机网络证据与本次设备或任务不匹配。');
    }
}


//# sourceURL=src-electron/ios-network.ts