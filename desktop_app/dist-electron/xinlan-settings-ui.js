import { app } from 'electron';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { xinlanExecutablePath } from './xinlan-settings.js';
const execute = promisify(execFile);
const expected = {
    chkAutoSetAux: 1, chkAutoVerifyEmail: 1, chkAutoFindAuxEmail: 1,
    chkSkipSetProofEmail: 0, chkAutoSetPhone: 0, chkAutoVerifySMS: 0,
    chkAutoFindPhone: 0, chkOpenPOPIMAP: 0, chkGetProfile: 0,
};
export async function verifyXinlanLiveSettings(groupName) {
    const python = process.env.AUTOVINTED_XINLAN_UI_PYTHON
        ?? 'D:/CodexData/CodexDownloads/xinlan-ui-venv/Scripts/python.exe';
    if (!existsSync(python))
        throw new Error('未找到心蓝设置检查所需的 Python/pywinauto，未执行导入。');
    const scripts = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'scripts');
    const directory = 'D:/CodexData/CodexDownloads/desktop-automation/xinlan-settings-receipts';
    await mkdir(directory, { recursive: true });
    const resultPath = path.join(directory, randomUUID() + '.json');
    try {
        await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-File',
            path.join(scripts, 'run-xinlan-settings.ps1'), '-Python', python,
            '-Script', path.join(scripts, 'xinlan-settings-ui.py'), '-Client', xinlanExecutablePath(), '-Result', resultPath,
            ...(groupName ? ['-Group', groupName] : [])], { windowsHide: true, timeout: 150000, maxBuffer: 100000 });
    }
    catch {
        let reason = '无法启动设置检查脚本或管理员授权未完成';
        try {
            reason = JSON.parse(await readFile(resultPath, 'utf8')).error || reason;
        }
        catch { /* No receipt. */ }
        throw new Error(`心蓝设置确认失败：${reason}。未执行导入。`);
    }
    const receipt = JSON.parse(await readFile(resultPath, 'utf8'));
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
