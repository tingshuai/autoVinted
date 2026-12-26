export const pendingVerificationStatuses = ['待验证邮箱', '待验证手机号', '待验证身份ID'] as const;

export function pendingVerificationFromSettings(text: string): { status: typeof pendingVerificationStatuses[number]; remark: string } | null {
  if (/haven.t confirmed your email|confirm email\.|email.*non.*confermat|邮箱(?:尚未|未)验证/i.test(text)) {
    return { status: '待验证邮箱', remark: '已注册且已登录，账号邮箱已核对；等待完成邮箱验证' };
  }
  if (/add (?:your |a )?phone number|verify (?:your )?(?:phone|mobile)(?: number)?|(?:phone|mobile) number\s*\n\s*verify(?:\s*(?:\n|$))|(?:phone|mobile)(?: number)?.{0,30}(?:not verified|unverified)|aggiungi.*numero.*telefono|手机号(?:未添加|未验证)/i.test(text)) {
    return { status: '待验证手机号', remark: '账号手机号尚未添加或验证' };
  }
  if (/verify your identity|identity verification (?:required|pending)|(?:identity|identity document|ID) (?:is )?(?:not verified|unverified)|complete (?:your )?(?:identity|ID) verification|verifica.*identit|身份(?:ID)?(?:待|未)验证/i.test(text)) {
    return { status: '待验证身份ID', remark: '账号身份ID等待验证' };
  }
  return null;
}
