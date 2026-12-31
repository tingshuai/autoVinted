export class OAuthError extends Error {
  constructor(status, code, message = code) { super(message); this.status = status; this.code = code; }
}

export function json(response, status, value, headers = {}) {
  if (response.headersSent || response.destroyed || response.writableEnded) return;
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers });
  response.end(JSON.stringify(value));
}

export async function body(request, expected, maxBytes = 16_384) {
  const type = String(request.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (type !== expected) throw new OAuthError(415, 'invalid_request', 'Unsupported content type');
  if (Number(request.headers['content-length']) > maxBytes) throw new OAuthError(413, 'invalid_request', 'Request too large');
  const chunks = []; let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw new OAuthError(413, 'invalid_request', 'Request too large');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (expected === 'application/json') {
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
      return parsed;
    } catch { throw new OAuthError(400, 'invalid_request', 'Invalid JSON object'); }
  }
  const params = new URLSearchParams(raw), result = {};
  for (const [key, value] of params) {
    if (Object.hasOwn(result, key)) throw new OAuthError(400, 'invalid_request', 'Duplicate parameter');
    Object.defineProperty(result, key, { value, enumerable: true });
  }
  return result;
}

export function rateLimiter() {
  const buckets = new Map();
  return (key, limit, milliseconds = 60_000) => {
    const now = Date.now();
    if (buckets.size > 4096) for (const [id, entry] of buckets) if (entry.until <= now) buckets.delete(id);
    const entry = buckets.get(key);
    if (!entry || entry.until <= now) {
      if (buckets.size > 8192) throw new OAuthError(429, 'temporarily_unavailable');
      buckets.set(key, { count: 1, until: now + milliseconds }); return;
    }
    if (++entry.count > limit) throw new OAuthError(429, 'temporarily_unavailable');
  };
}

export const escapeHtml = value => String(value).replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
