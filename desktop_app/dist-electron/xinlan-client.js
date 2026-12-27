import { shell } from 'electron';
import { verifyXinlanLiveSettings } from './xinlan-settings-ui.js';
import { BhMailerApi, BhMailerGroupListError } from './bhmailer-api.js';
import { beginXinlanInputNotice } from './xinlan-input-notice.js';
import { requireWindowsClient } from './windows-clients.js';
import { discardPendingXinlanCredentials, readPendingXinlanCredentials, saveXinlanCredentials, xinlanAuthorization, xinlanCredentialTarget, xinlanRegions } from './xinlan-credential-store.js';
export class XinlanConnectionNeeded extends Error {
    allowManual;
    constructor(detail, allowManual = false) {
        super(detail);
        this.allowManual = allowManual;
    }
}
async function validateXinlanConnection(authorization) {
    const bases = authorization.region ? [xinlanRegions[authorization.region]] : Object.values(xinlanRegions);
    let detail = '心蓝未接受该授权，请确认 HTTP API 套餐有效后重试。';
    for (const base of bases) {
        const config = { uid: authorization.uid, sign: authorization.sign, base };
        const trial = new BhMailerApi({ ...config, timeoutMs: 7000 });
        let groups;
        try {
            const info = await trial.getApiInfo();
            if (info.code === 4) {
                detail = '请登录心蓝并保持客户端开启，然后重试连接。';
                continue;
            }
            if (info.code !== 0 || String(info.data?.uid) !== authorization.uid)
                continue;
            groups = await trial.groups();
        }
        catch (error) {
            if (error instanceof BhMailerGroupListError && error.code === 4) {
                detail = '请登录心蓝并保持客户端开启，然后重试连接。';
            }
            else if (!(error instanceof BhMailerGroupListError)) {
                detail = '暂时无法确认心蓝连接，请检查网络后重试。';
            }
            continue;
        }
        saveXinlanCredentials(config);
        return { api: new BhMailerApi(config), groups };
    }
    throw new XinlanConnectionNeeded(detail, true);
}
let preparing = false;
export async function prepareXinlanImport(groupName, onSettingsReady, connection) {
    if (preparing)
        throw new Error('正在确认心蓝设置，请等待当前导入完成。');
    preparing = true;
    let endInputNotice;
    const target = connection?.mode === 'automatic' ? xinlanCredentialTarget() : undefined;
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
        let settings = await verifyXinlanLiveSettings(client.path, { credentialTarget: target, enableMsHelper: Boolean(connection) });
        let api = BhMailerApi.fromEnv();
        let groups;
        if (connection) {
            let authorization;
            if (connection.mode === 'manual')
                authorization = xinlanAuthorization(connection);
            else if (target && settings.credentialCaptured === true) {
                try {
                    authorization = readPendingXinlanCredentials(target);
                }
                catch { /* Approval under another Windows user may isolate the credential. */ }
            }
            if (!authorization)
                throw new XinlanConnectionNeeded('请从心蓝插件页面提供授权信息，然后继续导入。', true);
            ({ api, groups } = await validateXinlanConnection(authorization));
        }
        else {
            if (!api)
                throw new XinlanConnectionNeeded('连接心蓝后，继续导入所选文件。');
            try {
                groups = await api.groups();
            }
            catch (error) {
                if (error instanceof BhMailerGroupListError && error.code === 3) {
                    throw new XinlanConnectionNeeded('心蓝授权已变更，请重新连接。');
                }
                throw error;
            }
        }
        onSettingsReady?.();
        if (!groupName)
            return { launched: !client.running, settings };
        // The native tree can lag or omit rows. API inventory decides whether creation is needed.
        if (!groups.some(group => group.name === groupName)) {
            settings = await verifyXinlanLiveSettings(client.path, { groupName });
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
        if (target) {
            try {
                discardPendingXinlanCredentials(target);
            }
            catch { /* The pending credential expires with its Windows logon session. */ }
        }
    }
}
