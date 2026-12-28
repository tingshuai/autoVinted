import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UpdateDrain } from '../dist-electron/update-drain.js';

test('update drain waits for existing work, blocks admission and resumes queued dispatch on deferral', async () => {
  const drain = new UpdateDrain();
  let done;
  const active = drain.track('导入邮箱', () => new Promise(resolve => { done = resolve; }));
  drain.begin();
  drain.begin();
  assert.throws(() => drain.assertOpen(), /更新正在等待/);
  let dispatched = false;
  const next = drain.waitForDispatch().then(() => { dispatched = true; });
  assert.deepEqual(drain.labels, ['导入邮箱']);
  done();
  await active;
  assert.deepEqual(drain.labels, []);
  assert.equal(dispatched, false);
  drain.cancel();
  await next;
  assert.equal(dispatched, true);
  assert.doesNotThrow(() => drain.assertOpen());
});

test('overlapping operations clear individually after failure and success', async () => {
  const drain = new UpdateDrain();
  let done;
  const first = drain.track('工作台操作', () => new Promise(resolve => { done = resolve; }));
  await assert.rejects(drain.track('工作台操作', () => { throw new Error('failure'); }), /failure/);
  assert.deepEqual(drain.labels, ['工作台操作']);
  done();
  await first;
  assert.deepEqual(drain.labels, []);
});
