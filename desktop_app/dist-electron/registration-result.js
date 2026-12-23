import { registrationEligibility } from './registration-eligibility.js';
export function registrationFieldPatch(result) {
    if (!['已封禁', '正常', '待验证邮箱', '待验证手机号', '待验证身份ID', '注册失败', '未知'].includes(result.status))
        throw new Error('注册状态无效');
    const fields = {
        shop_status: { label: '店铺状态', value: result.status },
        registration_remark: { label: '备注', value: result.remark || null },
    };
    const attempted = result.attemptedUsername || result.username;
    if (result.submitted || registrationEligibility({ shop_status: result.status }) === 'registered') {
        fields.registration_confirmed = { value: 'true' };
    }
    if (attempted)
        fields.registration_attempt = { value: attempted };
    if (result.passwordCandidate)
        fields.registration_password_attempt = { value: result.passwordCandidate };
    if (result.shopPassword) {
        if (!result.submitted)
            throw new Error('未确认提交成功，不得写入店铺密码');
        fields.shop_password = { label: '店铺密码', value: result.shopPassword };
    }
    if (['已封禁', '正常', '待验证邮箱', '待验证手机号', '待验证身份ID'].includes(result.status) && result.username)
        fields.shop_name = { label: '店铺名', value: result.username };
    if (result.paymentMethod)
        fields.payment_method = { label: '支付方式', value: result.paymentMethod };
    if (result.registrationSubmittedAt)
        fields.registration_submitted_at = { value: result.registrationSubmittedAt };
    if (result.status === '已封禁') {
        if (result.banInterval)
            fields.ban_interval = { label: '封禁间隔', value: result.banInterval };
        if (result.bannedAt)
            fields.banned_at = { value: result.bannedAt };
        if (result.banDetectedAt)
            fields.ban_detected_at = { value: result.banDetectedAt };
        if (result.banTimeSource)
            fields.ban_time_source = { value: result.banTimeSource };
    }
    return fields;
}
