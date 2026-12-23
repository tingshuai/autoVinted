import test from 'node:test';
import assert from 'node:assert/strict';
import { generateRegistrationPassword } from '../dist-electron/registration-credentials.js';
import { registrationFieldPatch } from '../dist-electron/registration-result.js';
import { paymentProviderFromDisclosure } from '../dist-electron/wallet-provider.js';
import { sendRendererEvent, sendWorkerReply } from '../dist-electron/runtime-safety.js';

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
  for (const status of ['已封禁', '待验证手机号', '注册失败', '正常']) {
    const accepted = registrationFieldPatch({ status, remark: '', submitted: true, shopPassword: candidate, username: 'fixture' });
    assert.equal(accepted.shop_password.value, candidate);
  }
  assert.throws(() => registrationFieldPatch({ status: '未知', remark: '', shopPassword: candidate }));
  assert.ok(!('shop_password' in registrationFieldPatch({ status: '待验证手机号', remark: '' })), 'Do not invent historical passwords');
});

test('payment provider comes only from an unambiguous rendered legal disclosure', () => {
  for (const [text, expected] of [
    ['Your Vinted Balance is managed by VintedPay, a licensed payment service provider (PSP).', 'VintedPay'],
    ['Your Vinted Balance is managed by MANGOPAY, a licensed payment service provider.', 'MangoPay'],
    ['Your Vinted Balance is managed by Adyen, a licensed payment service provider.', 'Adyen'],
  ]) assert.equal(paymentProviderFromDisclosure(text), expected);
  assert.throws(() => paymentProviderFromDisclosure('Privacy Policy VintedPay MangoPay'));
  assert.throws(() => paymentProviderFromDisclosure('Your Vinted Balance is managed by VintedPay, licensed. Your Vinted Balance is managed by MangoPay, licensed.'));
});

test('destroyed renderer and retiring worker callbacks never throw shutdown errors', () => {
  assert.equal(sendRendererEvent(null, {}), false);
  assert.equal(sendRendererEvent({ isDestroyed: () => true, get webContents() { throw new Error('must not read'); } }, {}), false);
  assert.equal(sendRendererEvent({ isDestroyed: () => false, webContents: { isDestroyed: () => false, send() { throw new TypeError('Object has been destroyed'); } } }, {}), false);
  assert.equal(sendWorkerReply({ connected: false, send() { throw new Error('must not send'); } }, {}), false);
  assert.equal(sendWorkerReply({ connected: true, send(_value, callback) { callback(new Error('Channel closed')); } }, {}), true);
  assert.throws(() => sendRendererEvent({ isDestroyed: () => false, webContents: { isDestroyed: () => false, send() { throw new Error('unrelated defect'); } } }, {}), /unrelated/);
});
