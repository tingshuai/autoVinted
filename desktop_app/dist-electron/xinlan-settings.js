/** Read only the saved MS helper options; never expose the rest of BHMailer.xml. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
export const xinlanImportSettings = [
    ['Custom3AutoSetAux', '需绑定辅助邮箱时自动绑定', 'True'],
    ['Custom3AutoVerifyEmail', '自动辅助邮箱验证码验证', 'True'],
    ['Custom3AuthFindEmail2', '自动查找辅助邮箱', 'True'],
    ['Custom3SkipSetAux', '可跳过绑定辅助邮箱时跳过', 'False'],
    ['Custom3AutoSetPhone', '自动绑定手机号码', 'False'],
    ['Custom3AutoVerifySMS', '自动手机短信验证', 'False'],
    ['Custom3AutoFindPhone', '自动查找手机号码', 'False'],
    ['Custom3OpenPOPIMAP2', '自动开启 POP 和 IMAP', 'False'],
    ['Custom3GetProfile', '获取用户信息', 'False'],
    ['Custom3EnableForward', '自动转发（不处理）', '0'],
];
export function inspectXinlanSettings(xml) {
    const items = xinlanImportSettings.map(([key, label, expected]) => {
        const matches = [...xml.matchAll(new RegExp(`<${key}\\s*>([^<]*)</${key}\\s*>`, 'g'))];
        const value = matches.length === 1 ? matches[0][1].trim() : null;
        return { key, label, expected, value, matches: value === expected };
    });
    return { source: 'saved-client-config', valid: items.every(item => item.matches), items };
}
export function xinlanExecutablePath() {
    if (process.env.AUTOVINTED_XINLAN_EXE)
        return process.env.AUTOVINTED_XINLAN_EXE;
    try {
        const saved = JSON.parse(readFileSync('D:/CodexData/CodexDownloads/desktop-automation/last-xinlan-client.json', 'utf8'));
        if (typeof saved.client === 'string' && path.basename(saved.client).toLowerCase() === 'bhmailer.exe')
            return saved.client;
    }
    catch { /* Standard workstation installation. */ }
    return 'D:/Program Files (x86)/BHData/BHMailer/BHMailer.exe';
}
export function xinlanSettingsPath() {
    return process.env.AUTOVINTED_XINLAN_SETTINGS
        ?? path.join(path.dirname(xinlanExecutablePath()), 'Data', 'BHMailer.xml');
}
export function requireXinlanImportSettings() {
    let xml;
    try {
        const bytes = readFileSync(xinlanSettingsPath());
        xml = bytes[0] === 0xff && bytes[1] === 0xfe ? bytes.toString('utf16le') : bytes.toString('utf8');
    }
    catch {
        throw new Error('无法读取心蓝已保存的插件设置，请检查客户端配置文件。未执行导入。');
    }
    const result = inspectXinlanSettings(xml);
    if (!result.valid) {
        throw new Error(`心蓝导入前设置不符合要求：${result.items.filter(item => !item.matches).map(item => item.label).join('、')}。请按指定三项设置并正常退出心蓝保存后重试。未执行导入。`);
    }
    return result;
}
