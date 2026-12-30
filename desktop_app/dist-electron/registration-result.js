import { registrationEligibility } from './registration-eligibility.js';
/** Recover an uncertain submission by logging in once, never by registering again. */
export function boundLoginPassword(fields) {
    if (fields.shop_password)
        return fields.shop_password;
    if (fields.registration_rejected || fields.registration_candidate_login_rejected === 'true' || !fields.registration_attempt || !fields.registration_password_attempt
        || !fields.registration_submitted_at || !Number.isFinite(Date.parse(fields.registration_submitted_at)))
        return;
    return fields.registration_password_attempt;
}
/** Recover the saved username for an accepted submission, and its password only when missing. */
export function recoverAcceptedRegistration(result, fields) {
    if (registrationEligibility({ shop_status: result.status }) !== 'registered'
        || fields.registration_rejected
        || !fields.registration_attempt
        || !fields.registration_submitted_at || !Number.isFinite(Date.parse(fields.registration_submitted_at)))
        return result;
    return { ...result, submitted: true,
        ...(fields.shop_password || !fields.registration_password_attempt ? {} : { shopPassword: fields.registration_password_attempt }),
        attemptedUsername: fields.registration_attempt, username: fields.registration_attempt,
        registrationSubmittedAt: fields.registration_submitted_at };
}
export function preserveAppealUntilReinstated(result, previousStatus, confirmedAppealReceipt = false) {
    // Protected settings have confirmed the email and identified the next verification step.
    if (result.status === '待验证手机号')
        return result;
    const restoreAppealedStatus = confirmedAppealReceipt && result.status === '已封禁' && previousStatus !== '复查正常';
    if ((previousStatus !== '已申诉' && !restoreAppealedStatus) || result.status === '未知' || result.status === '已申诉' || result.status === 'session blocked')
        return result;
    return { ...result, status: '已申诉', remark: [result.remark, '复核未确认解封，保留已核对的申诉回执状态'].filter(Boolean).join('；') };
}
export function registrationFormRejection(text, visibleError = '') {
    if (/this email is already registered on Vinted|(?:email|e-mail).{0,30}(?:already registered|already in use)|email.{0,30}già registrat/i.test(text)) {
        return { status: '未知', remark: '平台明确提示该邮箱已注册；使用已有店铺凭据登录并核实账号，不使用本次注册候选密码', registrationConfirmed: true, registrationRejected: 'email-already-registered' };
    }
    return { status: '注册失败', remark: visibleError ? `注册表单报告错误：${visibleError}` : '注册表单报告错误，页面未提供可识别的原因', registrationRejected: 'form-error' };
}
/** Account remarks show Beijing wall time, regardless of the computer's timezone. */
export function formatRemarkEntry(remark, at = new Date()) {
    const text = remark.trim();
    if (!text)
        return null;
    const timestamp = new Date(at.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
    return `[${timestamp}] ${text}`;
}
export function registrationFieldPatch(result) {
    if (!['已封禁', '已申诉', '正常', '待验证邮箱', '验证邮箱失败', '待验证手机号', '待验证身份ID', '注册失败', '未知', 'session blocked', '未注册'].includes(result.status))
        throw new Error('注册状态无效');
    const fields = {
        ...(result.preserveStatus ? {} : { shop_status: { label: '店铺状态', value: result.status } }),
        ...(result.remark?.trim() ? { registration_remark: { label: '备注', value: formatRemarkEntry(result.remark) } } : {}),
    };
    // The shop-status field is authoritative; do not leave an earlier pending
    // state looking current after a later, verified status transition.
    const pendingOrder = ['待验证邮箱', '待验证手机号', '待验证身份ID'];
    const nextPending = pendingOrder.indexOf(result.status);
    if (nextPending >= 0)
        for (const status of pendingOrder.slice(0, nextPending)) {
            fields[`verification_${status === '待验证邮箱' ? 'email' : status === '待验证手机号' ? 'phone' : 'identity'}_completed`] = { value: 'true' };
        }
    if (result.status === '正常') {
        for (const kind of ['email', 'phone', 'identity'])
            fields[`verification_${kind}_completed`] = { value: 'true' };
    }
    const attempted = result.attemptedUsername || result.username;
    if (result.registrationConfirmed || result.submitted || registrationEligibility({ shop_status: result.status }) === 'registered') {
        fields.registration_confirmed = { value: 'true' };
    }
    if (result.registrationRejected)
        fields.registration_rejected = { value: result.registrationRejected };
    if (result.registrationFailureKind)
        fields.registration_failure_kind = { value: result.registrationFailureKind };
    if (result.registrationResponseStatus !== undefined)
        fields.registration_response_status = { value: String(result.registrationResponseStatus) };
    if (result.registrationResponsePath)
        fields.registration_response_path = { value: result.registrationResponsePath };
    if (result.registrationResponseAt)
        fields.registration_response_at = { value: result.registrationResponseAt };
    if (result.loginFailure)
        fields.login_last_error = { value: result.loginFailure };
    if (result.candidatePasswordRejected)
        fields.registration_candidate_login_rejected = { value: 'true' };
    if (result.registrationUnregistered) {
        if (result.submitted || result.registrationConfirmed || result.status !== '未注册'
            || result.registrationResponseStatus !== 403 || result.registrationResponsePath !== '/web/api/auth/email-register'
            || result.registrationRejected !== 'session-blocked-http-403' || !result.registrationSubmittedAt) {
            throw new Error('缺少本次注册明确拒绝的完整证据，禁止删除窗口');
        }
        fields.registration_unregistered_confirmed = { value: 'true' };
        fields.registration_cleanup_submission_at = { value: result.registrationSubmittedAt };
        fields.registration_cleanup_state = { value: 'pending' };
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
    // A confirmed submission saves the chosen username immediately, even while
    // the account is awaiting a later status review. This is independent of the
    // persistent registration eligibility fact above.
    if (result.submitted && attempted)
        fields.shop_name = { label: '店铺名', value: attempted };
    else if (['已封禁', '正常', '待验证邮箱', '待验证手机号', '待验证身份ID'].includes(result.status) && result.username)
        fields.shop_name = { label: '店铺名', value: result.username };
    if (result.paymentMethod)
        fields.payment_method = { label: '支付方式', value: result.paymentMethod };
    if (result.registrationSubmittedAt)
        fields.registration_submitted_at = { value: result.registrationSubmittedAt };
    if (result.status === '已封禁' || result.status === '已申诉' || result.banTimeSource === 'official-message') {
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
