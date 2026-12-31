import http from 'node:http';
import https from 'node:https';
import { randomUUID } from 'node:crypto';
import { authorizedRefreshUrl, readRefreshStatus } from './ip-refresh.js';
export function refreshTarget(value) {
    const url = new URL(value);
    if (url.protocol === 'http:' && /^\/r\/[a-z\d_-]+$/i.test(url.pathname) && !url.username && !url.password && !url.search && !url.hash) return url;
    return authorizedRefreshUrl(value);
}
export function prepareRefreshAttempt(url) {
    return {
        id: randomUUID(),
        outcome: 'pending',
        startedAt: new Date().toISOString(),
        requestSent: null,
        httpStatus: null,
        endpoint: url.origin + (url.pathname.startsWith('/r/') ? '/r/[redacted]' : url.pathname),
        connectionPhase: 'not-started',
        timings: {
            dns: null,
            tcp: null,
            tls: null,
            headers: null,
            body: null
        },
        readonlyResultQuery: 'not-documented',
        retryCount: 0
    };
}
export async function executeRefreshAttempt(url, attempt) {
    const started = performance.now();
    const secrets = [
        url.href,
        ...url.searchParams.values(),
        ...url.pathname.startsWith('/r/') ? [
            url.pathname.slice(3)
        ] : []
    ].filter(Boolean);
    const redact = (input)=>{
        for (const secret of secrets)input = input.split(secret).join('[redacted]');
        return input.replace(/https?:\/\/[^\s"'<>]+/gi, '[redacted-url]').replace(/(?:license|token|key|password|authorization)=([^\s&]+)/gi, 'credential=[redacted]');
    };
    const describe = (error)=>{
        if (!error || typeof error !== 'object') return redact(String(error));
        const e = error;
        return {
            name: e.name ?? 'unknown',
            message: redact(e.message ?? String(error)),
            code: e.code ?? 'unknown',
            errno: e.errno ?? 'unknown',
            syscall: e.syscall ?? 'unknown',
            stack: e.stack ? redact(e.stack) : 'unknown',
            ...e.cause ? {
                cause: describe(e.cause)
            } : {},
            ...e.errors ? {
                errors: e.errors.map(describe)
            } : {}
        };
    };
    try {
        const response = await new Promise((resolve, reject)=>{
            attempt.connectionPhase = 'connecting';
            const request = (url.protocol === 'https:' ? https : http).request(url, {
                method: 'GET',
                agent: false,
                headers: {
                    Accept: 'application/json',
                    'Cache-Control': 'no-store'
                },
                timeout: 120000
            }, (response)=>{
                attempt.connectionPhase = 'response-headers';
                attempt.httpStatus = response.statusCode ?? null;
                attempt.timings.headers = performance.now() - started;
                const chunks = [];
                let size = 0;
                response.on('data', (chunk)=>{
                    size += chunk.length;
                    if (size > 65536) request.destroy(new Error('Refresh response exceeded 65536 bytes'));
                    else chunks.push(chunk);
                });
                response.once('error', reject);
                response.once('end', ()=>{
                    attempt.connectionPhase = 'response-body';
                    attempt.timings.body = performance.now() - started;
                    resolve({
                        status: response.statusCode ?? 0,
                        body: Buffer.concat(chunks).toString('utf8'),
                        retryAfter: response.headers['retry-after']
                    });
                });
            });
            const timer = setTimeout(()=>request.destroy(Object.assign(new Error('Refresh total request timeout'), {
                    code: 'ETIMEDOUT'
                })), 120000);
            request.once('close', ()=>clearTimeout(timer));
            request.once('error', reject);
            request.once('timeout', ()=>request.destroy(Object.assign(new Error('Refresh socket timeout'), {
                    code: 'ETIMEDOUT'
                })));
            request.once('socket', (socket)=>{
                socket.once('lookup', ()=>{
                    attempt.timings.dns = performance.now() - started;
                    attempt.connectionPhase = 'dns-completed';
                });
                socket.once('connect', ()=>{
                    attempt.timings.tcp = performance.now() - started;
                    attempt.connectionPhase = 'tcp-connected';
                });
                socket.once('secureConnect', ()=>{
                    attempt.timings.tls = performance.now() - started;
                    attempt.connectionPhase = 'tls-connected';
                });
            });
            request.once('finish', ()=>{
                attempt.requestSent = true;
                attempt.connectionPhase = 'request-written';
            });
            request.end();
        });
        attempt.response = redact(response.body);
        const status = readRefreshStatus(response.body, Date.now());
        let body;
        try {
            body = JSON.parse(response.body);
        } catch  {}
        if (response.status >= 200 && response.status < 300 && (body?.status === 'ok' || status?.phase === 'changed')) {
            Object.assign(attempt, {
                outcome: 'success',
                detail: '供应商明确返回本次刷新成功',
                readyAt: status?.readyAt,
                before: status?.before,
                after: status?.after
            });
        } else if (status?.phase === 'failed' || status?.phase === 'cooldown' || body?.status === 'cooldown' || response.status === 429 || response.status >= 400 && response.status < 500 && response.status !== 408) {
            Object.assign(attempt, {
                outcome: 'failed',
                detail: status?.detail ?? `刷新接口明确拒绝或冷却（HTTP ${response.status}），没有重发`,
                readyAt: status?.readyAt
            });
        } else {
            Object.assign(attempt, {
                outcome: 'unknown',
                detail: `刷新接口结果不明（HTTP ${response.status}）；没有重发`
            });
        }
        if (response.retryAfter) {
            attempt.response += '\nRetry-After: ' + redact(response.retryAfter);
            const retryAt = /^\d+$/.test(response.retryAfter) ? Date.now() + Number(response.retryAfter) * 1000 : Date.parse(response.retryAfter);
            if (Number.isFinite(retryAt) && retryAt > Date.now()) attempt.readyAt = Math.max(attempt.readyAt ?? 0, retryAt);
        }
    } catch (error) {
        attempt.outcome = 'unknown';
        attempt.error = describe(error);
        attempt.detail = '刷新接口连接异常，结果不明；保留原请求，不重发，不以出口变化代替成功回执';
    }
    attempt.finishedAt = new Date().toISOString();
    attempt.elapsedMs = performance.now() - started;
    return attempt;
}


//# sourceURL=src-electron/ios-refresh-attempt.ts