import type { BhMailerResponse } from './bhmailer-api.js';

export const VINTED_MAIL_FIELDS = '$EMAIL$||$FROMEMAIL$||$TO$||$RECEIVED$||$TITLE$||$BODYTEXT$';
const addresses = (text: string) => [...new Set(text.toLowerCase().match(/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}/g) ?? [])];

export function codeMailValidity(body: string, requestedAt: number, now = Date.now()) {
  const durations = [...new Set([...body.matchAll(
    /(?:This one-time use code will expire|The code expires) in\s+(\d+)\s+minutes\b/gi,
  )].map(match => Number(match[1])))];
  if (durations.length !== 1 || !Number.isSafeInteger(durations[0]) || durations[0] < 1 || durations[0] > 60
      || !Number.isFinite(requestedAt)) throw Object.assign(new Error('验证码邮件缺少唯一明确有效期'), { code: 'XINLAN_CODE_VALIDITY_UNKNOWN' });
  const expiresAt = requestedAt + durations[0] * 60000;
  if (now >= expiresAt) throw Object.assign(new Error('本轮邮箱验证码已超过邮件明确有效期'), { code: 'XINLAN_CODE_EXPIRED' });
  return { expiresAt: new Date(expiresAt).toISOString(), validForSeconds: durations[0] * 60,
    validitySource: 'mail-body', expiryBasis: 'request-time-conservative' };
}

export async function pollVintedCodeMail(options: {
  read: () => Promise<string>;
  checkPage: () => Promise<void>;
  wait: (milliseconds: number) => Promise<void>;
  timeoutMs?: number;
  maxRequests?: number;
}) {
  const deadline = Date.now() + (options.timeoutMs ?? 300000);
  const configuredRequests = Number(options.maxRequests ?? process.env.XINLAN_BHMAILER_MAX_ATTEMPTS ?? 5);
  const maxRequests = Number.isFinite(configuredRequests) ? Math.max(1, Math.min(30, Math.floor(configuredRequests))) : 5;
  let retryDelay = 20000;
  let nextRead = Date.now();
  let requests = 0;
  let lastError: unknown;

  while (requests < maxRequests && Date.now() < deadline) {
    await options.checkPage();
    const now = Date.now();
    if (now >= deadline) break;
    if (now < nextRead) {
      await options.wait(Math.min(nextRead - now, deadline - now, 5000));
      continue;
    }
    requests++;
    try {
      return await options.read();
    } catch (error) {
      lastError = error;
      nextRead = now + retryDelay;
      retryDelay = Math.min(retryDelay * 2, 120000);
    }
  }
  throw lastError ?? new Error('未收到当前邮箱可唯一核验的有效验证码');
}

export function parseVintedCodeMail(response: BhMailerResponse, email: string, sender: string, since: number, now = Date.now()) {
  if (response.code === 7) throw new Error('心蓝查询时尚未找到匹配的 Vinted 验证邮件（业务码 7）');
  if (response.code === 5) throw new Error('心蓝查收任务尚未返回结果（业务码 5）');
  if (response.code !== 0) throw new Error(`心蓝查收任务失败（业务码 ${response.code}）`);
  const parts = String(response.data?.result ?? '').split('||');
  if (parts.length < 6) throw new Error('心蓝验证邮件缺少完整回执');
  const [mailbox, from, to, received, title, ...bodyParts] = parts;
  if (mailbox.trim().toLowerCase() !== email.trim().toLowerCase()
      || addresses(from).join(',') !== sender.toLowerCase()
      || !addresses(to).includes(email.trim().toLowerCase())) throw new Error('验证邮件的邮箱、发件人或收件人不匹配');
  if (!/verify your email|verification code|confirmation code|security code|confirm your email|email verification|verifica.*email/i.test(title))
    throw new Error('Vinted 邮件主题不是邮箱验证');
  // RECEIVED is the signed-in BHMailer client's local time, on this workstation.
  const stamp = response.data?.time;
  const time = typeof stamp === 'number' ? (stamp > 10_000_000_000 ? stamp : stamp * 1000)
    : /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(received.trim()) ? Date.parse(received.trim().replace(' ', 'T')) : NaN;
  if (!Number.isFinite(time) || time <= since || time > now + 60000) throw new Error('验证邮件时间无效或不晚于本次请求');
  const body = bodyParts.join('||').replace(/[\u200b-\u200f\ufeff]/g, '');
  // HTML-to-text joins the number directly to "This". A word boundary loses real codes.
  const codePatterns = [
    /(?:Use this code to verify your email address on Vinted\s*:\s*|(?:verification|security|confirmation) code\s*[:：]\s*)(\d{6})(?!\d)/gi,
    /Verify your email address by entering the code below on Vinted\.\s*The code expires in \d+ minutes and can only be used once\.\s*(\d{6})(?!\d)/gi,
  ];
  const codes = codePatterns.flatMap(pattern => [...body.matchAll(pattern)].map(match => match[1]));
  const unique = [...new Set(codes)];
  if (unique.length !== 1) {
    if (!unique.length && /confirm your email/i.test(title + ' ' + body)) throw new Error('收到的是确认邮箱链接邮件，不是数字验证码；需从验证码页请求重发验证码');
    throw new Error('未找到唯一的六位 Vinted 验证码');
  }
  return { code: unique[0], ...codeMailValidity(body, since, now), email: mailbox.trim().toLowerCase(), sender: sender.toLowerCase(), recipient: email.trim().toLowerCase(),
    receivedAt: new Date(time).toISOString(), requestedAfter: new Date(since).toISOString(), messageId: response.data?.id };
}
