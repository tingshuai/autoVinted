import { app, dialog, ipcMain } from 'electron';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { legacyIosTool } from './ios-connection.js';
import { getIosDevices } from './ios-devices.js';
import { IosResourceUnavailable } from './ios-scheduler.js';
import { nativeScripts, nativeUiPython } from './windows-clients.js';
import { distributionCache, packageInfo, syncDistribution } from './wda-distribution.js';
const execute = promisify(execFile);
async function updateDevice(udid, catalog) {
    const root = app.isPackaged ? path.join(process.resourcesPath, 'ios-automation') : path.resolve(nativeScripts, '..', 'ios_automation');
    const tools = path.join(process.resourcesPath, 'ios-tools');
    let output;
    let unsuccessfulExit = false;
    try {
        const result = await execute(nativeUiPython(), ['-I', '-X', 'utf8', '-B', path.join(root, 'update_wda.py'), '--udid', udid, '--catalog', catalog], {
            cwd: root, windowsHide: true, encoding: 'utf8', timeout: 15 * 60 * 1000, maxBuffer: 1024 * 1024,
            env: { ...process.env, AUTOVINTED_USB_INVENTORY_SCRIPT: path.join(nativeScripts, 'ios-usb-inventory.py'),
                ...(app.isPackaged ? { APPIUM_HOME: path.join(tools, 'appium-home'), VINTED_GO_IOS_EXECUTABLE: legacyIosTool(),
                    PATH: tools + path.delimiter + (process.env.PATH ?? '') } : {}) },
        });
        output = result.stdout;
    }
    catch (error) {
        unsuccessfulExit = true;
        const failure = error;
        if (!failure.stdout?.trim())
            throw new Error(failure.stderr?.trim().slice(-1600) || `WDA 更新工具未能完成（${failure.code ?? '未知错误'}）。`);
        output = failure.stdout;
    }
    const line = output.trim().split(/\r?\n/).at(-1);
    const receipt = JSON.parse(line || '{}');
    if (receipt.udid?.toLowerCase() !== udid.toLowerCase() || !['updated', 'current', 'pending', 'failed', 'busy', 'offline'].includes(receipt.status) ||
        typeof receipt.message !== 'string')
        throw new Error('WDA 更新工具返回了无法关联本机设备的结果。');
    if (unsuccessfulExit && receipt.status !== 'failed')
        throw new Error('WDA 更新工具异常退出，安装状态需要重新核实。');
    if (['updated', 'current'].includes(receipt.status) && (!receipt.buildId || !receipt.teamId ||
        !(Date.parse(receipt.expiresAt ?? '') > Date.now()) || !Number.isFinite(Date.parse(receipt.verifiedAt ?? '')))) {
        throw new Error('缺少签名有效期、团队或 USB 构建核实收据。');
    }
    return receipt;
}
export class WdaRenewal {
    saved;
    updating;
    syncing;
    active = '';
    claiming = new Set();
    get file() { return path.join(app.getPath('userData'), 'wda-renewal.json'); }
    settings() {
        if (!this.saved) {
            let saved = { catalog: '', receipts: {}, confirmed: {}, source: '' };
            try {
                saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
                if (typeof saved?.catalog !== 'string' || !saved.receipts || Array.isArray(saved.receipts) || typeof saved.receipts !== 'object') {
                    throw new Error('WDA 本机配置格式错误。');
                }
                saved.source = typeof saved.source === 'string' ? saved.source : '';
                saved.confirmed = saved.confirmed || {};
                for (const [udid, receipt] of Object.entries(saved.receipts)) {
                    if (receipt.verifiedAt && receipt.expiresAt && receipt.buildId && ['updated', 'current', 'pending'].includes(receipt.status)) {
                        saved.confirmed[udid] ??= receipt;
                    }
                }
            }
            catch (error) {
                if (error.code !== 'ENOENT')
                    throw error;
            }
            this.saved = saved;
        }
        return this.saved;
    }
    save(settings) {
        const temp = this.file + '.' + randomUUID() + '.tmp';
        try {
            fs.writeFileSync(temp, JSON.stringify(settings), { flag: 'wx' });
            fs.renameSync(temp, this.file);
            this.saved = settings;
        }
        finally {
            fs.rmSync(temp, { force: true });
        }
    }
    state() {
        let packages = {};
        let catalogError;
        try {
            packages = packageInfo(this.settings().catalog);
        }
        catch (error) {
            catalogError = error instanceof Error ? error.message : String(error);
        }
        return { ...this.settings(), packages, catalogError, syncing: !!this.syncing, active: this.active, running: this.running };
    }
    get running() { return !!this.updating || !!this.syncing; }
    busy(udid) { return this.active === udid.toLowerCase() || this.claiming.has(udid.toLowerCase()); }
    async drain() { await this.updating?.catch(() => { }); await this.syncing?.catch(() => { }); }
    remoteStatus(devices) {
        const state = this.state();
        const connected = new Map(devices.map(device => [device.udid.toLowerCase(), device]));
        const keys = new Set([...connected.keys(), ...Object.keys(state.confirmed), ...Object.keys(state.packages)]);
        return {
            version: 1,
            syncedAt: state.syncedAt,
            syncFailed: Boolean(state.syncError || state.catalogError),
            phones: [...keys].map(udid => {
                const installed = state.confirmed[udid];
                return {
                    udid, connected: connected.has(udid),
                    ready: connected.get(udid)?.connection?.state === 'ready',
                    installed: installed ? { teamId: installed.teamId, buildId: installed.buildId,
                        expiresAt: installed.expiresAt, verifiedAt: installed.verifiedAt } : null,
                    available: state.packages[udid] ?? null,
                };
            }),
        };
    }
    async sync() {
        if (this.syncing)
            return this.syncing;
        const source = this.settings().source;
        if (!source)
            return;
        this.syncing = (async () => {
            try {
                const catalog = distributionCache();
                await syncDistribution(source, catalog);
                this.save({ ...this.settings(), catalog, syncedAt: new Date().toISOString(), syncError: undefined });
            }
            catch (error) {
                this.save({ ...this.settings(), syncError: error instanceof Error ? error.message : String(error) });
                throw error;
            }
        })().finally(() => { this.syncing = undefined; });
        return this.syncing;
    }
    // Cover the interval between entering an asynchronous allocation and committing the online device reservation.
    async claim(udid, take) {
        const key = udid.toLowerCase();
        if (this.busy(key))
            throw new IosResourceUnavailable('手机正在分配任务或更新 WDA。');
        this.claiming.add(key);
        try {
            return await take();
        }
        finally {
            this.claiming.delete(key);
        }
    }
    async reserveRemote(udid, operate) {
        if (this.updating || this.busy(udid))
            return undefined;
        this.active = udid.toLowerCase();
        // Defer the operation until the desktop-wide update guard has been set.
        const completion = Promise.resolve().then(operate);
        this.updating = completion.then(() => { }, () => { });
        try {
            return await completion;
        }
        finally {
            this.active = '';
            this.updating = undefined;
        }
    }
    async remoteCatalog(udid) {
        await this.sync();
        const { catalog } = this.settings();
        return catalog && packageInfo(catalog)[udid.toLowerCase()] ? catalog : undefined;
    }
    async installReserved(udid, catalog) {
        if (this.active !== udid.toLowerCase())
            throw new Error('未取得该手机的维护权限。');
        const receipt = await updateDevice(udid, catalog);
        this.saveReceipt(receipt);
        return receipt;
    }
    saveReceipt(receipt) {
        const saved = this.settings();
        const key = receipt.udid.toLowerCase();
        const checked = { ...receipt, checkedAt: new Date().toISOString() };
        const confirmed = { ...saved.confirmed };
        if (receipt.verifiedAt && receipt.buildId && receipt.expiresAt && ['updated', 'current', 'pending'].includes(receipt.status)) {
            confirmed[key] = checked;
        }
        this.save({ ...saved, confirmed, receipts: { ...saved.receipts, [key]: checked } });
    }
    register(deps) {
        const backgroundSync = () => {
            if (this.running || !this.settings().source)
                return;
            try {
                deps.assertAvailable();
            }
            catch {
                return;
            }
            void deps.track('同步 WDA 签名包', () => this.sync()).catch(() => { });
        };
        const timer = setInterval(backgroundSync, 60_000);
        timer.unref();
        app.once('before-quit', () => clearInterval(timer));
        backgroundSync();
        ipcMain.handle('wda-renewal:state', event => { deps.requireAccess(event); return this.state(); });
        ipcMain.handle('wda-renewal:folder', async (event) => {
            deps.requireAccess(event);
            const win = deps.window();
            if (!win || this.running)
                throw new Error('请等待当前更新结束后选择签名包目录。');
            const selected = await dialog.showOpenDialog(win, { title: '选择公司 Mac 导出的 WDA 签名包目录', properties: ['openDirectory'],
                defaultPath: this.settings().catalog || undefined });
            if (!selected.canceled && selected.filePaths[0]) {
                if (this.running)
                    throw new Error('更新进行中，请稍后更换签名包目录。');
                this.save({ ...this.settings(), catalog: selected.filePaths[0], source: '', syncError: undefined, syncedAt: undefined });
            }
            return this.state();
        });
        ipcMain.handle('wda-renewal:source', async (event) => {
            deps.requireAccess(event);
            deps.assertAvailable();
            const win = deps.window();
            if (!win || this.running)
                throw new Error('请等待当前更新或同步结束。');
            const selected = await dialog.showOpenDialog(win, { title: '选择公司 Mac 已共享的 WDA distribution 目录（只读）',
                properties: ['openDirectory'], defaultPath: this.settings().source || undefined });
            if (!selected.canceled && selected.filePaths[0]) {
                if (this.running)
                    throw new Error('请等待当前更新或同步结束。');
                if (path.resolve(selected.filePaths[0]).toLowerCase() === path.resolve(distributionCache()).toLowerCase()) {
                    throw new Error('请选择公司 Mac 的共享分发目录，不能选择本机同步缓存目录。');
                }
                this.save({ ...this.settings(), source: selected.filePaths[0], syncedAt: undefined, syncError: undefined });
                await deps.track('同步 WDA 签名包', () => this.sync());
            }
            return this.state();
        });
        ipcMain.handle('wda-renewal:update', async (event) => {
            deps.requireAccess(event);
            deps.assertAvailable();
            if (this.updating) {
                await this.updating;
                return this.state();
            }
            this.updating = deps.track('更新本机 WDA', async () => {
                await this.sync();
                const catalog = this.settings().catalog;
                if (!catalog)
                    throw new Error('请先设置 Mac 自动同步目录，或选择离线签名包目录。');
                const inventory = await getIosDevices();
                if (inventory.status !== 'ok')
                    throw new Error(inventory.detail || '未能读取本机 USB 设备。');
                if (!inventory.devices.length)
                    throw new Error('请用 USB 连接并解锁要更新的 iPhone。');
                for (const device of inventory.devices) {
                    deps.assertAvailable();
                    this.saveReceipt(await this.updateOne(device, catalog, deps));
                }
            }).finally(() => { this.updating = undefined; });
            await this.updating;
            return this.state();
        });
    }
    async updateOne(device, catalog, deps) {
        const udid = device.udid;
        const key = udid.toLowerCase();
        const busy = { udid, status: 'busy', message: '手机正在执行任务或等待网络收尾，空闲后可再点更新。' };
        if (deps.locallyBusy(udid))
            return busy;
        if (device.connection && device.connection.state !== 'ready') {
            return { udid, status: 'pending', message: device.connection.detail };
        }
        this.active = key;
        try {
            if ((await deps.occupied()).has(key))
                return busy;
            deps.assertAvailable();
            return await updateDevice(udid, catalog);
        }
        catch (error) {
            return { udid, status: 'failed', message: error instanceof Error ? error.message : String(error) };
        }
        finally {
            this.active = '';
        }
    }
}
