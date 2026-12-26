import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { shell } from 'electron';
import { xinlanExecutablePath } from './xinlan-settings.js';
import { verifyXinlanLiveSettings } from './xinlan-settings-ui.js';
import { BhMailerApi } from './bhmailer-api.js';
import { beginXinlanInputNotice } from './xinlan-input-notice.js';
const execute = promisify(execFile);
let preparing = false;
export async function prepareXinlanImport(groupName, onSettingsReady) {
    if (preparing)
        throw new Error('正在确认心蓝设置，请等待当前导入完成。');
    preparing = true;
    let endInputNotice;
    try {
        if (process.platform !== 'win32')
            throw new Error('心蓝桌面设置检查需要 Windows。');
        endInputNotice = await beginXinlanInputNotice();
        const { stdout } = await execute('tasklist.exe', ['/FI', 'IMAGENAME eq BHMailer.exe', '/FO', 'CSV', '/NH'], { windowsHide: true });
        let launched = false;
        if (!/^"BHMailer\.exe",/im.test(stdout)) {
            const executable = xinlanExecutablePath();
            if (path.basename(executable).toLowerCase() !== 'bhmailer.exe' || !existsSync(executable))
                throw new Error('未找到心蓝客户端。');
            const error = await shell.openPath(executable);
            if (error)
                throw new Error('无法打开心蓝客户端。');
            launched = true;
        }
        let settings = await verifyXinlanLiveSettings();
        const api = BhMailerApi.fromEnv();
        if (!api)
            throw new Error('未配置心蓝 API，未执行导入。');
        onSettingsReady?.();
        let groups = await api.groups();
        // The native tree can lag or omit rows. API inventory decides whether creation is needed.
        if (!groups.some(group => group.name === groupName)) {
            settings = await verifyXinlanLiveSettings(groupName);
            endInputNotice();
            endInputNotice = undefined;
            groups = await api.groups();
        }
        const found = groups.filter(group => group.name === groupName);
        if (found.length !== 1 || found[0].parentId !== 0)
            throw new Error('心蓝来源分组 API 回读未通过，未执行导入。');
        return { launched, settings };
    }
    finally {
        preparing = false;
        endInputNotice?.();
    }
}
