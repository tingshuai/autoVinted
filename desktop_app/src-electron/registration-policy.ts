import { classifyRegistrationRetry } from './registration-retry.js';

/** Shared by the renderer, queue and both task allocators. Resource availability
 * affects dispatch, never eligibility or the choice of registration route. */
export function registrationStartReason(account?:{
  enabled:boolean;
  fields?:Parameters<typeof classifyRegistrationRetry>[0];
  registration_task_running?:boolean;
}) {
  if(!account)return '邮箱账号不存在';
  if(!account.enabled)return '账号已停用';
  if(account.registration_task_running)return '该账号已有任务执行中';
  const eligibility=classifyRegistrationRetry(account.fields);
  return eligibility==='registered'?'已确认注册，不能重新注册':
    eligibility==='review'?'注册结果待复核，不能重复提交':'';
}
