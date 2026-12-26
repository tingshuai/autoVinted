import { BhMailerApi } from './bhmailer-api.js';
export function xinlanSourceGroup(country, filename) {
    if (!/^[A-Z]{2}$/.test(country) || !filename || /[|\r\n]/.test(filename))
        throw new Error('无效的心蓝来源分组名称');
    return `[${country}] ${filename}`;
}
export async function readXinlanSourceMembers(emails, name, api = BhMailerApi.fromEnv()) {
    if (!api)
        throw new Error('未配置心蓝 API');
    const matches = (await api.groups()).filter(group => group.name === name);
    if (matches.length !== 1 || matches[0].parentId !== 0)
        throw new Error('心蓝来源分组无法唯一核实');
    const records = await api.accountRecords();
    const members = [...records].filter(([, record]) => Array.isArray(record.groups) && record.groups.includes(matches[0].id)).map(([address]) => address);
    const found = new Set(members);
    if (!emails.every(email => found.has(email.trim().toLowerCase())))
        throw new Error('心蓝分组成员已变化，无法继续桌面核对');
    return members;
}
export async function assignXinlanSourceGroup(emails, name, api = BhMailerApi.fromEnv()) {
    if (!api)
        throw new Error('未配置心蓝 API');
    const groups = await api.groups();
    const targets = groups.filter(group => group.name === name && group.parentId === 0);
    if (targets.length !== 1 || groups.filter(group => group.name === name).length !== 1)
        throw new Error('心蓝来源分组不存在或重名');
    const target = targets[0];
    const names = new Map(groups.map(group => [group.id, group.name]));
    const before = await api.accountRecords();
    const addresses = [...new Set(emails.map(email => email.trim().toLowerCase()))];
    const members = (record) => {
        if (!record || !Array.isArray(record.groups) || !record.groups.every(Number.isSafeInteger))
            throw new Error('心蓝原分组无法核实，停止归组');
        return record.groups;
    };
    let writes = 0;
    for (const email of addresses) {
        const old = members(before.get(email));
        if (old.includes(target.id))
            continue;
        const merged = [...new Set([...old, target.id])].map(id => {
            const label = names.get(id);
            if (!label || label.includes('|') || groups.filter(g => g.name === label).length !== 1)
                throw new Error('原分组名称无法唯一映射，停止归组');
            return label;
        });
        await api.setAccount({ email, groups: merged.join('|') });
        writes++;
    }
    const after = await api.accountRecords();
    for (const email of addresses) {
        const old = before.get(email);
        const current = after.get(email);
        const ids = members(current);
        if (!ids.includes(target.id) || members(old).some(id => !ids.includes(id)))
            throw new Error('心蓝归组读回失败或原分组丢失');
        for (const key of ['username', 'proofEmail', 'OAuthClientId', 'RefreshToken', 'OtpSecurityKey']) {
            if (current?.[key] !== old[key])
                throw new Error('心蓝归组后账号字段发生变化：' + key);
        }
    }
    const expected = new Set([...before].filter(([, r]) => members(r).includes(target.id)).map(([email]) => email).concat(addresses));
    const actual = [...after].filter(([, r]) => members(r).includes(target.id)).map(([email]) => email);
    if (actual.length !== expected.size || actual.some(email => !expected.has(email)))
        throw new Error('心蓝分组成员与本次来源不一致');
    return { name, id: target.id, verified: addresses.length, writes, members: actual };
}
