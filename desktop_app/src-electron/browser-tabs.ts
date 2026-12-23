import type { BrowserContext, Page } from 'playwright';

// Restrict cleanup to truly empty startup tabs in the bound account context.
// Keep Vinted, mailbox pages and even about:blank tabs containing user content.
export async function closeEmptyStartupTabs(context: BrowserContext, keep: Page) {
  let closed = 0;
  for (const page of context.pages()) {
    if (page === keep || page.isClosed() || page.url() !== 'about:blank') continue;
    const empty = await page.evaluate(() => location.href === 'about:blank' &&
      !document.body?.textContent?.trim() && !document.body?.children.length).catch(() => false);
    if (empty && !page.isClosed() && page.url() === 'about:blank') {
      await page.close();
      closed++;
    }
  }
  return closed;
}
