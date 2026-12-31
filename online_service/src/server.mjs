import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { MAX_BODY_BYTES, encodeValue, queryConfig } from './protocol.mjs';
import { newToken, normalizeUsername, tokenHash, verifyPassword } from './security.mjs';
import { createXinlanService, XinlanError } from './xinlan.mjs';
import { createControlService, ControlError } from './control/service.mjs';
import { createMcpGateway } from './mcp/gateway.mjs';

const TOKEN_MS = 15 * 60 * 1000;
const CONNECTION_IDLE_MS = 30 * 60 * 1000;
const CONNECTION_MAX_MS = 60 * 60 * 1000;
const MAX_CONNECTIONS_PER_USER = 12;
const MAX_QUERIES_PER_MINUTE = 1200;
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const send = (response, status, body) => {
  if (response.destroyed || response.writableEnded) return;
  const bytes = Buffer.from(JSON.stringify(body));
  if (bytes.length > MAX_RESPONSE_BYTES) {
    response.writeHead(413, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    response.end('{"error":"SQL result too large"}');
    return;
  }
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(bytes.length),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  response.end(bytes);
};

async function readJson(request) {
  const contentType = request.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
  if (contentType !== 'application/json') throw new HttpError(415, 'Expected application/json');
  const declared = Number(request.headers['content-length']);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) throw new HttpError(413, 'Request body too large');
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > MAX_BODY_BYTES) throw new HttpError(413, 'Request body too large');
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new HttpError(400, 'Invalid JSON'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new HttpError(400, 'Expected a JSON object');
  return data;
}

function bearer(request) {
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.authorization ?? '');
  if (!match) throw new HttpError(401, 'Authentication required');
  return match[1];
}

function rateLimit(buckets, key, limit, windowMs) {
  const now = Date.now();
  const current = buckets.get(key);
  if (!current || now >= current.resetAt) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return;
  }
  if (++current.count > limit) throw new HttpError(429, 'Too many requests');
}

function sqlError(error) {
  const pgCode = typeof error?.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code) ? error.code : undefined;
  if (pgCode) return new HttpError(pgCode === '23505' ? 409 : 400, error.message, pgCode);
  return error;
}

function configuredMcpOrigins() {
  const raw = process.env.ONLINE_MCP_ADDITIONAL_ORIGINS ?? '[]';
  let additional;
  try { additional = JSON.parse(raw); }
  catch { throw new Error('ONLINE_MCP_ADDITIONAL_ORIGINS must be a JSON array'); }
  if (!Array.isArray(additional) || additional.length > 8) {
    throw new Error('ONLINE_MCP_ADDITIONAL_ORIGINS must contain at most eight HTTPS origins');
  }
  const hosts = new Set();
  return [process.env.ONLINE_PUBLIC_ORIGIN ?? 'https://43.139.54.101', ...additional].map(value => {
    let canonical;
    try { canonical = typeof value === 'string' && value.length <= 2048 ? new URL(value) : null; }
    catch { canonical = null; }
    if (!canonical || canonical.protocol !== 'https:' || !canonical.hostname || canonical.username || canonical.password ||
        canonical.pathname !== '/' || canonical.search || canonical.hash ||
        value !== canonical.origin && value !== `${canonical.origin}/`) {
      throw new Error('MCP origins must be canonical HTTPS origins without credentials, paths, queries or fragments');
    }
    if (hosts.has(canonical.host)) throw new Error('MCP origins must have distinct canonical hosts');
    hosts.add(canonical.host);
    return { origin: canonical.origin, host: canonical.host };
  });
}

export function createOnlineService({ authPool, businessPool, requireHttpsProxy = true, xinlanService }) {
  if (!authPool || !businessPool) throw new Error('Both database pools are required');
  const connections = new Map();
  const queryRates = new Map();
  const xinlan = xinlanService ?? createXinlanService({authPool,businessPool});
  const control = createControlService({authPool,businessPool});
  const origins = configuredMcpOrigins();
  const mcpGateways = new Map();
  try {
    for (const {origin,host} of origins) mcpGateways.set(host,createMcpGateway({authPool,control,origin}));
  } catch (error) {
    void Promise.allSettled([...mcpGateways.values()].map(gateway => gateway.close()));
    throw error;
  }
  const defaultMcp = mcpGateways.get(origins[0].host);
  let refreshingXinlan = false;
  const xinlanRefresh = setInterval(() => {
    if (refreshingXinlan || !xinlan.configured) return;
    refreshingXinlan = true;
    void xinlan.refresh().catch(() => {}).finally(() => { refreshingXinlan = false; });
  }, 60_000);
  xinlanRefresh.unref();

  function releaseConnection(id, entry) {
    connections.delete(id);
    entry.closed = true;
    if (entry.busy || entry.released) return;
    entry.released = true;
    if (entry.onError) entry.client.off?.('error', entry.onError);
    try { entry.client.release(true); } catch { /* The pool may already have discarded a failed socket. */ }
  }

  function expireConnections() {
    const now = Date.now();
    for (const [id, entry] of connections) {
      if (now < entry.idleUntil && now < entry.maxUntil) continue;
      releaseConnection(id, entry); // Closing the socket also rolls back an open transaction.
    }
  }

  const cleanup = setInterval(() => {
    expireConnections();
    const now = Date.now();
    for (const [key, value] of queryRates) if (value.resetAt <= now) queryRates.delete(key);
    void authPool.query('DELETE FROM online_auth_sessions WHERE expires_at < now()').catch(() => {});
  }, 60_000);
  cleanup.unref();

  async function authenticate(request) {
    const hash = tokenHash(bearer(request));
    const { rows: [session] } = await authPool.query(`SELECT s.user_id,u.username
      FROM online_auth_sessions s JOIN online_auth_users u ON u.id=s.user_id
      WHERE s.token_hash=$1 AND s.expires_at>now() AND NOT u.disabled`, [hash]);
    if (!session) throw new HttpError(401, 'Session expired or invalid');
    return session;
  }

  async function handle(request, response) {
    try {
      const url = new URL(request.url, 'http://127.0.0.1');
      const route = url.pathname;
      if (request.method === 'GET' && route === '/api/v1/health') {
        await Promise.all([authPool.query('SELECT 1'), businessPool.query('SELECT 1')]);
        return send(response, 200, { status: 'ok' });
      }
      if (requireHttpsProxy && request.headers['x-forwarded-proto'] !== 'https') {
        throw new HttpError(403, 'HTTPS is required');
      }
      // Nginx must overwrite Host with the configured public authority. Never
      // derive an issuer from an arbitrary Host or X-Forwarded-Host header.
      const host = typeof request.headers.host === 'string' ? request.headers.host.toLowerCase() : '';
      const mcp = mcpGateways.get(host) ?? defaultMcp;
      if(await mcp.handle(request,response,url))return;
      if (request.method === 'POST' && route === '/api/v1/sessions') {
        const body = await readJson(request);
        let username;
        try { username = normalizeUsername(body.username); }
        catch { throw new HttpError(401, 'Invalid credentials'); }
        const { rows: [user] } = await authPool.query(`SELECT id,password_salt,password_hash,disabled
          FROM online_auth_users WHERE username=$1`, [username]);
        const valid = verifyPassword(body.password, user?.password_salt, user?.password_hash);
        if (!valid || !user || user.disabled) throw new HttpError(401, 'Invalid credentials');
        const token = newToken();
        const expiresAt = new Date(Date.now() + TOKEN_MS).toISOString();
        await authPool.query('INSERT INTO online_auth_sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3)',
          [tokenHash(token), user.id, expiresAt]);
        return send(response, 200, { token, expiresAt });
      }

      const user = await authenticate(request);
      if(route.startsWith('/api/v1/control/')) {
        rateLimit(queryRates,'control:'+user.user_id,300,60_000);
        if(request.method!=='POST')throw new HttpError(405,'POST is required');
        const payload=await readJson(request);
        const executor=route.match(/^\/api\/v1\/control\/executor\/([a-z]+)$/);
        if(executor) return send(response,200,await control.executor(user,executor[1],payload));
        // Business tools are exposed through the OAuth-scoped MCP gateway.
        // Desktop sessions can only use the execution protocol here.
        throw new HttpError(404,'Not found');
      }
      if (route.startsWith('/api/v1/xinlan/')) {
        rateLimit(queryRates, 'xinlan:'+user.user_id, 300, 60_000);
        const path=route.slice('/api/v1/xinlan'.length);
        if (request.method === 'GET' && path === '/profiles') return send(response,200,await xinlan.listProfiles());
        if (request.method === 'POST' && path === '/profiles') return send(response,200,await xinlan.saveProfile(await readJson(request)));
        const localIdentity=path.match(/^\/profiles\/([0-9a-f-]{36})\/match-local-client$/i);
        if(localIdentity&&request.method==='POST')return send(response,200,await xinlan.matchLocalClient(localIdentity[1],await readJson(request)));
        const profilePath=path.match(/^\/profiles\/([0-9a-f-]{36})(\/check)?$/i);
        if (profilePath && request.method === 'PATCH' && !profilePath[2]) return send(response,200,await xinlan.saveProfile(await readJson(request),profilePath[1]));
        if (profilePath && request.method === 'POST' && profilePath[2]) return send(response,200,await xinlan.checkProfile(profilePath[1]));
        if (request.method === 'POST' && path === '/tasks') return send(response,200,await xinlan.prepare(user.user_id,await readJson(request)));
        const codePath=path.match(/^\/tasks\/([0-9a-f-]{36})\/code$/i);
        if (request.method === 'POST' && codePath) return send(response,200,await xinlan.code(user.user_id,codePath[1],await readJson(request)));
        throw new HttpError(404,'Not found');
      }
      if (route.startsWith('/api/v1/sql/')) rateLimit(queryRates, user.user_id, MAX_QUERIES_PER_MINUTE, 60_000);
      if (request.method === 'POST' && route === '/api/v1/sessions/refresh') {
        const oldHash = tokenHash(bearer(request));
        const token = newToken();
        const expiresAt = new Date(Date.now() + TOKEN_MS).toISOString();
        const { rowCount } = await authPool.query(`UPDATE online_auth_sessions
          SET token_hash=$2,expires_at=$3 WHERE token_hash=$1 AND expires_at>now()`,
          [oldHash, tokenHash(token), expiresAt]);
        if (!rowCount) throw new HttpError(401, 'Session expired or invalid');
        return send(response, 200, { token, expiresAt });
      }
      if (request.method === 'DELETE' && route === '/api/v1/sessions/current') {
        await authPool.query('DELETE FROM online_auth_sessions WHERE token_hash=$1', [tokenHash(bearer(request))]);
        for (const [id, entry] of connections) {
          if (entry.userId !== user.user_id) continue;
          releaseConnection(id, entry);
        }
        return send(response, 200, { revoked: true });
      }
      if (request.method === 'POST' && route === '/api/v1/sql/connections') {
        if ([...connections.values()].filter(entry => entry.userId === user.user_id).length >= MAX_CONNECTIONS_PER_USER) {
          throw new HttpError(429, 'Too many open SQL connections');
        }
        const client = await businessPool.connect();
        const connectionId = randomUUID();
        const now = Date.now();
        const entry = { client, userId: user.user_id, busy: 0, closed: false, released: false,
          idleUntil: now + CONNECTION_IDLE_MS, maxUntil: now + CONNECTION_MAX_MS };
        entry.onError = () => releaseConnection(connectionId, entry);
        client.on?.('error', entry.onError);
        connections.set(connectionId, entry);
        return send(response, 200, { connectionId });
      }
      const connectionPath = route.match(/^\/api\/v1\/sql\/connections\/([0-9a-f-]{36})$/);
      if (request.method === 'DELETE' && connectionPath) {
        const entry = connections.get(connectionPath[1]);
        if (!entry || entry.userId !== user.user_id) throw new HttpError(404, 'SQL connection not found');
        releaseConnection(connectionPath[1], entry);
        return send(response, 200, { released: true });
      }
      if (request.method === 'POST' && route === '/api/v1/sql/query') {
        const body = await readJson(request);
        let config;
        try { config = queryConfig(body.sql, body.values); }
        catch (error) { throw new HttpError(400, error.message); }
        let entry;
        if (body.connectionId !== undefined) {
          if (typeof body.connectionId !== 'string') throw new HttpError(400, 'Invalid SQL connection');
          entry = connections.get(body.connectionId);
          if (!entry || entry.userId !== user.user_id || Date.now() >= entry.idleUntil || Date.now() >= entry.maxUntil) {
            if (entry) releaseConnection(body.connectionId, entry);
            throw new HttpError(404, 'SQL connection not found');
          }
          entry.idleUntil = Date.now() + CONNECTION_IDLE_MS;
        }
        let result;
        if (entry) entry.busy++;
        try { result = await (entry?.client ?? businessPool).query(config); }
        catch (error) { throw sqlError(error); }
        finally {
          if (entry) {
            entry.busy--;
            if (entry.closed && !entry.busy) releaseConnection(body.connectionId, entry);
          }
        }
        return send(response, 200, { rows: result.rows.map(encodeValue), rowCount: result.rowCount });
      }
      throw new HttpError(404, 'Not found');
    } catch (error) {
      const known = error instanceof HttpError || error instanceof XinlanError || error instanceof ControlError;
      const status = known ? error.status : 503;
      send(response, status, { error: known ? error.message : 'Service unavailable',
        ...(known && error.code ? { code: error.code } : {}),
        ...(error instanceof XinlanError&&error.code==='XINLAN_QUOTA_EXHAUSTED'&&error.quotaScope?{quotaScope:error.quotaScope}:{}) });
    }
  }

  const server = http.createServer((request, response) => void handle(request, response));
  server.requestTimeout = 60_000;
  server.headersTimeout = 15_000;
  return {
    server,
    async close() {
      clearInterval(cleanup);
      clearInterval(xinlanRefresh);
      await Promise.allSettled([...mcpGateways.values()].map(gateway => gateway.close()));
      for (const [id, entry] of connections) releaseConnection(id, entry);
      await new Promise(resolve => server.close(resolve));
      await Promise.all([authPool.end(), businessPool.end()]);
    },
  };
}
