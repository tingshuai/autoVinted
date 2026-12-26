import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/** A stable identifier for this desktop installation, kept outside the installer. */
export async function deviceIdForUserData(userDataDirectory) {
    const file = path.join(userDataDirectory, 'device-id');
    const read = async () => {
        const id = (await readFile(file, 'utf8')).trim();
        if (!UUID.test(id))
            throw new Error('本机设备标识无效，请保留原文件并核查安装资料');
        return id;
    };
    try {
        return await read();
    }
    catch (error) {
        if (error.code !== 'ENOENT')
            throw error;
    }
    const created = randomUUID();
    try {
        await writeFile(file, `${created}\n`, { flag: 'wx', mode: 0o600 });
        return created;
    }
    catch (error) {
        if (error.code !== 'EEXIST')
            throw error;
        return read();
    }
}
