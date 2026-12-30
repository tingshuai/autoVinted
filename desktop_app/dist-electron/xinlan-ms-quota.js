/** Shared bit/iOS quota judgement; never opens or changes the Xinlan client. */
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
const execute = promisify(execFile);
export const XINLAN_QUOTA_CODE = 'XINLAN_QUOTA_EXHAUSTED';
export const isXinlanQuotaError = (error) => error instanceof Error && error.code === XINLAN_QUOTA_CODE;
export function isExhaustedMsObservation(value) {
    const item = value;
    const age = Date.now() - Date.parse(item?.observedAtUtc ?? '');
    return !!item && item.source === 'live-ms-plugin-controls' && (item.enabled === true || item.enabled === null) && item.changedControls === 0
        && Number.isSafeInteger(item.total) && item.total > 0 && item.remaining === 0
        && Number.isSafeInteger(item.pid) && item.pid > 0 && /^[a-f\d]{64}$/.test(item.uidHash ?? '')
        && Number.isFinite(age) && age >= -5000 && age <= 15000;
}
export async function readExistingMsQuota() {
    if (process.platform !== 'win32')
        return null;
    try {
        const { nativeScripts, nativeUiPython } = await import('./windows-clients.js');
        const { stdout } = await execute(nativeUiPython(), ['-X', 'utf8', '-B', path.join(nativeScripts, 'xinlan-ms-quota-read.py')], { windowsHide: true, timeout: 5000, maxBuffer: 4000 });
        const value = JSON.parse(stdout);
        return isExhaustedMsObservation(value) ? value : null;
    }
    catch {
        return null;
    }
}
export async function matchedMsQuotaError(service, profileId, observation) {
    if (!isExhaustedMsObservation(observation))
        return null;
    const match = await service.xinlanRequest(`/xinlan/profiles/${encodeURIComponent(profileId)}/match-local-client`, 'POST', { uidHash: observation.uidHash }).catch(() => null);
    if (match?.matched !== true)
        return null;
    return Object.assign(new Error('心蓝 MS 邮箱辅助插件额度不足（剩余 0 次），本次未取得新验证码，请充值后继续。'), { code: 'XINLAN_QUOTA_EXHAUSTED', quotaScope: 'ms_helper', quotaObservation: { source: observation.source,
            total: observation.total, remaining: 0, enabled: observation.enabled, pid: observation.pid, observedAtUtc: observation.observedAtUtc,
            sharedClientMatched: true, changedControls: 0 } });
}
