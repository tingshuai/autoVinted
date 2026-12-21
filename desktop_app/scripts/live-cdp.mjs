import { chromium } from 'playwright';
const base = process.env.BITBROWSER_API_URL ?? 'http://127.0.0.1:54345';
async function post(route, body = {}) {
  const response = await fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`HTTP ${response.status} at ${route}`);
  const result = await response.json();
  if (result.success === false) throw new Error(`BitBrowser rejected ${route}`);
  return result;
}
const listing = await post('/browser/list', { page: 0, pageSize: 100 });
const items = listing.data?.list ?? listing.data;
const baseline = items.find(item => item.name === 'VintedDesktop-Profile-001');
if (!baseline) throw new Error('Documented baseline window not found');
const detail = await post('/browser/detail', { id: baseline.id });
if (String(detail.data?.id) !== String(baseline.id)) throw new Error('Baseline detail ID mismatch');
let browser;
let closed = false;
try {
  const opened = await post('/browser/open', { id: baseline.id, loadExtensions: false });
  if (!opened.data?.ws) throw new Error('BitBrowser open returned no CDP websocket');
  browser = await chromium.connectOverCDP(opened.data.ws, { timeout: 30000 });
  if (browser.contexts().length !== 1) throw new Error('CDP did not bind exactly one browser context');
  const page = browser.contexts()[0].pages()[0];
  if (!page) throw new Error('Baseline window has no page');
  await page.goto('https://www.vinted.com', { waitUntil: 'domcontentloaded', timeout: 45000 });
  if (!/vinted/i.test(await page.title())) throw new Error('Public Vinted homepage title not verified');
  if (!new URL(page.url()).hostname.endsWith('vinted.com')) throw new Error('Public page origin was not Vinted');
  console.log('CDP bound to documented baseline; public Vinted homepage title and origin verified; no login submitted.');
} finally {
  if (browser) await browser.close().catch(() => {});
  await post('/browser/close', { id: baseline.id }); closed = true;
}
if (closed) {
  const pid = await post('/browser/pids/alive', { ids: [baseline.id] });
  if (pid.data?.[baseline.id]) throw new Error('Window process remained alive after close');
  console.log('Baseline window closed and live PID absent.');
}
