import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import { closeEmptyStartupTabs } from '../dist-electron/browser-tabs.js';
const app = await electron.launch({executablePath:electronPath,args:['.']});
try {
  const keep = await app.firstWindow();
  for (let i=0;i<3;i++) {
    const opened = app.waitForEvent('window');
    await app.evaluate(({BrowserWindow}) => { const window = new BrowserWindow({show:false}); void window.loadURL('about:blank'); });
    const tab = await opened;
    await tab.waitForLoadState();
    if(i===2) await tab.setContent('<p>Preserve user content</p>');
  }
  assert.equal(await closeEmptyStartupTabs(keep.context(),keep),2);
  assert.equal(keep.context().pages().length,2);
  assert.equal(await closeEmptyStartupTabs(keep.context(),keep),0);
  assert.equal(await keep.context().pages().find(p=>p!==keep).textContent('body'),'Preserve user content');
  console.log('PASS empty startup tab cleanup preserves content and is idempotent');
} finally { await app.close(); }
