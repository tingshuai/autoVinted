import { createHash } from 'node:crypto';
import { countries, refreshCheckLabels } from './model.js';
import type { SharedRefreshLink } from './model.js';

export type StatusConnection = { base: string; token: string; publisher: string };
export type StatusProjection = {
  revision: number;
  links: Array<Pick<SharedRefreshLink, 'id' | 'country' | 'remainingSeconds' | 'lastCheck'>
    & { state: 'available' | 'busy' | 'cooldown' | 'pending' }>;
};
type StatusReply = { service: string; publisher: string; links: SharedRefreshLink[] };

export function statusBase(input: string) {
  const base = URL.parse(input.trim());
  if (!base || base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) {
    throw new Error('请输入独立 iOS 刷新状态服务的 HTTPS 地址');
  }
  return base.href.replace(/\/+$/, '');
}

export function statusScope(connection: StatusConnection) {
  return createHash('sha256').update(JSON.stringify([connection.base, connection.publisher])).digest('hex');
}

export async function exchangeRefreshStatus(base: string, token: string, projection?: StatusProjection) {
  if (!/^[a-zA-Z0-9_-]{32,160}$/.test(token)) throw new Error('请填写有效的刷新状态连接密钥');
  let reply: Response;
  try {
    reply = await fetch(`${statusBase(base)}/api/v1/ios-refresh-status`, {
      method: projection ? 'PUT' : 'GET',
      headers: { authorization: `Bearer ${token}`, ...(projection && {'content-type':'application/json'}) },
      body: projection ? JSON.stringify(projection) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(6500),
      cache: 'no-store',
    });
  } catch {
    throw new Error('无法连接独立 iOS 刷新状态服务');
  }
  if (reply.status === 409) throw new Error('该同步端的发布编号冲突，请使用此电脑专用的连接密钥');
  if (!reply.ok) throw new Error(`刷新状态服务返回 HTTP ${reply.status}`);
  const result = await reply.json() as StatusReply | null;
  if (!result || result.service !== 'autovinted-ios-refresh-status-v1' ||
      !/^[a-zA-Z0-9_-]{1,40}$/.test(result.publisher) || !Array.isArray(result.links)) {
    throw new Error('返回的内容不是独立 iOS 刷新状态');
  }
  const valid = result.links.every(item => item && typeof item.id === 'string' && /^[a-f0-9]{64}$/.test(item.id) &&
    Object.hasOwn(countries, item.country) && /^[a-zA-Z0-9_-]{1,40}$/.test(item.publisher) &&
    ['available', 'busy', 'cooldown', 'pending', 'unknown'].includes(item.state) &&
    typeof item.stale === 'boolean' && Number.isSafeInteger(item.remainingSeconds) && item.remainingSeconds >= 0 &&
    item.remainingSeconds <= 604800 &&
    Number.isFinite(Date.parse(item.observedAt)) &&
    (item.lastCheck === undefined || (item.lastCheck && Object.hasOwn(refreshCheckLabels, item.lastCheck.status) &&
      Number.isSafeInteger(item.lastCheck.at) && item.lastCheck.at >= 1 && item.lastCheck.at <= 253402300799)));
  if (!valid) throw new Error('线上刷新状态内容无法核实');
  return { publisher: result.publisher, links: result.links };
}
