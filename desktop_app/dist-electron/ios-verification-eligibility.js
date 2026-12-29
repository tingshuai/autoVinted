import { fieldValue } from './registration-eligibility.js';
export function canContinueIosEmailVerification(account) {
    return account.enabled !== false && account.registration_route === 'ios'
        && fieldValue(account.fields ?? {}, 'registration_confirmed') === 'true'
        && ['待验证邮箱', '验证邮箱失败'].includes(fieldValue(account.fields ?? {}, 'shop_status'));
}
