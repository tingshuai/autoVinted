import { archiveNewEmails, initializeEmailImportIdentity, planEmailImport, prepareEmailSource, verifyArchivedEmails, withEmailImportLock } from './email-import.js';
import { app, BrowserWindow, dialog, ipcMain, shell, Tray } from 'electron';
import fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { execFile, execFileSync, fork } from 'node:child_process';
import { promisify } from 'node:util';
import { hostname } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';
import { RemotePool } from './remote-db.js';
import { ExecutorClient } from './executor-client.js';
import { TaskService } from './task-service.js';
import { registerXinlanShareHandlers } from './xinlan-share.js';
import { onlineLoginStore } from './online-login-store.js';
import { migrateCountries, workflowStages } from './countries.js';
import { BitBrowserApi, BitBrowserConnectionError, configureWindowNetwork, profileUsesSocks5, reconcileBrowserProfile, reconcileWindowGroup } from './adapters.js';
import { BitBrowserLoginRequired, confirmBitBrowserStopped, ensureBitBrowser, requireBitBrowserLogin } from './bitbrowser-service.js';
import { parseTxt } from './shared.js';
import { IpRefresh } from './ip-refresh.js';
import { AccountLocks } from './account-locks.js';
import { resolveImportGroup } from './import-groups.js';
import { sendRendererEvent, sendWorkerReply } from './runtime-safety.js';
import { registrationFieldPatch } from './registration-result.js';
import { fieldValue, migrateRegistrationFacts, registrationEligibility } from './registration-eligibility.js';
import { beginRegistrationTask, finishRegistrationTask, registrationTaskContext, registrationStartReason, cleanRetiredWindows, recoverRegistrationTasks } from './registration-tasks.js';
import { initializeBanReviews, scheduleBanReviews, scheduleIosBanReviews, claimBanReview, savePublicReview, finishBanReview } from './ban-review.js';
import { initializeAutoAppeals, scheduleAutoAppeal, recoverAutoAppeals, claimAutoAppeal, finishAutoAppeal } from './auto-appeal.js';
import { bindRegistrationNetwork, getNetworkPairs, initializeNetworkConfig, isCompletePair, isEnabledPair, networkPairKey, networkResourceKeys, NoNetworkPair, reserveNetworkPair, saveNetworkPairs, setNetworkPairEnabled, LEGACY_DEVICE_ID } from './network-config.js';
import { deviceIdForUserData } from './device-identity.js';
import { getIosDevices, supportedIosDevice, productionIosDevice, iosAutomationReadiness } from './ios-devices.js';
import { appleDownloadUrl, enableIosConnection, startIosConnection, stopIosConnection } from './ios-connection.js';
import { IosTaskOne } from './ios-task-one.js';
import { claimIosJob, claimIosEmailVerificationJob, resolveIosEmailVerification, finishIosJob, recoverOwnIosJobs, releaseIosNetwork, setIosJobPhase } from './ios-jobs.js';
import { IosResourceUnavailable, runIosQueue, waitForIosAllocation } from './ios-scheduler.js';
import { IosNetwork } from './ios-network.js';
import { claimCleanup, cleanupDatabase, renewCleanup, finishCleanup } from './ios-cleanup.js';
import { IosAccountBridge, prepareIosMailbox } from './ios-account-bridge.js';
import { IosLoginBridge } from './ios-login-bridge.js';
import { claimIosLoginJob } from './ios-jobs.js';
import { saveIosFailureRemark, saveUncertainIosOutcome } from './ios-registration-outcome.js';
import { isXinlanQuotaError } from './xinlan-ms-quota.js';
import { IosInspection } from './ios-inspection.js';
import { WdaRenewal } from './wda-renewal.js';
import { reconcileWindowLeases, windowOccupancy } from './network-window-observation.js';
import { setTimeout as delay } from 'node:timers/promises';
import { installedClientPath, nativeUiPython, savedClientPaths, windowsClients } from './windows-clients.js';
import { RecorderService } from './recorder-service.js';
import { cleanupUnregisteredWindow } from './unregistered-cleanup.js';
import { setupAppUpdates } from './app-updates.js';
import { UpdateDrain } from './update-drain.js';
import { UpdateQueueCheckpoint } from './update-queue-checkpoint.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const runExecutable = promisify(execFile);
let mainWindow = null;
let shuttingDown = false;
let shutdownComplete = false;
let remoteExecutor;
const taskService = new TaskService(async (country, token, action) => {
    if (remoteExecutor)
        await remoteExecutor.gate(country, token, action);
});
const updateDrain = new UpdateDrain();
const updateQueue = new UpdateQueueCheckpoint(app.getPath('userData'));
let installPrepared = false;
class QueuedForLater extends Error {
}
let worker = null; // Idle utility worker; account tasks own separate children.
const backgroundReviews = new Set();
let schedulingAppeal = false;
const locks = new AccountLocks();
const activeRuns = new Map();
const workbenchBatches = new Map();
const workbenchPending = new Map();
const iosQueueRunning = new Set();
const iosQueueStopping = new Set();
const iosJobCompletions = new Map();
const iosCleanupCompletions = new Map();
const iosManualWaiting = new Set();
function publishWorkbench(country) {
    const batch = workbenchBatches.get(country);
    publish(country, { type: 'workbench-queue', pending: workbenchPending.get(country) ?? [],
        status: iosQueueRunning.has(country) ? iosQueueStopping.has(country) ? 'stopping' : 'running' :
            batch ? batch.stopped ? 'stopping' : 'running' : 'idle' });
}
const openingApi = new BitBrowserApi();
let deviceId = LEGACY_DEVICE_ID;
let importDeviceId;
const iosInstanceId = randomUUID();
function assertDeviceOwner(owner, windowId) {
    if (windowId && owner !== deviceId)
        throw new Error('该账号的比特浏览器窗口绑定在另一台设备，不能在本机操作');
}
function hasHistoricalRegistration(fields) {
    return registrationEligibility(fields) === 'registered' || Boolean(fieldValue(fields, 'registration_submitted_at'));
}
async function assertWindowOwner(country, row, windowId) {
    const conflict = await database.query(`SELECT 1 FROM email_accounts WHERE bitbrowser_window_id=$3 AND bitbrowser_device_id=$4
    AND (country_code,id) IS DISTINCT FROM ($1::text,$2::bigint) LIMIT 1`, [country, row, windowId, deviceId]);
    if (conflict.rowCount)
        throw new Error('比特浏览器窗口已绑定其他账号，请先核对窗口归属');
    const { rows: [account] } = await database.query('SELECT bitbrowser_window_id,bitbrowser_device_id FROM email_accounts WHERE country_code=$1 AND id=$2', [country, row]);
    if (!account)
        throw new Error('邮箱账号不存在');
    assertDeviceOwner(account.bitbrowser_device_id, account.bitbrowser_window_id);
}
let reconcilingNetwork;
let legacyOwnership;
function recoverOpenNetworkWindows() {
    legacyOwnership ??= (async () => {
        const { rows } = await database.query(`SELECT a.country_code,a.id,a.bitbrowser_window_id,a.registration_network_pair_key
      FROM email_accounts a WHERE a.bitbrowser_window_id IS NOT NULL AND a.bitbrowser_device_id=$1
      AND NOT EXISTS (SELECT 1 FROM desktop_network_windows n WHERE n.device_id=$1 AND n.window_id=a.bitbrowser_window_id)`, [deviceId]);
        for (let offset = 0; offset < rows.length; offset += 100) {
            const batch = rows.slice(offset, offset + 100);
            const { data } = await openingApi.post('/browser/pids/alive', { ids: batch.map(row => row.bitbrowser_window_id) });
            for (const row of batch) {
                if (!data?.[row.bitbrowser_window_id])
                    continue;
                const profile = await openingApi.detail(row.bitbrowser_window_id);
                const matches = (await getNetworkPairs(database, row.country_code)).filter(pair => isCompletePair(pair) && profileUsesSocks5(profile, pair.socks5) &&
                    (!row.registration_network_pair_key || networkPairKey(pair) === row.registration_network_pair_key));
                const pair = matches.length === 1 ? matches[0] : undefined;
                if (!pair)
                    continue;
                await database.query(`INSERT INTO desktop_network_windows(pair_key,country_code,account_id,window_id,run_token,owner_pid,keep_open,device_id)
          VALUES($1,$2,$3,$4,$5,0,true,$6) ON CONFLICT DO NOTHING`, [networkPairKey(pair), row.country_code, row.id, row.bitbrowser_window_id, randomUUID(), deviceId]);
            }
        }
    })().catch(error => { legacyOwnership = undefined; throw error; });
    return legacyOwnership;
}
function reconcileNetworkWindows() {
    if (reconcilingNetwork)
        return reconcilingNetwork;
    const probe = new BitBrowserApi(openingApi.base, Math.min(openingApi.timeout, 2_000));
    const localApi = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(probe.base);
    let stopped;
    reconcilingNetwork = reconcileWindowLeases(database, {
        deviceId,
        deviceName: hostname(),
        active: token => activeRuns.has(token),
        otherOwnerRunning(pid) {
            if (pid === process.pid)
                return false;
            try {
                process.kill(pid, 0);
                return true;
            }
            catch (error) {
                return error.code !== 'ESRCH';
            }
        },
        async windowRunning(windowId) {
            try {
                const { data } = await probe.post('/browser/pids/alive', { ids: [windowId] });
                if (!data || typeof data !== 'object' || Array.isArray(data))
                    return null;
                const raw = data[windowId];
                if (raw === undefined || raw === null || raw === 0)
                    return false;
                const pid = typeof raw === 'string' || typeof raw === 'number' ? Number(raw) : NaN;
                return Number.isSafeInteger(pid) && pid >= 0 ? pid > 0 : null;
            }
            catch (error) {
                if (!localApi || !(error instanceof BitBrowserConnectionError))
                    return null;
                stopped ??= confirmBitBrowserStopped().catch(() => false);
                return await stopped ? false : null;
            }
        },
        async closeWindow(windowId) { await openingApi.close(windowId); },
    }).finally(() => { reconcilingNetwork = undefined; });
    return reconcilingNetwork;
}
async function assignNetwork(run, resource, keepOpen, wait = false) {
    if (run.network)
        return;
    if (resource.windowId)
        await assertWindowOwner(run.country, resource.row, resource.windowId);
    await ensureBitBrowser(openingApi);
    await recoverOpenNetworkWindows();
    while (!shuttingDown && !run.finishing && !run.stopped) {
        if (updateDrain.paused && run.action === 'queued')
            throw new QueuedForLater('等待更新后继续');
        try {
            let existingPairKey;
            let historicalPairKey;
            if (resource.windowId) {
                const { rows: [account] } = await database.query('SELECT fields,registration_network_pair_key,bitbrowser_device_id FROM email_accounts WHERE country_code=$1 AND id=$2', [run.country, resource.row]);
                assertDeviceOwner(account?.bitbrowser_device_id, resource.windowId);
                const boundKey = account?.registration_network_pair_key;
                const historical = !boundKey && hasHistoricalRegistration(account?.fields ?? {});
                const alive = await openingApi.pids(resource.windowId);
                if (alive || historical) {
                    const profile = await openingApi.detail(resource.windowId);
                    const matches = (await getNetworkPairs(database, run.country)).filter(pair => profile && isCompletePair(pair) && profileUsesSocks5(profile, pair.socks5) &&
                        (!boundKey || networkPairKey(pair) === boundKey));
                    if (matches.length !== 1) {
                        throw new Error(historical ? '历史账号缺少注册配置绑定，且窗口代理无法唯一匹配系统配置' :
                            '已打开的窗口代理与系统配置不匹配，请关闭该窗口并检查原配置后重试');
                    }
                    const matchedKey = networkPairKey(matches[0]);
                    if (alive)
                        existingPairKey = matchedKey;
                    else
                        historicalPairKey = matchedKey;
                }
            }
            if (updateDrain.paused && run.action === 'queued')
                throw new QueuedForLater('等待更新后继续');
            run.network = await reserveNetworkPair(database, run.country, resource.row, resource.windowId ?? undefined, run.token, keepOpen, existingPairKey, historicalPairKey, deviceId);
            return;
        }
        catch (error) {
            if (!wait || !(error instanceof NoNetworkPair))
                throw error;
            await delay(1000);
        }
    }
    throw new Error('窗口任务已停止');
}
const latestRefreshes = new Map();
async function networkAvailability(country) {
    const [configured, { rows }, { rows: bound }, results, { rows: iosRows }] = await Promise.all([
        getNetworkPairs(database, country),
        database.query(`
      SELECT n.pair_key,n.resource_keys,n.country_code,n.account_id,n.device_id,n.window_id,n.run_token,n.owner_pid,n.keep_open,n.retain_until,
        to_jsonb(n)->'window_observation' AS window_observation, a.bitbrowser_window_seq AS window_seq,
        (EXTRACT(EPOCH FROM statement_timestamp())*1000)::bigint AS server_time
      FROM desktop_network_windows n LEFT JOIN email_accounts a
        ON (a.country_code,a.id,a.bitbrowser_window_id,a.bitbrowser_device_id)=(n.country_code,n.account_id,n.window_id,n.device_id)`),
        database.query('SELECT id,registration_network_pair_key,bitbrowser_window_id,bitbrowser_window_seq,bitbrowser_device_id FROM email_accounts WHERE country_code=$1', [country]),
        database.query(`SELECT r.pair_key,r.event,c.ready_at
      FROM desktop_network_refresh_results r LEFT JOIN desktop_network_refreshes c USING(pair_key) WHERE r.country_code=$1`, [country]).catch(() => null),
        database.query(`SELECT id,pair_key,resource_keys,udid,account_id,retain_until
      FROM desktop_ios_jobs WHERE status='running' OR network_state<>'released'`),
    ]);
    const pairs = configured.filter(isCompletePair);
    const overlap = (pair, row) => row.pair_key === networkPairKey(pair) || row.resource_keys?.some(key => networkResourceKeys(pair).includes(key));
    const occupancy = new Map(pairs.flatMap(pair => { const row = rows.find(row => overlap(pair, row)); return row ? [[networkPairKey(pair), row]] : []; }));
    const iosOccupancy = new Map(pairs.flatMap(pair => { const row = iosRows.find(row => overlap(pair, row)); return row ? [[networkPairKey(pair), row]] : []; }));
    const saved = new Map(results?.rows.map(row => [row.pair_key, row]));
    const refreshPairs = configured.flatMap((pair, index) => {
        if (!pair.refreshUrl)
            return [];
        const row = index + 1;
        if (!isCompletePair(pair))
            return [{ id: pair.id, key: `incomplete-${row}`, row, note: pair.note, complete: false, enabled: isEnabledPair(pair) }];
        const key = networkPairKey(pair);
        const occupied = occupancy.get(key);
        const usage = occupied ? windowOccupancy(occupied, Number(occupied.server_time)) :
            iosOccupancy.has(key) ? { state: 'in-use', row: 'iOS 任务', deviceId: iosOccupancy.get(key).udid } : undefined;
        const history = saved.get(key);
        const live = latestRefreshes.get(country)?.get(key);
        const current = live && (live.finishedAt ? live.startedAt >= (history?.event.startedAt ?? 0) :
            occupied?.run_token === live.runId || iosOccupancy.get(key)?.id === live.runId);
        return [{ id: pair.id ?? key, key, row, note: pair.note, complete: true, enabled: isEnabledPair(pair), refresh: current ? live : history?.event,
                occupancy: occupied?.country_code === country || iosOccupancy.has(key) ? usage : usage && { state: usage.state },
                readyAt: occupied?.retain_until ? +new Date(occupied.retain_until) :
                    iosOccupancy.get(key)?.retain_until ? +new Date(iosOccupancy.get(key).retain_until) : history?.ready_at?.getTime(),
            }];
    });
    const keys = new Set(pairs.filter(isEnabledPair).map(networkPairKey));
    return {
        total: keys.size,
        free: [...keys].filter(key => !occupancy.has(key) && !iosOccupancy.has(key)).length,
        occupiedAccounts: rows.filter(row => row.country_code === country && row.device_id === deviceId && keys.has(row.pair_key)).map(row => Number(row.account_id)),
        blockedAccounts: bound.filter(account => (account.bitbrowser_window_id && account.bitbrowser_device_id !== deviceId) ||
            (account.registration_network_pair_key && !keys.has(account.registration_network_pair_key)) ||
            rows.some(row => row.pair_key === account.registration_network_pair_key &&
                (row.country_code !== country || String(row.account_id) !== String(account.id) || row.device_id !== deviceId)) ||
            iosOccupancy.has(account.registration_network_pair_key)).map(account => Number(account.id)),
        refreshPairs,
        refreshResultsUnavailable: !results || undefined,
    };
}
const refreshers = new Map();
function refreshForRun(run, requestId) {
    if (!run.network)
        throw new Error('账号没有本次运行的网络配置');
    const { pair, key, pairRow } = run.network;
    let record = {
        type: 'ip-refresh', id: requestId, country: run.country, runId: run.token,
        row: run.resources[0].row, pairRow, startedAt: Date.now(), status: { phase: 'waiting' },
    };
    const latest = latestRefreshes.get(run.country) ?? new Map();
    latestRefreshes.set(run.country, latest);
    function publishRecord() {
        latest.set(key, record);
        publish(run.country, record);
    }
    function report(status) {
        if (record.finishedAt || JSON.stringify(record.status) === JSON.stringify(status))
            return;
        const finishedAt = status.phase === 'changed' || status.phase === 'failed' ? Date.now() : undefined;
        record = { ...record, status, finishedAt };
        publishRecord();
        if (finishedAt) {
            run.refreshSaved = database.query(`INSERT INTO desktop_network_refresh_results(country_code,pair_key,event)
        VALUES ($1,$2,$3) ON CONFLICT(country_code,pair_key) DO UPDATE SET event=excluded.event
        WHERE (desktop_network_refresh_results.event->>'startedAt')::bigint <= (excluded.event->>'startedAt')::bigint`, [run.country, key, JSON.stringify(record)]).then(() => { }, () => {
                record = { ...record, resultSaveFailed: true };
                if (latest.get(key)?.id === record.id)
                    publishRecord();
            });
        }
    }
    const interrupt = (detail) => report({ ...record.status, phase: 'failed', readyAt: undefined, detail });
    run.interruptRefresh = interrupt;
    publishRecord();
    let entry = refreshers.get(key);
    if (!entry) {
        const created = { client: new IpRefresh(status => created.report?.(status)), tail: Promise.resolve() };
        refreshers.set(key, created);
        entry = created;
    }
    const current = entry;
    const task = current.tail.catch(() => { }).then(async () => {
        current.report = report;
        try {
            if (shuttingDown || run.finishing || run.stopped)
                throw new Error('账号任务已结束');
            const { rows } = await database.query('SELECT ready_at FROM desktop_network_refreshes WHERE pair_key=$1', [key]);
            const readyAt = rows[0] ? +new Date(rows[0].ready_at) : 0;
            if (Date.now() < readyAt) {
                report({ phase: 'cooldown', readyAt });
                while (Date.now() < readyAt && !run.stopped && !run.finishing && !shuttingDown)
                    await delay(Math.min(1000, readyAt - Date.now()));
            }
            if (run.stopped || run.finishing || shuttingDown)
                throw new Error('账号任务已结束');
            await current.client.run(pair.refreshUrl);
            run.retainUntil = Date.now() + pair.intervalMinutes * 60_000;
            await database.query(`WITH refreshed AS (
          INSERT INTO desktop_network_refreshes(pair_key,ready_at) VALUES($1,$2)
          ON CONFLICT(pair_key) DO UPDATE SET ready_at=excluded.ready_at RETURNING ready_at
        ) UPDATE desktop_network_windows SET retain_until=refreshed.ready_at FROM refreshed WHERE run_token=$3`, [key, new Date(run.retainUntil), run.token]);
            return run.retainUntil;
        }
        catch (error) {
            interrupt(run.finishing || run.stopped || shuttingDown ? '账号任务已结束' : '无法读取或保存刷新间隔');
            throw error;
        }
        finally {
            await run.refreshSaved;
            current.report = undefined;
            if (run.interruptRefresh === interrupt)
                run.interruptRefresh = undefined;
        }
    });
    current.tail = task.then(() => { }, () => { });
    return task;
}
let tray = null;
const brandingPath = path.join(app.getAppPath(), app.isPackaged ? 'dist' : 'public', 'VT-bit');
const trayLabels = { idle: '就绪', running: '运行中', paused: '已停止调度', error: '异常', offline: '离线' };
function setTrayStatus(status) {
    if (shuttingDown || !tray || tray.isDestroyed())
        return;
    tray.setImage(path.join(brandingPath, 'tray', `${status}.ico`));
    tray.setToolTip(`AutoVinted · ${trayLabels[status]}`);
}
function publishQueue(country) {
    const runs = [...activeRuns.values()].filter(run => run.country === country && !run.finishing);
    publish(country, { type: 'queue', status: runs.length ? 'running' : 'completed', activeCount: runs.length });
    setTrayStatus(activeRuns.size ? 'running' : 'idle');
}
function databasePort() {
    if (process.env.VINTED_DESKTOP_DB_PORT !== undefined)
        return Number(process.env.VINTED_DESKTOP_DB_PORT);
    // A Windows launcher can retain an environment from before the user's port was set.
    if (process.platform === 'win32' && process.env.SystemRoot) {
        const reg = path.join(process.env.SystemRoot, 'System32', 'reg.exe');
        try {
            const entry = execFileSync(reg, ['query', 'HKCU\\Environment', '/v', 'VINTED_DESKTOP_DB_PORT'], {
                encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
            });
            const value = entry.match(/^\s*VINTED_DESKTOP_DB_PORT\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/im);
            if (value)
                return Number(value[1]);
        }
        catch {
            // With no saved override, use the standard desktop port.
        }
    }
    return 54329;
}
// Only a source-run fixture with its own database uses loopback PostgreSQL.
const selectedDatabase = process.env.VINTED_DESKTOP_DATABASE?.trim();
const fixtureDatabase = !app.isPackaged && selectedDatabase && selectedDatabase !== 'autovinted' ? selectedDatabase : undefined;
if (fixtureDatabase && ['postgres', 'template0', 'template1'].includes(fixtureDatabase)) {
    throw new Error('请选择独立的验收数据库。');
}
const onlineEndpoint = process.env.AUTOVINTED_ONLINE_API_URL ?? 'https://43.139.54.101/api/v1';
const remoteDatabase = fixtureDatabase ? null : new RemotePool(onlineEndpoint);
async function executorCapabilities() {
    await ensureDatabase();
    const { rows: countries } = await database.query('SELECT code FROM countries ORDER BY code');
    const inventory = await getIosDevices();
    let wda;
    try {
        wda = wdaRenewal.remoteStatus(inventory.devices);
    }
    catch {
        wda = { version: 1, syncFailed: true, phones: inventory.devices.map(device => ({
                udid: device.udid, connected: true, ready: device.connection?.state === 'ready',
            })) };
    }
    const networkCounts = {};
    for (const { code } of countries) {
        const availability = await networkAvailability(code);
        networkCounts[code] = { total: availability.total, free: availability.free };
    }
    return {
        routes: { bit: countries.map(row => row.code), ios: ['GB'] },
        iosDevices: inventory.devices.map(device => ({ udid: device.udid, productType: device.productType,
            version: device.osVersion, state: device.connection?.state ?? 'waiting',
            automationReadiness: iosAutomationReadiness(device), automaticRegistration: productionIosDevice(device) })),
        services: { worker: worker?.connected ? 'ready' : 'unavailable',
            bitbrowser: await requireBitBrowserLogin(openingApi).then(() => 'ready', () => 'unavailable'),
            recorder: await recorder.status().then(() => 'ready', () => 'unavailable'), online: 'ready' },
        networkCounts, wda,
    };
}
async function prepareRemoteItem(item) {
    if (shuttingDown || updateDrain.paused || taskService.hasLocal(item.country))
        return false;
    await ensureDatabase();
    await requireCountry(item.country);
    await requireRecorder();
    if (item.route === 'bit')
        await requireBitBrowserLogin(openingApi);
    else {
        if (item.country !== 'GB')
            throw new Error('当前 iOS 路线仅支持英国站。');
        try {
            await availableIosDevice();
        }
        catch (error) {
            if (error instanceof IosResourceUnavailable)
                return false;
            throw error;
        }
    }
    return (await networkAvailability(item.country)).free > 0;
}
async function executeRemoteItem(item) {
    updateDrain.assertOpen();
    if (shuttingDown)
        throw new Error('应用正在退出');
    return updateDrain.track('远程账号任务', () => taskService.runRemote(item.country, async () => {
        publish(item.country, { type: 'remote-task', row: item.accountId, batchId: item.batchId, itemId: item.itemId, route: item.route, phase: 'prepare' });
        if (item.route === 'ios') {
            const started = await waitForIosAllocation({
                stopped: () => shuttingDown,
                wait: () => delay(1000),
                start: () => dispatchIosAccount(Number(item.accountId), item.country, undefined, item.taskId),
            });
            await started.completion;
        }
        else {
            const current = await withTask(item.country, [{ row: item.accountId }], 'queued', async (task) => {
                await launchAccountTask(item.country, item.accountId, task, false);
                return task;
            }, item.taskId);
            if (await current.completion !== 'completed')
                throw new Error('本次任务未正常结束');
        }
    }));
}
registerXinlanShareHandlers({
    ipcMain, service: () => remoteDatabase,
    assertAllowed: event => {
        if (!isTrustedSender(event))
            throw new Error('请从 AutoVinted 应用内管理共享心蓝');
        updateDrain.assertOpen();
    },
    track: (label, operation) => updateDrain.track(label, operation),
});
const rememberedLogin = onlineLoginStore(app.getPath('userData'), onlineEndpoint);
// Source launches connect automatically; packaged builds always keep the login page.
const developmentAutoLogin = !app.isPackaged && process.env.AUTOVINTED_DEV_AUTO_LOGIN !== '0';
let developmentLoginAttempt;
async function connectDevelopmentSession() {
    if (!developmentAutoLogin || !remoteDatabase || remoteDatabase.authenticated)
        return;
    // Share the attempt across renderer reloads and concurrent status requests.
    // A failed attempt must not repeatedly submit credentials in the background.
    developmentLoginAttempt ??= (async () => {
        try {
            const saved = await rememberedLogin.read();
            if (!saved.remember || !saved.username || !saved.password) {
                return '开发模式自动连接需要已保存的账号密码，请勾选「记住账号密码」登录一次。';
            }
            await loginOnline(saved.username, saved.password, false);
        }
        catch {
            return '开发模式自动连接失败，请手动登录或检查线上服务。';
        }
    })();
    return developmentLoginAttempt;
}
const recorderDirectory = path.join(app.getPath('userData'), 'recorder');
const externalRecorderUrl = !app.isPackaged && process.env.VINTED_TEST_DB_URL?.trim();
const recorder = new RecorderService(externalRecorderUrl ? { url: externalRecorderUrl } : {
    python: nativeUiPython(),
    script: app.isPackaged ? path.join(process.resourcesPath, 'recorder', 'local_service.py')
        : path.resolve(__dirname, '../../db/local_service.py'),
    database: path.join(recorderDirectory, 'evidence.sqlite3'),
});
class RecorderUnavailable extends Error {
}
async function requireRecorder() {
    try {
        await recorder.checkWritable();
    }
    catch (error) {
        throw new RecorderUnavailable(error instanceof Error ? error.message : '本机 Recorder 不可用');
    }
}
const database = remoteDatabase ? remoteDatabase : new pg.Pool({ host: '127.0.0.1', port: databasePort(), database: fixtureDatabase, user: 'autovinted' });
let databaseSetup;
function ensureDatabase() {
    databaseSetup ??= (remoteDatabase ? (async () => {
        await remoteDatabase.ping();
        const schema = await database.query(`SELECT count(*)::int AS guards FROM pg_trigger
      WHERE tgenabled IN ('O','A') AND (tgrelid,tgname) IN
      (('email_accounts'::regclass,'desktop_account_route_guard'),
       ('desktop_network_windows'::regclass,'desktop_bit_route_guard'),
       (to_regclass('desktop_ios_jobs'),'desktop_ios_job_guard'))`);
        if (schema.rows[0]?.guards !== 3)
            throw new Error('线上 iOS 任务保护尚未就绪，请先安装数据库迁移 006 和 007');
        const networkSchema = await database.query(`SELECT EXISTS(SELECT 1 FROM information_schema.columns
      WHERE table_name='desktop_ios_jobs' AND column_name='network_state') AS ready`);
        if (!networkSchema.rows[0]?.ready)
            throw new Error('线上多手机网络保护尚未就绪，请安装数据库迁移 009。');
        const selectionSchema = await database.query(`SELECT to_regclass('desktop_network_pair_selection') IS NOT NULL
      AND POSITION('取消勾选' IN pg_get_functiondef('desktop_guard_ios_job()'::regprocedure))>0 AS ready`);
        if (!selectionSchema.rows[0]?.ready)
            throw new Error('线上刷新链接选择保护尚未就绪，请安装数据库迁移 011。');
        const taskSchema = await database.query("SELECT to_regclass('desktop_registration_tasks') IS NOT NULL AS ready");
        if (!taskSchema.rows[0]?.ready)
            throw new Error('请先安装统一注册任务迁移 014');
        const cleanupSchema = await database.query("SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name='desktop_ios_jobs' AND column_name='cleanup_token') AS ready");
        if (!cleanupSchema.rows[0]?.ready)
            throw new Error('请先安装 iOS 独立收尾迁移 015');
        if (process.env.AUTOVINTED_ACCEPTANCE_MODE !== '1')
            await recoverAutoAppeals(database, deviceId);
    })() : initializeDatabase()).then(async () => {
        await recoverRegistrationTasks(database, deviceId, pid => { try {
            process.kill(pid, 0);
            return true;
        }
        catch (error) {
            return error.code !== 'ESRCH';
        } });
        await recoverOwnIosJobs(database, deviceId, iosInstanceId);
        scheduleIosRecovery();
        void cleanupRetired().catch(() => { });
        for (const row of await updateQueue.restore(database, deviceId)) {
            workbenchPending.set(row.country_code, row.account_ids);
            publishWorkbench(row.country_code);
        }
    }).catch(error => { databaseSetup = undefined; throw error; });
    return databaseSetup;
}
async function initializeDatabase() {
    const client = await database.connect();
    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(631292701)');
        await client.query(`CREATE TABLE IF NOT EXISTS email_imports (id BIGSERIAL PRIMARY KEY, filename TEXT NOT NULL, imported_at TIMESTAMPTZ NOT NULL DEFAULT now(), email_count INTEGER NOT NULL DEFAULT 0)`);
        await client.query('ALTER TABLE email_imports ADD COLUMN IF NOT EXISTS import_device_id UUID');
        await client.query(`CREATE TABLE IF NOT EXISTS email_accounts (id BIGSERIAL PRIMARY KEY, import_id BIGINT NOT NULL REFERENCES email_imports(id) ON DELETE CASCADE, email TEXT NOT NULL, UNIQUE(import_id,email))`);
        await client.query(`ALTER TABLE email_accounts ADD COLUMN IF NOT EXISTS fields JSONB`);
        await client.query(`ALTER TABLE email_accounts ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT TRUE`);
        await client.query(`ALTER TABLE email_accounts ADD COLUMN IF NOT EXISTS xinlan_verified_group TEXT, ADD COLUMN IF NOT EXISTS xinlan_inventory_confirmed BOOLEAN`);
        await client.query(`ALTER TABLE email_accounts ADD COLUMN IF NOT EXISTS ip_refresh_url TEXT`);
        await client.query(`ALTER TABLE email_accounts ADD COLUMN IF NOT EXISTS bitbrowser_window_id TEXT`);
        await client.query(`ALTER TABLE email_accounts ADD COLUMN IF NOT EXISTS bitbrowser_window_seq TEXT`);
        await client.query(`UPDATE email_accounts SET fields = jsonb_build_object('shop_email', jsonb_build_object('label','店铺邮箱','value',email)) WHERE fields IS NULL`);
        await client.query(`UPDATE email_accounts SET fields = jsonb_set(fields, '{shop_status}', jsonb_build_object('label','店铺状态','value','未注册'), true) WHERE fields->'shop_status' IS NULL OR fields->'shop_status'->>'value' IS NULL`);
        await client.query(`UPDATE email_accounts SET fields=jsonb_set(fields, '{shop_status,value}', '"正常"') WHERE fields->'shop_status'->>'value'='未核实'`);
        await client.query(`UPDATE email_accounts SET fields=jsonb_set(fields, '{shop_status,value}', '"待验证手机号"') WHERE fields->'shop_status'->>'value'='待验手机'`);
        await migrateCountries(client, { refreshUrl: '', socks5: '' });
        await initializeNetworkConfig(client);
        const { rows: [schema] } = await client.query("SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='email_accounts'::regclass AND tgname='desktop_account_route_guard') AS ready");
        if (!schema.ready) {
            const migration = path.join(app.getAppPath(), '..', 'online_service', 'migrations', '006_account_routes.sql');
            await client.query(await fs.promises.readFile(migration, 'utf8'));
        }
        const { rows: [iosSchema] } = await client.query("SELECT to_regclass('desktop_ios_jobs') IS NOT NULL AS ready");
        if (!iosSchema.ready) {
            const migration = path.join(app.getAppPath(), '..', 'online_service', 'migrations', '007_ios_jobs.sql');
            await client.query(await fs.promises.readFile(migration, 'utf8'));
        }
        const { rows: [networkSchema] } = await client.query(`SELECT EXISTS(SELECT 1 FROM information_schema.columns
      WHERE table_name='desktop_ios_jobs' AND column_name='network_state') AS ready`);
        if (!networkSchema.ready)
            await client.query(await fs.promises.readFile(path.join(app.getAppPath(), '..', 'online_service', 'migrations', '009_ios_network.sql'), 'utf8'));
        const { rows: [cleanupSchema] } = await client.query(`SELECT POSITION('unregistered_cleanup' IN
      pg_get_functiondef('desktop_guard_account_route()'::regprocedure))>0 OR to_regclass('desktop_registration_tasks') IS NOT NULL AS ready`);
        if (!cleanupSchema.ready) {
            if (!fixtureDatabase)
                throw new Error('线上业务库尚未安装未注册窗口清理约束，请先执行迁移 010');
            await client.query(await fs.promises.readFile(path.join(app.getAppPath(), '..', 'online_service', 'migrations', '010_unregistered_window_cleanup.sql'), 'utf8'));
        }
        const { rows: [selectionSchema] } = await client.query("SELECT to_regclass('desktop_network_pair_selection') IS NOT NULL AS ready");
        if (!selectionSchema.ready)
            await client.query(await fs.promises.readFile(path.join(app.getAppPath(), '..', 'online_service', 'migrations', '011_network_pair_selection.sql'), 'utf8'));
        await client.query(`CREATE TABLE IF NOT EXISTS desktop_update_queues (
      device_id TEXT NOT NULL, country_code TEXT NOT NULL REFERENCES countries(code), checkpoint UUID NOT NULL,
      account_ids JSONB NOT NULL CHECK (jsonb_typeof(account_ids)='array'), PRIMARY KEY(device_id,country_code))`);
        const taskSchema = await client.query("SELECT to_regclass('desktop_registration_tasks') IS NOT NULL AS ready");
        if (!taskSchema.rows[0]?.ready)
            await client.query(await fs.promises.readFile(path.join(app.getAppPath(), '..', 'online_service', 'migrations', '014_registration_tasks.sql'), 'utf8'));
        const cleanupReady = await client.query("SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name='desktop_ios_jobs' AND column_name='cleanup_token') AS ready");
        if (!cleanupReady.rows[0]?.ready)
            await client.query(await fs.promises.readFile(path.join(app.getAppPath(), '..', 'online_service', 'migrations', '015_ios_cleanup_claim.sql'), 'utf8'));
        await migrateRegistrationFacts(client);
        await initializeBanReviews(client);
        await initializeAutoAppeals(client);
        await initializeEmailImportIdentity(client);
        await recoverAutoAppeals(client, deviceId);
        await client.query(`UPDATE email_accounts SET fields=fields || jsonb_build_object('payment_method', jsonb_build_object('label','支付方式','value',NULL::text)) WHERE NOT fields ? 'payment_method' AND registration_task_id IS NULL`);
        await client.query(`UPDATE email_accounts SET fields=fields || jsonb_build_object('ban_interval', jsonb_build_object('label','封禁间隔','value',NULL::text)) WHERE NOT fields ? 'ban_interval' AND registration_task_id IS NULL`);
        await client.query(`UPDATE email_accounts SET fields=fields || jsonb_build_object('public_review_result', jsonb_build_object('label','复查时间/结果','value',NULL::text)) WHERE NOT fields ? 'public_review_result' AND registration_task_id IS NULL`);
        await client.query(`INSERT INTO country_workflows(country_code, version, stages)
      SELECT country_code, version + 1, stages || $1::jsonb
      FROM (SELECT DISTINCT ON (country_code) * FROM country_workflows ORDER BY country_code, version DESC) latest
      WHERE NOT stages @> $1::jsonb OR stages->'appeal' IS DISTINCT FROM $1::jsonb->'appeal'`, [JSON.stringify(workflowStages)]);
        await client.query('COMMIT');
    }
    catch (error) {
        await client.query('ROLLBACK');
        throw error;
    }
    finally {
        client.release();
    }
}
async function getBrowserProfilePolicy(country) {
    const { rows } = await database.query(`
    SELECT platform_type AS "platformType", platform_url AS "platformUrl",
           allow_multiple_open AS "allowMultipleOpen"
    FROM country_browser_profiles WHERE country_code=$1
  `, [country]);
    if (!rows[0])
        throw new Error('当前国家尚未配置 Vinted 平台地址');
    return rows[0];
}
async function getConfig(country) {
    return (await getNetworkPairs(database, country))[0];
}
async function requireCountry(country) {
    await ensureDatabase();
    if (typeof country !== 'string' || !(await database.query('SELECT 1 FROM countries WHERE code=$1', [country])).rowCount) {
        throw new Error('国家无效');
    }
}
function countryHandler(channel, handler) {
    const readOnly = ['country:events', 'system-config:get', 'network-pairs:get', 'network-availability:get',
        'email-accounts:list', 'email-accounts:historical-network-rows'].includes(channel);
    ipcMain.handle(channel, async (_event, country, ...args) => {
        const invoke = async () => {
            await requireCountry(country);
            return handler(country, ...args);
        };
        if (readOnly)
            return invoke();
        updateDrain.assertOpen();
        return updateDrain.track('工作台操作', invoke);
    });
}
const eventsByCountry = new Map();
function publish(country, message) {
    remoteExecutor?.observe(message.runId, message.phase ?? message.stage);
    const events = eventsByCountry.get(country) ?? new Map();
    const key = message.type === 'account' ? 'account:' + message.account.row
        : message.type === 'task-state' ? 'task:' + message.row
            : message.type === 'ip-refresh' ? 'ip-refresh:' + message.id : message.type;
    const prior = events.get(key);
    if (message.type === 'account' && prior?.runId === message.runId) {
        message = { ...message, account: { ...prior?.account, ...message.account } };
    }
    events.set(key, message);
    eventsByCountry.set(country, events);
    if (!shuttingDown)
        sendRendererEvent(mainWindow, { ...message, country });
}
function noteRecordingFailure(run, error, runId) {
    if (run.recordingError)
        return;
    const detail = error instanceof Error ? error.message : '本机证据未完整保存';
    run.recordingError = detail;
    for (const { row } of run.resources) {
        publish(run.country, { type: 'account', runId: run.token, account: { row, recordingStatus: 'failed', recordingDetail: detail } });
    }
    try {
        fs.mkdirSync(recorderDirectory, { recursive: true });
        fs.appendFileSync(path.join(recorderDirectory, 'interruptions.jsonl'), JSON.stringify({
            at: new Date().toISOString(), country: run.country, rows: run.resources.map(({ row }) => row),
            workflowRunId: run.id, recorderRunId: runId, detail, version: app.getVersion(),
        }) + '\n');
    }
    catch (writeError) {
        console.error('保存 Recorder 中断说明失败', writeError);
    }
}
function saveWorkerEvidence(child, message, run) {
    const { method, route, payload, requestId } = message;
    if (!(method === 'POST' && ['/runs', '/steps'].includes(route)) &&
        !(method === 'PATCH' && /^\/(runs|steps)\/[a-f0-9-]{36}$/i.test(route)))
        return;
    const openedRun = method === 'POST' && route === '/runs' ? payload.id : undefined;
    if (openedRun) {
        run?.recordingIds.add(openedRun);
        run?.recordingHistory.add(openedRun);
    }
    void recorder.request(method, route, payload).then(() => {
        if (run) {
            run.recordingWritten = true;
            if (method === 'PATCH' && route.startsWith('/runs/') && payload.status !== 'running') {
                run.recordingIds.delete(route.slice('/runs/'.length));
            }
        }
        sendWorkerReply(child, { type: 'recorder-result', requestId });
    }, error => {
        if (run)
            noteRecordingFailure(run, error, openedRun ?? payload.run_id ??
                (route.startsWith('/runs/') ? route.slice('/runs/'.length) : [...run.recordingIds].at(-1)));
        sendWorkerReply(child, { type: 'recorder-result', requestId, error: error.message });
    });
}
function reserveTask(country, resources, action, token = randomUUID()) {
    if (shuttingDown)
        throw new Error('应用正在退出');
    updateDrain.assertOpen();
    if (activeRuns.has(token))
        throw new Error('本次任务已在执行，不能重复启动');
    locks.acquire(token, country, resources);
    let complete;
    const completion = new Promise(resolve => { complete = resolve; });
    const run = { token, country, id: '', action, resources, hadError: false, recordingIds: new Set(), recordingHistory: new Set(), completion, complete };
    activeRuns.set(token, run);
    for (const resource of resources)
        publish(country, { type: 'task-state', row: resource.row, runId: token, action, active: true });
    publishQueue(country);
    return run;
}
function releaseRows(run, rows) {
    for (const resource of rows)
        if (locks.owns(run.token, resource.row)) {
            locks.release(run.token, resource.row);
            publish(run.country, { type: 'task-state', row: resource.row, runId: run.token, action: run.action, active: false });
        }
}
async function finishRun(run, status, error) {
    if (run.finishing)
        return run.completion;
    run.finishing = true;
    run.interruptRefresh?.(status === 'failed' ? '账号任务中断，刷新结果未确认' : '账号任务已结束');
    run.child?.kill();
    try {
        await run.refreshSaved;
        if (run.id)
            await database.query('UPDATE country_workflow_runs SET status=$2 WHERE id=$1', [run.id, status]);
        if (run.registrationTask)
            await finishRegistrationTask(database, run.token, status, error ?? run.error ?? '', [...run.recordingHistory]);
        if (run.autoAppealId)
            await finishAutoAppeal(database, run.autoAppealId, status, error ?? run.error);
        for (const id of run.recordingIds) {
            try {
                const recorded = await recorder.request('GET', '/runs/' + id);
                if (recorded.status !== 'running')
                    continue;
                const steps = await recorder.request('GET', '/steps?run_id=' + encodeURIComponent(id));
                const ended_at = new Date().toISOString(), reason = error ?? run.error ?? '应用退出或账号 Worker 中断；原页面截图不可用';
                for (const step of steps)
                    if (step.status === 'running')
                        await recorder.request('PATCH', '/steps/' + step.id, { status: 'failed', ended_at, error_type: 'WorkerInterrupted', error_message: reason });
                await recorder.request('PATCH', '/runs/' + id, { status: status === 'cancelled' ? 'cancelled' : 'failed', ended_at, result_code: 'worker_interrupted', summary: reason });
            }
            catch (recordingError) {
                noteRecordingFailure(run, recordingError, id);
            }
        }
        if (run.recordingWritten && !run.recordingError) {
            for (const { row } of run.resources)
                publish(run.country, { type: 'account', runId: run.token, account: { row, recordingStatus: 'saved' } });
        }
    }
    finally {
        releaseRows(run, run.resources);
        activeRuns.delete(run.token);
        run.child?.kill();
        publishQueue(run.country);
        if (!activeRuns.size && status === 'failed')
            setTrayStatus('error');
        run.complete(status);
        await run.releaseDispatch?.().catch(() => { });
    }
    if (run.network && !shuttingDown)
        await reconcileNetworkWindows();
    return status;
}
async function removeUnregisteredWindow(country, row, windowId, taskToken) {
    await requireRecorder();
    const runId = randomUUID();
    let seq = 0;
    await recorder.request('POST', '/runs', { id: runId, project: 'Vinted BitBrowser Desktop',
        flow_name: '明确未注册账号的窗口删除与解除绑定', flow_version: 'unregistered-cleanup-v1', status: 'running',
        app_name: 'AutoVinted', app_version: app.getVersion(), metadata_json: { country, account_row: row, window_id: windowId,
            module_hash: createHash('sha256').update(fs.readFileSync(path.join(__dirname, 'unregistered-cleanup.js'))).digest('hex') } });
    const step = async (action, operation) => {
        const id = randomUUID(), started = Date.now();
        await recorder.request('POST', '/steps', { id, run_id: runId, seq: ++seq, action, status: 'running', started_at: new Date(started).toISOString() });
        try {
            const result = await operation();
            await recorder.request('PATCH', '/steps/' + id, { status: 'passed', ended_at: new Date().toISOString(), duration_ms: Date.now() - started });
            return result;
        }
        catch (error) {
            await recorder.request('PATCH', '/steps/' + id, { status: 'failed', ended_at: new Date().toISOString(), duration_ms: Date.now() - started,
                error_message: error instanceof Error ? error.message : String(error) });
            throw error;
        }
    };
    try {
        await cleanupUnregisteredWindow({ query: (sql, values) => sql.startsWith('UPDATE email_accounts') ? accountWrite(country, row, undefined, sql, values) : database.query(sql, values) }, openingApi, { country, row, windowId, deviceId }, step);
        await recorder.request('PATCH', '/runs/' + runId, { status: 'passed', ended_at: new Date().toISOString(), result_code: 'unregistered_window_deleted',
            summary: '本次注册未成功；窗口及缓存已删除，线上绑定解除，账号和历史证据保留' });
        publish(country, { type: 'account', runId: taskToken, account: { row, status: '失败', detail: '本次注册未成功，已删除窗口并解除绑定；详情见备注',
                windowId: undefined, windowSeq: undefined, cleanupStatus: 'deleted', recordingStatus: 'saved', recordingDetail: `Recorder ${runId}` } });
    }
    catch (error) {
        await recorder.request('PATCH', '/runs/' + runId, { status: 'failed', ended_at: new Date().toISOString(), result_code: 'unregistered_cleanup_failed',
            summary: error instanceof Error ? error.message : String(error) });
        throw error;
    }
}
async function withTask(country, resources, action, operation, remoteToken) {
    const releaseDispatch = remoteToken ? undefined : await taskService.enterLocal(country);
    let run;
    try {
        run = reserveTask(country, resources, action, remoteToken);
        run.releaseDispatch = releaseDispatch;
    }
    catch (error) {
        await releaseDispatch?.();
        throw error;
    }
    try {
        return await operation(run);
    }
    catch (error) {
        await finishRun(run, run.stopped ? 'stopped' : 'failed', error instanceof Error ? error.message : String(error));
        throw error;
    }
    finally {
        if (!run.child && !run.finishing)
            await finishRun(run, 'completed');
    }
}
async function dispatch(country, stage, payload, autoAppealId, reserved) {
    const resources = payload.accounts ?? [{ row: payload.account.row ?? payload.account.id, windowId: payload.account.windowId ?? payload.account.bitbrowser_window_id }];
    const run = reserved ?? reserveTask(country, resources, payload.type === 'login' ? 'open' : stage === 'prepare' ? 'launch' : stage);
    run.autoAppealId = autoAppealId;
    try {
        await requireRecorder();
        await assignNetwork(run, resources[0], !!payload.keepWindowOpen || payload.type === 'login', !!payload.waitForNetwork);
        const browserProfile = await getBrowserProfilePolicy(country);
        const result = await database.query('SELECT version, stages FROM country_workflows WHERE country_code=$1 ORDER BY version DESC LIMIT 1', [country]);
        const definition = result.rows[0];
        const stages = stage === 'launch' ? [stage, 'prepare', 'registration', 'appeal'] : [stage];
        if (!definition || stages.some(key => JSON.stringify(definition.stages[key]) !== JSON.stringify(workflowStages[key])))
            throw new Error('当前国家没有兼容的流程版本');
        if (shuttingDown || run.finishing || run.stopped)
            throw new Error('窗口任务已停止');
        for (const resource of resources)
            if (resource.windowId)
                locks.bind(run.token, resource.row, resource.windowId);
        const saved = await database.query('INSERT INTO country_workflow_runs(country_code,version,stage) VALUES($1,$2,$3) RETURNING id', [country, definition.version, stage]);
        run.id = saved.rows[0].id;
        if (shuttingDown || run.finishing || run.stopped)
            throw new Error('窗口任务已停止');
        if (run.action === 'queued') {
            run.action = 'launch';
            publish(country, { type: 'task-state', row: resources[0].row, runId: run.token, action: run.action, active: true });
        }
        const child = launchWorker(run);
        child.send({ ...payload, systemConfig: run.network.pair, reusedOpenWindow: run.network.reusedOpenWindow,
            workflow: { country, browserProfile, version: definition.version, runId: run.id, autoAppealId } }, error => {
            if (error)
                void finishRun(run, 'failed', error.message).catch(console.error);
        });
        return { accepted: true, runId: run.token };
    }
    catch (error) {
        await finishRun(run, run.stopped ? 'stopped' : 'failed', error instanceof Error ? error.message : String(error));
        throw error;
    }
}
let iosReviewSchedule;
let nextIosReviewSchedule = 0;
async function refreshIosReviewSchedule() {
    if (iosReviewSchedule)
        return iosReviewSchedule;
    if (Date.now() < nextIosReviewSchedule)
        return;
    iosReviewSchedule = scheduleIosBanReviews(database)
        .then(() => { nextIosReviewSchedule = Date.now() + 60000; })
        .finally(() => { iosReviewSchedule = undefined; });
    return iosReviewSchedule;
}
async function runDueBanReview() {
    if (shuttingDown)
        return;
    {
        await ensureDatabase();
        if (updateDrain.paused)
            return;
        await refreshIosReviewSchedule();
        const job = await claimBanReview(database);
        if (!job)
            return;
        let failure;
        try {
            await new Promise((resolve, reject) => {
                const child = fork(path.join(__dirname, 'ban-review-worker.js'), ['--managed-recorder'], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
                let finished = false;
                const complete = (error) => {
                    if (finished)
                        return;
                    finished = true;
                    clearTimeout(timer);
                    child.kill();
                    error ? reject(error) : resolve();
                };
                const timer = setTimeout(() => complete(new Error('定时复查超时，稍后自动重试')), 150000);
                child.once('error', complete);
                child.once('exit', () => complete(new Error('定时复查进程中断，稍后自动重试')));
                child.on('message', (message) => {
                    if (message.type === 'recorder-write') {
                        saveWorkerEvidence(child, message);
                        return;
                    }
                    if (message.type === 'ban-review-complete') {
                        complete(message.error ? new Error(message.error) : undefined);
                        return;
                    }
                    if (message.type !== 'ban-review-save')
                        return;
                    void updateDrain.track('保存任务结果', async () => {
                        const client = await database.connect();
                        try {
                            await client.query('BEGIN');
                            await registrationTaskContext(client, job.country_code, job.account_id);
                            const result = message.result;
                            if (typeof result?.found !== 'boolean' || !result.username || !result.screenshot)
                                throw new Error('公开会员复查结果不完整');
                            const status = await savePublicReview(client, job, result.found, result.username, `页面 ${result.url}；截图 ${result.screenshot}`);
                            if (status === '已封禁' && job.route !== 'ios')
                                await scheduleAutoAppeal(client, job.country_code, job.account_id, job.window_id, 'scheduled-ban-review');
                            await client.query('COMMIT');
                            return status;
                        }
                        catch (error) {
                            await client.query('ROLLBACK');
                            throw error;
                        }
                        finally {
                            client.release();
                        }
                    }).then(status => {
                        if (!shuttingDown)
                            publish(job.country_code, { type: 'registration-saved', status, row: job.account_id, source: 'scheduled-ban-review' });
                        sendWorkerReply(child, { type: 'ban-review-ack', requestId: message.requestId });
                    }).catch(error => sendWorkerReply(child, { type: 'ban-review-ack', requestId: message.requestId, error: error instanceof Error ? error.message : '复查保存失败' }));
                });
                child.send({ type: 'ban-review', job }, error => { if (error)
                    complete(error); });
            });
        }
        catch (error) {
            failure = error instanceof Error ? error.message : '定时复查失败';
        }
        const client = await database.connect();
        try {
            await client.query('BEGIN');
            await registrationTaskContext(client, job.country_code, job.account_id);
            await finishBanReview(client, job, failure);
            await client.query('COMMIT');
        }
        catch (error) {
            await client.query('ROLLBACK');
            throw error;
        }
        finally {
            client.release();
        }
    }
}
function tickBanReviews() {
    if (shuttingDown || updateDrain.paused)
        return;
    if (process.env.AUTOVINTED_ACCEPTANCE_MODE === '1')
        return;
    if (remoteDatabase && !remoteDatabase.authenticated)
        return;
    void updateDrain.track('窗口占用核对', () => ensureDatabase().then(reconcileNetworkWindows)).catch(() => { });
    if (!schedulingAppeal) {
        schedulingAppeal = true;
        void runDueAutoAppeal().catch(console.error).finally(() => { schedulingAppeal = false; });
    }
    if (backgroundReviews.size < 8) {
        const check = runDueBanReview().catch(console.error).finally(() => backgroundReviews.delete(check));
        backgroundReviews.add(check);
    }
}
async function runDueAutoAppeal() {
    if (shuttingDown)
        return;
    await ensureDatabase();
    if (!(await recorder.status().then(() => true, () => false)))
        return;
    if (updateDrain.paused)
        return;
    const job = await claimAutoAppeal(database, locks.exclusions(), deviceId);
    if (!job)
        return;
    let task;
    try {
        task = reserveTask(job.country_code, [{ row: job.account_id, windowId: job.window_id }], 'appeal');
    }
    catch {
        await database.query("UPDATE desktop_auto_appeals SET state='pending' WHERE id=$1 AND state='running'", [job.id]);
        return;
    }
    task.autoAppealId = job.id;
    try {
        try {
            await assignNetwork(task, { row: job.account_id, windowId: job.window_id }, false);
        }
        catch (error) {
            if (!(error instanceof NoNetworkPair))
                throw error;
            await database.query("UPDATE desktop_auto_appeals SET state='pending' WHERE id=$1 AND state='running'", [job.id]);
            task.autoAppealId = undefined;
            await finishRun(task, 'cancelled');
            return;
        }
        const result = await database.query(`SELECT id,bitbrowser_window_id,bitbrowser_window_seq,fields->'appeal_attempt' AS pending
      FROM email_accounts WHERE country_code=$1 AND id=$2 AND bitbrowser_window_id=$3 AND bitbrowser_device_id=$4
      AND fields->'shop_status'->>'value'='已封禁'`, [job.country_code, job.account_id, job.window_id, deviceId]);
        if (!result.rows[0])
            throw new Error('自动申诉账号状态或绑定窗口已变化');
        await dispatch(job.country_code, 'appeal', { type: 'appeal', account: result.rows[0] }, job.id, task);
    }
    catch (error) {
        await finishRun(task, 'failed', error instanceof Error ? error.message : String(error));
    }
}
function launchWorker(run) {
    if (!run && worker && !worker.killed)
        worker.kill();
    const child = fork(path.join(__dirname, 'worker.js'), run ? [run.token] : [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    if (run)
        run.child = child;
    else
        worker = child;
    const mailboxTasks = new Set();
    const failed = (error) => {
        if (run && !run.finishing) {
            run.error = error?.message ?? '账号 Worker 已中断';
            for (const resource of run.resources)
                if (locks.owns(run.token, resource.row))
                    publish(run.country, { type: 'account', account: {
                            row: resource.row, status: run.awaitingRegistrationResult ? '待复核' : run.persistedRegistrationStatus ?? '失败', detail: run.error,
                        }, runId: run.token });
            void finishRun(run, 'failed', run.error).catch(console.error);
        }
    };
    child.on('error', failed);
    child.on('disconnect', () => failed());
    child.on('exit', () => failed());
    child.on('message', rawMessage => {
        const message = rawMessage;
        if (message?.type === 'worker-loaded') {
            void updateDrain.track('保存任务结果', async () => {
                await recorder.request('POST', '/runs', { id: randomUUID(), project: 'Vinted BitBrowser Desktop', flow_name: 'Production Worker module load', flow_version: 'desktop-email-v5', status: 'passed', app_name: 'AutoVinted', started_at: message.loadedAt, ended_at: message.loadedAt, metadata_json: { pid: message.pid, loadedAt: message.loadedAt, module_hashes: message.hashes, workflow_run_id: run?.id ?? null } });
            }).catch(error => console.error('Worker startup hash Recorder write failed', error));
            return;
        }
        if (!run || run.finishing)
            return;
        const country = run.country;
        if (message.type === 'xinlan-mailbox') {
            void updateDrain.track('心蓝取码', async () => {
                if (!remoteDatabase)
                    throw new Error('共享心蓝仅可通过已登录的线上服务使用');
                if (message.operation === 'prepare') {
                    const ids = run.resources.map(resource => String(resource.row));
                    const { rows } = await database.query(`SELECT id FROM email_accounts
            WHERE country_code=$1 AND id=ANY($2::bigint[]) AND desktop_email_key(email)=$3`, [country, ids, String(message.email ?? '').trim().toLowerCase()]);
                    if (rows.length !== 1)
                        throw new Error('心蓝目标邮箱与当前任务账号不匹配');
                    const result = await remoteDatabase.xinlanRequest('/xinlan/tasks', 'POST', {
                        requestId: message.taskRequestId, accountId: Number(rows[0].id), countryCode: country,
                    });
                    if (result.ready)
                        mailboxTasks.add(result.id);
                    return result;
                }
                if (message.operation === 'code' && mailboxTasks.has(message.taskId)) {
                    return remoteDatabase.xinlanRequest(`/xinlan/tasks/${encodeURIComponent(message.taskId)}/code`, 'POST', {
                        requestedAfter: message.requestedAfter,
                        ...(message.sync === true ? { sync: true } : {}),
                    });
                }
                throw new Error('心蓝取码请求不属于当前任务');
            }).then(result => sendWorkerReply(child, { type: 'xinlan-mailbox-result', requestId: message.requestId, result }), error => {
                if (isXinlanQuotaError(error)) {
                    publish(country, { type: 'xinlan-mailbox-quota', detail: error.message });
                    const batch = workbenchBatches.get(country);
                    if (batch)
                        batch.stopped = true;
                    sendWorkerReply(child, { type: 'stop' });
                    publishWorkbench(country);
                }
                sendWorkerReply(child, { type: 'xinlan-mailbox-result', requestId: message.requestId,
                    error: error instanceof Error ? error.message : '共享心蓝失败',
                    ...(isXinlanQuotaError(error) ? { errorCode: error.code, quotaScope: error.quotaScope } : {}) });
            });
            return;
        }
        if (message.type === 'recorder-write') {
            saveWorkerEvidence(child, message, run);
            return;
        }
        if (message.type === 'recorder-failure') {
            noteRecordingFailure(run, new Error(message.detail));
            return;
        }
        if (message?.type === 'close-result' || message?.type === 'window-closed')
            return;
        if (message?.type === 'ip-refresh-request') {
            const respond = (error, retainUntil) => sendWorkerReply(child, { type: 'ip-refresh-result', requestId: message.requestId, error, retainUntil });
            void Promise.resolve().then(() => refreshForRun(run, message.requestId)).then(until => respond(undefined, until), (error) => respond(error.message));
            return;
        }
        if (message.type === 'window-group-request') {
            const respond = (groupId, error) => sendWorkerReply(child, {
                type: 'window-group-result', requestId: message.requestId, groupId, error,
            });
            void updateDrain.track('保存任务结果', async () => {
                if (!run.network || run.stopped || !locks.owns(run.token, message.row)) {
                    throw new Error('分组请求不属于本次窗口任务');
                }
                const { rows: [account] } = await database.query(`
          SELECT i.filename FROM email_accounts e JOIN email_imports i ON (i.country_code,i.id)=(e.country_code,e.import_id)
          WHERE e.id=$1 AND e.country_code=$2`, [message.row, country]);
                if (run.finishing || run.stopped || !account)
                    throw new Error('窗口任务已停止或找不到来源文件');
                return resolveImportGroup(database, openingApi, country, account.filename);
            }).then(groupId => respond(groupId), error => respond(undefined, error instanceof Error ? error.message : String(error)));
            return;
        }
        if (message.type === 'network-window-bind') {
            void updateDrain.track('保存任务结果', async () => {
                if (!locks.owns(run.token, message.row))
                    throw new Error('窗口绑定不属于本次账号任务');
                await assertWindowOwner(country, message.row, message.windowId);
                locks.bind(run.token, message.row, message.windowId);
                const result = await database.query('UPDATE desktop_network_windows SET window_id=$2 WHERE run_token=$1 AND account_id=$3 AND device_id=$4 RETURNING pair_key', [run.token, message.windowId, message.row, deviceId]);
                if (!result.rowCount)
                    throw new Error('窗口没有有效的网络配置占用');
                sendWorkerReply(child, { type: 'binding-result', requestId: message.requestId, ok: true });
            }).catch(error => sendWorkerReply(child, { type: 'binding-result', requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) }));
            return;
        }
        if (message.type === 'account-task-finished')
            return;
        if (message.type === 'account' && ['失败', 'session blocked'].includes(message.account?.status)) {
            run.hadError = true;
            if (run.action === 'open')
                run.error = message.account.detail;
        }
        if (message.type === 'account' && (message.account?.status === '待复核' || message.account?.cleanupStatus === 'failed'))
            run.hadError = true;
        if (message.type === 'appeal-error')
            run.error = message.detail;
        if (message.type === 'registration-complete' || message.type === 'appeal-complete' || message.type === 'queue' && ['completed', 'stopped'].includes(message.status)) {
            void finishRun(run, message.status === 'completed' && run.hadError ? 'failed' : message.status).catch(console.error);
            return;
        }
        if (message.type === 'queue') {
            publishQueue(country);
            return;
        }
        if (['appeal-write', 'registration-result', 'window-binding'].includes(message.type) && !locks.owns(run.token, message.row)) {
            sendWorkerReply(child, { type: 'binding-result', requestId: message.requestId, ok: false, error: '结果不属于本次账号任务' });
            return;
        }
        if (message.type === 'appeal-write') {
            void updateDrain.track('保存任务结果', async () => {
                try {
                    const { attempt, confirmed, row, windowId } = message;
                    if (message.reinstated) {
                        const restored = await accountWrite(country, row, run.registrationTask ? run.token : undefined, `UPDATE email_accounts SET fields=(fields - 'appeal_attempt') ||
              jsonb_build_object('shop_status', jsonb_build_object('label','店铺状态','value','正常'))
              WHERE id=$1 AND country_code=$2 AND bitbrowser_window_id=$3 AND bitbrowser_device_id=$4
              AND fields->'shop_status'->>'value' IN ('已申诉','已封禁')`, [row, country, windowId, deviceId]);
                        if (!restored.rowCount)
                            throw new Error('解封复核对应的账号状态或窗口已变化');
                        sendWorkerReply(child, { type: 'binding-result', requestId: message.requestId, ok: true });
                        publish(country, { type: 'appeal-saved', status: '正常' });
                        return;
                    }
                    const update = confirmed
                        ? { shop_status: { label: '店铺状态', value: '已申诉' } }
                        : { appeal_attempt: attempt };
                    const saved = await accountWrite(country, row, run.registrationTask ? run.token : undefined, `UPDATE email_accounts SET fields=fields || $1::jsonb
            WHERE id=$2 AND country_code=$3 AND bitbrowser_window_id=$4 AND bitbrowser_device_id=$7 AND fields->'shop_status'->>'value'='已封禁'
            AND (CASE WHEN $5 THEN fields->'appeal_attempt'=$6::jsonb ELSE fields->'appeal_attempt' IS NULL END)
            RETURNING id`, [JSON.stringify(update), row, country, windowId, confirmed, JSON.stringify(attempt), deviceId]);
                    if (!saved.rowCount)
                        throw new Error('申诉状态或窗口绑定已变化');
                    if (confirmed)
                        await database.query(`UPDATE desktop_auto_appeals SET state='done',last_error=NULL,finished_at=now()
            WHERE country_code=$1 AND account_id=$2 AND window_id=$3`, [country, row, windowId]);
                    sendWorkerReply(child, { type: 'binding-result', requestId: message.requestId, ok: true });
                    if (confirmed)
                        publish(country, { type: 'appeal-saved', status: '已申诉', row });
                }
                catch (error) {
                    sendWorkerReply(child, { type: 'binding-result', requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) });
                }
            }).catch(console.error);
            return;
        }
        if (message.type === 'registration-result') {
            void updateDrain.track('保存任务结果', async () => {
                const client = await database.connect();
                try {
                    await client.query('BEGIN');
                    await registrationTaskContext(client, country, message.row, run.registrationTask ? run.token : undefined);
                    if (message.beforeSubmit === true) {
                        await bindRegistrationNetwork(client, country, message.row, message.windowId, run.token, deviceId);
                    }
                    const { status } = message.result;
                    if (message.result.registrationUnregistered) {
                        const { rows: [prior] } = await client.query(`SELECT fields FROM email_accounts
              WHERE country_code=$1 AND id=$2 AND bitbrowser_window_id=$3 AND bitbrowser_device_id=$4 FOR UPDATE`, [country, message.row, message.windowId, deviceId]);
                        if (!prior || registrationEligibility(prior.fields) === 'registered'
                            || ['shop_name', 'shop_password', 'registration_date'].some(key => Boolean(fieldValue(prior.fields, key)))
                            || fieldValue(prior.fields, 'registration_submitted_at') !== message.result.registrationSubmittedAt) {
                            throw new Error('已有注册事实或本次提交归属不符，禁止删除窗口');
                        }
                    }
                    const fields = registrationFieldPatch(message.result);
                    const remark = fields.registration_remark?.value ?? null;
                    delete fields.registration_remark;
                    const result = await client.query(`UPDATE email_accounts SET fields = fields || $1::jsonb || CASE WHEN $5::text IS NULL THEN '{}'::jsonb ELSE
              jsonb_build_object('registration_remark', jsonb_build_object('label','备注','value', concat_ws(E'\\n', NULLIF(fields->'registration_remark'->>'value',''), $5::text))) END
              WHERE id=$2 AND country_code=$3 AND bitbrowser_window_id=$4 AND bitbrowser_device_id=$6
              RETURNING fields->'registration_submitted_at'->>'value' AS submitted_at,
                fields->'payment_method'->>'value' AS payment_method`, [JSON.stringify(fields), message.row, country, message.windowId, remark, deviceId]);
                    if (!result.rowCount)
                        throw new Error('注册结果对应的国家、账号或窗口绑定已变化');
                    const { submitted_at, payment_method } = result.rows[0];
                    if ((!message.result.preserveStatus || message.result.paymentMethod) && ['MangoPay', 'VintedPay'].includes(payment_method) && submitted_at) {
                        const definition = await client.query('SELECT version FROM country_workflow_runs WHERE id=$1 AND country_code=$2', [run.id, country]);
                        if (!definition.rows[0])
                            throw new Error('注册运行版本不存在');
                        await scheduleBanReviews(client, country, message.row, message.windowId, submitted_at, definition.rows[0].version, (await getBrowserProfilePolicy(country)).platformUrl);
                    }
                    if (!message.result.preserveStatus && status === '已封禁') {
                        await scheduleAutoAppeal(client, country, message.row, message.windowId, 'registration-or-open');
                    }
                    await client.query('COMMIT');
                    if (message.beforeSubmit === true)
                        run.awaitingRegistrationResult = true;
                    else if (run.action !== 'open' && !message.result.preserveStatus) {
                        run.awaitingRegistrationResult = status === '未知';
                        if (status !== '未知' && status !== '注册失败')
                            run.persistedRegistrationStatus = status;
                    }
                    sendWorkerReply(child, { type: 'binding-result', requestId: message.requestId, ok: true });
                    publish(country, { type: 'registration-saved', status, row: message.row, runId: run.token });
                }
                catch (error) {
                    await client.query('ROLLBACK');
                    sendWorkerReply(child, { type: 'binding-result', requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) });
                }
                finally {
                    client.release();
                }
            }).catch(console.error);
            return;
        }
        if (message?.type !== 'window-binding') {
            publish(country, { ...message, runId: run.token });
            return;
        }
        void updateDrain.track('保存任务结果', async () => {
            try {
                await ensureDatabase();
                const number = String(message.adPhoneNumber ?? '').trim();
                const windowId = String(message.windowId ?? '').trim();
                if (!number || !windowId)
                    throw new Error('BitBrowser 窗口绑定信息不完整');
                await assertWindowOwner(country, message.row, windowId);
                locks.bind(run.token, message.row, windowId);
                const result = await accountWrite(country, message.row, run.registrationTask ? run.token : undefined, `UPDATE email_accounts SET fields=jsonb_set(COALESCE(fields,'{}'::jsonb),'{ad_phone_number}',jsonb_build_object('label','AD/手机编号','value',$2::text),true), bitbrowser_window_id=$3, bitbrowser_window_seq=$4, bitbrowser_device_id=$6 WHERE id=$1 AND country_code=$5 AND (bitbrowser_window_id IS NULL OR (bitbrowser_window_id=$3 AND bitbrowser_device_id=$6)) RETURNING id, bitbrowser_window_id, bitbrowser_window_seq`, [message.row, number, windowId, message.windowSeq || null, country, deviceId]);
                if (!result.rowCount)
                    throw new Error('邮箱账号不存在');
                sendWorkerReply(child, { type: 'binding-result', requestId: message.requestId, ok: true, binding: result.rows[0] });
                publish(country, { type: 'window-binding-complete', row: message.row, adPhoneNumber: number, windowId, windowSeq: message.windowSeq });
            }
            catch (error) {
                sendWorkerReply(child, { type: 'binding-result', requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) });
            }
        }).catch(console.error);
    });
    return child;
}
const importSessions = new Map();
function isTrustedSender(event) {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame)
        return false;
    const expected = (!app.isPackaged && process.env.VITE_DEV_SERVER_URL) || pathToFileURL(path.join(__dirname, '../dist/index.html')).href;
    const location = new URL(event.senderFrame.url);
    if (location.protocol === 'file:')
        return location.href.split('#')[0] === expected;
    return !app.isPackaged && location.origin === new URL(expected).origin;
}
function updateBlockers() {
    const reasons = new Set(updateDrain.labels);
    if (remoteExecutor?.busy)
        reasons.add('远程任务派发与回执');
    for (const run of activeRuns.values()) {
        for (const { row } of run.resources)
            reasons.add(`${run.country} 账号 #${row}`);
    }
    if (importSessions.size)
        reasons.add('导入邮箱');
    if (schedulingAppeal || backgroundReviews.size)
        reasons.add('后台账号复核');
    if (reconcilingNetwork)
        reasons.add('窗口占用核对');
    if (recorder.busy)
        reasons.add('Recorder 证据读写');
    if (iosTaskOne.busy)
        reasons.add('iOS 任务');
    if (iosJobCompletions.size)
        reasons.add('iOS 业务写回与网络收尾');
    if (iosCleanupCompletions.size)
        reasons.add('iOS 设备独立网络收尾');
    if (reconcilingIos)
        reasons.add('iOS 遗留网络占用核对');
    return [...reasons];
}
function allowWindowClose() {
    return !updateDrain.paused || installPrepared;
}
// The installer replaces one running desktop. Keep all dispatches in its owning process.
if (app.isPackaged && !app.requestSingleInstanceLock())
    app.exit(0);
app.on('second-instance', () => {
    if (mainWindow?.isMinimized())
        mainWindow.restore();
    mainWindow?.focus();
});
app.setAppUserModelId('com.vinted.bitbrowser.desktop');
app.whenReady().then(async () => {
    process.env.AUTOVINTED_APP_DATA = app.getPath('userData');
    if (app.isPackaged)
        process.env.VINTED_SCENARIO_SCREENSHOT_DIR ??= path.join(recorderDirectory, 'scenarios');
    process.env.AUTOVINTED_CLIENTS_CONFIG = path.join(app.getPath('userData'), 'windows-clients.json');
    importDeviceId = await deviceIdForUserData(app.getPath('userData'));
    if (remoteDatabase)
        deviceId = importDeviceId;
    if (remoteDatabase) {
        remoteExecutor = new ExecutorClient({ pool: remoteDatabase, directory: app.getPath('userData'), deviceId,
            name: hostname(), version: app.getVersion(), paused: () => shuttingDown || updateDrain.paused,
            snapshot: executorCapabilities, prepare: prepareRemoteItem, execute: executeRemoteItem,
            maintainWda: runRemoteWdaMaintenance,
            taskExists: async (item) => Boolean((await database.query('SELECT 1 FROM desktop_registration_tasks WHERE id=$1', [item.taskId])).rowCount) });
        remoteExecutor.start();
    }
    mainWindow = new BrowserWindow({ title: app.isPackaged ? 'AutoVinted' : 'AutoVinted Local', width: 1460, height: 960, minWidth: 1100, minHeight: 740,
        icon: path.join(brandingPath, 'windows', 'VT-bit.ico'),
        webPreferences: { preload: path.join(__dirname, 'preload.mjs'), contextIsolation: true, nodeIntegration: false, sandbox: false } });
    mainWindow.on('page-title-updated', event => event.preventDefault());
    setupAppUpdates({
        beginDrain: () => updateDrain.begin(),
        cancelDrain: () => {
            installPrepared = false;
            try {
                updateQueue.cancel();
            }
            finally {
                updateDrain.cancel();
            }
        },
        getBlockers: updateBlockers,
        async prepareInstall() {
            // Health checks and late Worker IPC can finish during the signature check.
            while (updateDrain.paused && updateBlockers().length)
                await delay(100);
            if (!updateDrain.paused)
                throw new Error('更新安装已推迟');
            await updateQueue.save(database, deviceId, workbenchPending);
            await stopIosConnection();
            installPrepared = true;
        },
        isTrustedSender,
    });
    mainWindow.webContents.on('render-process-gone', () => importSessions.clear());
    mainWindow.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
        if (mainFrame && !inPlace)
            importSessions.clear();
    });
    mainWindow.on('close', event => { if (!allowWindowClose())
        event.preventDefault(); });
    mainWindow.on('closed', () => { mainWindow = null; if (!shuttingDown)
        app.quit(); });
    mainWindow.removeMenu();
    tray = new Tray(path.join(brandingPath, 'tray', 'idle.ico'));
    tray.on('click', () => {
        mainWindow?.restore();
        mainWindow?.show();
        mainWindow?.focus();
    });
    if (!app.isPackaged && process.env.VITE_DEV_SERVER_URL)
        void mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
    else
        void mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
    launchWorker();
    const checkRecorder = () => { if (!updateDrain.paused)
        void recorder.status().catch(() => { }); };
    checkRecorder();
    setInterval(checkRecorder, 5000).unref();
    tickBanReviews();
    setInterval(tickBanReviews, 5000).unref();
    setInterval(() => { if (databaseSetup) {
        scheduleIosRecovery();
        void cleanupRetired().catch(() => { });
    } }, 30000).unref();
});
ipcMain.handle('windows-clients:get', () => savedClientPaths());
const iosInspection = new IosInspection(recorder, getIosDevices);
const iosTaskOne = new IosTaskOne(recorder);
const wdaRenewal = new WdaRenewal();
let configuringIosConnection = false;
function iosDeviceBusy(udid) {
    return iosTaskOne.isDeviceBusy(udid) || iosCleanupCompletions.has(udid.toLowerCase()) || wdaRenewal.busy(udid);
}
function networkForIos(job) {
    return new IosNetwork(database, job, recorder, event => {
        const records = latestRefreshes.get(job.country) ?? new Map();
        latestRefreshes.set(job.country, records);
        records.set(job.pairKey, event);
        publish(job.country, event);
    });
}
async function finishIosExecution(job, status, detail) {
    await finishIosJob(database, job, status, detail);
    const { rows: [saved] } = await database.query('SELECT evidence,recorder_runs FROM desktop_ios_jobs WHERE id=$1', [job.id]);
    try {
        if (job.kind !== 'login') {
            const phase = iosTaskOne.outcome(job.udid)?.phase;
            const client = await database.connect();
            try {
                await client.query('BEGIN');
                if (job.accountId !== undefined)
                    await registrationTaskContext(client, job.country, job.accountId, job.kind === 'email-verification' ? undefined : job.id);
                await saveIosFailureRemark(client, job, status, detail, phase, saved?.recorder_runs?.[phase ?? 'task-three']);
                await saveUncertainIosOutcome(client, job, status, phase, saved?.recorder_runs?.[phase ?? 'task-three'], recorder);
                await finishRegistrationTask(client, job.id, status, detail, Object.values(saved?.recorder_runs ?? {}));
                await client.query('COMMIT');
            }
            catch (error) {
                await client.query('ROLLBACK');
                throw error;
            }
            finally {
                client.release();
            }
        }
    }
    finally {
        await releaseIosNetwork(database, job, saved?.evidence?.network_cleanup?.disconnected === true, saved?.evidence?.network_cleanup?.disconnected === true ? '手机代理已通过 Recorder 核实断开。' :
            iosTaskOne.outcome(job.udid)?.cleanupDetail ?? '未能核实手机代理断开，继续保留配置占用。');
    }
    publish(job.country, { type: 'ios-account-updated' });
}
function retireFailedIosStart(job, error, onFinished) {
    const detail = error instanceof Error ? error.message : String(error);
    const completion = iosTaskOne.waitForDevice(job.udid)
        .then(() => finishIosExecution(job, 'failed', detail)).finally(onFinished ?? (() => { }));
    iosJobCompletions.set(job.id, completion);
    void completion.finally(() => iosJobCompletions.delete(job.id)).catch(error => console.error('iOS 启动失败收尾未完成', error));
}
let retiredCleanup;
function cleanupRetired() {
    if (shuttingDown || updateDrain.paused)
        return Promise.resolve();
    retiredCleanup ??= (async () => {
        const pending = await database.query("SELECT id FROM desktop_retired_windows WHERE device_id=$1 AND status='pending'", [deviceId]);
        if (!pending.rowCount)
            return;
        await requireRecorder();
        const runId = randomUUID();
        let sequence = 0, failed = false;
        await recorder.request('POST', '/runs', { id: runId, project: 'Vinted BitBrowser Desktop', flow_name: '失效窗口延后清理', flow_version: 'unified-registration-v1', status: 'running', metadata_json: { device_id: deviceId } });
        const step = async (action, operation) => {
            const id = randomUUID();
            await recorder.request('POST', '/steps', { id, run_id: runId, seq: ++sequence, action, status: 'running' });
            try {
                const result = await operation();
                await recorder.request('PATCH', '/steps/' + id, { status: 'passed', ended_at: new Date().toISOString() });
                return result;
            }
            catch (error) {
                failed = true;
                await recorder.request('PATCH', '/steps/' + id, { status: 'failed', ended_at: new Date().toISOString(), error_message: error instanceof Error ? error.message : String(error) });
                throw error;
            }
        };
        await cleanRetiredWindows(database, deviceId, {
            close: async (id) => { try {
                await openingApi.close(id);
            }
            catch { /* Verified PID readback below resolves an already closed window. */ } },
            pids: async (id) => {
                const { data } = await openingApi.post('/browser/pids/alive', { ids: [id] });
                if (!data || typeof data !== 'object' || Array.isArray(data))
                    throw new Error('无法核实旧窗口进程');
                return Boolean(data[id]);
            },
            delete: async (id) => {
                try {
                    await openingApi.post('/browser/delete', { id });
                }
                catch { /* Resolve uncertain deletion by readback. */ }
                if ((await openingApi.list()).some(profile => String(profile.id) === id))
                    throw new Error('旧窗口配置仍存在');
            },
        }, step);
        await recorder.request('PATCH', '/runs/' + runId, { status: failed ? 'failed' : 'passed', ended_at: new Date().toISOString(), summary: failed ? '部分旧窗口清理失败，保留记录稍后重试' : '旧窗口已清理，当前账号绑定未修改' });
    })().finally(() => { retiredCleanup = undefined; });
    return retiredCleanup;
}
let reconcilingIos = false;
let iosRecovery;
const retryCleanupJobs = new Map();
const reconnectedCleanupDevices = new Set();
let connectedCleanupDevices = new Set();
function scheduleIosRecovery() {
    if (remoteDatabase && !remoteDatabase.authenticated)
        return;
    iosRecovery ??= reconcileIosNetworkLeases().catch(error => console.error('iOS 网络收尾恢复失败', error))
        .finally(() => { iosRecovery = undefined; });
}
async function reconcileIosNetworkLeases() {
    if (reconcilingIos || shuttingDown || updateDrain.paused)
        return;
    reconcilingIos = true;
    try {
        const inventory = await getIosDevices();
        if (inventory.status !== 'ok')
            return;
        const { rows } = await database.query(`SELECT id,country_code,account_id,udid,pair_key,network_snapshot
      FROM desktop_ios_jobs WHERE status<>'running' AND network_state<>'released'`);
        if (shuttingDown || updateDrain.paused)
            return;
        const reconnected = new Set(reconnectedCleanupDevices);
        reconnectedCleanupDevices.clear();
        for (const id of retryCleanupJobs.keys())
            if (!rows.some(row => row.id === id))
                retryCleanupJobs.delete(id);
        for (const row of rows) {
            if (iosJobCompletions.has(row.id))
                continue;
            if (!inventory.devices.some(device => device.udid.toLowerCase() === row.udid.toLowerCase() && device.connection?.state === 'ready') || iosDeviceBusy(row.udid))
                continue;
            const key = row.udid.toLowerCase();
            const attempt = retryCleanupJobs.get(row.id);
            retryCleanupJobs.delete(row.id);
            const reconnect = reconnected.has(row.udid.toLowerCase());
            // Reserve locally before the next await; device work never holds the scan open.
            const completion = recoverIosNetworkLease(row, reconnect, attempt).then(() => { })
                .catch(error => console.error('iOS 设备网络收尾恢复失败', error))
                .finally(() => { if (iosCleanupCompletions.get(key) === completion)
                iosCleanupCompletions.delete(key); });
            iosCleanupCompletions.set(key, completion);
        }
    }
    finally {
        reconcilingIos = false;
    }
}
async function recoverIosNetworkLease(row, reconnect, attempt, beforeDisconnect) {
    if (shuttingDown || updateDrain.paused || iosTaskOne.isDeviceBusy(row.udid))
        return 'unavailable';
    const pair = row.network_snapshot ?? (await getNetworkPairs(database, row.country_code))
        .find(candidate => isCompletePair(candidate) && networkPairKey(candidate) === row.pair_key);
    if (!pair || shuttingDown || updateDrain.paused)
        return 'unavailable';
    const claim = await claimCleanup(database, row.id, row.udid, deviceId, iosInstanceId, reconnect || attempt !== undefined, reconnect ? undefined : attempt);
    if (!claim)
        return 'unavailable';
    const scoped = cleanupDatabase(database, claim);
    const job = { id: row.id, country: row.country_code, accountId: row.account_id ?? undefined, udid: row.udid,
        pair, pairKey: row.pair_key, phase: 'network-cleanup', cleanupToken: claim.token };
    const network = new IosNetwork(scoped, job, recorder, () => { });
    const events = [];
    let renewal, lost = false;
    const heartbeat = setInterval(() => {
        if (renewal)
            return;
        renewal = renewCleanup(scoped).then(() => { }, () => { lost = true; iosTaskOne.abortCleanup(job.udid, claim.token); })
            .finally(() => { renewal = undefined; });
    }, 15000);
    const stopHeartbeat = async () => { clearInterval(heartbeat); await renewal; };
    try {
        if (beforeDisconnect && !await beforeDisconnect(() => renewCleanup(scoped))) {
            await stopHeartbeat();
            if (!lost)
                await finishCleanup(scoped, job.id, false, 'WDA 未确认可用，保留原手机和网络占用。');
            return 'pending';
        }
        if (lost)
            throw new Error('清理权限已失效');
        await iosTaskOne.cleanupNetwork(job.udid, claim.token, (method, payload) => network.request(method, payload), event => {
            if (event.type === 'started' && event.runId) {
                const saved = setIosJobPhase(scoped, job, 'network-cleanup', event.runId);
                events.push(saved);
                void saved.catch(() => { });
            }
        });
        await iosTaskOne.waitForDevice(job.udid);
        await Promise.all(events);
        await stopHeartbeat();
        if (lost)
            throw new Error('清理权限已失效');
        const { rows: [saved] } = await scoped.query('SELECT evidence FROM desktop_ios_jobs WHERE id=$1', [job.id]);
        const passed = saved?.evidence?.network_cleanup?.disconnected === true && saved?.evidence?.network_cleanup?.cleanupToken === claim.token;
        await finishCleanup(scoped, job.id, passed, passed ? '已核实原手机代理断开，释放手机和网络。' : iosTaskOne.outcome(job.udid)?.cleanupDetail ?? '手机代理断开未核实，稍后重试。');
        return passed ? 'released' : 'pending';
    }
    catch (error) {
        await stopHeartbeat();
        iosTaskOne.abortCleanup(job.udid, claim.token);
        await iosTaskOne.waitForDevice(job.udid);
        await Promise.allSettled(events);
        if (!lost)
            await finishCleanup(scoped, job.id, false, error instanceof Error ? error.message : '网络收尾恢复失败').catch(() => { });
        return 'pending';
    }
    finally {
        clearInterval(heartbeat);
        publish(job.country, { type: 'ios-account-updated' });
    }
}
async function runRemoteWdaMaintenance(request) {
    const { udid, action, cleanupTaskId } = request;
    if (shuttingDown || updateDrain.paused || configuringIosConnection)
        return { code: 'executor_paused' };
    if (iosDeviceBusy(udid))
        return { code: 'device_busy' };
    return await updateDrain.track('指定手机的 WDA 维护', () => wdaRenewal.reserveRemote(udid, async () => {
        await ensureDatabase();
        const inventory = await getIosDevices();
        const phone = inventory.devices.find(device => device.udid.toLowerCase() === udid.toLowerCase());
        if (inventory.status !== 'ok' || phone?.connection?.state !== 'ready')
            return { code: 'device_not_ready' };
        let cleanup;
        if (cleanupTaskId) {
            const { rows } = await database.query(`SELECT id,country_code,account_id,udid,pair_key,network_snapshot,
        status,network_state,cleanup_attempts,COALESCE(retain_until>now(),false) AS retaining,
        COALESCE(cleanup_state='running' AND cleanup_lease_until>now(),false) AS cleanup_active
        FROM desktop_ios_jobs WHERE id=$1 AND lower(udid)=lower($2)`, [cleanupTaskId, udid]);
            cleanup = rows[0];
            if (!cleanup || cleanup.status === 'running' || iosJobCompletions.has(cleanupTaskId))
                return { code: 'cleanup_not_eligible' };
            if (cleanup.network_state === 'released') {
                if (action === 'recover')
                    return { code: 'cleanup_released' };
                cleanup = undefined;
            }
        }
        if (cleanup?.retaining || cleanup?.cleanup_active)
            return { code: 'device_busy' };
        if (action === 'recover') {
            if (!cleanup)
                return { code: 'cleanup_not_eligible' };
            const state = await recoverIosNetworkLease(cleanup, false, cleanup.cleanup_attempts);
            return { code: state === 'released' ? 'cleanup_released' : state === 'pending' ? 'cleanup_pending' : 'device_busy' };
        }
        if (!cleanup && (await runningIosDeviceIds()).has(udid.toLowerCase()))
            return { code: 'device_busy' };
        let catalog;
        try {
            catalog = await wdaRenewal.remoteCatalog(udid);
        }
        catch {
            return { code: 'sync_failed' };
        }
        if (!catalog)
            return { code: 'package_unavailable' };
        const install = async () => {
            if (shuttingDown || updateDrain.paused)
                return { code: 'executor_paused' };
            try {
                const receipt = await wdaRenewal.installReserved(udid, catalog);
                if (receipt.verifiedAt && receipt.teamId && receipt.buildId && receipt.expiresAt &&
                    ['updated', 'current', 'pending'].includes(receipt.status)) {
                    return { code: receipt.installedNow ? 'updated' : 'current', teamId: receipt.teamId,
                        buildId: receipt.buildId, expiresAt: receipt.expiresAt, verifiedAt: receipt.verifiedAt };
                }
                if (receipt.status === 'busy')
                    return { code: 'device_busy' };
                if (receipt.status === 'offline')
                    return { code: 'device_not_ready' };
                return { code: receipt.code === 'install_unconfirmed' ? 'install_unconfirmed' : 'install_failed' };
            }
            catch {
                return { code: 'install_unconfirmed' };
            }
        };
        if (!cleanup)
            return install();
        let installed;
        const state = await recoverIosNetworkLease(cleanup, false, cleanup.cleanup_attempts, async (assertOwner) => {
            await assertOwner();
            installed = await install();
            return Boolean(installed.verifiedAt);
        });
        if (!installed)
            return { code: state === 'unavailable' ? 'device_busy' : 'cleanup_pending' };
        if (!installed.verifiedAt)
            return installed;
        return { ...installed, code: state === 'released' ? 'verified_cleanup_released' : 'verified_cleanup_pending' };
    })) ?? { code: 'device_busy' };
}
function requireDeviceAccess(event) {
    if (!isTrustedSender(event) || (remoteDatabase && !remoteDatabase.authenticated)) {
        throw new Error('请登录桌面端后查看本机设备。');
    }
}
async function runningIosDeviceIds() {
    await ensureDatabase();
    const { rows } = await database.query("SELECT udid FROM desktop_ios_jobs WHERE status='running' OR network_state<>'released'");
    return new Set(rows.map(row => row.udid.toLowerCase()));
}
wdaRenewal.register({
    requireAccess: requireDeviceAccess, window: () => mainWindow, locallyBusy: iosDeviceBusy, occupied: runningIosDeviceIds,
    track: (label, operation) => updateDrain.track(label, operation),
    assertAvailable: () => {
        updateDrain.assertOpen();
        if (shuttingDown || configuringIosConnection)
            throw new Error('桌面端正在退出或配置手机连接，请稍后再更新 WDA。');
    },
});
ipcMain.handle('ios-devices:list', async (event) => {
    requireDeviceAccess(event);
    const inventory = await getIosDevices();
    const ready = new Set(inventory.devices.filter(device => device.connection?.state === 'ready').map(device => device.udid.toLowerCase()));
    let newlyConnected = false;
    for (const id of ready)
        if (!connectedCleanupDevices.has(id)) {
            reconnectedCleanupDevices.add(id);
            newlyConnected = true;
        }
    connectedCleanupDevices = ready;
    if (newlyConnected)
        scheduleIosRecovery();
    if (!shuttingDown && !updateDrain.paused && inventory.host?.tunnelTask === 'stopped' &&
        inventory.devices.some(device => device.productType === 'iPhone12,1' &&
            ['18.1.1', '18.5'].includes(device.osVersion ?? '') && device.connection?.state === 'setup')) {
        await startIosConnection().catch(() => { });
    }
    if (!inventory.devices.length)
        return inventory;
    try {
        const running = await runningIosDeviceIds();
        return { ...inventory, devices: inventory.devices.map(device => ({
                ...device, occupied: running.has(device.udid.toLowerCase()) || iosDeviceBusy(device.udid),
            })) };
    }
    catch {
        return { ...inventory, occupancyError: '设备占用情况读取失败，稍后自动重试。' };
    }
});
ipcMain.handle('ios-devices:retry-cleanup', async (event, udid, jobId, attempt) => {
    requireDeviceAccess(event);
    updateDrain.assertOpen();
    await ensureDatabase();
    const { rows: [job] } = await database.query(`SELECT status,network_state,cleanup_attempts,retain_until>now() AS retaining,
    cleanup_state='running' AND cleanup_lease_until>now() AS cleanup_active
    FROM desktop_ios_jobs WHERE id=$1 AND lower(udid)=lower($2)`, [jobId, udid]);
    if (!job)
        throw new Error('找不到这台手机对应的收尾记录。');
    if (job.status === 'running')
        throw new Error('该账号任务仍在执行，请等待任务结束。');
    if (job.network_state === 'released')
        return { state: 'released' };
    if (job.cleanup_active)
        return { state: 'running' };
    if (job.cleanup_attempts !== attempt)
        return { state: 'updated' };
    if (job.retaining)
        throw new Error('原网络配置仍在保留期内，到期后会自动核实。');
    const inventory = await getIosDevices();
    const device = inventory.devices.find(device => device.udid.toLowerCase() === udid.toLowerCase());
    if (device?.connection?.state !== 'ready')
        throw new Error(device?.connection?.detail ?? '请先接入手机并恢复控制通道。');
    // A cleanup worker also holds the device lock. The job-scoped claim below
    // decides ownership if an automatic retry starts while the inventory loads.
    retryCleanupJobs.set(jobId, attempt);
    scheduleIosRecovery();
    return { state: 'queued' };
});
ipcMain.handle('ios-devices:apple-download', event => {
    requireDeviceAccess(event);
    return shell.openExternal(appleDownloadUrl);
});
ipcMain.handle('ios-devices:enable-connection', event => {
    requireDeviceAccess(event);
    updateDrain.assertOpen();
    if (iosTaskOne.busy || iosCleanupCompletions.size || wdaRenewal.running)
        throw new Error('请等待本机 iOS 任务或 WDA 更新结束后再配置连接。');
    configuringIosConnection = true;
    return updateDrain.track('配置 iOS 连接', enableIosConnection).finally(() => { configuringIosConnection = false; });
});
ipcMain.handle('ios-devices:inspect', (event, udid) => {
    requireDeviceAccess(event);
    if (shuttingDown)
        throw new Error('桌面端正在退出。');
    updateDrain.assertOpen();
    return updateDrain.track('记录 USB 设备核验', () => iosInspection.inspect(udid));
});
ipcMain.handle('ios-devices:last-inspection', event => {
    requireDeviceAccess(event);
    return iosInspection.last();
});
ipcMain.handle('ios-task-one:start', (event, udid) => {
    requireDeviceAccess(event);
    updateDrain.assertOpen();
    if (iosDeviceBusy(udid))
        throw new IosResourceUnavailable('该手机正在执行任务或网络收尾。');
    return iosTaskOne.start(udid);
});
ipcMain.handle('ios-task-one:read', (event, udid) => {
    requireDeviceAccess(event);
    return iosTaskOne.read(udid);
});
ipcMain.handle('ios-task-two:start', async (event, udid, country = 'GB') => {
    requireDeviceAccess(event);
    updateDrain.assertOpen();
    await ensureDatabase();
    if (iosDeviceBusy(udid))
        throw new IosResourceUnavailable('该手机正在执行任务或网络收尾。');
    const job = await wdaRenewal.claim(udid, () => claimIosJob(database, country, udid, deviceId, iosInstanceId));
    const network = networkForIos(job);
    let events = Promise.resolve();
    try {
        const started = await iosTaskOne.startTwo(udid, job.id, async (method, payload) => { await events; return network.request(method, payload); }, event => {
            if (event.phase && event.type === 'started' && event.runId)
                events = events.then(() => setIosJobPhase(database, job, event.phase, event.runId));
        });
        await setIosJobPhase(database, job, 'task-two', started.runId);
        const completion = iosTaskOne.waitForDevice(udid).then(async () => {
            await events;
            const receipt = await iosTaskOne.readTwo(udid);
            await finishIosExecution(job, receipt?.run.status === 'passed' ? 'passed' :
                receipt?.run.status === 'blocked' ? 'blocked' : 'failed', receipt?.run.summary ?? '任务二进程结束');
        }).catch(error => finishIosExecution(job, 'failed', error instanceof Error ? error.message : String(error)));
        iosJobCompletions.set(job.id, completion);
        void completion.finally(() => iosJobCompletions.delete(job.id)).catch(() => { });
        return started;
    }
    catch (error) {
        retireFailedIosStart(job, error);
        throw error;
    }
});
ipcMain.handle('ios-task-two:read', (event, udid) => {
    requireDeviceAccess(event);
    return iosTaskOne.readTwo(udid);
});
function notifyIosMailboxQuota(error, country, accountId) {
    if (!isXinlanQuotaError(error))
        return;
    publish(country, { type: 'ios-mailbox-quota', row: accountId, detail: `账号 #${accountId}：${error.message} 本次已停止取码，正在收尾。` });
    publish(country, { type: 'ios-account-updated' });
    if (iosQueueRunning.has(country)) {
        iosQueueStopping.add(country);
        publishWorkbench(country);
    }
}
async function startIosAccount(udid, accountId, country, onClaimed, taskId) {
    updateDrain.assertOpen();
    if (!Number.isSafeInteger(accountId) || accountId < 1)
        throw new Error('请选择有效的邮箱账号。');
    const inventory = await getIosDevices();
    if (inventory.status !== 'ok')
        throw new Error(inventory.detail ?? '无法读取 iOS 设备。');
    const device = inventory.devices.find(row => row.udid.toLowerCase() === udid?.toLowerCase());
    if (!device || !supportedIosDevice(device)) {
        throw new Error('请选择已连接且在当前流程支持范围内的 iOS 设备。');
    }
    if (device.connection && device.connection.state !== 'ready')
        throw new Error(device.connection.detail);
    if (iosDeviceBusy(device.udid))
        throw new IosResourceUnavailable('该手机正在执行任务或网络收尾。');
    await ensureDatabase();
    await requireRecorder();
    await prepareIosMailbox(database, country, accountId);
    const job = await wdaRenewal.claim(device.udid, () => claimIosJob(database, country, device.udid, deviceId, iosInstanceId, accountId, taskId));
    onClaimed(job.id);
    publish(country, { type: 'ios-account-updated' });
    const account = new IosAccountBridge(database, job, remoteDatabase, recorder);
    const network = networkForIos(job);
    let events = Promise.resolve();
    let eventError;
    const onEvent = (message) => {
        if (!message.phase || !['task-one', 'task-two', 'task-three', 'appeal', 'network-cleanup'].includes(message.phase) ||
            !['stage', 'started'].includes(message.type ?? ''))
            return;
        remoteExecutor?.observe(job.id, message.phase);
        events = events.then(() => setIosJobPhase(database, job, message.phase, message.runId))
            .catch(error => { eventError = error instanceof Error ? error : new Error(String(error)); });
    };
    try {
        await iosTaskOne.startThree(device.udid, job.id, country, accountId, async (method, payload) => {
            await events;
            if (eventError)
                throw eventError;
            if (method === 'refresh' || method.startsWith('network-'))
                return network.request(method, payload);
            const result = await account.request(method, payload).catch(error => { notifyIosMailboxQuota(error, country, accountId); throw error; });
            if (method === 'attempt' || method === 'submission' || method === 'accepted' ||
                method === 'complete' || method === 'complete_home' || method === 'verified-email' || method === 'email-blocked' ||
                method === 'existing-account' || method === 'existing-login-verified' || method === 'account-banned' ||
                method === 'appeal-complete' || method === 'appeal-failure' || method === 'appeal-save-visible-ban') {
                publish(country, { type: 'ios-account-updated' });
            }
            return result;
        }, onEvent);
        await events;
        if (eventError)
            throw eventError;
        const completion = iosTaskOne.waitForDevice(device.udid).then(async () => {
            await events;
            const outcome = iosTaskOne.outcome(device.udid);
            const status = eventError ? 'failed' :
                outcome?.status === 'passed' ? 'passed' : outcome?.status === 'blocked' ? 'blocked' : 'failed';
            await finishIosExecution(job, status, eventError?.message ?? outcome?.detail ??
                (status === 'passed' ? '任务一、任务二、任务三均已通过' :
                    `任务在 ${outcome?.phase ?? job.phase} 阶段结束`));
        }).catch(error => finishIosExecution(job, 'failed', error instanceof Error ? error.message : String(error)));
        iosJobCompletions.set(job.id, completion);
        void completion.finally(() => iosJobCompletions.delete(job.id)).catch(() => { });
        return { jobId: job.id, completion };
    }
    catch (error) {
        retireFailedIosStart(job, error);
        throw error;
    }
}
async function dispatchIosAccount(accountId, country, udid, taskId) {
    const releaseDispatch = taskId ? undefined : await taskService.enterLocal(country);
    let jobId;
    const report = (status, detail) => {
        const current = eventsByCountry.get(country)?.get('account:' + accountId);
        if (status !== '执行中' && (jobId ? current?.runId !== jobId : current?.account.status === '执行中'))
            return;
        publish(country, { type: 'account', runId: jobId, account: { row: accountId, route: 'ios', status, detail } });
    };
    const reportFailure = (error) => report('失败', error instanceof Error ? error.message : String(error));
    try {
        const device = udid ?? await availableIosDevice();
        const started = await startIosAccount(device, accountId, country, id => {
            jobId = id;
            report('执行中', `iOS 设备 · ${device.slice(-4).toUpperCase()}`);
        }, taskId);
        const completion = started.completion.then(async () => {
            const { rows: [job] } = await database.query('SELECT status,detail,network_state FROM desktop_ios_jobs WHERE id=$1', [started.jobId]);
            if (!job)
                throw new Error('无法读回本次 iOS 任务的结果。');
            if (job.status !== 'passed')
                throw new Error(job.detail || 'iOS 任务未通过。');
            if (job.network_state !== 'released')
                throw new Error('iOS 任务已通过，网络收尾未完成。');
            report('已完成', job.detail || 'iOS 任务及网络收尾已完成。');
        }).catch(error => { reportFailure(error); throw error; });
        // Manual launches return the job ID immediately. The queue also observes completion.
        const tracked = completion.finally(() => releaseDispatch?.());
        void tracked.catch(() => { });
        return { jobId: started.jobId, completion: tracked };
    }
    catch (error) {
        if (jobId && iosJobCompletions.has(jobId))
            await iosJobCompletions.get(jobId)?.catch(() => { });
        await releaseDispatch?.();
        if (!(error instanceof IosResourceUnavailable))
            reportFailure(error);
        throw error;
    }
}
ipcMain.handle('ios-task-three:start', async (event, udid, accountId, country = 'GB') => {
    requireDeviceAccess(event);
    const { jobId } = await dispatchIosAccount(accountId, country, udid);
    return { jobId };
});
async function availableIosDevice() {
    const inventory = await getIosDevices();
    if (inventory.status !== 'ok')
        throw new Error(inventory.detail ?? '无法读取 iOS 设备。');
    const busy = await runningIosDeviceIds();
    const device = inventory.devices.find(row => productionIosDevice(row) && (!row.connection || row.connection.state === 'ready') && !iosDeviceBusy(row.udid) && !busy.has(row.udid.toLowerCase()));
    if (!device && inventory.devices.some(row => productionIosDevice(row) && row.connection?.state === 'setup')) {
        throw new Error('请在「iOS 设备」中启用 iOS 连接后再启动。');
    }
    if (!device)
        throw new IosResourceUnavailable('没有空闲且已连接的正式流程设备，等待设备释放；适配中的设备不参与自动注册。');
    return device.udid;
}
ipcMain.handle('ios-account:start', async (event, accountId, country = 'GB') => {
    requireDeviceAccess(event);
    if (country !== 'GB' || !Number.isSafeInteger(accountId) || accountId < 1)
        throw new Error('请选择英国站有效的 iOS 账号。');
    await ensureDatabase();
    await requireRecorder();
    await prepareIosMailbox(database, country, accountId);
    const key = country + ':' + accountId;
    if (iosManualWaiting.has(key))
        throw new Error('该账号已在等待 iOS 资源。');
    iosManualWaiting.add(key);
    const id = String(accountId), pending = workbenchPending.get(country) ?? [];
    if (!pending.includes(id))
        workbenchPending.set(country, [...pending, id]);
    publishWorkbench(country);
    try {
        const result = await waitForIosAllocation({ stopped: () => shuttingDown, wait: () => delay(1000), start: async () => {
                if (updateDrain.paused)
                    await updateDrain.waitForDispatch();
                if (shuttingDown)
                    throw new Error('桌面端正在退出，账号保留待执行。');
                return dispatchIosAccount(accountId, country);
            } });
        workbenchPending.set(country, (workbenchPending.get(country) ?? []).filter(row => row !== id));
        publishWorkbench(country);
        return { jobId: result.jobId };
    }
    catch (error) {
        if (!shuttingDown) {
            workbenchPending.set(country, (workbenchPending.get(country) ?? []).filter(row => row !== id));
            publishWorkbench(country);
        }
        throw error;
    }
    finally {
        iosManualWaiting.delete(key);
    }
});
async function continueIosEmailVerification(accountId, country) {
    updateDrain.assertOpen();
    await ensureDatabase();
    await requireRecorder();
    const original = await resolveIosEmailVerification(database, country, accountId);
    const inventory = await getIosDevices();
    const device = inventory.status === 'ok' ? inventory.devices.find(row => row.udid.toLowerCase() === original.udid.toLowerCase()) : undefined;
    if (!device || !supportedIosDevice(device))
        throw new Error('请连接原注册任务的受支持 iOS 设备，不能改用其他设备。');
    if (device.connection && device.connection.state !== 'ready')
        throw new Error(device.connection.detail);
    if (iosDeviceBusy(device.udid))
        throw new Error('原 iOS 设备仍有任务或网络收尾执行中。');
    const job = await wdaRenewal.claim(device.udid, () => claimIosEmailVerificationJob(database, country, accountId, deviceId, iosInstanceId));
    if (job.udid.toLowerCase() !== device.udid.toLowerCase()) {
        await finishIosJob(database, job, 'blocked', '原设备归属在派发前变化');
        throw new Error('原设备归属发生变化，停止恢复。');
    }
    const account = new IosAccountBridge(database, job, remoteDatabase, recorder);
    const network = networkForIos(job);
    let events = Promise.resolve(), eventError;
    publish(country, { type: 'task-state', row: accountId, runId: job.id, action: 'ios-email-verification', active: true });
    publish(country, { type: 'ios-account-updated' });
    const onEvent = (event) => {
        if (!['email-verification', 'appeal', 'network-prepare', 'network-cleanup'].includes(event.phase ?? '') || !['stage', 'started'].includes(event.type ?? ''))
            return;
        events = events.then(() => setIosJobPhase(database, job, event.phase, event.runId))
            .catch(error => { eventError = error instanceof Error ? error : new Error('邮箱验证阶段记录失败'); });
    };
    const finished = () => {
        publish(country, { type: 'task-state', row: accountId, runId: job.id, action: 'ios-email-verification', active: false });
        publish(country, { type: 'ios-account-updated' });
    };
    try {
        await iosTaskOne.startEmailVerification(device.udid, job.id, country, accountId, async (method, payload) => {
            await events;
            if (eventError)
                throw eventError;
            if (method === 'refresh')
                throw new Error('继续邮箱验证不刷新 IP 或重建环境。');
            if (method.startsWith('network-'))
                return network.request(method, payload);
            const result = await account.request(method, payload).catch(error => { notifyIosMailboxQuota(error, country, accountId); throw error; });
            if (['accepted', 'verified-email', 'email-blocked', 'complete', 'complete_home', 'existing-account', 'existing-login-verified',
                'account-banned', 'appeal-complete', 'appeal-failure', 'appeal-save-visible-ban'].includes(method))
                publish(country, { type: 'ios-account-updated' });
            return result;
        }, onEvent);
        await events;
        if (eventError)
            throw eventError;
        const completion = iosTaskOne.waitForDevice(device.udid).then(async () => {
            await events;
            const outcome = iosTaskOne.outcome(device.udid);
            const { rows: [saved] } = await database.query('SELECT evidence FROM desktop_ios_jobs WHERE id=$1', [job.id]);
            const appealed = saved?.evidence?.ios_appeal?.confirmed === true;
            const quotaEnded = saved?.evidence?.mailbox_quota?.handled === true;
            const completed = saved?.evidence?.email_verification?.completionVerified === true || appealed || quotaEnded;
            const status = eventError ? 'failed' : outcome?.status === 'passed' ? (completed ? 'passed' : 'blocked') : outcome?.status === 'blocked' ? 'blocked' : 'failed';
            await finishIosExecution(job, status, eventError?.message ?? (status === 'passed' ?
                (quotaEnded ? '心蓝额度不足，保留原账号验证状态并正常结束，充值后继续' :
                    appealed ? '封禁分支已核实官方申诉回执；未认定解封或手机号验证' : '邮箱验证已通过并到达手机号验证页；未实际绑手机号、重装或重新注册') :
                outcome?.detail ?? '邮箱验证恢复受阻，原注册事实保留'));
        }).catch(error => finishIosExecution(job, 'failed', error instanceof Error ? error.message : '邮箱验证恢复失败')).finally(finished);
        iosJobCompletions.set(job.id, completion);
        void completion.finally(() => iosJobCompletions.delete(job.id)).catch(() => { });
        return { jobId: job.id };
    }
    catch (error) {
        retireFailedIosStart(job, error, finished);
        throw error;
    }
}
ipcMain.handle('ios-account:continue-email-verification', (event, accountId, country = 'GB') => {
    requireDeviceAccess(event);
    return continueIosEmailVerification(accountId, country);
});
ipcMain.handle('ios-account:login', async (event, accountId, country = 'GB') => {
    requireDeviceAccess(event);
    updateDrain.assertOpen();
    await ensureDatabase();
    await requireRecorder();
    if (!remoteDatabase)
        throw new Error('iOS Vinted 登录需要已认证的线上业务服务');
    const release = await taskService.enterLocal(country);
    let claimed;
    let handedOff = false;
    try {
        const { resolveIosEmailVerification } = await import('./ios-jobs.js');
        const original = await resolveIosEmailVerification(database, country, accountId, false, 'login');
        const inventory = await getIosDevices();
        const device = inventory.status === 'ok' ? inventory.devices.find(d => d.udid.toLowerCase() === original.udid.toLowerCase()) : undefined;
        if (!device || !supportedIosDevice(device))
            throw new Error('请连接该账号原注册任务的已适配 iOS 设备');
        if (device.connection && device.connection.state !== 'ready')
            throw new Error(device.connection.detail);
        if (iosDeviceBusy(device.udid))
            throw new Error('原手机仍在执行任务或网络收尾');
        const job = await wdaRenewal.claim(device.udid, () => claimIosLoginJob(database, country, accountId, deviceId, iosInstanceId));
        claimed = job;
        const login = new IosLoginBridge(database, job, remoteDatabase, recorder), network = networkForIos(job);
        let events = Promise.resolve(), eventError;
        publish(country, { type: 'task-state', row: accountId, runId: job.id, action: 'ios-login', active: true });
        publish(country, { type: 'ios-account-updated' });
        const finished = () => {
            publish(country, { type: 'task-state', row: accountId, runId: job.id, action: 'ios-login', active: false });
            publish(country, { type: 'ios-account-updated' });
        };
        await iosTaskOne.startLogin(device.udid, job.id, country, accountId, async (method, payload) => {
            await events;
            if (eventError)
                throw eventError;
            if (method === 'refresh')
                throw new Error('iOS Vinted 登录不刷新 IP、重装或重新注册');
            if (method.startsWith('network-'))
                return network.request(method, payload);
            const value = await login.request(method, payload).catch(error => { notifyIosMailboxQuota(error, country, accountId); throw error; });
            if (method === 'login-result')
                publish(country, { type: 'ios-account-updated' });
            return value;
        }, e => {
            if (!['login', 'network-prepare', 'network-cleanup'].includes(e.phase ?? '') || !['stage', 'started'].includes(e.type ?? ''))
                return;
            events = events.then(() => setIosJobPhase(database, job, e.phase, e.runId))
                .catch(error => { eventError = error instanceof Error ? error : new Error(String(error)); });
        });
        const completion = iosTaskOne.waitForDevice(device.udid).then(async () => {
            await events;
            const { rows: [saved] } = await database.query('SELECT evidence FROM desktop_ios_jobs WHERE id=$1', [job.id]);
            const result = saved?.evidence?.login_result;
            const outcome = iosTaskOne.outcome(device.udid);
            const ok = !eventError && ['logged-in', 'email-verification', 'phone-verification'].includes(result?.outcome);
            const detail = eventError?.message ?? (result?.outcome === 'logged-in' ? 'iOS Vinted 登录成功，已核对受保护页面中的本账号邮箱' :
                result?.outcome === 'email-verification' ? '登录后平台要求继续验证邮箱；未提交六位注册邮箱验证码' :
                    result?.outcome === 'phone-verification' ? '登录后平台要求验证手机号；未填写或绑定手机号' :
                        result?.outcome === 'account-blocked' ? '本账号登录后明确显示账号封禁' : outcome?.detail ?? 'iOS Vinted 登录结果未确认');
            await finishIosExecution(job, ok ? 'passed' : 'blocked', detail);
            publish(country, { type: 'account', runId: job.id, account: { row: accountId, route: 'ios', status: ok ? '已完成' : '失败', detail } });
        }).catch(error => finishIosExecution(job, 'failed', error instanceof Error ? error.message : String(error)))
            .finally(async () => { finished(); await release(); });
        iosJobCompletions.set(job.id, completion);
        handedOff = true;
        void completion.finally(() => iosJobCompletions.delete(job.id)).catch(error => console.error('iOS Vinted 登录收尾失败', error));
        return { jobId: job.id };
    }
    catch (error) {
        if (claimed) {
            retireFailedIosStart(claimed, error);
            await iosJobCompletions.get(claimed.id)?.catch(() => { });
        }
        throw error;
    }
    finally {
        if (!handedOff)
            await release();
    }
});
ipcMain.handle('ios-queue:start', async (event, country = 'GB', requestedConcurrency) => {
    requireDeviceAccess(event);
    if (country !== 'GB')
        throw new Error('当前完整 iOS 流程仅支持英国站。');
    if (iosQueueRunning.has(country) || workbenchBatches.has(country))
        throw new Error('当前国家已有队列正在执行。');
    await ensureDatabase();
    await requireRecorder();
    const previous = workbenchPending.get(country) ?? [];
    if (!previous.length)
        throw new Error('请先选择账号并加入队列');
    const eligibleIds = (await readWorkbenchAccounts(country)).filter(account => !registrationStartReason(account)).map(account => String(account.id));
    const eligible = new Set(eligibleIds);
    const ids = previous.filter(id => eligible.has(id));
    if (!ids.length)
        throw new Error('所选账号已注册、待复核或正在执行任务');
    await ensureDatabase();
    const inventory = await getIosDevices();
    if (inventory.status !== 'ok' || !inventory.devices.some(productionIosDevice))
        throw new Error('没有已连接的正式流程设备。当前自动注册支持 iPhone 11 / iOS 18.5 和 iPhone 12 / iOS 16.6；iOS 18.1.1 仍在适配，不参与自动注册。');
    if (!inventory.devices.some(device => productionIosDevice(device) && (!device.connection || device.connection.state === 'ready'))) {
        throw new Error('请在「iOS 设备」中完成连接配置后再启动。');
    }
    const pairCount = (await getNetworkPairs(database, country)).filter(pair => isCompletePair(pair) && isEnabledPair(pair)).length;
    if (!pairCount)
        throw new Error('请先勾选至少一对完整的刷新链接和 SOCKS5 配置。');
    const concurrency = requestedConcurrency ?? pairCount;
    if (!Number.isSafeInteger(concurrency) || concurrency < 1)
        throw new Error('iOS 并发上限须为正整数。');
    const releaseDispatch = await taskService.enterLocal(country);
    if (iosQueueRunning.has(country) || workbenchBatches.has(country)) {
        await releaseDispatch();
        throw new Error('当前国家已有队列正在执行。');
    }
    workbenchPending.set(country, previous.length ? previous : ids);
    iosQueueRunning.add(country);
    publishWorkbench(country);
    void (async () => {
        try {
            await runIosQueue({
                pending: () => (workbenchPending.get(country) ?? []).filter(id => eligible.has(id) && !iosManualWaiting.has(country + ':' + id)), capacity: () => concurrency,
                stopped: () => shuttingDown || iosQueueStopping.has(country),
                waitForDispatch: async () => { if (updateDrain.paused)
                    await updateDrain.waitForDispatch(); },
                accepted: id => { workbenchPending.set(country, (workbenchPending.get(country) ?? []).filter(row => row !== id)); publishWorkbench(country); },
                failed: (id, error) => publish(country, { type: 'ios-queue-error', detail: `账号 #${id}：${error instanceof Error ? error.message : String(error)}` }),
                wait: () => delay(1000),
                start: id => dispatchIosAccount(Number(id), country),
            });
        }
        catch (error) {
            publish(country, { type: 'ios-queue-error', detail: error instanceof Error ? error.message : String(error) });
        }
        finally {
            iosQueueRunning.delete(country);
            iosQueueStopping.delete(country);
            publishWorkbench(country);
            await releaseDispatch();
        }
    })();
    return { accepted: true };
});
ipcMain.handle('ios-task-three:read', async (event, jobId) => {
    requireDeviceAccess(event);
    if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(jobId))
        throw new Error('iOS 任务编号无效。');
    await ensureDatabase();
    const { rows: [job] } = await database.query(`SELECT id,country_code,account_id,udid,pair_key,phase,status,network_state,retain_until,
    recorder_runs,evidence,detail,created_at,updated_at,cleanup_state,cleanup_attempts,cleanup_next_retry_at,cleanup_device_id,
    cleanup_state='running' AND cleanup_lease_until>now() AS cleanup_active FROM desktop_ios_jobs WHERE id=$1`, [jobId]);
    if (!job)
        return null;
    const runs = {};
    for (const [phase, runId] of Object.entries(job.recorder_runs ?? {})) {
        if (typeof runId !== 'string')
            continue;
        runs[phase] = { run: await recorder.request('GET', '/runs/' + runId),
            steps: await recorder.request('GET', '/steps?run_id=' + runId) };
    }
    const pairRow = (await getNetworkPairs(database, job.country_code)).findIndex(pair => isCompletePair(pair) && networkPairKey(pair) === job.pair_key);
    return { job: { ...job, network_pair_row: pairRow < 0 ? null : pairRow + 1,
            kind: job.evidence?.kind === 'login' ? 'login' : job.evidence?.kind === 'email-verification' ? 'email-verification' : 'registration' }, runs };
});
ipcMain.handle('ios-task-three:last', async (event, udid, country = 'GB') => {
    requireDeviceAccess(event);
    await ensureDatabase();
    const { rows: [job] } = await database.query(`SELECT id FROM desktop_ios_jobs
    WHERE country_code=$1 AND lower(udid)=lower($2) AND action IN ('vinted.google_register','vinted.login')
    ORDER BY created_at DESC LIMIT 1`, [country, udid]);
    return job?.id ?? null;
});
ipcMain.handle('windows-clients:pick', (_event, client) => {
    updateDrain.assertOpen();
    return updateDrain.track('选择本机客户端', () => pickWindowsClient(client));
});
async function pickWindowsClient(client) {
    if (!Object.hasOwn(windowsClients, client) || !mainWindow)
        throw new Error('无法选择本机客户端。');
    const { label, names } = windowsClients[client];
    const selection = await dialog.showOpenDialog(mainWindow, {
        title: `选择${label}`, properties: ['openFile'],
        filters: [{ name: label, extensions: ['exe'] }],
    });
    if (selection.canceled)
        return savedClientPaths();
    const executable = installedClientPath(client, selection.filePaths[0]);
    if (!executable)
        throw new Error(`请选择 ${names.join(' 或 ')}。`);
    return saveClientPath(client, executable);
}
ipcMain.handle('windows-clients:reset', (_event, client) => {
    updateDrain.assertOpen();
    if (!Object.hasOwn(windowsClients, client))
        throw new Error('未知的本机客户端。');
    return saveClientPath(client);
});
function saveClientPath(client, executable) {
    const file = process.env.AUTOVINTED_CLIENTS_CONFIG;
    if (!file)
        throw new Error('本机配置尚未就绪。');
    const clients = { ...savedClientPaths(), [client]: executable };
    const staged = file + '.' + randomUUID() + '.tmp';
    fs.writeFileSync(staged, JSON.stringify(clients), { flag: 'wx', mode: 0o600 });
    try {
        fs.renameSync(staged, file);
    }
    finally {
        fs.rmSync(staged, { force: true });
    }
    return clients;
}
ipcMain.handle('online:status', async (event) => {
    if (!isTrustedSender(event))
        throw new Error('请从 AutoVinted 应用内读取登录状态。');
    const error = await connectDevelopmentSession();
    const authenticated = remoteDatabase ? remoteDatabase.authenticated : true;
    return { required: Boolean(remoteDatabase), authenticated, error: authenticated ? undefined : error };
});
ipcMain.handle('remote-execution:status', event => {
    requireDeviceAccess(event);
    if (!remoteExecutor)
        throw new Error('远程执行仅支持连接线上业务库的客户端。');
    return remoteExecutor.status();
});
ipcMain.handle('remote-execution:set-enabled', async (event, enabled) => {
    requireDeviceAccess(event);
    updateDrain.assertOpen();
    if (!remoteExecutor || typeof enabled !== 'boolean')
        throw new Error('远程执行设置无效。');
    if (enabled && (activeRuns.size || iosJobCompletions.size || workbenchBatches.size || iosQueueRunning.size)) {
        throw new Error('请等待本机现有任务结束后再启用远程执行。');
    }
    return remoteExecutor.setEnabled(enabled);
});
ipcMain.handle('services:status', async () => {
    const [recording, online] = await Promise.all([
        recorder.status().then(() => ({ state: 'ready' }), error => ({ state: 'unavailable', detail: error.message })),
        remoteDatabase ? remoteDatabase.ping().then(() => ({ state: 'ready' }), () => ({
            state: 'unavailable', detail: remoteDatabase.authenticated ? '无法读回线上数据库' : '请先登录线上数据服务',
        })) : { state: 'local' },
    ]);
    return { recorder: recording, online, worker: { state: worker?.connected ? 'ready' : 'unavailable' } };
});
ipcMain.handle('online:remembered-login', event => {
    if (!isTrustedSender(event) || !remoteDatabase || remoteDatabase.authenticated)
        throw new Error('仅登录页可读取登录信息。');
    return rememberedLogin.read().catch(() => { throw new Error('无法读取系统凭据，请手动登录。'); });
});
ipcMain.handle('online:set-remember', (event, remember) => {
    if (!isTrustedSender(event) || !remoteDatabase || typeof remember !== 'boolean')
        throw new Error('无法更改登录偏好。');
    return rememberedLogin.setRemember(remember).catch(() => { throw new Error('未能更新系统凭据，请重试。'); });
});
ipcMain.handle('online:login', (event, username, password, remember = false) => {
    if (!isTrustedSender(event))
        throw new Error('请从应用登录页登录。');
    updateDrain.assertOpen();
    return updateDrain.track('连接线上数据', () => loginOnline(username, password, remember === true));
});
async function loginOnline(username, password, remember) {
    if (!remoteDatabase)
        return { required: false, authenticated: true };
    await remoteDatabase.login(username, password);
    let warning;
    if (remember) {
        try {
            await rememberedLogin.save(username, password);
        }
        catch {
            warning = '登录成功，但账号密码未能保存到系统凭据库。';
        }
    }
    tickBanReviews();
    return { required: true, authenticated: true, warning };
}
ipcMain.handle('accounts:parse', (_event, text) => parseTxt(text));
ipcMain.handle('countries:list', async () => {
    await ensureDatabase();
    return (await database.query('SELECT code, name FROM countries ORDER BY code')).rows;
});
countryHandler('country:events', country => [...(eventsByCountry.get(country)?.values() ?? [])]);
countryHandler('system-config:get', getConfig);
countryHandler('system-config:set', async (country, config) => {
    const [first, ...others] = await getNetworkPairs(database, country);
    const [{ refreshUrl, socks5 }] = await saveNetworkPairs(database, country, [{ ...first, ...config }, ...others]);
    publish(country, { type: 'network-pairs-saved' });
    return { refreshUrl, socks5 };
});
countryHandler('network-pairs:get', country => getNetworkPairs(database, country));
countryHandler('network-pairs:set', async (country, pairs) => {
    const saved = await saveNetworkPairs(database, country, pairs);
    publish(country, { type: 'network-pairs-saved' });
    return saved;
});
countryHandler('network-pairs:set-enabled', async (country, pairId, enabled) => {
    const saved = await setNetworkPairEnabled(database, country, pairId, enabled);
    publish(country, { type: 'network-pairs-saved' });
    return saved;
});
countryHandler('network-availability:get', networkAvailability);
countryHandler('email-accounts:list', async (country) => {
    await ensureDatabase();
    const pairs = await getNetworkPairs(database, country);
    const configRows = new Map();
    pairs.forEach((pair, index) => {
        if (isCompletePair(pair))
            configRows.set(networkPairKey(pair), index + 1);
    });
    const emails = await database.query(`SELECT e.id, e.email, e.import_id, COALESCE(e.fields, '{}'::jsonb) || jsonb_build_object('country', jsonb_build_object('label', '国家', 'value', e.country_code)) AS fields, e.enabled, e.ip_refresh_url, e.bitbrowser_window_id, e.bitbrowser_window_seq, e.registration_route, e.ios_device_udid, e.registration_network_pair_key,
    EXISTS(SELECT 1 FROM desktop_registration_tasks t WHERE t.country_code=e.country_code AND t.account_id=e.id AND t.status='running') AS registration_task_running, i.filename, i.imported_at FROM email_accounts e JOIN email_imports i ON (i.country_code,i.id)=(e.country_code,e.import_id) WHERE e.country_code=$1 ORDER BY i.imported_at DESC, e.id`, [country]);
    const result = await database.query(`SELECT id, filename, imported_at, email_count,
    COALESCE(import_device_id=$2::uuid, false) AS imported_here
    FROM email_imports WHERE country_code=$1 ORDER BY imported_at DESC, id DESC`, [country, importDeviceId]);
    return { imports: result.rows, emails: emails.rows.map(({ registration_network_pair_key: key, ...email }) => ({
            ...email, registration_start_reason: registrationStartReason(email), network_config_row: key ? configRows.get(key) ?? 'missing' : null,
        })) };
});
countryHandler('email-accounts:historical-network-rows', async (country, requested) => {
    if (!Array.isArray(requested))
        return {};
    const ids = requested.filter(id => typeof id === 'string' && /^[1-9]\d{0,18}$/.test(id)).slice(0, 20);
    if (!ids.length)
        return {};
    const { rows } = await database.query(`SELECT id, fields, bitbrowser_window_id FROM email_accounts
    WHERE country_code=$1 AND id=ANY($2::bigint[])
      AND registration_network_pair_key IS NULL AND bitbrowser_window_id IS NOT NULL`, [country, ids]);
    const accounts = rows.filter(account => hasHistoricalRegistration(account.fields ?? {}));
    if (!accounts.length)
        return {};
    const pairs = (await getNetworkPairs(database, country))
        .map((pair, index) => ({ pair, row: index + 1 })).filter(({ pair }) => isCompletePair(pair));
    if (!pairs.length)
        return {};
    const api = new BitBrowserApi(undefined, 2000);
    const matches = await Promise.all(accounts.map(async (account) => {
        try {
            const profile = await api.detail(account.bitbrowser_window_id);
            if (!profile)
                return [];
            const matched = pairs.filter(({ pair }) => profileUsesSocks5(profile, pair.socks5));
            return matched.length === 1 ? [[account.id, matched[0].row]] : [];
        }
        catch {
            return [];
        }
    }));
    return Object.fromEntries(matches.flat());
});
countryHandler('email-accounts:set-enabled', async (country, id, enabled) => {
    await ensureDatabase();
    const result = await database.query('UPDATE email_accounts SET enabled=$2 WHERE id=$1 AND country_code=$3 RETURNING id, enabled', [id, enabled, country]);
    if (!result.rowCount)
        throw new Error('邮箱账号不存在');
    return result.rows[0];
});
countryHandler('email-accounts:set-shop-status', async (country, id, shopStatus) => {
    if (locks.busy(country, id))
        throw new Error('该账号正在执行任务，请等待该账号完成');
    await ensureDatabase();
    if (!['已注册', '未注册', '已封禁', '正常', '复查正常', '已申诉', '未核实', '注册失败', '未知', '待验证邮箱', '验证邮箱失败', '待验证手机号', '待验证身份ID', 'session blocked'].includes(shopStatus))
        throw new Error('店铺状态无效');
    const fact = registrationEligibility({ shop_status: shopStatus }) === 'registered' ? { registration_confirmed: { value: 'true' } } : {};
    const result = await accountWrite(country, id, undefined, `UPDATE email_accounts SET fields = jsonb_set(COALESCE(fields, '{}'::jsonb), '{shop_status}', jsonb_build_object('label','店铺状态','value',$2::text), true) || $4::jsonb WHERE id=$1 AND country_code=$3 RETURNING id, fields`, [id, shopStatus, country, JSON.stringify(fact)]);
    if (!result.rowCount)
        throw new Error('邮箱账号不存在');
    return result.rows[0];
});
countryHandler('email-accounts:update-refresh-url', async (country, id, refreshUrl) => {
    if (locks.busy(country, id))
        throw new Error('该账号正在执行任务，请等待该账号完成');
    await ensureDatabase();
    const value = refreshUrl.trim();
    if (value) {
        const url = new URL(value);
        if (url.protocol !== 'https:')
            throw new Error('IP 刷新链接必须使用 HTTPS');
    }
    const result = await database.query('UPDATE email_accounts SET ip_refresh_url=$2 WHERE id=$1 AND country_code=$3 RETURNING id, ip_refresh_url', [id, value || null, country]);
    if (!result.rowCount)
        throw new Error('邮箱账号不存在');
    return result.rows[0];
});
countryHandler('email-accounts:delete', async (country, id) => {
    if (locks.busy(country, id))
        throw new Error('该账号正在执行任务，请等待该账号完成');
    await ensureDatabase();
    const client = await database.connect();
    try {
        await client.query('BEGIN');
        await client.query(`SELECT i.id FROM email_imports i JOIN email_accounts a ON a.import_id=i.id
      WHERE a.id=$1 AND i.country_code=$2 FOR UPDATE OF i`, [id, country]);
        const deleted = await client.query('DELETE FROM email_accounts WHERE id=$1 AND country_code=$2 RETURNING import_id', [id, country]);
        if (!deleted.rowCount)
            throw new Error('邮箱账号不存在');
        await client.query('UPDATE email_imports SET email_count=(SELECT count(*)::int FROM email_accounts WHERE import_id=$1 AND country_code=$2) WHERE id=$1 AND country_code=$2', [deleted.rows[0].import_id, country]);
        await client.query('COMMIT');
        return { ok: true };
    }
    catch (error) {
        await client.query('ROLLBACK');
        throw error;
    }
    finally {
        client.release();
    }
});
ipcMain.handle('email-accounts:begin-import', (event, id, country) => {
    updateDrain.assertOpen();
    if (!isTrustedSender(event) || typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id) || importSessions.has(id)) {
        throw new Error('导入请求无效');
    }
    importSessions.set(id, { country, sender: event.sender.id });
});
ipcMain.handle('email-accounts:end-import', (event, id) => {
    if (importSessions.get(id)?.sender === event.sender.id)
        importSessions.delete(id);
});
ipcMain.handle('email-accounts:import', async (event, country, filename, input, id) => {
    const session = id ? importSessions.get(id) : undefined;
    if (!session || session.country !== country || session.sender !== event.sender.id)
        updateDrain.assertOpen();
    return updateDrain.track('导入邮箱', () => importEmailFile(event, country, filename, input, id));
});
async function importEmailFile(event, country, filename, input, id) {
    let step = 'prepare';
    const report = (status, detail) => {
        if (!id || event.sender.isDestroyed())
            return;
        event.sender.send('email-accounts:import-progress', { id, step, status, detail });
    };
    const advance = (next) => {
        step = next;
        report('running');
    };
    report('running');
    const source = prepareEmailSource(country, filename, input);
    await requireCountry(country);
    return withEmailImportLock(database, async (client) => {
        const plan = await planEmailImport(client, country, source);
        const result = { imported: 0, skipped: plan.skipped, resumed: 0 };
        if (plan.kind === 'skip') {
            if (plan.batch)
                result.importId = Number(plan.batch.id);
            report('done', '格式校验与国家查重通过');
            advance('archive');
            report('skipped', plan.batch ? `复用原批次 #${plan.batch.id}` : '全部邮箱已存在，无需新增批次');
            advance('readback');
            await verifyArchivedEmails(client, country, [...source.unique.keys()]);
            report('done', `线上已核实 ${source.unique.size} 个邮箱，跳过 ${result.skipped} 条重复记录`);
            return result;
        }
        report('done', '格式校验与国家查重通过');
        try {
            advance('archive');
            result.importId = await archiveNewEmails(client, country, path.basename(filename), source.source, plan.accounts, importDeviceId);
            result.imported = plan.accounts.length;
            report('done', `已保存原文件和 ${result.imported} 个新增邮箱，跳过 ${result.skipped} 条重复记录`);
            advance('readback');
            await verifyArchivedEmails(client, country, [...source.unique.keys()], {
                id: result.importId, source: source.source, count: result.imported, deviceId: importDeviceId,
            });
            report('done', `线上已读回 ${source.unique.size} 个邮箱和原始文件`);
            return result;
        }
        catch (error) {
            report('failed', error instanceof Error ? error.message : '线上导入失败');
            throw error;
        }
    });
}
countryHandler('worker:restart', () => {
    launchWorker();
    return { ok: true };
});
async function readWorkbenchAccounts(country) {
    const { rows } = await database.query(`SELECT e.id,e.enabled,e.fields,e.registration_route,e.bitbrowser_window_id,e.bitbrowser_device_id,i.filename,
    EXISTS(SELECT 1 FROM desktop_registration_tasks t WHERE t.country_code=e.country_code AND t.account_id=e.id AND t.status='running') AS registration_task_running
    FROM email_accounts e JOIN email_imports i ON (i.country_code,i.id)=(e.country_code,e.import_id)
    WHERE e.country_code=$1 ORDER BY i.imported_at DESC,e.id`, [country]);
    return rows;
}
async function accountWrite(country, row, expected, sql, values) {
    const client = await database.connect();
    try {
        await client.query('BEGIN');
        await registrationTaskContext(client, country, row, expected);
        const result = await client.query(sql, values);
        await client.query('COMMIT');
        return result;
    }
    catch (error) {
        await client.query('ROLLBACK');
        throw error;
    }
    finally {
        client.release();
    }
}
async function launchAccountTask(country, id, task, manual) {
    await requireBitBrowserLogin(openingApi);
    await requireRecorder();
    const client = await database.connect();
    let account;
    try {
        await client.query('BEGIN');
        account = await beginRegistrationTask(client, country, id, 'bit', deviceId, task.token);
        await client.query('COMMIT');
        task.registrationTask = true;
    }
    catch (error) {
        await client.query('ROLLBACK');
        throw error;
    }
    finally {
        client.release();
    }
    if (task.stopped)
        throw new Error('窗口任务已停止');
    return dispatch(country, 'launch', { type: 'start', launchAccount: true, keepWindowOpen: manual, waitForNetwork: !manual, concurrency: 1,
        accounts: [{ row: id, fields: Object.fromEntries(Object.entries(account.fields)
                    .map(([key, field]) => [key, field.value])) }] }, undefined, task);
}
countryHandler('queue:start', async (country, accounts, _concurrency, launchAccount, source) => {
    if (!launchAccount || accounts.length !== 1 || (source !== undefined && source !== 'account-row'))
        throw new Error('请通过工作台启动队列或选择一个账号启动');
    const id = String(accounts[0].row);
    if (!/^[1-9]\d*$/.test(id))
        throw new Error('邮箱账号行无效');
    return withTask(country, [{ row: id }], 'launch', task => launchAccountTask(country, id, task, source === 'account-row'));
});
countryHandler('workbench:add', async (country, ids) => {
    if (!Array.isArray(ids) || !ids.length)
        throw new Error('请选择要加入队列的账号');
    const requested = new Set(ids.map(String));
    const accounts = await readWorkbenchAccounts(country);
    const byId = new Map(accounts.map(a => [String(a.id), a]));
    const rejected = [...requested].flatMap(id => {
        const account = byId.get(id);
        const reason = registrationStartReason(account) || (account && locks.busy(country, id) ? '该账号已有任务执行中' : '');
        return reason ? [{ id, reason }] : [];
    });
    const accepted = accounts.filter(a => requested.has(String(a.id)) && !rejected.some(r => r.id === String(a.id)));
    const pending = new Set(workbenchPending.get(country));
    let added = 0;
    for (const a of accepted)
        if (!pending.has(String(a.id))) {
            pending.add(String(a.id));
            added++;
        }
    workbenchPending.set(country, [...pending]);
    publishWorkbench(country);
    return { added, skipped: requested.size - accepted.length, rejected };
});
countryHandler('workbench:clear', country => {
    workbenchPending.set(country, []);
    const batch = workbenchBatches.get(country);
    if (batch?.waiting && !batch.waiting.child)
        batch.waiting.stopped = true;
    publishWorkbench(country);
    return { cleared: true };
});
async function runWorkbenchBatch(country, batch, ids, limit) {
    const inFlight = new Set();
    const removePending = (id) => {
        workbenchPending.set(country, (workbenchPending.get(country) ?? []).filter(row => row !== id));
        publishWorkbench(country);
    };
    try {
        for (let index = 0; index < ids.length; index++) {
            const id = ids[index];
            if (inFlight.size >= limit)
                await Promise.race(inFlight);
            if (updateDrain.paused)
                await updateDrain.waitForDispatch();
            if (batch.stopped || shuttingDown)
                break;
            // Clearing the queue removes every task that has not started yet.
            if (!(workbenchPending.get(country) ?? []).includes(id))
                continue;
            try {
                await withTask(country, [{ row: id }], 'queued', async (task) => {
                    batch.waiting = task;
                    await launchAccountTask(country, id, task, false);
                    if (batch.waiting === task)
                        batch.waiting = undefined;
                    removePending(id);
                    const done = task.completion.then(() => { inFlight.delete(done); });
                    inFlight.add(done);
                });
            }
            catch (error) {
                if (error instanceof QueuedForLater) {
                    index--; // The account has neither a lease nor a Worker. Resume at this ID on deferral.
                    continue;
                }
                if (error instanceof RecorderUnavailable || error instanceof BitBrowserLoginRequired) {
                    batch.stopped = true;
                    publish(country, { type: 'account', account: { row: id, status: '失败', detail: error.message,
                            ...(error instanceof RecorderUnavailable ? { recordingStatus: 'failed', recordingDetail: error.message } : {}) } });
                    publishWorkbench(country);
                    break;
                }
                if ((workbenchPending.get(country) ?? []).includes(id) && (!batch.stopped || !batch.waiting?.stopped)) {
                    publish(country, { type: 'account', account: { row: id, status: '失败', detail: error instanceof Error ? error.message : String(error) } });
                    removePending(id);
                }
            }
            finally {
                batch.waiting = undefined;
            }
        }
    }
    finally {
        await Promise.all(inFlight);
        try {
            await reconcileNetworkWindows();
        }
        finally {
            workbenchBatches.delete(country);
            publishWorkbench(country);
        }
    }
}
countryHandler('workbench:start', async (country, concurrency) => {
    if (workbenchBatches.has(country) || iosQueueRunning.has(country))
        throw new Error('当前国家已有工作台队列正在执行');
    if (!Number.isSafeInteger(concurrency) || concurrency < 1)
        throw new Error('并发上限无效');
    const releaseDispatch = await taskService.enterLocal(country);
    if (workbenchBatches.has(country) || iosQueueRunning.has(country)) {
        await releaseDispatch();
        throw new Error('当前国家已有队列正在执行');
    }
    const batch = { stopped: false };
    workbenchBatches.set(country, batch);
    publishWorkbench(country);
    try {
        if (!(workbenchPending.get(country)?.length))
            throw new Error('请先选择账号并加入队列');
        await requireBitBrowserLogin(openingApi);
        await requireRecorder();
        const limit = Math.min((await getNetworkPairs(database, country)).filter(pair => isCompletePair(pair) && isEnabledPair(pair)).length, concurrency);
        if (!limit)
            throw new Error('请先勾选至少一对完整的刷新链接和 SOCKS5 配置');
        const ids = workbenchPending.get(country) ?? [];
        if (!ids.length)
            throw new Error('请先选择账号并加入队列');
        workbenchPending.set(country, ids);
        publishWorkbench(country);
        void runWorkbenchBatch(country, batch, ids, limit).finally(releaseDispatch).catch(error => console.error('工作台队列收尾失败', error));
        return { accepted: true };
    }
    catch (error) {
        workbenchBatches.delete(country);
        publishWorkbench(country);
        await releaseDispatch();
        throw error;
    }
});
countryHandler('appeal:start', async (country, id) => {
    if (country !== 'GB')
        throw new Error('该国家尚未配置申诉流程');
    return withTask(country, [{ row: id }], 'appeal', async (task) => {
        const result = await database.query(`SELECT id, bitbrowser_window_id, bitbrowser_window_seq, bitbrowser_device_id, fields->'appeal_attempt' AS pending
    FROM email_accounts WHERE id=$1 AND country_code=$2 AND fields->'shop_status'->>'value'='已封禁'`, [id, country]);
        const account = result.rows[0];
        if (!account?.bitbrowser_window_id)
            throw new Error('申诉需要已封禁且已绑定窗口的邮箱账号');
        assertDeviceOwner(account.bitbrowser_device_id, account.bitbrowser_window_id);
        return dispatch(country, 'appeal', { type: 'appeal', account }, undefined, task);
    });
});
countryHandler('registration:start', async (country, requested) => {
    const id = String(requested?.row);
    if (!/^[1-9]\d*$/.test(id))
        throw new Error('邮箱账号行无效');
    return withTask(country, [{ row: id }], 'launch', task => launchAccountTask(country, id, task, true));
});
countryHandler('queue:stop', country => {
    if (iosQueueRunning.has(country)) {
        iosQueueStopping.add(country);
        publishWorkbench(country);
        return { accepted: true };
    }
    const batch = workbenchBatches.get(country);
    if (!batch || batch.stopped)
        throw new Error('当前国家没有可停止调度的队列');
    batch.stopped = true;
    if (batch.waiting && !batch.waiting.child)
        batch.waiting.stopped = true;
    publishWorkbench(country);
    return { accepted: true };
});
countryHandler('email-accounts:open-window', async (country, id) => {
    const rowId = String(id);
    if (!/^[1-9]\d{0,18}$/.test(rowId))
        throw new Error('邮箱账号行无效');
    return withTask(country, [{ row: rowId }], 'open', async (task) => {
        await requireRecorder();
        await ensureDatabase();
        const result = await database.query(`SELECT e.id, e.fields, e.bitbrowser_window_id, e.bitbrowser_window_seq, e.bitbrowser_device_id, i.filename,
      jsonb_typeof(e.fields->'appeal_attempt')='object' AND EXISTS (
        SELECT 1 FROM desktop_auto_appeals a WHERE (a.country_code,a.account_id,a.window_id)=(e.country_code,e.id,e.bitbrowser_window_id)
          AND a.state='done'
      ) AS confirmed_appeal_receipt
    FROM email_accounts e JOIN email_imports i ON (i.country_code,i.id)=(e.country_code,e.import_id)
    WHERE e.id=$1 AND e.country_code=$2`, [rowId, country]);
        const windowId = result.rows[0]?.bitbrowser_window_id?.trim();
        if (!windowId)
            throw new Error('该邮箱账号尚未绑定比特浏览器窗口');
        assertDeviceOwner(result.rows[0].bitbrowser_device_id, windowId);
        locks.bind(task.token, rowId, windowId);
        const api = new BitBrowserApi();
        await requireBitBrowserLogin(api);
        if (fieldValue(result.rows[0].fields, 'registration_unregistered_confirmed') === 'true'
            && ['pending', 'failed'].includes(fieldValue(result.rows[0].fields, 'registration_cleanup_state'))) {
            await removeUnregisteredWindow(country, rowId, windowId, task.token);
            publish(country, { type: 'registration-saved', status: '未注册', row: rowId });
            return { outcome: 'unregistered-cleanup' };
        }
        await assignNetwork(task, { row: rowId, windowId }, true);
        await configureWindowNetwork(api, windowId, task.network.pair.socks5);
        const groupId = await resolveImportGroup(database, api, country, result.rows[0].filename);
        await reconcileWindowGroup(api, windowId, groupId);
        await reconcileBrowserProfile(api, windowId, await getBrowserProfilePolicy(country));
        let browserPid = Number(await api.pids(windowId));
        if (!browserPid) {
            await api.open(windowId);
            browserPid = Number(await api.pids(windowId));
        }
        if (!Number.isSafeInteger(browserPid) || browserPid <= 0 || browserPid > 0x7fffffff) {
            throw new Error('已打开绑定窗口，但无法确认比特浏览器进程');
        }
        const focusScript = app.isPackaged
            ? path.join(process.resourcesPath, 'focus-browser-window.ps1')
            : path.join(app.getAppPath(), 'scripts/focus-browser-window.ps1');
        try {
            await runExecutable('powershell.exe', [
                '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
                focusScript, String(browserPid),
            ], { windowsHide: true, timeout: 12000 });
        }
        catch (error) {
            const detail = error && typeof error === 'object' && 'stderr' in error ? String(error.stderr).trim().slice(-1000) : '';
            throw new Error(`已打开绑定窗口，但 Windows 未能将它切到前台${detail ? `：${detail}` : ''}`);
        }
        await dispatch(country, 'registration', { type: 'login', account: {
                row: Number(rowId), windowId, windowSeq: result.rows[0].bitbrowser_window_seq,
                confirmedAppealReceipt: result.rows[0].confirmed_appeal_receipt === true,
                fields: Object.fromEntries(Object.entries(result.rows[0].fields ?? {}).map(([key, value]) => [key, value?.value ?? null])),
            } }, undefined, task);
        // Completion belongs to this child only; another account cannot resolve it.
        if (await task.completion !== 'completed')
            throw new Error(task.error || '登录核查失败，详见该账号执行记录');
        return task.windowRemoved ? { outcome: 'unregistered-cleanup' } : { outcome: 'opened' };
    });
});
countryHandler('bitbrowser:close', async (country, windowId) => {
    const result = await database.query('SELECT id FROM email_accounts WHERE country_code=$1 AND bitbrowser_window_id=$2 AND bitbrowser_device_id=$3', [country, windowId, deviceId]);
    if (!result.rowCount || !worker?.connected)
        throw new Error('窗口不存在或 Worker 不可用');
    return withTask(country, result.rows.map(r => ({ row: r.id, windowId })), 'close', async () => {
        const child = worker;
        const requestId = randomUUID();
        return new Promise((resolve, reject) => {
            const complete = (error) => {
                clearTimeout(timer);
                child.off('message', receive);
                if (error)
                    reject(error);
                else {
                    void reconcileNetworkWindows().catch(console.error);
                    publish(country, { type: 'window-closed', windowId });
                    resolve({ accepted: true });
                }
            };
            const receive = (message) => {
                if (message.type === 'close-result' && message.requestId === requestId) {
                    complete(message.error ? new Error(message.error) : undefined);
                }
            };
            const timer = setTimeout(() => complete(new Error('关闭窗口超时')), 15000);
            child.on('message', receive);
            child.send({ type: 'close', windowId, requestId }, error => { if (error)
                complete(error); });
        });
    });
});
app.on('before-quit', event => {
    if (shutdownComplete)
        return;
    event.preventDefault();
    if (shuttingDown || !allowWindowClose())
        return;
    shuttingDown = true;
    void remoteExecutor?.stop();
    const child = worker;
    worker = null; // Ignore disconnect/message callbacks from this retiring child.
    child?.kill();
    if (tray && !tray.isDestroyed())
        tray.destroy();
    tray = null;
    void (async () => {
        try {
            await wdaRenewal.drain();
            await iosRecovery;
            await Promise.allSettled([...iosCleanupCompletions.values()]);
            await iosTaskOne.drain();
            await Promise.allSettled([...iosJobCompletions.values()]);
            await iosInspection.drain();
            await Promise.all([...activeRuns.values()].map(run => finishRun(run, 'cancelled')));
            await Promise.all([...backgroundReviews]);
        }
        finally {
            await stopIosConnection().catch(error => console.error('iOS connection cleanup failed', error));
            await remoteExecutor?.stop();
            await recorder.stop();
            await database.end();
        }
    })().catch(console.error).finally(() => { shutdownComplete = true; app.quit(); });
});
