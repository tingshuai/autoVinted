import type { RegistrationResult } from './registration.js';

type LaunchSteps = {
  prepare: () => Promise<boolean>;
  register: () => Promise<RegistrationResult['status'] | undefined>;
  appeal: () => Promise<void>;
  registrationFailed: (result: '注册失败' | '未知' | 'session blocked' | '未注册') => void;
};

export async function launchAccount(steps: LaunchSteps) {
  if (!await steps.prepare()) return;
  const result = await steps.register();
  if (result === '已封禁') await steps.appeal();
  if (result === '注册失败' || result === '未知' || result === 'session blocked' || result === '未注册') steps.registrationFailed(result);
}
