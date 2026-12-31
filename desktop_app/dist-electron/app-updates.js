import { app, BrowserWindow, ipcMain } from 'electron';
import electronUpdater from 'electron-updater';
import yaml from 'js-yaml';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
// Cached downloads can outlive a process or wait for hours before a job finishes.
// Recheck the exact release bytes immediately before handoff.
async function verifyInstaller(file, checksum) {
    const hash = createHash('sha512');
    for await (const chunk of createReadStream(file))
        hash.update(chunk);
    if (hash.digest('base64') !== checksum) {
        // electron-updater reuses an in-process cached installer if it still exists.
        if (path.basename(path.dirname(file)) === 'pending' && path.extname(file).toLowerCase() === '.exe') {
            rmSync(file, { force: true });
        }
        throw new Error('安装包校验失败，请重新下载。');
    }
}
function readFeed() {
    const config = yaml.load(readFileSync(path.join(process.resourcesPath, 'app-update.yml'), 'utf8'));
    const url = new URL(config?.url ?? '');
    if (config?.provider !== 'generic' || url.protocol !== 'https:' || url.username || url.password) {
        throw new Error('当前安装包缺少有效的 HTTPS 更新服务。');
    }
    return url;
}
function failureReason(error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/ERR_UPDATER_INVALID_SIGNATURE|not signed by the application owner/i.test(message))
        return '安装包的发布者签名校验失败。';
    if (/sha512 checksum mismatch|checksum mismatch/i.test(message))
        return '下载的安装包校验失败，请重新下载。';
    if (/404|ERR_UPDATER_CHANNEL_FILE_NOT_FOUND/.test(message))
        return '更新服务未找到正式版清单或安装包。';
    if (/ERR_CERT_|ERR_SSL_|CERTIFICATE_VERIFY_FAILED/i.test(message))
        return '更新服务的 HTTPS 证书未通过验证。';
    if (/ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED|ERR_CONNECTION_|ERR_TIMED_OUT|ECONN|ETIMEDOUT|ENOTFOUND/i.test(message)) {
        return '连接更新服务失败，请检查网络后重试。';
    }
    if (/ENOSPC|not enough (disk )?space/i.test(message))
        return '磁盘空间不足，请释放空间后重试。';
    return message.split('\n')[0].slice(0, 220);
}
export function setupAppUpdates(work) {
    const currentVersion = app.getVersion();
    const receipt = path.join(app.getPath('userData'), 'pending-update.json');
    let state = { currentVersion, phase: 'idle', revision: 0 };
    let updater;
    let release;
    let installer;
    let drain = false;
    let generation = 0;
    let operation;
    function set(next) {
        state = { ...next, currentVersion, revision: state.revision + 1 };
        for (const win of BrowserWindow.getAllWindows()) {
            if (!win.isDestroyed() && !win.webContents.isDestroyed())
                win.webContents.send('app-update:state', state);
        }
    }
    function releaseDrain() {
        if (drain) {
            drain = false;
            work.cancelDrain();
        }
    }
    function fail(error, checkError = false) {
        ++generation;
        releaseDrain();
        installer = undefined;
        set({ phase: 'error', targetVersion: release?.version, checkError, message: failureReason(error) });
    }
    function engine() {
        if (updater)
            return updater;
        if (!app.isPackaged || process.platform !== 'win32')
            throw new Error('自动更新仅在已安装的 Windows 桌面版中可用。');
        const feed = readFeed();
        const client = new electronUpdater.NsisUpdater();
        client.autoDownload = false;
        client.autoInstallOnAppQuit = false;
        client.allowDowngrade = false;
        client.allowPrerelease = false;
        client.disableWebInstaller = true;
        // NSIS reads the registered installation directory. A packaged copy can run
        // elsewhere; forcing that copy's directory leaves the installed shortcuts
        // pointing at the old directory after it is uninstalled.
        client.netSession.webRequest.onBeforeRequest((details, respond) => {
            const url = new URL(details.url);
            respond({ cancel: url.origin !== feed.origin || !url.pathname.startsWith(feed.pathname) });
        });
        client.on('download-progress', progress => {
            if (state.phase !== 'downloading')
                return;
            const percent = Math.min(99, Math.floor(progress.percent));
            if (percent !== state.percent)
                set({ phase: 'downloading', targetVersion: release?.version, percent });
        });
        // Check/download errors also reject their promises. Install errors are event-only.
        client.on('error', error => { if (state.phase === 'installing')
            fail(error); });
        updater = client;
        return client;
    }
    async function lookup() {
        release = undefined;
        installer = undefined;
        set({ phase: 'checking' });
        const result = await engine().checkForUpdates();
        if (!result)
            throw new Error('无法检查当前安装版本的更新。');
        if (!result.isUpdateAvailable) {
            set({ phase: 'current' });
            return;
        }
        const files = result.updateInfo.files;
        if (!/^\d+\.\d+\.\d+$/.test(result.updateInfo.version) || !files || files.length !== 1 || !/^[A-Za-z0-9_.-]+\.exe$/i.test(files[0].url)
            || !/^[A-Za-z0-9+/]{86}==$/.test(files[0].sha512)) {
            throw new Error('正式版更新清单中的安装包地址或校验信息无效。');
        }
        release = { version: result.updateInfo.version, checksum: files[0].sha512 };
        set({ phase: 'available', targetVersion: release.version });
    }
    async function waitForWork(id) {
        if (!release || !installer)
            throw new Error('缺少已下载的更新包。');
        const { version, checksum } = release;
        drain = true;
        work.beginDrain();
        while (id === generation) {
            const blockers = work.getBlockers();
            if (!blockers.length)
                break;
            if (state.phase !== 'waiting' || JSON.stringify(state.blockers) !== JSON.stringify(blockers)) {
                set({ phase: 'waiting', targetVersion: version, blockers });
            }
            await delay(500);
        }
        if (id !== generation)
            return;
        set({ phase: 'installing', installStep: 'verifying', targetVersion: version });
        await verifyInstaller(installer, checksum);
        set({ phase: 'installing', installStep: 'preparing', targetVersion: version });
        await work.prepareInstall();
        writeFileSync(receipt + '.tmp', JSON.stringify({ version }), { mode: 0o600 });
        renameSync(receipt + '.tmp', receipt);
        set({ phase: 'installing', installStep: 'handoff', targetVersion: version });
        engine().quitAndInstall(false, true);
    }
    function run(action, checkError = false) {
        if (operation)
            return;
        // Invoke immediately so a second IPC call sees the new state before it returns.
        const running = action().catch(error => fail(error, checkError || state.phase === 'checking'));
        operation = running;
        void running.finally(() => { if (operation === running)
            operation = undefined; });
    }
    function check() {
        if (['idle', 'available', 'current', 'updated', 'error'].includes(state.phase))
            run(lookup, true);
        return state;
    }
    function start() {
        if (['available', 'deferred', 'error'].includes(state.phase))
            run(async () => {
                // Retry against a fresh release manifest and revalidate the library's cached download.
                if (!release || state.phase === 'error')
                    await lookup();
                if (!release)
                    return;
                if (!installer) {
                    set({ phase: 'downloading', targetVersion: release.version, percent: 0 });
                    const [file] = await engine().downloadUpdate();
                    if (!file)
                        throw new Error('下载完成但未找到安装包。');
                    installer = file;
                }
                await waitForWork(++generation);
            });
        return state;
    }
    function defer() {
        if (state.phase === 'waiting') {
            ++generation;
            operation = undefined;
            releaseDrain();
            set({ phase: 'deferred', targetVersion: release?.version });
        }
        return state;
    }
    const handlers = { get: () => state, check, start, defer };
    for (const [name, action] of Object.entries(handlers)) {
        ipcMain.handle('app-update:' + name, event => {
            if (!work.isTrustedSender(event))
                throw new Error('无法验证更新操作来源。');
            return action();
        });
    }
    if (existsSync(receipt)) {
        try {
            const { version } = JSON.parse(readFileSync(receipt, 'utf8'));
            if (version === currentVersion)
                set({ phase: 'updated', targetVersion: version });
            else
                set({ phase: 'error', message: '上次升级未完成，当前仍在运行 v' + currentVersion + '。' });
            rmSync(receipt);
        }
        catch (error) {
            fail(error, true);
        }
    }
    if (app.isPackaged && process.platform === 'win32') {
        if (state.phase === 'idle')
            setTimeout(check, 2_000).unref();
        setInterval(() => {
            if (['idle', 'current', 'available', 'updated'].includes(state.phase) || state.checkError)
                check();
        }, 4 * 60 * 60 * 1000).unref();
    }
}
