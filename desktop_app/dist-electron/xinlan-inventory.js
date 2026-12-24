import { spawn } from 'node:child_process';
import path from 'node:path';
export function readXinlanGroup(scriptDir, filename, emails) {
    const python = process.env.AUTOVINTED_XINLAN_PYTHON ??
        'D:/CodexData/CodexDownloads/desktop-automation/venv/Scripts/python.exe';
    return new Promise(resolve => {
        const child = spawn(python, ['-I', path.join(scriptDir, 'xinlan_inventory.py')], {
            windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
        });
        let output = '';
        const timer = setTimeout(() => {
            child.kill();
            resolve({ error: '心蓝分组核验超时' });
        }, Math.min(2147483647, 150000 + 15000 * emails.length));
        child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
        child.on('error', () => {
            clearTimeout(timer);
            resolve({ error: '心蓝核验程序不可用' });
        });
        child.on('close', code => {
            clearTimeout(timer);
            if (code === 0) {
                try {
                    const data = JSON.parse(output);
                    if (Array.isArray(data.members) && data.members.every((e) => typeof e === 'string')) {
                        const expected = new Set(emails.map(email => email.toLowerCase()));
                        resolve({ members: data.members.filter((email) => expected.has(email)) });
                        return;
                    }
                    if (typeof data.error === 'string') {
                        resolve({ error: data.error });
                        return;
                    }
                }
                catch { /* No reliable receipt. */ }
            }
            resolve({ error: '未收到心蓝分组核验结果' });
        });
        child.stdin.on('error', () => { });
        child.stdin.end(JSON.stringify({ filename, emails }));
    });
}
