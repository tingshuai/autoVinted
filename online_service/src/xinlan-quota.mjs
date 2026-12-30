/**
 * Conservative classification of vendor-owned error fields only.
 * No real MS-helper exhaustion response has been observed yet. These text
 * signatures need to be compared with that response during normal operation.
 * Counters, missing messages and transport failures are not quota evidence.
 */
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const failed = value => plain(value) && (value.success === false || value.ok === false
  || /^(?:failed|failure|error)$/i.test(String(value.status ?? '')));
const text = value => typeof value === 'string' && value.length <= 1024
  ? value.normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/g, '').trim() : '';

function errorFields(value, allowMessage = false, depth = 0) {
  if (!plain(value) || depth > 2) return [];
  const found = [];
  for (const key of ['msg', 'error', 'errorMessage']) {
    if (typeof value[key] === 'string') found.push(text(value[key]));
    else if (key === 'error' && plain(value[key])) found.push(...errorFields(value[key], true, depth + 1));
  }
  if (allowMessage && typeof value.message === 'string') found.push(text(value.message));
  return found.filter(Boolean);
}

function failedResult(value, owner) {
  if (plain(value)) {
    // A message field in an ordinary mailbox/message object is not an error.
    if (failed(value) || value.error || value.errorMessage) return errorFields(value, true);
    return [];
  }
  const candidate = text(value);
  if (!candidate || candidate.includes('||') || /[\r\n]/.test(candidate)
    || /<\/?(?:html|body|p|div|span)\b|\b(?:subject|from|to|content-type|message-id)\s*:/i.test(candidate)) return [];
  // A successful API envelope can wrap a failed operation. Require explicit
  // failure framing rather than scanning an arbitrary returned mail body.
  const framed = /^(?:error|failure|failed|exception)(?:\b|\s*[:：])|^(?:错误|失败|异常)\s*[:：]/i.test(candidate)
    || /^(?:MS\s*(?:邮箱\s*)?辅助(?:\s*插件)?|HTTP\s*API(?:\s*插件)?).{0,60}(?:调用|操作|执行|登录|收信)失败\s*[:：]/i.test(candidate);
  return failed(owner) || framed ? [candidate] : [];
}

function scopeOf(message) {
  const ms = /MS\s*(?:邮箱\s*)?辅助(?:\s*插件)?|微软\s*(?:邮箱\s*)?辅助插件|\b(?:MS|Microsoft)\s+(?:mail\s+)?helper(?:\s+plugin)?\b/i.test(message);
  const httpPlugin = /HTTP\s*API\s*插件|\bHTTP\s+API\s+plugin\b/i.test(message);
  const http = httpPlugin || /HTTP\s*API|\bAPI\s+(?:call|request)\s+(?:quota|credits?)\b/i.test(message);
  if (ms && httpPlugin) return 'unknown';
  if (ms) return 'ms_helper';
  return http ? 'http_api' : 'unknown';
}

function quotaError(message) {
  if (!message) return false;
  // Mailbox storage, polling budgets, rate limits and a negated/resolved error
  // are separate conditions, even when their text contains a word like quota.
  if (/邮箱容量|存储(?:容量|空间)|磁盘空间|mailbox\s+(?:storage|quota)|storage\s+quota|disk\s+(?:space|quota)/i.test(message)
    || /查询次数上限|轮询次数|poll(?:ing)?\s+limit|rate\s+limit|too\s+many\s+requests/i.test(message)
    || /(?:并非|不是|并不是|并未|未出现|未发生|未检测到|已排除).{0,16}(?:额度|配额|余额|次数).{0,8}(?:不足|耗尽|用尽|用完)/.test(message)
    || /(?:额度|配额|余额|次数).{0,8}(?:不足|耗尽|用尽|用完).{0,16}(?:已解除|已解决|已恢复)/.test(message)) return false;
  return /(?:额度|配额|余额|(?:可用|剩余|调用|使用|授权)?次数)\s*(?:已(?:经)?\s*)?(?:不足|不够|耗尽|用尽|用完)/.test(message)
    || /\b(?:insufficient|exhausted|depleted)\s+(?:available\s+)?(?:credits?|quota|balance|calls?)\b/i.test(message)
    || /\b(?:credits?|quota|balance)\s+(?:(?:is|are|has\s+been|have\s+been)\s+)?(?:insufficient|exhausted|depleted|used\s+up)\b/i.test(message);
}

/** Returns a fixed safe UI message; never returns vendor text or credentials. */
export function classifyXinlanQuota(response) {
  if (!plain(response) || Number(response.code) === 5) return null;
  const candidates = response.code !== 0 || failed(response) || response.error || response.errorMessage
    ? errorFields(response) : [];
  if (plain(response.data)) {
    // Nonzero responses and explicit failed objects own their error fields.
    // Do not inspect mail-related fields in an otherwise successful data object.
    if (response.code !== 0 || failed(response.data) || response.data.error || response.data.errorMessage) {
      candidates.push(...errorFields(response.data, failed(response.data)));
    }
    candidates.push(...failedResult(response.data.result, response.data));
  }
  candidates.push(...failedResult(response.result, response));
  const match = candidates.find(quotaError);
  if (!match) return null;
  const scope = scopeOf(match);
  const label = scope === 'ms_helper' ? '心蓝 MS 邮箱辅助插件'
    : scope === 'http_api' ? '心蓝 HTTP API 插件' : '心蓝收信服务';
  return { scope, code: 'XINLAN_QUOTA_EXHAUSTED', message: `${label}额度不足，请充值后继续邮箱验证。` };
}
