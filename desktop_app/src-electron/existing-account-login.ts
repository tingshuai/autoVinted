import type { RegistrationResult } from './registration.js';

/** Persist the site's existing-account evidence before attempting a login.
 * The newly generated registration candidate is never a login credential. */
export async function loginAfterExistingAccount(
  result: RegistrationResult,
  savedPassword: string | null | undefined,
  save: (result: RegistrationResult) => Promise<void>,
  login: (password: string | undefined) => Promise<RegistrationResult>,
): Promise<RegistrationResult> {
  if (result.registrationRejected !== 'email-already-registered') return result;
  await save(result);
  try {
    const observed = await login(savedPassword?.trim() ? savedPassword : undefined);
    // Only the login flow may establish the actual account name. The username
    // and password proposed for this rejected registration are not accepted.
    return { ...observed, registrationConfirmed: true,
      registrationRejected: 'email-already-registered', submitted: false,
      remark: [result.remark, observed.remark].filter(Boolean).join('；') };
  } catch (error) {
    return { status: '未知', registrationConfirmed: true,
      registrationRejected: 'email-already-registered',
      remark: [result.remark, `已有账号登录或归属核查未完成：${error instanceof Error ? error.message : String(error)}`].filter(Boolean).join('；') };
  }
}
