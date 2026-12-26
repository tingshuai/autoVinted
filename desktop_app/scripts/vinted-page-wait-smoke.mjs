import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { chromium } from 'playwright';
import { loadVintedHomepage } from '../dist-electron/vinted-page-wait.js';
import { reviewBanPage } from '../dist-electron/late-ban-review.js';

const site = 'https://www.vinted.co.uk';
const profile = await mkdtemp('D:/CodexData/CodexDownloads/vinted-page-wait-fixture-');
process.env.VINTED_SCENARIO_SCREENSHOT_DIR = profile + '/evidence';
const browser = await chromium.launch({ executablePath: process.env.VINTED_TEST_CHROMIUM });
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  await context.route(`${site}/**`, async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/deferred.js') return;
    if (path === '/unavailable') return route.fulfill({ status: 503, body: 'Unavailable' });
    if (path === '/offline') return route.abort('connectionfailed');
    if (path === '/inbox') {
      inboxLoads++;
      return route.fulfill({ contentType: 'text/html', body: `<title>Inbox | Vinted</title>
        <main role="status">Loading</main><script>
        setTimeout(() => document.querySelector('main').textContent = 'No messages yet', 12500);
        </script>` });
    }
    return route.fulfill({ contentType: 'text/html', body: `<title>Vinted</title><script defer src="/deferred.js"></script>
      <header><a href="/member/register/select_type">Sign up | Log in</a></header>` });
  });
  let inboxLoads = 0;
  assert.equal((await loadVintedHomepage(page, site)).loginVisible, true);
  assert.equal(await page.evaluate(() => performance.getEntriesByType('navigation')[0].domContentLoadedEventStart),
    0, 'Homepage should not wait for the stalled deferred script');
  const observations = [];
  const result = await reviewBanPage(page, site, {}, async (name, operation, evidence) => {
    observations.push({ name, evidence });
    return operation();
  }, () => assert.fail('Empty inbox does not establish a ban'), Date.now() + 14_000);
  assert.equal(result, undefined);
  assert.equal(inboxLoads, 1);
  assert.ok(observations.some(({ evidence }) => evidence?.inboxReady === true), 'The original inbox tab should survive until it loads beyond 12 seconds');
  assert.equal(context.pages().length, 1);
  await assert.rejects(loadVintedHomepage(page, `${site}/unavailable`), /HTTP 503/);
  await assert.rejects(loadVintedHomepage(page, `${site}/offline`), /ERR_CONNECTION_FAILED/);
  console.log('VINTED PAGE WAIT PASS');
} finally {
  await browser.close();
}
