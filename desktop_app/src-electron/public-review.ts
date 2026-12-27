import { BrowserWindow } from 'electron';
import type { Country } from './model.js';
import { countries } from './model.js';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

class PublicReviewError extends Error {}

export async function checkPublicMember(country: Country, username: string) {
  try {
    return await reviewPublicMember(country, username);
  } catch (error) {
    return {
      state: 'unverified' as const,
      checkedAt: new Date().toISOString(),
      reason: error instanceof PublicReviewError ? error.message : '公开搜索读取中断，结果待复核',
    };
  }
}

/** Inspect only Vinted's public members search, in a fresh, signed-out partition. */
async function reviewPublicMember(country: Country, username: string) {
  username = username.trim();
  if (!username) throw new PublicReviewError('需要已核实的店铺名才能进行公开复查');
  const target = new URL(`https://${countries[country][1]}/member/general/search`);
  target.searchParams.set('search_text', username);
  const browser = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
      partition: `autovinted-ios-review-${randomUUID()}` },
  });
  const contents = browser.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.session.setPermissionRequestHandler((_web, _permission, decide) => decide(false));
  contents.on('will-redirect', (event, url) => { if (new URL(url).origin !== target.origin) event.preventDefault(); });
  contents.on('will-navigate', (event, url) => { if (new URL(url).origin !== target.origin) event.preventDefault(); });
  let responseStatus: number | undefined;
  contents.on('did-navigate', (_event, _url, status) => { responseStatus = status; });
  const timeout = setTimeout(() => { if (!browser.isDestroyed()) browser.destroy(); }, 30000);
  try {
    try {
      await browser.loadURL(target.href);
    } catch {
      if (responseStatus === undefined || responseStatus < 400) {
        throw new PublicReviewError('Vinted 官网公开搜索未能加载');
      }
    }
    if (responseStatus !== undefined && responseStatus >= 400) {
      throw new PublicReviewError(`Vinted 官网公开搜索返回 HTTP ${responseStatus}，结果待复核`);
    }
    for (let attempt = 0; attempt < 22; attempt++) {
      const current = new URL(contents.getURL());
      if (current.origin !== target.origin || current.pathname !== target.pathname ||
          current.searchParams.get('search_text') !== username) {
        throw new PublicReviewError('Vinted 公开搜索跳转到了其他页面');
      }
      const result = await contents.executeJavaScript(`(() => {
        const visible = element => element.checkVisibility({opacityProperty: true, visibilityProperty: true});
        const text = element => element.textContent.trim();
        const main = document.querySelector('main, [role="main"]') ?? document.body;
        const heading = [...main.querySelectorAll('h1,h2,h3,[role="heading"]')].some(element =>
          /^(Member search|Recherche de membres|Mitgliedersuche|Ricerca membri|Búsqueda de miembros|Pesquisa de membros)$/i.test(text(element))
          && visible(element));
        const empty = heading && [...main.querySelectorAll('h1,h2,h3,p,[data-testid]')].some(element =>
          /^(No members found|Aucun membre trouvé|Keine Mitglieder gefunden|Nessun utente trovato|No se han encontrado miembros|Não foram encontrados membros)$/i.test(text(element))
          && visible(element));
        const names = [...main.querySelectorAll('[data-testid="user-search-grid-item--title"] [data-testid="profile-username"]')]
          .filter(visible).map(text);
        return {names, empty};
      })()`) as { names: string[]; empty: boolean };
      if (result.names.includes(username) || result.empty && result.names.length === 0) {
        return { state: result.names.includes(username) ? 'visible' as const : 'not-found' as const,
                 checkedAt: new Date().toISOString() };
      }
      await delay(650);
    }
    throw new PublicReviewError('公开搜索未返回可核实的目标会员结果');
  } finally {
    clearTimeout(timeout);
    if (!browser.isDestroyed()) browser.destroy();
  }
}
