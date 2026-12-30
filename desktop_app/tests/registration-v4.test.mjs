import test from 'node:test';
import assert from 'node:assert/strict';
import { generateRegistrationPassword } from '../dist-electron/registration-credentials.js';
import { boundLoginPassword, registrationFieldPatch, recoverAcceptedRegistration, preserveAppealUntilReinstated, registrationFormRejection, formatRemarkEntry } from '../dist-electron/registration-result.js';
import { paymentProviderFromDisclosure } from '../dist-electron/wallet-provider.js';
import { sendRendererEvent, sendWorkerReply } from '../dist-electron/runtime-safety.js';
import { withSessionBlockedDetail } from '../dist-electron/session-blocked.js';

test('a blocked page without an explanation keeps the original remark', () => {
  const summary = '站点已阻断当前会话';
  const title = 'Your session has been blocked';
  for (const message of [undefined, title, `${title}.\n\nYou can try:\nContact support`, `${title}\nID: fixture-reference`]) {
    assert.equal(withSessionBlockedDetail(summary, message), summary);
  }
});

test('independent store passwords meet current form length and pattern rules', () => {
  const passwords = Array.from({ length: 50 }, () => generateRegistrationPassword({ minLength: 12, maxLength: 20, pattern: '(?=.*[A-Z])(?=.*[a-z])(?=.*[0-9])(?=.*[^A-Za-z0-9]).{12,20}' }));
  assert.equal(new Set(passwords).size, 50);
  for (const password of passwords) {
    assert.ok(password.length >= 12 && password.length <= 20);
    assert.match(password, /[A-Z]/); assert.match(password, /[a-z]/); assert.match(password, /\d/); assert.match(password, /[!@#$%*_-]/);
  }
  assert.throws(() => generateRegistrationPassword({ minLength: 12, maxLength: 8 }));
  assert.throws(() => generateRegistrationPassword({ pattern: '^only-fixed-password$' }));
});

test('candidate persistence is separate from accepted store-password persistence', () => {
  const candidate = 'Example-fixture-123!';
  const pending = registrationFieldPatch({ status: '未知', remark: '提交前', attemptedUsername: 'fixture', passwordCandidate: candidate });
  assert.equal(pending.registration_password_attempt.value, candidate);
  assert.ok(!('shop_password' in pending));
  for (const status of ['已封禁', '待验证手机号', '验证邮箱失败', '注册失败', '正常']) {
    const accepted = registrationFieldPatch({ status, remark: '', submitted: true, shopPassword: candidate, username: 'fixture' });
    assert.equal(accepted.shop_password.value, candidate);
    assert.equal(accepted.shop_name.value, 'fixture');
  }
  const acceptedBeforeClassification = registrationFieldPatch({ status: '未知', remark: '正在核查账号', submitted: true, attemptedUsername: 'accepted_username' });
  assert.equal(acceptedBeforeClassification.shop_name.value, 'accepted_username');
  assert.equal(acceptedBeforeClassification.registration_confirmed.value, 'true');
  assert.equal(registrationFieldPatch({ status: '未知', remark: '只点击了提交，结果待确认', attemptedUsername: 'uncertain_username' }).shop_name, undefined);
  assert.throws(() => registrationFieldPatch({ status: '未知', remark: '', shopPassword: candidate }));
  assert.ok(!('shop_password' in registrationFieldPatch({ status: '待验证手机号', remark: '' })), 'Do not invent historical passwords');
});

test('new remarks use Beijing time without a timezone suffix and empty remarks create no entry', () => {
  assert.equal(formatRemarkEntry('复查未完成', new Date('2026-12-24T13:51:19.291Z')), '[2026-12-24 21:51:19] 复查未完成');
  assert.equal(formatRemarkEntry('跨年', new Date('2026-12-31T17:51:19Z')), '[2027-01-01 01:51:19] 跨年');
  assert.equal(registrationFieldPatch({ status: '未知', remark: '' }).registration_remark, undefined);
  assert.match(registrationFieldPatch({ status: '未知', remark: '复核中' }).registration_remark.value, /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\] 复核中$/);
});

test('session blocked records an explicit terminal result without inferring registration or replacing prior facts', () => {
  const result = { status: 'session blocked', remark: 'Your session has been blocked', attemptedUsername: 'uncertain' };
  const patch = registrationFieldPatch(result);
  assert.equal(patch.shop_status.value, 'session blocked');
  assert.match(patch.registration_remark.value, /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\] Your session has been blocked$/);
  assert.equal(patch.registration_confirmed, undefined);
  assert.equal(patch.shop_name, undefined);
  assert.equal(patch.shop_password, undefined);
  assert.equal(recoverAcceptedRegistration(result, { registration_attempt: 'uncertain', registration_submitted_at: '2026-12-29T14:37:02Z' }).submitted, undefined);
  assert.equal(preserveAppealUntilReinstated(result, '已申诉').status, 'session blocked');
  const accepted = registrationFieldPatch({ ...result, submitted: true });
  assert.equal(accepted.registration_confirmed.value, 'true');
  assert.equal(accepted.shop_name.value, 'uncertain');
});

test('Open may log in with the original uncertain submission candidate without treating it as an accepted password', () => {
  const fields = { registration_attempt: 'uncertain', registration_password_attempt: 'Candidate-only-123!', registration_submitted_at: '2026-12-29T14:37:02Z' };
  assert.equal(boundLoginPassword(fields), fields.registration_password_attempt);
  assert.equal(boundLoginPassword({ ...fields, shop_password: 'Saved-password' }), 'Saved-password');
  for (const changes of [{ registration_rejected: 'email-already-registered' }, { registration_rejected: 'form-error' },
    { registration_candidate_login_rejected: 'true' },
    { registration_attempt: '' }, { registration_submitted_at: '' }, { registration_submitted_at: 'invalid' }, { registration_password_attempt: '' }]) {
    assert.equal(boundLoginPassword({ ...fields, ...changes }), undefined);
  }
  assert.equal(fields.shop_password, undefined);
  assert.equal(fields.registration_confirmed, undefined);
});

test('opening an appealed account keeps its appeal status until reinstatement is confirmed', () => {
  for (const status of ['已封禁', '待验证邮箱', '正常', '待验证身份ID']) {
    const result = preserveAppealUntilReinstated({ status, remark: '' }, '已申诉');
    assert.equal(result.status, '已申诉');
    assert.match(result.remark, /未确认解封/);
  }
  assert.equal(preserveAppealUntilReinstated({ status: '待验证邮箱', remark: '' }, '正常').status, '待验证邮箱');
});

test('verified email and a pending phone update an appealed account without replacing appeal history', () => {
  const observed = { status: '待验证手机号', remark: '账号手机号尚未添加或验证' };
  const patch = registrationFieldPatch(preserveAppealUntilReinstated(observed, '已申诉', true));
  assert.equal(patch.shop_status.value, '待验证手机号');
  assert.equal(patch.verification_email_completed.value, 'true');
  assert.equal(patch.appeal_attempt, undefined);
});

test('a verified ban restores a confirmed appeal receipt after settings overwrote the row status', () => {
  const banned = { status: '已封禁', remark: '官网首页显示账号封禁' };
  assert.equal(preserveAppealUntilReinstated(banned, '待验证邮箱', true).status, '已申诉');
  assert.equal(preserveAppealUntilReinstated(banned, '已封禁', true).status, '已申诉');
  assert.equal(preserveAppealUntilReinstated(banned, '待验证邮箱', false).status, '已封禁');
  assert.equal(preserveAppealUntilReinstated(banned, '复查正常', true).status, '已封禁');
  assert.equal(preserveAppealUntilReinstated({ status: '待验证邮箱', remark: '' }, '待验证邮箱', true).status, '待验证邮箱');
});

test('payment provider comes only from an unambiguous rendered legal disclosure', () => {
  for (const [text, expected] of [
    ['Your Vinted Balance is managed by VintedPay, a licensed payment service provider (PSP).', 'VintedPay'],
    ['Your Vinted Balance is managed by MANGOPAY, a licensed payment service provider.', 'MangoPay'],
    ['Your Vinted Balance is being managed by Mangopay SA (Mangopay), a licensed payment service provider. Your Vinted Balance will be managed by Vinted Pay.', 'MangoPay'],
    ['Your Vinted Balance is managed by Adyen, a licensed payment service provider.', 'Adyen'],
  ]) assert.equal(paymentProviderFromDisclosure(text), expected);
  assert.throws(() => paymentProviderFromDisclosure('Privacy Policy VintedPay MangoPay'));
  assert.throws(() => paymentProviderFromDisclosure('Your Vinted Balance will be managed by Vinted Pay.'));
  assert.throws(() => paymentProviderFromDisclosure('Your Vinted Balance is managed by VintedPay, licensed. Your Vinted Balance is managed by MangoPay, licensed.'));
});

test('payment collected before email verification can be saved without updating shop status', () => {
  const fields = registrationFieldPatch({ status: '待验证邮箱', remark: '', paymentMethod: 'MangoPay', preserveStatus: true });
  assert.equal(fields.payment_method.value, 'MangoPay');
  assert.equal(fields.shop_status, undefined);
});

test('bound-session recovery saves an existing submission candidate only after acceptance', () => {
  const fields={registration_attempt:'fixture',registration_password_attempt:'Candidate-123!',registration_submitted_at:'2026-12-24T10:00:00Z'};
  for(const status of ['待验证邮箱','待验证手机号','正常','已封禁']) {
    const result=recoverAcceptedRegistration({status,remark:'verified bound session'},fields);
    assert.equal(registrationFieldPatch(result).shop_password.value,fields.registration_password_attempt);
    assert.equal(registrationFieldPatch(result).shop_name.value,fields.registration_attempt);
    assert.equal(result.registrationSubmittedAt,fields.registration_submitted_at);
  }
  const savedPassword=recoverAcceptedRegistration({status:'待验证邮箱',remark:'verified bound session'},{...fields,shop_password:'already-saved'});
  const savedFields=registrationFieldPatch(savedPassword);
  assert.equal(savedFields.shop_name.value,fields.registration_attempt);
  assert.equal(savedFields.shop_password,undefined,'Existing store password is not rewritten while username is recovered');
  for(const status of ['未知','注册失败']) assert.ok(!recoverAcceptedRegistration({status,remark:''},fields).shopPassword);
  for(const override of [{registration_rejected:'email-already-registered'},{registration_rejected:'form-error'},{shop_password:'historical'}, {registration_attempt:''}, {registration_submitted_at:''}, {registration_submitted_at:'bad'}, {registration_password_attempt:''}]) {
    assert.ok(!recoverAcceptedRegistration({status:'待验证邮箱',remark:''},{...fields,...override}).shopPassword);
  }
});

test('already registered email preserves the fact but never accepts the new candidate',()=>{
 const result=registrationFormRejection('This email is already registered on Vinted');
 const fields=registrationFieldPatch(result);
 assert.equal(fields.registration_confirmed.value,'true');
 assert.equal(fields.registration_rejected.value,'email-already-registered');
 assert.ok(!fields.shop_password);
 assert.ok(!result.submitted);
 assert.ok(!registrationFieldPatch(registrationFormRejection('Password rejected')).registration_confirmed);
});

test('destroyed renderer and retiring worker callbacks never throw shutdown errors', () => {
  assert.equal(sendRendererEvent(null, {}), false);
  assert.equal(sendRendererEvent({ isDestroyed: () => true, get webContents() { throw new Error('must not read'); } }, {}), false);
  assert.equal(sendRendererEvent({ isDestroyed: () => false, webContents: { isDestroyed: () => false, send() { throw new TypeError('Object has been destroyed'); } } }, {}), false);
  assert.equal(sendWorkerReply({ connected: false, send() { throw new Error('must not send'); } }, {}), false);
  assert.equal(sendWorkerReply({ connected: true, send(_value, callback) { callback(new Error('Channel closed')); } }, {}), true);
  assert.throws(() => sendRendererEvent({ isDestroyed: () => false, webContents: { isDestroyed: () => false, send() { throw new Error('unrelated defect'); } } }, {}), /unrelated/);
});
