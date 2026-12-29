import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { BitBrowserTimeoutError } from './adapters.js';
export async function runningCdpEndpoint(id, cache) {
    try {
        if (!/^[a-zA-Z0-9-]+$/.test(id))
            return undefined;
        const [port, socket] = fs.readFileSync(path.join(cache, id, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/);
        if (!/^\d+$/.test(port) || !/^\/devtools\/browser\/[a-zA-Z0-9-]+$/.test(socket))
            return undefined;
        const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(3000) });
        if (!response.ok)
            return undefined;
        const actual = await response.json();
        if (new URL(actual.webSocketDebuggerUrl ?? '').pathname !== socket)
            return undefined;
        return `ws://127.0.0.1:${port}${socket}`;
    }
    catch {
        return undefined;
    }
}
export async function openCdpEndpoint(api, id, cache, recoveryMs = 90_000, pollMs = 1000) {
    const connected = await runningCdpEndpoint(id, cache);
    if (connected)
        return connected;
    let opened;
    try {
        opened = await api.open(id);
    }
    catch (error) {
        if (!(error instanceof BitBrowserTimeoutError))
            throw error;
        // The Local API can time out while Chrome is still opening. The request has
        // already been sent, so never send a second /browser/open for this window.
        const deadline = Date.now() + recoveryMs;
        while (Date.now() < deadline) {
            const endpoint = await runningCdpEndpoint(id, cache);
            if (endpoint)
                return endpoint;
            await delay(Math.min(pollMs, Math.max(1, deadline - Date.now())));
        }
        throw new Error(`比特浏览器开窗后未能连接 CDP（窗口 ${id}）；本地 API 响应超时`, { cause: error });
    }
    const endpoint = opened.data?.ws ?? opened.data?.wsEndpoint ?? opened.data?.http
        ?? await runningCdpEndpoint(id, cache);
    if (!endpoint)
        throw new Error('BitBrowser open response omitted CDP endpoint');
    return endpoint;
}
