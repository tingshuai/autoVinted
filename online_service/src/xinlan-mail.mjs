export const MAIL_FIELDS = '$EMAIL$||$FROMEMAIL$||$TO$||$RECEIVED$||$TITLE$||$BODYTEXT$';
const addresses = text => [...new Set(text.toLowerCase().match(/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}/g) ?? [])];

export function codeMailValidity(body, requestedAt, now = Date.now()) {
  const durations = [...new Set([
    ...body.matchAll(/(?:This one-time use code will expire|The code expires) in\s+(\d+)\s+minutes\b/gi),
  ].map(match => Number(match[1])))];
  const fail = (message, code) => { throw Object.assign(new Error(message), { code }); };
  if (durations.length !== 1 || !Number.isSafeInteger(durations[0]) || durations[0] < 1 || durations[0] > 60
      || !Number.isFinite(requestedAt)) fail('验证码邮件缺少唯一明确有效期', 'XINLAN_CODE_VALIDITY_UNKNOWN');
  // The request predates issuance. Using it avoids extending validity by delivery delay.
  const expiresAt = requestedAt + durations[0] * 60000;
  if (now >= expiresAt) fail('本轮邮箱验证码已超过邮件明确有效期', 'XINLAN_CODE_EXPIRED');
  return { expiresAt: new Date(expiresAt).toISOString(), validForSeconds: durations[0] * 60,
    validitySource: 'mail-body', expiryBasis: 'request-time-conservative' };
}

export function validateTimezone(zone) {
  if (typeof zone !== 'string' || zone.length > 80) throw new Error('心蓝客户端时区无效');
  try { new Intl.DateTimeFormat('en-GB', { timeZone: zone }).format(); }
  catch { throw new Error('心蓝客户端时区无效'); }
  return zone;
}

// BHMailer RECEIVED is the client's wall clock. Never interpret it as server local time.
export function receivedUtc(value, zone) {
  const match = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) return NaN;
  const wanted = match.slice(1).map(Number);
  const wall = Date.UTC(wanted[0], wanted[1] - 1, wanted[2], wanted[3], wanted[4], wanted[5]);
  const formatter = new Intl.DateTimeFormat('en-GB', { timeZone: validateTimezone(zone),
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const parts = stamp => {
    const map = Object.fromEntries(formatter.formatToParts(stamp).map(p => [p.type, p.value]));
    return [map.year, map.month, map.day, map.hour, map.minute, map.second].map(Number);
  };
  const offsets = new Set([-86400000, 0, 86400000].map(delta => {
    const at = wall + delta;
    const p = parts(at);
    return Date.UTC(p[0], p[1] - 1, p[2], p[3], p[4], p[5]) - at;
  }));
  const matches = [...offsets].map(offset => wall - offset)
    .filter(stamp => parts(stamp).every((part, i) => part === wanted[i]));
  // Reject nonexistent or ambiguous DST wall times instead of guessing.
  return matches.length === 1 ? matches[0] : NaN;
}

export function parseCodeMail(response, email, sender, since, zone, now = Date.now()) {
  const parts = String(response.data?.result ?? '').split('||');
  if (parts.length < 6) throw new Error('心蓝验证邮件缺少完整回执');
  const [mailbox, from, to, received, title, ...bodyParts] = parts;
  if (mailbox.trim().toLowerCase() !== email || addresses(from).join(',') !== sender
      || !addresses(to).includes(email)) throw new Error('验证邮件的邮箱、发件人或收件人不匹配');
  if (!/verify your email|verification code|confirmation code|security code|confirm your email|email verification|verifica.*email/i.test(title)) {
    throw new Error('邮件主题不是邮箱验证');
  }
  const stamp = response.data?.time;
  const time = typeof stamp === 'number' ? (stamp > 10_000_000_000 ? stamp : stamp * 1000) : receivedUtc(received, zone);
  if (!Number.isFinite(time) || time <= since || time > now + 60000) throw new Error('验证邮件时间无效或不晚于本次请求');
  const body = bodyParts.join('||').replace(/[\u200b-\u200f\ufeff]/g, '');
  const patterns = [
    /(?:Use this code to verify your email address on Vinted\s*:\s*|(?:verification|security|confirmation) code\s*[:：]\s*)(\d{6})(?!\d)/gi,
    /Verify your email address by entering the code below on Vinted\.\s*The code expires in \d+ minutes and can only be used once\.\s*(\d{6})(?!\d)/gi,
  ];
  const codes = [...new Set(patterns.flatMap(pattern => [...body.matchAll(pattern)].map(match => match[1])))];
  if (codes.length !== 1) {
    if (!codes.length && /confirm your email/i.test(title + ' ' + body)) throw new Error('收到的是确认邮箱链接邮件，不是数字验证码');
    throw new Error('未找到唯一的六位 Vinted 验证码');
  }
  return { code: codes[0], email, sender, recipient: email, ...codeMailValidity(body, since, now), receivedAt: new Date(time).toISOString(),
    requestedAfter: new Date(since).toISOString(), ...(response.data?.id ? { messageId: String(response.data.id) } : {}) };
}

/** Login activity challenges are four digits; registration mail remains six. */
export function parseLoginCodeMail(response, email, sender, since, zone, now = Date.now()) {
  const parts = String(response.data?.result ?? '').split('||');
  if (parts.length < 6) throw new Error('心蓝登录邮件缺少完整回执');
  const [mailbox, from, to, received, title, ...bodyParts] = parts;
  if (mailbox.trim().toLowerCase() !== email || addresses(from).join(',') !== sender
      || !addresses(to).includes(email)) throw new Error('登录邮件的邮箱、发件人或收件人不匹配');
  if (!/^verify your recent login\s*$/i.test(title.trim())) throw new Error('邮件主题不是本轮登录活动验证');
  const stamp = response.data?.time;
  const time = typeof stamp === 'number' ? (stamp > 10_000_000_000 ? stamp : stamp * 1000) : receivedUtc(received, zone);
  if (!Number.isFinite(time) || time <= since || time > now + 60000) throw new Error('登录邮件时间无效或不晚于本次登录');
  const body = bodyParts.join('||').replace(/[\u200b-\u200f\ufeff]/g, '');
  const codes = [...new Set([...body.matchAll(/Use this 4-digit code to verify that it['’]s you\s*:\s*(\d{4})(?!\d)/gi)].map(match => match[1]))];
  const minutes = Number(body.match(/This one-time use code will expire in\s+(\d+)\s+minutes/i)?.[1]);
  if (codes.length !== 1) throw new Error('未找到唯一的四位 Vinted 登录验证码');
  if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 60) throw new Error('登录验证码缺少明确有效期');
  const expiresAt = time + minutes * 60000;
  if (now >= expiresAt) throw new Error('登录验证码已过期');
  return {code:codes[0],email,sender,recipient:email,purpose:'login-activity',
    receivedAt:new Date(time).toISOString(),requestedAfter:new Date(since).toISOString(),
    expiresAt:new Date(expiresAt).toISOString(),
    ...(response.data?.id ? {messageId:String(response.data.id)} : {})};
}
