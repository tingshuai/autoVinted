import assert from 'node:assert/strict';
import test from 'node:test';
import { sortRemarkEntriesNewestFirst } from '../src/remark-order.ts';

test('remarks show newest entries first without separating multiline evidence', () => {
  const stored = [
    '历史备注',
    '[2026-12-24 15:11:10 UTC] 连接失败',
    'Call log:',
    'net::ERR_SOCKS_CONNECTION_FAILED',
    '[2026-12-24 15:21:29 UTC] 定时复查中断',
    '稍后自动重试',
    '[2026-12-24 15:16:13 UTC] 复查失败',
  ].join('\n');
  assert.equal(sortRemarkEntriesNewestFirst(stored), [
    '[2026-12-24 23:21:29] 定时复查中断',
    '稍后自动重试',
    '[2026-12-24 23:16:13] 复查失败',
    '[2026-12-24 23:11:10] 连接失败',
    'Call log:',
    'net::ERR_SOCKS_CONNECTION_FAILED',
    '历史备注',
  ].join('\n'));
  assert.equal(sortRemarkEntriesNewestFirst('历史备注'), '历史备注');
});

test('mixed old UTC and new Beijing remarks sort across midnight', () => {
  const stored = [
    '[2026-12-29 15:51:34 UTC] 打开注册页',
    '[2026-12-29 23:52:00] 本次结束',
    '[2026-12-29 16:01:00 UTC] 保存结果',
  ].join('\n');
  assert.equal(sortRemarkEntriesNewestFirst(stored), [
    '[2026-12-30 00:01:00] 保存结果',
    '[2026-12-29 23:52:00] 本次结束',
    '[2026-12-29 23:51:34] 打开注册页',
  ].join('\n'));
});
