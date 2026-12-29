import { spawn } from 'node:child_process';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { BitBrowserApi, BitBrowserConnectionError } from './adapters.js';
import { installedClientPath, requireWindowsClient, runNativePowerShell, savedClientPaths } from './windows-clients.js';
const startups = new Map();
export class BitBrowserLoginRequired extends Error {
}
async function startClient(probe) {
    const client = await requireWindowsClient('bitbrowser');
    if (!client.running) {
        const child = spawn(client.path, [], { cwd: path.dirname(client.path), detached: true, stdio: 'ignore', windowsHide: true });
        try {
            await new Promise((resolve, reject) => {
                child.once('spawn', resolve);
                child.once('error', reject);
            });
        }
        catch (cause) {
            throw new Error('无法启动比特浏览器客户端。请手动打开客户端后重试。', { cause });
        }
        child.unref();
    }
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
        await delay(750);
        try {
            await probe.list();
            return;
        }
        catch (error) {
            if (!(error instanceof BitBrowserConnectionError))
                throw error;
        }
    }
    throw new Error('比特浏览器本地 API 在 60 秒内未就绪。请检查客户端登录和本地 API 设置后重试。');
}
export async function ensureBitBrowser(api) {
    const probe = new BitBrowserApi(api.base, Math.min(10000, api.timeout));
    try {
        await probe.list();
        return;
    }
    catch (error) {
        if (!(error instanceof BitBrowserConnectionError))
            throw error;
    }
    let startup = startups.get(api.base);
    if (!startup) {
        startup = startClient(probe).finally(() => startups.delete(api.base));
        startups.set(api.base, startup);
    }
    await startup;
}
/** Check an authenticated window endpoint before accepting account work. */
export async function requireBitBrowserLogin(api) {
    try {
        await ensureBitBrowser(api);
        const response = await api.post('/browser/list', { page: 0, pageSize: 1 });
        if (!Array.isArray(response.data?.list) && !Array.isArray(response.data)) {
            throw new Error('窗口列表响应不完整');
        }
    }
    catch (cause) {
        throw new BitBrowserLoginRequired('无法确认比特浏览器已登录。请先在比特浏览器客户端登录，并确认本地 API 可用后重试。', { cause });
    }
}
export async function confirmBitBrowserStopped() {
    if (process.platform !== 'win32')
        return false;
    const clientPath = installedClientPath('bitbrowser', savedClientPaths().bitbrowser)
        ?? installedClientPath('bitbrowser', process.env.BITBROWSER_EXE);
    const { stdout } = await runNativePowerShell('check-bitbrowser-processes.ps1', { ClientPath: clientPath ?? '' }, 5_000);
    return JSON.parse(stdout).stopped === true;
}
