import { createHash } from 'node:crypto';
import { parseSocks5Config } from './adapters.js';
export const LEGACY_DEVICE_ID = 'legacy-local';
export const emptyPair = { refreshUrl: '', socks5: '', intervalMinutes: 5 };
export const isCompletePair = (pair) => Boolean(pair.refreshUrl && pair.socks5);
export function normalizeNetworkPairs(input) {
    if (!Array.isArray(input) || !input.length)
        throw new Error('至少保留一对网络配置');
    const keys = new Set();
    return input.map(entry => {
        const pair = { refreshUrl: entry.refreshUrl.trim(), socks5: entry.socks5.trim(), intervalMinutes: entry.intervalMinutes };
        if (!Number.isSafeInteger(pair.intervalMinutes) || pair.intervalMinutes < 1 || pair.intervalMinutes > 1440) {
            throw new Error('刷新间隔须为 1 到 1440 分钟的整数');
        }
        if (pair.refreshUrl) {
            const url = URL.parse(pair.refreshUrl);
            if (!url || url.username || url.password || url.hash || !(url.protocol === 'https:' ||
                (url.protocol === 'http:' && /^\/r\/[a-z\d_-]+$/i.test(url.pathname) && !url.search))) {
                throw new Error('刷新链接须为有效的 HTTPS 链接或指定格式的 HTTP 刷新入口');
            }
            pair.refreshUrl = url.href;
        }
        if (pair.socks5)
            parseSocks5Config(pair.socks5);
        if (isCompletePair(pair)) {
            const key = networkPairKey(pair);
            if (keys.has(key))
                throw new Error('不能重复保存同一对刷新链接和 SOCKS5');
            keys.add(key);
        }
        return pair;
    });
}
export function networkPairKey(pair) {
    const url = new URL(pair.refreshUrl);
    url.searchParams.sort();
    const proxy = parseSocks5Config(pair.socks5);
    proxy.host = proxy.host.toLowerCase();
    return createHash('sha256').update(JSON.stringify([url.href, proxy])).digest('hex');
}
/** A different refresh URL must not disguise use of the same proxy (or vice versa). */
export function networkResourceKeys(pair) {
    const url = new URL(pair.refreshUrl);
    url.searchParams.sort();
    const proxy = parseSocks5Config(pair.socks5);
    proxy.host = proxy.host.toLowerCase();
    return ['refresh:' + createHash('sha256').update(url.href).digest('hex'),
        'proxy:' + createHash('sha256').update(JSON.stringify(proxy)).digest('hex')];
}
export async function initializeNetworkConfig(db) {
    await db.query(`ALTER TABLE country_config ADD COLUMN IF NOT EXISTS network_pairs JSONB;
    ALTER TABLE email_accounts ADD COLUMN IF NOT EXISTS registration_network_pair_key TEXT;
    ALTER TABLE email_accounts ADD COLUMN IF NOT EXISTS bitbrowser_device_id TEXT;
    UPDATE email_accounts SET bitbrowser_device_id='legacy-local'
      WHERE bitbrowser_window_id IS NOT NULL AND bitbrowser_device_id IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS email_accounts_device_window_unique
      ON email_accounts(bitbrowser_device_id,bitbrowser_window_id)
      WHERE bitbrowser_device_id IS NOT NULL AND bitbrowser_window_id IS NOT NULL;
    UPDATE country_config SET network_pairs=jsonb_build_array(jsonb_build_object(
      'refreshUrl',refresh_url,'socks5',socks5,'intervalMinutes',5)) WHERE network_pairs IS NULL;
    CREATE TABLE IF NOT EXISTS desktop_network_windows (
      pair_key TEXT PRIMARY KEY, country_code TEXT NOT NULL REFERENCES countries(code),
      account_id BIGINT NOT NULL, window_id TEXT UNIQUE, run_token UUID NOT NULL,
      owner_pid INTEGER NOT NULL, keep_open BOOLEAN NOT NULL,
      UNIQUE(country_code,account_id)
    );
    ALTER TABLE desktop_network_windows ADD COLUMN IF NOT EXISTS retain_until TIMESTAMPTZ;
    ALTER TABLE desktop_network_windows ADD COLUMN IF NOT EXISTS device_id TEXT;
    ALTER TABLE desktop_network_windows ADD COLUMN IF NOT EXISTS window_observation JSONB;
    UPDATE desktop_network_windows SET device_id='legacy-local' WHERE device_id IS NULL;
    ALTER TABLE desktop_network_windows ALTER COLUMN device_id SET NOT NULL;
    ALTER TABLE desktop_network_windows DROP CONSTRAINT IF EXISTS desktop_network_windows_window_id_key;
    CREATE UNIQUE INDEX IF NOT EXISTS desktop_network_windows_device_window_unique
      ON desktop_network_windows(device_id,window_id) WHERE window_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS desktop_network_refreshes (
      pair_key TEXT PRIMARY KEY, ready_at TIMESTAMPTZ NOT NULL
    );
    CREATE TABLE IF NOT EXISTS desktop_network_refresh_results (
      country_code TEXT NOT NULL REFERENCES countries(code), pair_key TEXT NOT NULL,
      event JSONB NOT NULL, PRIMARY KEY (country_code,pair_key)
    )`);
}
export async function getNetworkPairs(db, country) {
    const result = await db.query('SELECT network_pairs FROM country_config WHERE country_code=$1', [country]);
    return result.rows[0]?.network_pairs ?? [{ ...emptyPair }];
}
export async function saveNetworkPairs(db, country, input) {
    const pairs = normalizeNetworkPairs(input);
    const [first] = pairs;
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(631292702)');
        const { rows } = await client.query('SELECT pair_key FROM desktop_network_windows WHERE country_code=$1', [country]);
        const { rows: iosRows } = await client.query("SELECT pair_key FROM desktop_ios_jobs WHERE country_code=$1 AND (status='running' OR network_state<>'released')", [country]);
        const keys = new Set(pairs.filter(isCompletePair).map(networkPairKey));
        if ([...rows, ...iosRows].some(row => !keys.has(row.pair_key)))
            throw new Error('请先结束正在使用该配置的窗口或 iOS 任务，再删除或修改该配置');
        await client.query(`INSERT INTO country_config(country_code,refresh_url,socks5,network_pairs) VALUES ($1,$2,$3,$4)
      ON CONFLICT(country_code) DO UPDATE SET refresh_url=excluded.refresh_url,socks5=excluded.socks5,
        network_pairs=excluded.network_pairs`, [country, first.refreshUrl, first.socks5, JSON.stringify(pairs)]);
        await client.query('COMMIT');
    }
    catch (error) {
        await client.query('ROLLBACK');
        throw error;
    }
    finally {
        client.release();
    }
    return pairs;
}
export class NoNetworkPair extends Error {
    constructor(fixed = false) {
        super(fixed ? '该账号原有的网络配置对正在使用，请等待释放后重试' : '没有空闲的刷新链接和 SOCKS5 配置');
    }
}
export async function bindRegistrationNetwork(db, country, accountId, windowId, token, deviceId = LEGACY_DEVICE_ID) {
    const result = await db.query(`UPDATE email_accounts a SET registration_network_pair_key=n.pair_key
    FROM desktop_network_windows n
    WHERE a.country_code=$1 AND a.id=$2 AND a.bitbrowser_window_id=$3
      AND n.country_code=a.country_code AND n.account_id=a.id AND n.window_id=a.bitbrowser_window_id
      AND n.run_token=$4 AND n.device_id=$5
      AND (a.bitbrowser_device_id=$5 OR ($5='legacy-local' AND a.bitbrowser_device_id IS NULL))
      AND (a.registration_network_pair_key IS NULL OR a.registration_network_pair_key=n.pair_key)`, [country, accountId, windowId, token, deviceId]);
    if (!result.rowCount)
        throw new Error('无法确认注册窗口使用的网络配置对，已停止提交');
}
export async function reserveNetworkPair(db, country, accountId, windowId, token, keepOpen, existingPairKey, historicalPairKey, deviceId = LEGACY_DEVICE_ID) {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(631292702)');
        const configuredPairs = await getNetworkPairs(client, country);
        const pairs = configuredPairs.filter(isCompletePair);
        const { rows: [account] } = await client.query('SELECT registration_network_pair_key,bitbrowser_window_id,bitbrowser_device_id FROM email_accounts WHERE country_code=$1 AND id=$2', [country, accountId]);
        if (account?.bitbrowser_device_id && account.bitbrowser_device_id !== deviceId) {
            throw new Error('该账号绑定在另一台设备的比特浏览器窗口，不能在本机打开');
        }
        if (deviceId !== LEGACY_DEVICE_ID && account?.bitbrowser_window_id && account.bitbrowser_device_id !== deviceId) {
            throw new Error('历史窗口尚未核实设备归属，不能在本机打开');
        }
        if (account?.bitbrowser_window_id && account.bitbrowser_window_id !== windowId) {
            throw new Error('账号绑定的比特浏览器窗口与本次请求不一致');
        }
        const boundKey = account?.registration_network_pair_key;
        if (boundKey && !pairs.some(pair => networkPairKey(pair) === boundKey)) {
            throw new Error('该账号注册时绑定的网络配置对已不在系统配置中，请恢复原配置对');
        }
        const requiredKey = boundKey ?? historicalPairKey ?? existingPairKey;
        const { rows } = await client.query('SELECT * FROM desktop_network_windows');
        const { rows: iosRows } = await client.query("SELECT pair_key,resource_keys FROM desktop_ios_jobs WHERE status='running' OR network_state<>'released'");
        const iosKeys = new Set(iosRows.map(row => row.pair_key));
        const occupiedByAccount = rows.find(row => row.country_code === country && String(row.account_id) === String(accountId));
        if (occupiedByAccount && occupiedByAccount.device_id !== deviceId) {
            throw new Error('该账号的网络配置由另一台设备占用');
        }
        const own = occupiedByAccount;
        const pair = own
            ? pairs.find(pair => networkPairKey(pair) === own.pair_key && (!requiredKey || own.pair_key === requiredKey))
            : pairs.find(pair => {
                const key = networkPairKey(pair);
                const resources = networkResourceKeys(pair);
                return (!requiredKey || requiredKey === key) && !rows.some(row => row.pair_key === key ||
                    row.resource_keys?.some((resource) => resources.includes(resource))) && !iosKeys.has(key) &&
                    !iosRows.some(row => row.resource_keys?.some((resource) => resources.includes(resource)));
            });
        if (!pair || (own && (own.window_id !== windowId || own.owner_pid !== 0)))
            throw new NoNetworkPair(!!(boundKey ?? historicalPairKey));
        const key = networkPairKey(pair);
        await client.query(`INSERT INTO desktop_network_windows(pair_key,country_code,account_id,window_id,run_token,owner_pid,keep_open,device_id,resource_keys)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
      ON CONFLICT(pair_key) DO UPDATE SET run_token=excluded.run_token,owner_pid=excluded.owner_pid,keep_open=excluded.keep_open,
        resource_keys=excluded.resource_keys`, [key, country, accountId, windowId ?? null, token, process.pid, keepOpen || !!own?.keep_open || !!existingPairKey, deviceId, networkResourceKeys(pair)]);
        await client.query('COMMIT');
        return { pair, key, pairRow: configuredPairs.indexOf(pair) + 1, reusedOpenWindow: !!own || !!existingPairKey };
    }
    catch (error) {
        await client.query('ROLLBACK');
        throw error;
    }
    finally {
        client.release();
    }
}
