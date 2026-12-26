import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import { mkdtemp } from 'node:fs/promises';
import { appealAccount, englishAppeals } from '../dist-electron/appeal.js';

assert.equal(new Set(englishAppeals).size, 30);
assert.ok(englishAppeals.every(text => text.length >= 100 && text.length <= 1900 && !/[\[\]{}]/.test(text)));
const flowOnly = process.argv.includes('--flow-only');
const profile = await mkdtemp('D:/CodexData/CodexDownloads/appeal-fixture-');
process.env.VINTED_SCENARIO_SCREENSHOT_DIR = profile + '/scenario-evidence';
const args = flowOnly ? [`--user-data-dir=${profile}`, 'scripts/browser-fixture.cjs'] : ['.'];
const app = await electron.launch({ executablePath: electronPath, args });
try {
  if (!flowOnly) {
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
      const badge = row.locator('.shop-status-badge');
      assert.equal(await badge.evaluate(el => getComputedStyle(el).fontSize), '15px');
      assert.ok(await badge.evaluate(el => {
        const label = el.querySelector('.mantine-Badge-label');
        return label.scrollWidth <= label.clientWidth &&
          el.getBoundingClientRect().right <= el.closest('td').getBoundingClientRect().right;
      }), 'shop status should fit without truncation');
      assert.ok(await action.evaluate(button => {
        const label = button.querySelector('.mantine-Button-label');
        return label.scrollWidth <= label.clientWidth && button.getBoundingClientRect().right <= innerWidth;
      }));
    }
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
  let firstForm = true;
  let body;
  const privacyScript = `<script>
    const showPrivacy = () => {
      const overlay = document.createElement('div');
      overlay.style = 'position:fixed;inset:0;background:white;z-index:9999';
      overlay.innerHTML = '<button id="onetrust-accept-btn-handler">Accept all</button>';
      const button = overlay.querySelector('button');
      button.onclick = event => {
        if (event.detail > 0) overlay.remove();
        else sessionStorage.keyboardConsent = 'true';
      };
      document.body.append(overlay);
      button.focus();
    };
    if (document.querySelector('[data-testid="inbox-list-item-description"]')) showPrivacy();
    const message = document.querySelector('textarea');
    if (message) {
      const duringInput = () => {
        if (message.value.length !== 4) return;
        message.removeEventListener('input', duringInput);
        showPrivacy();
      };
      message.addEventListener('input', duringInput);
    }
  </script>`;
  await page.route(`${site}/**`, async route => {
    const url = new URL(route.request().url());
    const fixtures = {
      '/main/banned': '<header><a href="/inbox">Inbox</a></header>',
      '/inbox': `<a href="/inbox/ban"><span data-testid="inbox-list-item-description">Account banned</span></a>
        <div role="alert" aria-live="assertive" id="__next-route-announcer__">Account banned</div>`,
      '/inbox/ban': '<aside>Account banned</aside><h2>Account banned</h2><img src="/slow-notice-image"><a id="appeal" style="display:none" href="/dsa/appeal_education?conversation_id=ban">appeal</a><script>setTimeout(() => document.querySelector("#appeal").style.display="block", 700)</script>',
      '/inbox/retry': '<a href="/dsa/appeal_education?conversation_id=retry">appeal</a>',
      '/dsa/appeal_education': url.searchParams.has('view')
        ? '<form action="/dsa/notice_appeal"><label><input type="checkbox" required>I acknowledge and wish to continue.</label><button>Continue</button></form>'
        : '<form action="/dsa/appeal_education"><input type="hidden" name="view" value="agreement"><label><input type="checkbox" required style="pointer-events:none">I understand and confirm that none of the above apply to my case.</label><button>Continue</button></form>',
      '/dsa/notice_appeal': '<header><input aria-label="Search for items"></header><h1>Appeal a decision</h1><form id="appeal" method="POST" action="/inbox/support"><textarea name="message" maxlength="2000"></textarea></form><button type="submit" form="appeal">Submit appeal</button>',
      '/inbox/support': '<h1>Vinted support</h1><p>Our team has received your appeal and is currently reviewing the details.</p>',
    };
    if (url.pathname === '/slow-notice-image') return;
    if (url.pathname === '/dsa/notice_appeal' && firstForm) {
      firstForm = false;
      const body = JSON.stringify(fixtures[url.pathname]).replaceAll('<', '\\u003c');
      await route.fulfill({ contentType: 'text/html', body:
        `<html lang="en"><body><div role="status">Loading</div><script>setTimeout(() => {
          document.body.innerHTML = ${body};
          ${privacyScript.replace(/^<script>|<\/script>$/g, '')}
        }, 11000)</script></body></html>` });
      return;
    }
    if (route.request().method() === 'POST') {
      submissions++;
      body = new URLSearchParams(route.request().postData()).get('message');
    }
    await route.fulfill({ contentType: 'text/html', body: `<html lang="en-GB"><body>${fixtures[url.pathname]}${url.pathname === '/inbox/support' ? `<p>${body}</p>` : ''}${privacyScript}</body></html>` });
  });
  await page.goto(`${site}/main/banned`);
  const writes = [];
  const steps = [];
  const step = async (name, operation) => {
    steps.push(name);
    if (process.env.VINTED_FIXTURE_TRACE) console.log(name, new URL(page.url()).pathname);
    return operation();
  };
  const persist = async (attempt, confirmed) => { writes.push({ attempt, confirmed }); };
  await appealAccount(page, site, 'GB', step, undefined, persist);
  assert.deepEqual(writes.map(write => write.confirmed), [false, true]);
  assert.equal(writes[0].attempt.body, body);
  assert.equal(steps.filter(name => name === '接受隐私弹窗').length, 2, steps.join(' → '));
  assert.equal(await page.evaluate(() => sessionStorage.keyboardConsent), undefined);
  await appealAccount(page, site, 'GB', step, writes[0].attempt, persist);
  assert.equal(submissions, 1);
  assert.equal(writes.at(-1).confirmed, true);
  await page.goto(`${site}/dsa/notice_appeal?conversation_id=retry`);
  await appealAccount(page, site, 'GB', step, undefined, persist);
  assert.equal(writes.at(-1).attempt.decision, '/inbox/retry');
  assert.equal(submissions, 2);
  // Regression: current UI keeps receipt and outgoing appeal in the ban thread,
  // with a Vinted title and line breaks instead of the legacy support heading.
  const attempt = { decision: '/inbox/original', body: englishAppeals[0], template: 1 };
  await page.route(`${site}/inbox/original`, route => route.fulfill({ contentType: 'text/html', body:
    `<html lang="en"><h1>Vinted</h1><div>Our team has received your appeal and is currently reviewing the details.</div><p>${attempt.body.replaceAll('. ', '.\n')}</p><footer>This decision can’t be appealed.</footer></html>` }));
  await page.goto(`${site}/inbox/original`);
  await appealAccount(page, site, 'GB', step, attempt, persist);
  assert.equal(writes.at(-1).confirmed, true);
  assert.equal(submissions, 2, 'Recovery must never submit again');
  console.log('APPEAL PASS');
} finally {
  await app.close();
}
