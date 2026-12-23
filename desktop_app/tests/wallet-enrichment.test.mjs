import test from 'node:test';
import assert from 'node:assert/strict';
import { enrichWalletProvider } from '../dist-electron/wallet-enrichment.js';
const step = async (_name, operation) => operation();
const page = path => ({ url: () => `https://www.vinted.co.uk${path}`, getByRole: () => ({ isVisible: async () => false }) });
test('wallet enrichment covers every confirmed non-banned state and persists before navigation', async () => {
  for (const status of ['正常', '待验证邮箱', '待验证手机号', '待验证身份ID']) {
    const order = [];
    const result = await enrichWalletProvider(page('/'), 'https://www.vinted.co.uk/', { status, remark: 'original' }, step,
      async value => { assert.equal(value.status, status); order.push('saved'); },
      async () => { order.push('collect'); return 'VintedPay'; });
    assert.deepEqual(order, ['saved', 'collect']);
    assert.equal(result.status, status); assert.equal(result.remark, 'original'); assert.equal(result.paymentMethod, 'VintedPay');
  }
});
test('banned, unknown and rejected registrations never attempt wallet collection', async () => {
  for (const status of ['已封禁', '未知', '注册失败']) {
    const result = { status, remark: '' };
    assert.equal(await enrichWalletProvider(page('/'), 'https://www.vinted.co.uk/', result, step,
      async () => assert.fail('must not save'), async () => assert.fail('must not collect')), result);
  }
});
test('wallet access failure preserves verification state and old provider; ban redirect overrides status', async () => {
  for (const path of ['/users/verification/email', '/main/banned']) {
    const result = await enrichWalletProvider(page(path), 'https://www.vinted.co.uk/',
      { status: '待验证邮箱', remark: 'original', paymentMethod: 'MangoPay' }, step, async () => {},
      async () => { throw new Error('redirected'); });
    assert.equal(result.status, path === '/main/banned' ? '已封禁' : '待验证邮箱');
    assert.equal(result.paymentMethod, 'MangoPay'); assert.match(result.remark, path === '/main/banned' ? /封禁/ : /redirected/);
  }
});
