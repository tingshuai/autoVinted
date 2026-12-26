export const MAX_SQL_BYTES = 131072;
export const MAX_BODY_BYTES = 16777216;
const allowedFirstWords = new Set(['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'WITH', 'BEGIN', 'COMMIT', 'ROLLBACK', 'SAVEPOINT', 'RELEASE']);

export function validateSql(input) {
  if (typeof input !== 'string' || !input.trim() || Buffer.byteLength(input) > MAX_SQL_BYTES || input.includes('\0')) {
    throw new Error('Invalid SQL statement');
  }
  // PostgreSQL's extended protocol rejects multiple statements, including
  // statements hidden by SQL comments or quoted strings.
  const first = input.trimStart().match(/^([a-z]+)/i)?.[1]?.toUpperCase();
  if (!allowedFirstWords.has(first)) throw new Error('SQL statement is not permitted');
  return input;
}

export function decodeValues(values) {
  if (values === undefined) return [];
  if (!Array.isArray(values) || values.length > 256) throw new Error('Invalid SQL parameters');
  return values.map(value => {
    if (value && typeof value === 'object' && !Array.isArray(value) && value.__autovintedType === 'bytea') {
      if (typeof value.base64 !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value.base64)) {
        throw new Error('Invalid bytea parameter');
      }
      return Buffer.from(value.base64, 'base64');
    }
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Invalid SQL parameter');
    if (value && typeof value === 'object' && !Array.isArray(value) && Object.hasOwn(value, '__autovintedType')) {
      throw new Error('Invalid SQL parameter type');
    }
    return value;
  });
}

export function encodeValue(value) {
  if (Buffer.isBuffer(value)) return { __autovintedType: 'bytea', base64: value.toString('base64') };
  if (value instanceof Date) return { __autovintedType: 'date', value: value.toISOString() };
  if (Array.isArray(value)) return value.map(encodeValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, encodeValue(item)]));
  }
  return value;
}

export function queryConfig(sql, values) {
  return { text: validateSql(sql), values: decodeValues(values), queryMode: 'extended' };
}
