import { setTimeout as delay } from 'node:timers/promises';
import { BhMailerApi, parseMailboxOAuth } from './bhmailer-api.js';
import { assignXinlanSourceGroup } from './xinlan-groups.js';
async function readInventory(api) {
    try {
        return await api.accountEmails();
    }
    catch (error) {
        for (let attempt = 0; attempt < 5; attempt++) {
            await delay(2000);
            try {
                return await api.accountEmails();
            }
            catch { /* Allow the client to sign in. */ }
        }
        throw error;
    }
}
export async function syncStoredXinlanAccounts(database, country, accounts, sourceGroup, onInventory) {
    const verifier = await database.connect();
    try {
        await verifier.query('SELECT pg_advisory_lock(631292702)');
        const receipt = await syncXinlanInventory(accounts);
        if (receipt.confirmed.length || receipt.absent.length) {
            await verifier.query(`UPDATE email_accounts SET xinlan_inventory_confirmed=lower(trim(email))=ANY($2::text[])
        WHERE country_code=$1 AND lower(trim(email))=ANY($3::text[])`, [country, receipt.confirmed, [...receipt.confirmed, ...receipt.absent]]);
        }
        onInventory?.(receipt);
        let groupVerified = 0;
        let groupError;
        let groupMembers;
        if (sourceGroup && receipt.confirmed.length) {
            try {
                const group = await assignXinlanSourceGroup(receipt.confirmed, sourceGroup.name);
                await verifier.query(`UPDATE email_accounts SET xinlan_verified_group=$1
          WHERE country_code=$2 AND import_id=$3 AND lower(trim(email))=ANY($4::text[])`, [group.name, country, sourceGroup.importId, receipt.confirmed]);
                groupVerified = group.verified;
                groupMembers = group.members;
            }
            catch (error) {
                groupError = error instanceof Error ? error.message : '心蓝分组同步失败';
            }
        }
        return { ...receipt, groupVerified, groupError, groupMembers };
    }
    finally {
        try {
            await verifier.query('SELECT pg_advisory_unlock(631292702)');
        }
        finally {
            verifier.release();
        }
    }
}
export async function syncXinlanInventory(accounts) {
    const confirmed = [];
    const absent = [];
    const api = BhMailerApi.fromEnv();
    if (!api)
        return { confirmed, absent, error: '未配置心蓝 API。' };
    let inventory;
    try {
        inventory = await readInventory(api);
    }
    catch {
        return { confirmed, absent, error: '无法读取心蓝账号清单，请检查客户端和 API 连接。' };
    }
    const attempted = [];
    for (const account of accounts) {
        const email = account.shop_email.value.trim().toLowerCase();
        if (inventory.has(email)) {
            confirmed.push(email);
            continue;
        }
        const pass = account.shop_email_password.value || undefined;
        const oauth = parseMailboxOAuth(account.login_credentials.value);
        if (!pass && !oauth.refreshtoken) {
            absent.push(email);
            continue;
        }
        attempted.push(email);
        try {
            await api.setAccount({ email, pass, ...oauth, tfakey: account.two_factor_auth.value || undefined,
                proofemail: account.recovery_email.value || undefined });
        }
        catch { /* A lost write response still requires inventory read-back. */ }
    }
    if (attempted.length) {
        try {
            inventory = await api.accountEmails();
        }
        catch {
            return { confirmed, absent, error: '写入后未能读回心蓝账号清单。' };
        }
        for (const email of attempted)
            (inventory.has(email) ? confirmed : absent).push(email);
    }
    return { confirmed, absent, error: absent.length ? `另有 ${absent.length} 个邮箱未导入，请检查邮箱凭据和心蓝授权。` : undefined };
}
