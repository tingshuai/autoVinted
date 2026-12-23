import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import { appealAccount, englishAppeals } from '../dist-electron/appeal.js';

assert.equal(new Set(englishAppeals).size, 30);
assert.ok(englishAppeals.every(text => text.length >= 100 && text.length <= 1900 && !/[\[\]{}]/.test(text)));
const app = await electron.launch({ executablePath: electronPath, args: ['.'] });
try {
  const renderer = await app.firstWindow();
  await renderer.getByLabel('邮箱账号').click();
  await renderer.getByRole('heading', { name: '邮箱账号' }).waitFor();
  const rows = renderer.locator('.mail-accounts-table tbody tr').filter({ has: renderer.getByRole('button', { name: '申诉', exact: true }) });
  for (const width of [1100, 1460]) {
    await renderer.setViewportSize({ width, height: 740 });
    assert.ok(await rows.count(), 'expected existing accounts for layout check');
    for (const row of await rows.all()) {
      const action = row.getByRole('button', { name: '申诉', exact: true });
      assert.equal(await action.isEnabled(), await row.getByText('已封禁', { exact: true }).count() === 1);
      assert.ok(await action.evaluate(button => {
        const label = button.querySelector('.mantine-Button-label');
        return label.scrollWidth <= label.clientWidth && button.getBoundingClientRect().right <= innerWidth;
      }));
    }
  }

  const pagePromise = app.waitForEvent('window');
  await app.evaluate(({ BrowserWindow }) => {
    const fixture = new BrowserWindow({ show: false });
    void fixture.loadURL('about:blank');
  });
  const page = await pagePromise;
  const site = 'https://www.vinted.co.uk';
  let submissions = 0;
  let body;
  await page.route(`${site}/**`, async route => {
    const url = new URL(route.request().url());
    const fixtures = {
      '/main/banned': '<header><a href="/inbox">Inbox</a></header>',
      '/inbox': '<a href="/inbox/ban">Account banned</a>',
      '/inbox/ban': '<a href="/dsa/appeal_education?conversation_id=ban">appeal</a>',
      '/dsa/appeal_education': url.searchParams.has('view')
        ? '<form action="/dsa/notice_appeal"><label><input type="checkbox" required>I acknowledge and wish to continue.</label><button>Continue</button></form>'
        : '<form action="/dsa/appeal_education"><input type="hidden" name="view" value="agreement"><label><input type="checkbox" required>I understand and confirm that none of the above apply to my case.</label><button>Continue</button></form>',
      '/dsa/notice_appeal': '<h1>Appeal a decision</h1><form method="POST" action="/inbox/support"><textarea name="appeal" maxlength="2000"></textarea><button>Submit appeal</button></form>',
      '/inbox/support': '<h1>Vinted support</h1>',
    };
    if (route.request().method() === 'POST') {
      submissions++;
      body = new URLSearchParams(route.request().postData()).get('appeal');
    }
    await route.fulfill({ contentType: 'text/html', body: `<html lang="en-GB">${fixtures[url.pathname]}${url.pathname === '/inbox/support' ? `<p>${body}</p>` : ''}</html>` });
  });
  await page.goto(`${site}/main/banned`);
  const writes = [];
  const steps = [];
  const step = async (name, operation) => { steps.push(name); return operation(); };
  const persist = async (attempt, confirmed) => { writes.push({ attempt, confirmed }); };
  await appealAccount(page, site, 'GB', step, undefined, persist);
  assert.deepEqual(writes.map(write => write.confirmed), [false, true]);
  assert.equal(writes[0].attempt.body, body);
  assert.equal(steps.length, 7);
  await appealAccount(page, site, 'GB', step, writes[0].attempt, persist);
  assert.equal(submissions, 1);
  assert.equal(writes.at(-1).confirmed, true);
  console.log('APPEAL PASS');
} finally {
  await app.close();
}
