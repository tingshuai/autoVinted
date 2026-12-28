import { createHash } from 'node:crypto';
import path from 'node:path';
const emptyLogin = { remember: true, username: '', password: '' };
export function onlineLoginStore(directory, endpoint) {
    const profile = createHash('sha256').update(JSON.stringify([
        process.platform === 'win32' ? path.resolve(directory).toLowerCase() : path.resolve(directory),
        endpoint.replace(/\/+$/, ''),
    ])).digest('hex');
    async function entry() {
        const { Entry } = await import('@napi-rs/keyring');
        return new Entry('AutoVinted/OnlineLogin', profile);
    }
    function decode(value) {
        if (value === null)
            return emptyLogin;
        const saved = JSON.parse(value);
        if (saved?.remember === false)
            return { ...emptyLogin, remember: false };
        if (saved?.remember === true && typeof saved.username === 'string' && typeof saved.password === 'string')
            return saved;
        throw new Error('无法读取已记住的登录信息。');
    }
    return {
        async read() { return decode((await entry()).getPassword()); },
        async setRemember(remember) {
            const record = await entry();
            // Replacing the entire record clears both fields and persists opt-out atomically.
            if (!remember)
                record.setPassword(JSON.stringify({ remember: false }));
            else if (!decode(record.getPassword()).remember)
                record.deleteCredential();
        },
        async save(username, password) {
            const record = await entry();
            // A login response can arrive after another view has opted out.
            if (decode(record.getPassword()).remember)
                record.setPassword(JSON.stringify({ remember: true, username, password }));
        },
    };
}
