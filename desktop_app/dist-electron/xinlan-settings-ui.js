import { app } from 'electron';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { nativeScripts, nativeUiPython, requireWindowsClient, runNativePowerShell } from './windows-clients.js';
const receiptDirectory = () => process.env.VINTED_XINLAN_UI_RECEIPT_DIR
    ?? path.join(app.getPath('userData'), 'xinlan-settings-receipts');
const expected = {
    chkAutoSetAux: 1, chkAutoVerifyEmail: 1, chkAutoFindAuxEmail: 1,
    chkSkipSetProofEmail: 0, chkAutoSetPhone: 0, chkAutoVerifySMS: 0,
    chkAutoFindPhone: 0, chkOpenPOPIMAP: 0, chkGetProfile: 0,
};
async function runXinlanUi(client, resultPath, parameters) {
    const python = nativeUiPython();
    if (!python || !existsSync(python))
        throw new Error('心蓝客户端核对运行环境缺失，请重新安装 AutoVinted-bit');
    try {
        await runNativePowerShell('run-xinlan-settings.ps1', {
            Python: python, Script: path.join(nativeScripts, 'xinlan-settings-ui.py'),
            Client: client, Result: resultPath, ...parameters,
        }, 150000);
    }
    catch {
        let reason = '无法启动设置检查脚本或管理员授权未完成';
        try {
            reason = JSON.parse(await readFile(resultPath, 'utf8')).error || reason;
        }
        catch { /* No receipt. */ }
        throw new Error(reason);
    }
    return JSON.parse(await readFile(resultPath, 'utf8'));
}
export async function verifyXinlanLiveSettings(client, { groupName, credentialTarget, enableMsHelper } = {}) {
    const directory = receiptDirectory();
    await mkdir(directory, { recursive: true });
    const resultPath = path.join(directory, randomUUID() + '.json');
    const parameters = {};
    if (groupName)
        parameters.Group = groupName;
    if (credentialTarget)
        parameters.CredentialTarget = credentialTarget;
    if (enableMsHelper)
        parameters.EnableMsHelper = '1';
    const receipt = await runXinlanUi(client, resultPath, parameters).catch(error => {
        throw new Error(`心蓝设置确认失败：${error.message}。未执行导入。`);
    });
    const rows = receipt.checklist;
    if (enableMsHelper && receipt.msHelperEnable?.after !== 1) {
        throw new Error('MS 邮箱辅助插件总开关回读未通过，未执行导入。');
    }
    if (receipt.ok !== true || receipt.source !== 'live-controls' || !Array.isArray(rows)
        || rows.length !== Object.keys(expected).length
        || new Set(rows.map(row => row.id)).size !== rows.length
        || rows.some(row => expected[row.id] === undefined || row.checked !== expected[row.id])
        || receipt.forwarding !== '不处理' || receipt.keepForward?.enabled !== false || receipt.httpApiEnabled !== true
        || (groupName && (receipt.group?.name !== groupName || receipt.group?.dialogSaved !== true))) {
        throw new Error('心蓝实际控件回读未通过，未执行导入。');
    }
    return { ...receipt, resultPath };
}
export async function verifyXinlanDesktopGroup(group, members) {
    const client = await requireWindowsClient('xinlan');
    const directory = receiptDirectory();
    await mkdir(directory, { recursive: true });
    const base = path.join(directory, randomUUID());
    const resultPath = base + '.json';
    const requestPath = base + '.request';
    await writeFile(requestPath, JSON.stringify({ group, members }), { flag: 'wx', mode: 0o600 });
    try {
        const receipt = await runXinlanUi(client.path, resultPath, { VerifyGroupRequest: requestPath });
        if (receipt.ok !== true || receipt.source !== 'live-group-controls' || receipt.actionMethod !== 'win32-background' || receipt.group !== group
            || receipt.displayPreferenceRestored !== true || receipt.matched !== true
            || receipt.groupCount !== members.length || receipt.listCount !== members.length) {
            throw new Error('心蓝桌面分组或邮箱列表回读未通过');
        }
        return { count: members.length, resultPath };
    }
    finally {
        await rm(requestPath, { force: true });
    }
}
