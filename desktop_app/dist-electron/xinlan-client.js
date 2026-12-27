import { shell } from 'electron';
import { verifyXinlanLiveSettings } from './xinlan-settings-ui.js';
import { BhMailerApi } from './bhmailer-api.js';
import { beginXinlanInputNotice } from './xinlan-input-notice.js';
import { requireWindowsClient } from './windows-clients.js';
let preparing = false;
export async function prepareXinlanImport(groupName, onSettingsReady) {
    if (preparing)
        throw new Error('正在确认心蓝设置，请等待当前导入完成。');
    preparing = true;
    let endInputNotice;
    try {
        if (process.platform !== 'win32')
            throw new Error('心蓝桌面设置检查需要 Windows。');
        const client = await requireWindowsClient('xinlan');
        endInputNotice = await beginXinlanInputNotice();
        if (!client.running) {
            const error = await shell.openPath(client.path);
            if (error)
                throw new Error('无法打开心蓝客户端。');
        }
        let settings = await verifyXinlanLiveSettings(client.path);
        const api = BhMailerApi.fromEnv();
        if (!api)
            throw new Error('未配置心蓝 API，未执行导入。');
        onSettingsReady?.();
        let groups = await api.groups();
        // The native tree can lag or omit rows. API inventory decides whether creation is needed.
        if (!groups.some(group => group.name === groupName)) {
            settings = await verifyXinlanLiveSettings(client.path, groupName);
            endInputNotice();
            endInputNotice = undefined;
            groups = await api.groups();
        }
        const found = groups.filter(group => group.name === groupName);
        if (found.length !== 1 || found[0].parentId !== 0)
            throw new Error('心蓝来源分组 API 回读未通过，未执行导入。');
        return { launched: !client.running, settings };
    }
    finally {
        preparing = false;
        endInputNotice?.();
    }
}
