import test from 'node:test';
import assert from 'node:assert/strict';
import { banInterval, messageTimestamp, collectBanTiming } from '../dist-electron/ban-timing.js';
import { registrationFieldPatch } from '../dist-electron/registration-result.js';

test('official time respects browser timezone and distinguishes notification from first detection', () => {
  assert.equal(messageTimestamp('23/12/2026, 03:15:39', 'Europe/London'), '2026-12-23T03:15:39.000Z');
  assert.equal(messageTimestamp('23/12/2026, 11:15:39', 'Asia/Shanghai'), '2026-12-23T03:15:39.000Z');
  assert.equal(messageTimestamp('23/06/2026, 04:15:39', 'Europe/London'), '2026-06-23T03:15:39.000Z');
  assert.equal(messageTimestamp('4 hours ago', 'Europe/London'), undefined);
  assert.equal(banInterval('2026-12-23T03:15:12.333Z', '2026-12-23T03:15:39Z'), '27秒');
  assert.equal(banInterval('2026-12-23T08:26:10.237Z', '2026-12-23T09:16:40Z'), '50分30秒');
  assert.equal(banInterval(undefined, '2026-12-23T03:15:39Z'), '未知（缺少注册时间）');
  assert.equal(banInterval('2026-12-23T03:15:39Z', '2026-12-23T03:15:12Z'), '未知（封禁时间无效）');
  assert.equal(banInterval('2026-12-23T03:15:12Z', '2026-12-23T03:15:39Z', true), '约27秒（首次检测）');
});

test('confirmed timing survives repeated checks and unavailable inbox without hiding a ban', async () => {
  const page = { context: () => ({newPage: async () => { throw new Error('offline'); }}), bringToFront: async () => {} };
  const fields = { registration_submitted_at: '2026-12-23T03:15:12Z', banned_at: '2026-12-23T03:15:39Z', ban_time_source: 'official-message', ban_detected_at: '2026-12-23T03:16:00Z' };
  const result = await collectBanTiming(page, 'https://www.vinted.co.uk/', fields, {status:'已封禁',remark:''});
  assert.equal(result.banInterval, '27秒');
  assert.equal(result.banDetectedAt, fields.ban_detected_at);
  const offline = await collectBanTiming(page, 'https://www.vinted.co.uk/', {}, {status:'已封禁',remark:''});
  assert.equal(offline.status, '已封禁');
  assert.equal(offline.banInterval, '未知（缺少注册时间）');
  const patch = registrationFieldPatch(result);
  assert.equal(patch.ban_interval.value, '27秒');
  assert.equal(patch.banned_at.value, fields.banned_at);
  const appealed = registrationFieldPatch({ ...result, status: '已申诉' });
  assert.equal(appealed.shop_status.value, '已申诉');
  assert.equal(appealed.ban_time_source.value, 'official-message');
  assert.equal(appealed.ban_interval.value, '27秒');
  assert.equal(appealed.ban_detected_at.value, fields.ban_detected_at);
  const recovered = registrationFieldPatch({ ...result, status: '待验证邮箱' });
  assert.equal(recovered.shop_status.value, '待验证邮箱');
  assert.equal(recovered.ban_interval.value, '27秒');
  assert.ok(!registrationFieldPatch({status:'正常',remark:''}).ban_interval, 'Opening a non-banned page must not erase history');
});
