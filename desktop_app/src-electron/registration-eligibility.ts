type Fields = Record<string, { value?: string | null } | string | null | undefined>;

export function fieldValue(fields: Fields, key: string): string {
  const field = fields[key];
  return (typeof field === 'string' ? field : field?.value ?? '').trim();
}

// Legacy evidence is interpreted here once; action buttons must not own status lists.
const registeredLegacyStatuses = new Set(['已注册', '已封禁', '正常', '复查正常', '已申诉', '未核实', '待验证邮箱', '验证邮箱失败', '待验证手机号', '待验证身份ID', '待验手机']);
export function registrationEligibility(fields: Fields = {}): 'registered' | 'review' | 'eligible' {
  if (fieldValue(fields, 'registration_confirmed') === 'true'
    || registeredLegacyStatuses.has(fieldValue(fields, 'shop_status'))) return 'registered';
  if (['registration_submitted_at', 'registration_attempt', 'registration_password_attempt', 'shop_name', 'shop_password', 'registration_date']
    .some(key => Boolean(fieldValue(fields, key)))) return 'review';
  // Unknown and future states fail closed until their meaning is established.
  return ['未注册', '注册失败'].includes(fieldValue(fields, 'shop_status')) ? 'eligible' : 'review';
}

export function assertRegistrationEligible(fields: Fields) {
  const eligibility = registrationEligibility(fields);
  if (eligibility === 'registered') throw new Error('该账号已注册（已确认），不得再次注册；请使用“打开”复核');
  if (eligibility === 'review') throw new Error('注册结果尚未确认，须先使用“打开”复核，不得重复提交');
}

export async function migrateRegistrationFacts(client: { query: (sql: string, values?: unknown[]) => Promise<any> }) {
  const { rows } = await client.query('SELECT id, country_code, fields FROM email_accounts');
  for (const row of rows) {
    if (registrationEligibility(row.fields ?? {}) !== 'registered' || fieldValue(row.fields ?? {}, 'registration_confirmed') === 'true') continue;
    await client.query(`UPDATE email_accounts SET fields=fields || '{"registration_confirmed":{"value":"true"}}'::jsonb WHERE id=$1 AND country_code=$2`, [row.id, row.country_code]);
  }
}
