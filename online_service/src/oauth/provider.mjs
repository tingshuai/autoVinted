import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { newToken, tokenHash, normalizeUsername, verifyPassword } from '../security.mjs';
import { OAuthError, body, escapeHtml, json, rateLimiter } from './http.mjs';

const READ = 'autovinted:read', CONTROL = 'autovinted:control';
const COOKIE = '__Host-autovinted-mcp-';
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const cookieName = requestToken => COOKIE + requestToken;
const cookieHeader = (value, requestToken) => `${cookieName(requestToken)}=${value}; Path=/; Max-Age=600; Secure; HttpOnly; SameSite=Lax`;
const authorizationCsrf = (browser, requestToken) => createHmac('sha256', browser).update(requestToken).digest('base64url');
function browserCookie(request, requestToken) {
  const prefix = cookieName(requestToken) + '=';
  return String(request.headers.cookie ?? '').split(';').map(part => part.trim())
    .find(part => part.startsWith(prefix))?.slice(prefix.length);
}

function sameSecret(left, right) {
  return timingSafeEqual(createHash('sha256').update(left).digest(), createHash('sha256').update(right).digest());
}
function scopes(value = READ) {
  const result = [...new Set(String(value).split(/\s+/).filter(Boolean))];
  if (!result.length || result.some(scope => ![READ, CONTROL].includes(scope))) throw new OAuthError(400, 'invalid_scope');
  if (!result.includes(READ)) result.unshift(READ);
  return result.join(' ');
}
function parameter(params, key, max = 2048) {
  if (params instanceof URLSearchParams && params.getAll(key).length > 1) throw new OAuthError(400, 'invalid_request');
  const value = params instanceof URLSearchParams ? params.get(key) : params[key];
  if (typeof value !== 'string' || !value || value.length > max) throw new OAuthError(400, 'invalid_request');
  return value;
}
function rejectAuthorization(reason, description) {
  const error = new OAuthError(403, 'access_denied', description);
  error.reason = reason;
  throw error;
}
function authorizationPage(response, fields, error = '') {
  const control = fields.scope.split(' ').includes(CONTROL);
  const hidden = ['request', 'csrf'].map(key => `<input type="hidden" name="${key}" value="${escapeHtml(fields[key])}">`).join('');
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>连接 AutoVinted</title><style>body{font:16px/1.6 system-ui,sans-serif;max-width:480px;margin:48px auto;padding:20px;color:#17212b}input,button{font:inherit;box-sizing:border-box}input[type=text],input[type=password]{width:100%;padding:10px;margin:4px 0 16px}button{padding:10px 18px;margin:16px 8px 0 0}label{display:block}small{font-size:13px}.error{color:#b42318}</style><h1>连接 AutoVinted</h1><p>登录 AutoVinted 线上账号，将此账号的业务权限授予 ChatGPT。</p><p>查询范围：账号、执行电脑、资源摘要、批次和任务结果。${control ? '控制范围：创建计划、启动批次、暂停或恢复派发、取消尚未开始项。' : ''}</p>${error ? `<p role="alert" class="error">${escapeHtml(error)}</p>` : ''}<form method="post" action="/oauth/authorize">${hidden}<label>账号<input name="username" type="text" autocomplete="username" maxlength="120" required></label><label>密码<input name="password" type="password" autocomplete="current-password" maxlength="1024" required></label><label><input type="checkbox" name="consent" value="yes" required> 我授权上述${control ? '查询和控制' : '查询'}权限</label><button name="decision" value="allow" type="submit">连接</button><button name="decision" value="deny" type="submit" formnovalidate>取消</button></form><p><small>原始密码、验证码、代理凭据和 Recorder 截图不会通过这些工具返回。可在 ChatGPT 连接设置中断开授权。</small></p></html>`;
  response.writeHead(error ? 401 : 200, { 'content-type': 'text/html; charset=utf-8',
    // Form POST must keep its same-origin Origin header for the strict CSRF
    // check below. no-referrer serializes that Origin as null for navigation.
    'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" });
  response.end(html);
}

export function createOAuthProvider({ authPool, origin = process.env.ONLINE_PUBLIC_ORIGIN ?? 'https://43.139.54.101' }) {
  const canonical = new URL(origin);
  if (canonical.protocol !== 'https:' || canonical.username || canonical.password || canonical.pathname !== '/' || canonical.search || canonical.hash) {
    throw new Error('ONLINE_PUBLIC_ORIGIN must be a canonical HTTPS origin');
  }
  origin = canonical.origin;
  const resource = `${origin}/mcp`;
  const clientId = process.env.ONLINE_MCP_CLIENT_ID ?? '';
  const clientSecret = process.env.ONLINE_MCP_CLIENT_SECRET ?? '';
  let redirects;
  try { redirects = JSON.parse(process.env.ONLINE_MCP_REDIRECT_URIS ?? '[]'); }
  catch { throw new Error('ONLINE_MCP_REDIRECT_URIS must be a JSON array'); }
  if (!Array.isArray(redirects) || redirects.some(value => {
    if (typeof value !== 'string' || value.includes('*')) return true;
    try { const url = new URL(value); return url.protocol !== 'https:' || !!url.hash || !!url.username || !!url.password; }
    catch { return true; }
  })) throw new Error('MCP redirect URIs must be exact HTTPS URLs');
  const configured = !!clientId && redirects.length > 0;
  const rate = rateLimiter();
  const assertConfigured = () => { if (!configured) throw new OAuthError(503, 'temporarily_unavailable', 'MCP OAuth is not configured'); };

  async function transaction(operation) {
    const client = await authPool.connect();
    try { await client.query('BEGIN'); const result = await operation(client); await client.query('COMMIT'); return result; }
    catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  }
  function checkClient(request, params) {
    let id = params.client_id, secret = params.client_secret ?? '';
    const auth = request.headers.authorization;
    if (auth) {
      if (!/^Basic [A-Za-z0-9+/]+={0,2}$/.test(auth) || params.client_secret !== undefined) throw new OAuthError(401, 'invalid_client');
      const decoded = Buffer.from(auth.slice(6), 'base64').toString('utf8'), colon = decoded.indexOf(':');
      if (colon < 0) throw new OAuthError(401, 'invalid_client');
      try { id = decodeURIComponent(decoded.slice(0, colon)); secret = decodeURIComponent(decoded.slice(colon + 1)); }
      catch { throw new OAuthError(401, 'invalid_client'); }
      if (params.client_id !== undefined && params.client_id !== id) throw new OAuthError(401, 'invalid_client');
    }
    if (id !== clientId || typeof secret !== 'string' || !sameSecret(secret, clientSecret)) throw new OAuthError(401, 'invalid_client');
  }
  function redirect(response, uri, values, requestToken) {
    const target = new URL(uri);
    for (const [key, value] of Object.entries({ ...values, iss: origin })) target.searchParams.set(key, value);
    // Chromium applies the submitting document's form-action policy to HTTP
    // redirects too. End the same-origin POST with a document, then navigate
    // normally; never allow password form submissions to the callback origin.
    const callback = escapeHtml(target.toString());
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
      'set-cookie': `${cookieName(requestToken)}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax` });
    response.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=${callback}"><meta name="viewport" content="width=device-width,initial-scale=1"><title>正在返回 ChatGPT</title><style>body{font:16px/1.6 system-ui,sans-serif;max-width:480px;margin:48px auto;padding:20px;color:#17212b}a{font-size:16px}</style></head><body><h1>正在返回 ChatGPT</h1><p>正在完成连接，请勿刷新或重新提交授权表单。</p><p><a href="${callback}" rel="noreferrer">继续返回 ChatGPT</a></p></body></html>`);
  }
  async function issue(client, data) {
    const access = newToken(), refresh = newToken();
    await client.query(`INSERT INTO online_auth_mcp_tokens(access_hash,refresh_hash,family_id,user_id,client_id,resource,scope,access_expires_at,refresh_expires_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,now()+interval '15 minutes',now()+interval '30 days')`,
    [tokenHash(access), tokenHash(refresh), data.family_id, data.user_id, data.client_id, data.resource, data.scope]);
    return { access_token: access, token_type: 'Bearer', expires_in: 900, refresh_token: refresh, scope: data.scope };
  }

  async function handle(request, response, url) {
    const path = url.pathname;
    let tokenStage = '';
    if (!['/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/mcp', '/oauth/authorize', '/oauth/token', '/oauth/revoke'].includes(path)) return false;
    try {
      rate(`ip:${request.socket.remoteAddress}`, 120);
      if (request.method === 'GET' && path.startsWith('/.well-known/')) {
        const value = path.includes('oauth-protected-resource') ? {
          resource, authorization_servers: [origin], scopes_supported: [READ, CONTROL], bearer_methods_supported: ['header'],
        } : {
          issuer: origin, authorization_endpoint: `${origin}/oauth/authorize`, token_endpoint: `${origin}/oauth/token`,
          revocation_endpoint: `${origin}/oauth/revoke`, response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
          token_endpoint_auth_methods_supported: clientSecret ? ['client_secret_basic', 'client_secret_post'] : ['none'],
          code_challenge_methods_supported: ['S256'], scopes_supported: [READ, CONTROL], authorization_response_iss_parameter_supported: true,
        };
        json(response, 200, value); return true;
      }
      assertConfigured();
      if (request.method === 'GET' && path === '/oauth/authorize') {
        const params = url.searchParams;
        if (params.has('request')) {
          const requestToken = parameter(params, 'request', 43);
          if (!tokenPattern.test(requestToken)) rejectAuthorization('request_token_invalid', '授权会话无效，请从 ChatGPT 重新连接。');
          const browser = browserCookie(request, requestToken);
          if (!browser) rejectAuthorization('browser_session_missing', '浏览器未保存此授权会话的 Cookie，尚未进入登录步骤。请允许此网站保存第一方 Cookie 后，从 ChatGPT 重新连接。');
          if (!tokenPattern.test(browser)) rejectAuthorization('browser_session_invalid', '浏览器授权会话无效，请从 ChatGPT 重新连接。');
          const { rows: [pending] } = await authPool.query(`SELECT scope,csrf_hash FROM online_auth_mcp_requests
            WHERE request_hash=$1 AND browser_hash=$2 AND expires_at>now() AND attempts<10`,
          [tokenHash(requestToken), tokenHash(browser)]);
          if (!pending) throw new OAuthError(400, 'invalid_request', '授权会话已失效，请从 ChatGPT 重新连接。');
          const csrf = authorizationCsrf(browser, requestToken);
          if (!sameSecret(tokenHash(csrf), pending.csrf_hash)) rejectAuthorization('csrf_token_invalid', '授权表单会话无效，请从 ChatGPT 重新连接。');
          authorizationPage(response, { request: requestToken, csrf, scope: pending.scope }); return true;
        }
        const id = parameter(params, 'client_id', 200), uri = parameter(params, 'redirect_uri');
        if (id !== clientId || !redirects.includes(uri)) throw new OAuthError(400, 'invalid_request', 'Unrecognized OAuth client or redirect URI');
        if (parameter(params, 'response_type') !== 'code' || parameter(params, 'code_challenge_method') !== 'S256') throw new OAuthError(400, 'invalid_request');
        if (parameter(params, 'resource') !== resource) throw new OAuthError(400, 'invalid_target');
        const challenge = parameter(params, 'code_challenge');
        if (!tokenPattern.test(challenge)) throw new OAuthError(400, 'invalid_request');
        const state = parameter(params, 'state', 4096), scope = scopes(params.has('scope') ? parameter(params, 'scope', 200) : READ);
        const requestToken = newToken(), browser = newToken(), csrf = authorizationCsrf(browser, requestToken);
        await authPool.query(`INSERT INTO online_auth_mcp_requests(request_hash,browser_hash,csrf_hash,client_id,redirect_uri,resource,scope,client_state,code_challenge,expires_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,now()+interval '10 minutes')`,
        [tokenHash(requestToken), tokenHash(browser), tokenHash(csrf), clientId, uri, resource, scope, state, challenge]);
        // Complete a first-party browser round trip before displaying password
        // fields. Each authorization gets a separate host-bound cookie, so a
        // second tab cannot replace or clear another request's browser binding.
        response.writeHead(303, { location: `${origin}/oauth/authorize?request=${encodeURIComponent(requestToken)}`,
          'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
          'set-cookie': cookieHeader(browser, requestToken) });
        response.end(); return true;
      }
      if (request.method === 'POST' && path === '/oauth/authorize') {
        if (request.headers.origin !== origin) rejectAuthorization(
          !request.headers.origin ? 'origin_missing' : request.headers.origin === 'null' ? 'origin_null' : 'origin_mismatch',
          '授权提交的页面来源无效，请从 ChatGPT 重新连接。');
        rate(`login:${request.socket.remoteAddress}`, 10);
        const params = await body(request, 'application/x-www-form-urlencoded');
        const requestToken = parameter(params, 'request'), csrf = parameter(params, 'csrf');
        if (!tokenPattern.test(requestToken)) rejectAuthorization('request_token_invalid', '授权表单已失效，请从 ChatGPT 重新连接。');
        if (!tokenPattern.test(csrf)) rejectAuthorization('csrf_token_invalid', '授权表单会话无效，请从 ChatGPT 重新连接。');
        const { rows: [stillPending] } = await authPool.query(`SELECT 1 FROM online_auth_mcp_requests
          WHERE request_hash=$1 AND expires_at>now()`, [tokenHash(requestToken)]);
        if (!stillPending) throw new OAuthError(400, 'invalid_request', '此授权页已提交或失效，请返回 ChatGPT 查看连接状态，不要重复提交旧页面。');
        const browser = browserCookie(request, requestToken);
        if (!browser) rejectAuthorization('browser_session_missing', '浏览器未携带授权会话 Cookie，请从 ChatGPT 重新连接。');
        if (!tokenPattern.test(browser)) rejectAuthorization('browser_session_invalid', '浏览器授权会话无效，请从 ChatGPT 重新连接。');
        const { rows: [pending] } = await authPool.query(`UPDATE online_auth_mcp_requests SET attempts=attempts+1
          WHERE request_hash=$1 AND browser_hash=$2 AND csrf_hash=$3 AND expires_at>now() AND attempts<10 RETURNING *`,
        [tokenHash(requestToken), tokenHash(browser), tokenHash(csrf)]);
        if (!pending) throw new OAuthError(400, 'invalid_request', 'Authorization expired; reconnect from ChatGPT');
        if (params.decision === 'deny') {
          await authPool.query('DELETE FROM online_auth_mcp_requests WHERE request_hash=$1', [pending.request_hash]);
          redirect(response, pending.redirect_uri, { error: 'access_denied', state: pending.client_state }, requestToken); return true;
        }
        if (params.consent !== 'yes') rejectAuthorization('consent_missing', '请勾选查询和控制授权，再点击连接。');
        if (params.decision !== 'allow') rejectAuthorization(params.decision ? 'decision_invalid' : 'decision_missing', '请使用授权表单中的连接按钮提交。');
        let username;
        try { username = normalizeUsername(params.username); } catch { username = ''; }
        const { rows: [user] } = await authPool.query('SELECT id,password_salt,password_hash,disabled FROM online_auth_users WHERE username=$1', [username]);
        const valid = verifyPassword(params.password, user?.password_salt, user?.password_hash);
        if (!user || user.disabled || !valid) {
          authorizationPage(response, { request: requestToken, csrf, scope: pending.scope }, '账号或密码错误，请重试。'); return true;
        }
        const code = newToken();
        await transaction(async client => {
          const consumed = await client.query('DELETE FROM online_auth_mcp_requests WHERE request_hash=$1 AND expires_at>now() RETURNING request_hash', [pending.request_hash]);
          if (!consumed.rowCount) throw new OAuthError(400, 'invalid_request');
          await client.query(`INSERT INTO online_auth_mcp_codes(code_hash,user_id,client_id,redirect_uri,resource,scope,code_challenge,family_id,expires_at)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,now()+interval '1 minute')`,
          [tokenHash(code), user.id, pending.client_id, pending.redirect_uri, pending.resource, pending.scope, pending.code_challenge, randomUUID()]);
        });
        console.info('[AutoVinted OAuth] authorization_code_issued');
        redirect(response, pending.redirect_uri, { code, state: pending.client_state }, requestToken); return true;
      }
      if (request.method === 'POST' && ['/oauth/token', '/oauth/revoke'].includes(path)) {
        tokenStage = path === '/oauth/token' ? 'body' : '';
        if (tokenStage) console.info('[AutoVinted OAuth] token_request_received');
        const params = await body(request, 'application/x-www-form-urlencoded');
        if (tokenStage) tokenStage = 'client';
        checkClient(request, params);
        if (path === '/oauth/revoke') {
          const hash = tokenHash(parameter(params, 'token', 1024));
          await authPool.query(`UPDATE online_auth_mcp_tokens SET revoked_at=COALESCE(revoked_at,now()) WHERE family_id IN (
            SELECT family_id FROM online_auth_mcp_tokens WHERE client_id=$1 AND (access_hash=$2 OR refresh_hash=$2))`, [clientId, hash]);
          json(response, 200, {}); return true;
        }
        tokenStage = 'resource';
        if (params.resource !== resource) throw new OAuthError(400, 'invalid_target', 'Token request must use the configured MCP resource');
        tokenStage = 'grant';
        const result = await transaction(async client => {
          if (params.grant_type === 'authorization_code') {
            const code = parameter(params, 'code'), verifier = parameter(params, 'code_verifier');
            if (!tokenPattern.test(code) || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) throw new OAuthError(400, 'invalid_grant');
            const { rows: [grant] } = await client.query(`SELECT c.*,u.disabled FROM online_auth_mcp_codes c JOIN online_auth_users u ON u.id=c.user_id
              WHERE c.code_hash=$1 FOR UPDATE OF c`, [tokenHash(code)]);
            if (!grant || grant.disabled || grant.client_id !== clientId || grant.resource !== resource || grant.redirect_uri !== params.redirect_uri ||
              new Date(grant.expires_at).getTime() <= Date.now() || createHash('sha256').update(verifier).digest('base64url') !== grant.code_challenge) throw new OAuthError(400, 'invalid_grant');
            if (grant.consumed_at) {
              await client.query('UPDATE online_auth_mcp_tokens SET revoked_at=COALESCE(revoked_at,now()) WHERE family_id=$1', [grant.family_id]);
              return null;
            }
            await client.query('UPDATE online_auth_mcp_codes SET consumed_at=now() WHERE code_hash=$1', [grant.code_hash]);
            return issue(client, grant);
          }
          if (params.grant_type === 'refresh_token') {
            const refresh = parameter(params, 'refresh_token');
            if (!tokenPattern.test(refresh)) throw new OAuthError(400, 'invalid_grant');
            const { rows: [grant] } = await client.query(`SELECT t.*,u.disabled FROM online_auth_mcp_tokens t JOIN online_auth_users u ON u.id=t.user_id
              WHERE t.refresh_hash=$1 FOR UPDATE OF t`, [tokenHash(refresh)]);
            if (!grant || grant.disabled || grant.client_id !== clientId || grant.resource !== resource || new Date(grant.refresh_expires_at).getTime() <= Date.now()) throw new OAuthError(400, 'invalid_grant');
            if (grant.revoked_at) {
              await client.query('UPDATE online_auth_mcp_tokens SET revoked_at=COALESCE(revoked_at,now()) WHERE family_id=$1', [grant.family_id]);
              return null;
            }
            if (params.scope !== undefined && scopes(params.scope) !== grant.scope) throw new OAuthError(400, 'invalid_scope');
            await client.query('UPDATE online_auth_mcp_tokens SET revoked_at=now() WHERE access_hash=$1', [grant.access_hash]);
            return issue(client, grant);
          }
          throw new OAuthError(400, 'unsupported_grant_type');
        });
        if (!result) throw new OAuthError(400, 'invalid_grant');
        console.info('[AutoVinted OAuth] token_issued');
        json(response, 200, result); return true;
      }
      json(response, 405, { error: 'invalid_request' }, { allow: path === '/oauth/authorize' ? 'GET, POST' : 'POST' });
    } catch (error) {
      const known = error instanceof OAuthError;
      // Fixed branch labels only: never log credentials, form values, Origin,
      // cookies, request tokens, authorization codes or the callback URL.
      if (known && error.reason) console.warn('[AutoVinted OAuth] ' + error.reason);
      if (tokenStage) console.warn('[AutoVinted OAuth] token_rejected stage=' + tokenStage + ' code=' + (known ? error.code : 'temporarily_unavailable'));
      json(response, known ? error.status : 503, { error: known ? error.code : 'temporarily_unavailable',
        ...(known && error.reason ? { reason: error.reason } : {}),
        error_description: known ? error.message : 'Authorization service unavailable' });
    }
    return true;
  }

  async function authenticate(request) {
    assertConfigured();
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(String(request.headers.authorization ?? ''))?.[1];
    if (!token) throw new OAuthError(401, 'invalid_token');
    const { rows: [user] } = await authPool.query(`SELECT t.user_id,u.username,t.scope FROM online_auth_mcp_tokens t
      JOIN online_auth_users u ON u.id=t.user_id WHERE t.access_hash=$1 AND t.resource=$2 AND t.client_id=$3
      AND t.access_expires_at>now() AND t.revoked_at IS NULL AND NOT u.disabled`, [tokenHash(token), resource, clientId]);
    if (!user) throw new OAuthError(401, 'invalid_token');
    return { user_id: user.user_id, username: user.username, scopes: user.scope.split(' ') };
  }
  return { handle, authenticate, origin, resource, configured };
}
