import { app } from 'electron';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { xinlanExecutablePath } from './xinlan-settings.js';
const execute = promisify(execFile);
const receiptDirectory = process.env.VINTED_XINLAN_UI_RECEIPT_DIR
    ?? 'D:/CodexData/CodexDownloads/desktop-automation/xinlan-settings-receipts';
const expected = {
    chkAutoSetAux: 1, chkAutoVerifyEmail: 1, chkAutoFindAuxEmail: 1,
    chkSkipSetProofEmail: 0, chkAutoSetPhone: 0, chkAutoVerifySMS: 0,
    chkAutoFindPhone: 0, chkOpenPOPIMAP: 0, chkGetProfile: 0,
};
async function runXinlanUi(resultPath, args) {
    const python = process.env.AUTOVINTED_XINLAN_UI_PYTHON
        ?? 'D:/CodexData/CodexDownloads/xinlan-ui-venv/Scripts/python.exe';
    if (!existsSync(python))
        throw new Error('未找到心蓝客户端核对所需的 Python/pywinauto');
    const scripts = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'scripts');
    try {
        await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-File',
            path.join(scripts, 'run-xinlan-settings.ps1'), '-Python', python,
            '-Script', path.join(scripts, 'xinlan-settings-ui.py'), '-Client', xinlanExecutablePath(), '-Result', resultPath,
            ...args], { windowsHide: true, timeout: 150000, maxBuffer: 100000 });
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
export async function verifyXinlanLiveSettings(groupName) {
    await mkdir(receiptDirectory, { recursive: true });
    const resultPath = path.join(receiptDirectory, randomUUID() + '.json');
    const receipt = await runXinlanUi(resultPath, groupName ? ['-Group', groupName] : []).catch(error => {
        throw new Error(`心蓝设置确认失败：${error.message}。未执行导入。`);
    });
    const rows = receipt.checklist;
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
    await mkdir(receiptDirectory, { recursive: true });
    const base = path.join(receiptDirectory, randomUUID());
    const resultPath = base + '.json';
    const requestPath = base + '.request';
    await writeFile(requestPath, JSON.stringify({ group, members }), { flag: 'wx', mode: 0o600 });
    try {
        const receipt = await runXinlanUi(resultPath, ['-VerifyGroupRequest', requestPath]);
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
