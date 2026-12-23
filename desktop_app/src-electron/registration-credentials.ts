import { randomInt } from 'node:crypto';

export type PasswordRules = { minLength?: number; maxLength?: number; pattern?: string | null };

export function generateRegistrationPassword(rules: PasswordRules = {}) {
  const groups = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!@#$%*-_'];
  const min = Math.max(8, rules.minLength ?? 8);
  const max = rules.maxLength && rules.maxLength > 0 ? rules.maxLength : 128;
  if (min > max || min > 128) throw new Error('注册密码长度规则不受支持');
  const length = Math.min(max, Math.max(16, min));
  const pattern = rules.pattern ? new RegExp(`^(?:${rules.pattern})$`, 'v') : null;
  for (let attempt = 0; attempt < 256; attempt++) {
    const characters = groups.map(group => group[randomInt(group.length)]);
    const alphabet = groups.join('');
    while (characters.length < length) characters.push(alphabet[randomInt(alphabet.length)]);
    for (let index = characters.length - 1; index > 0; index--) {
      const other = randomInt(index + 1);
      [characters[index], characters[other]] = [characters[other], characters[index]];
    }
    const password = characters.join('');
    if (!pattern || pattern.test(password)) return password;
  }
  throw new Error('无法生成符合当前注册表单规则的密码');
}
