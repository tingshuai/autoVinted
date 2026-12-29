import type { RegistrationResult } from './registration.js';

export type SubmissionResponse = { status: number; path: string; at?: string };
export const rejectedRegistrationPath = '/web/api/auth/email-register';

/** Only the observed registration endpoint's explicit refusal plus its terminal
 * blocked registration page establishes that this attempt was not accepted.
 * A generic login error, unrelated 403 or blocked settings page cannot do so. */
export function classifyRegistrationRejection(result: RegistrationResult, response: SubmissionResponse | undefined,
  currentPath: string, knownRegistered = false): RegistrationResult {
  const observed = response ? { ...result, registrationResponseStatus: response.status,
    registrationResponsePath: response.path, registrationResponseAt: response.at } : result;
  if (knownRegistered || result.submitted || result.registrationConfirmed || result.preserveStatus || result.status !== 'session blocked'
      || !/^\/member\/register\/email\/?$/.test(currentPath)
      || response?.status !== 403 || response.path !== rejectedRegistrationPath) return observed;
  return { ...observed, status: '未注册', registrationUnregistered: true,
    registrationRejected: 'session-blocked-http-403',
    remark: `本次注册请求 ${response.path} 返回 HTTP 403，注册页明确显示 Your session has been blocked；本次提交未被接受，未确认注册成功。停止当前账号，删除本次窗口并解除绑定；不重复提交。${result.remark ? `；${result.remark}` : ''}` };
}
