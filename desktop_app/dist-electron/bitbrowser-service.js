import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { BitBrowserApi, BitBrowserConnectionError } from './adapters.js';
const runExecutable = promisify(execFile);
const startups = new Map();
async function installedExecutable() {
    const candidates = [process.env.BITBROWSER_EXE, 'D:\\program\\bitbrowser\\比特浏览器.exe'];
    const existing = candidates.find((file) => !!file && existsSync(file));
    if (existing || process.platform !== 'win32')
        return existing;
    try {
        const { stdout } = await runExecutable('reg.exe', ['query', 'HKCU\\Software', '/f', 'InstallLocation', '/s'], {
            encoding: 'utf8', timeout: 5000, windowsHide: true,
        });
        for (const match of stdout.matchAll(/InstallLocation\s+REG_SZ\s+(.+)\r?$/gim)) {
            const directory = match[1].trim();
            const executable = ['比特浏览器.exe', 'BitBrowser.exe'].map(name => path.join(directory, name)).find(existsSync);
            if (executable)
                return executable;
        }
    }
    catch { /* No readable installation entry. */ }
}
async function startClient(probe) {
    const executable = await installedExecutable();
    if (!executable)
        throw new Error('比特浏览器本地 API 无法连接，且未找到客户端。请启动比特浏览器后重试。');
    const child = spawn(executable, [], { detached: true, stdio: 'ignore', windowsHide: true });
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
    const deadline = Date.now() + 30000;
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
    throw new Error('比特浏览器已启动，但本地 API 在 30 秒内未就绪。请检查客户端登录和本地 API 设置后重试。');
}
export async function ensureBitBrowser(api) {
    const probe = new BitBrowserApi(api.base, Math.min(2000, api.timeout));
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
