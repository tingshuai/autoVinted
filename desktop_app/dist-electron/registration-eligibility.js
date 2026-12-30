export function fieldValue(fields, key) {
    const field = fields[key];
    return (typeof field === 'string' ? field : field?.value ?? '').trim();
}
import { classifyRegistrationRetry } from './registration-retry.js';
// All entry points use the same evidence classification.
export const registrationEligibility = classifyRegistrationRetry;
export function assertRegistrationEligible(fields) {
    const eligibility = registrationEligibility(fields);
    if (eligibility === 'registered')
        throw new Error('该账号已注册（已确认），不得再次注册；请使用“打开”复核');
    if (eligibility === 'review')
        throw new Error('注册结果尚未确认，须先使用“打开”复核，不得重复提交');
}
export async function migrateRegistrationFacts(client) {
    const { rows } = await client.query('SELECT id, country_code, fields FROM email_accounts');
    for (const row of rows) {
        if (registrationEligibility(row.fields ?? {}) !== 'registered' || fieldValue(row.fields ?? {}, 'registration_confirmed') === 'true')
            continue;
        await client.query(`UPDATE email_accounts SET fields=fields || '{"registration_confirmed":{"value":"true"}}'::jsonb WHERE id=$1 AND country_code=$2`, [row.id, row.country_code]);
    }
}
