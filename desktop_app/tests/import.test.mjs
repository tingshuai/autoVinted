import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateEmailImport } from '../dist-electron/email-import-format.js';

test('original TXT, LOG and CSV formats produce the same account identity', () => {
  const values = [
    ['orders.txt', 'fixture@example.test----secret----backup@example.test'],
    ['orders.LOG', 'fixture@example.test-----secret----backup@example.test'],
    ['orders.csv', 'fixture@example.test,secret,backup@example.test'],
    ['old.csv', 'fixture@example.test----secret----backup@example.test'],
  ];
  for (const [file, text] of values) {
    const [row] = validateEmailImport(file, text);
    assert.equal(row.fields.shop_email, 'fixture@example.test');
    assert.equal(row.fields.recovery_email, 'backup@example.test');
  }
});

test('malformed files report the original row and cannot partially import', () => {
  assert.throws(() => validateEmailImport('orders.txt',
    'fixture@example.test----secret----backup@example.test\ninvalid----password----2fa'), /第 2 行/);
  assert.throws(() => validateEmailImport('orders.xlsx', 'fixture'), /文件类型/);
});
