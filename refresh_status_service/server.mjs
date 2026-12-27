import { createHash, timingSafeEqual } from 'node:crypto';

const ROUTE = '/api/v1/ios-refresh-status';
const SERVICE = 'autovinted-ios-refresh-status-v1';
const COUNTRIES = new Set(['GB', 'US', 'FR', 'DE', 'IT', 'ES', 'NL', 'BE', 'PL', 'PT']);
const STATES = new Set(['available', 'busy', 'cooldown', 'pending']);
const CHECK_STATES = new Set(['pending', 'verified', 'not-sent', 'inspected']);
const MAX_BODY = 262144;
const STALE_MS = 45000;

class StatusError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function digest(value) {
  return createHash('sha256').update(value).digest();
}

function configurePublishers(clients) {
  if (!Array.isArray(clients) || clients.length === 0) throw new Error('Supply an iOS refresh status publisher list');
  const publishers = new Map();
  const keys = new Set();
  for (const entry of clients) {
    const { id, token } = entry ?? {};
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,40}$/.test(id) || publishers.has(id) ||
        typeof token !== 'string' || !/^[a-zA-Z0-9_-]{32,160}$/.test(token) || keys.has(token)) {
      throw new Error('Each status publisher needs a unique name and a unique secret');
    }
    keys.add(token);
    publishers.set(id, digest(token));
  }
  return publishers;
}

export async function verifyDatabase(pool) {
  const { rows: [tables] } = await pool.query(`SELECT
    to_regclass('public.ios_refresh_status') AS status_table,
    to_regclass('public.email_accounts') IS NOT NULL
      OR to_regclass('public.desktop_network_refresh_results') IS NOT NULL AS legacy_database`);
  if (!tables.status_table || tables.legacy_database) {
    throw new Error('Initialize a separate AutoVinted-iOS refresh status database');
  }
}

function send(response, status, payload) {
  if (response.destroyed || response.writableEnded) return;
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  response.end(body);
}

async function readSnapshot(request) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new StatusError(415, 'Expected JSON');
  }
  let length = 0;
  const chunks = [];
  for await (const chunk of request) {
    length += chunk.length;
    if (length > MAX_BODY) throw new StatusError(413, 'Snapshot too large');
    chunks.push(chunk);
  }
  let snapshot;
  try {
    snapshot = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new StatusError(400, 'Invalid JSON');
  }
  if (!snapshot || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 1 ||
      !Array.isArray(snapshot.links) || snapshot.links.length > 1000) {
    throw new StatusError(400, 'Invalid status revision or links');
  }
  const seen = new Set();
  const links = snapshot.links.map(link => {
    const { id, country, state, remainingSeconds, lastCheck } = link ?? {};
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id) || seen.has(id) ||
        !COUNTRIES.has(country) || !STATES.has(state) || !Number.isSafeInteger(remainingSeconds) ||
        (state === 'cooldown' ? remainingSeconds < 1 || remainingSeconds > 604800 : remainingSeconds !== 0)) {
      throw new StatusError(400, 'Invalid link status');
    }
    seen.add(id);
    if (lastCheck === undefined) return { id, country, state, remainingSeconds };
    const { status, at } = lastCheck ?? {};
    if (!CHECK_STATES.has(status) || !Number.isSafeInteger(at) || at < 1 || at > 253402300799) {
      throw new StatusError(400, 'Invalid last refresh check');
    }
    return { id, country, state, remainingSeconds, lastCheck: { status, at } };
  });
  return { revision: snapshot.revision, links };
}

async function listStatuses(pool, publishers) {
  const { rows } = await pool.query(`SELECT publisher, revision, links, observed_at,
    round(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS server_ms
    FROM public.ios_refresh_status WHERE publisher=ANY($1::text[]) ORDER BY publisher`, [[...publishers]]);
  return rows.flatMap(row => {
    const observedAt = row.observed_at.toISOString();
    const ageMs = Math.max(0, Number(row.server_ms) - row.observed_at.getTime());
    return row.links.map(link => {
      const left = Math.max(0, link.remainingSeconds - Math.floor(ageMs / 1000));
      const stale = ageMs >= STALE_MS;
      const state = link.state === 'cooldown' && !left ? 'available' : link.state;
      return { id: link.id, country: link.country, publisher: row.publisher, observedAt, stale,
               state: stale && state !== 'pending' ? 'unknown' : state, remainingSeconds: stale ? 0 : left,
               lastCheck: link.lastCheck };
    });
  });
}

export function createStatusHandler({ pool, clients }) {
  const publishers = configurePublishers(clients);
  return async (request, response) => {
    try {
      if (request.url !== ROUTE || !['GET', 'PUT'].includes(request.method)) {
        throw new StatusError(404, 'Unknown iOS refresh status route');
      }
      if (!request.socket.encrypted && request.headers['x-forwarded-proto'] !== 'https') {
        throw new StatusError(403, 'HTTPS required');
      }
      const token = /^Bearer ([a-zA-Z0-9_-]{32,160})$/.exec(request.headers.authorization ?? '')?.[1];
      if (!token) throw new StatusError(401, 'Publisher authorization required');
      const hash = digest(token);
      const publisher = [...publishers].find(([, key]) => timingSafeEqual(hash, key))?.[0];
      if (!publisher) throw new StatusError(401, 'Invalid publisher authorization');
      if (request.method === 'PUT') {
        const { revision, links } = await readSnapshot(request);
        const change = await pool.query(`INSERT INTO public.ios_refresh_status (publisher,revision,links)
          VALUES ($1,$2,$3::jsonb) ON CONFLICT (publisher) DO UPDATE
          SET revision=EXCLUDED.revision,links=EXCLUDED.links,observed_at=clock_timestamp()
          WHERE public.ios_refresh_status.revision < EXCLUDED.revision`, [publisher, revision, JSON.stringify(links)]);
        if (!change.rowCount) throw new StatusError(409, 'Status revision is out of date');
      }
      const links = await listStatuses(pool, publishers.keys());
      send(response, 200, { service: SERVICE, publisher, links });
    } catch (error) {
      if (error instanceof StatusError) send(response, error.status, {error:error.message});
      else send(response, 503, {error:'iOS refresh status database is unavailable'});
    }
  };
}
