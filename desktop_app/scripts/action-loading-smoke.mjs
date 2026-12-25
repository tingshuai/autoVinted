import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
const app = await electron.launch({ executablePath: electronPath, args: ['.'] });
try {
  const page = await app.firstWindow();
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    const accounts = [1, 2].map(id => ({ id, email: `fixture${id}@example.test`, import_id: 1, filename: 'fixture.txt', imported_at: new Date().toISOString(), enabled: true, bitbrowser_window_id: `fixture-${id}`, fields: { shop_status: { value: id === 1 ? '未注册' : '已封禁' } } }));
    ipcMain.removeHandler('email-accounts:list');
    ipcMain.handle('email-accounts:list', () => ({ imports: [{id: 1,filename: 'fixture.txt',email_count: 2,imported_at:new Date().toISOString()}], emails: accounts }));
    ipcMain.removeHandler('network-availability:get');
    ipcMain.handle('network-availability:get', () => ({ total: 2, free: 2, occupiedAccounts: [], blockedAccounts: [] }));
    globalThis.fixtureTasks=new Map();
    globalThis.fixtureSequence=0;
    for (const channel of ['queue:start', 'registration:start', 'appeal:start', 'email-accounts:open-window']) {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async (_event,_country,requested) => {
        if (globalThis.rejectAction) throw new Error('Fixture rejected');
        const row=channel==='queue:start'?requested[0].row:channel==='registration:start'?requested.row:requested;
        const action={'queue:start':'launch','registration:start':'registration','appeal:start':'appeal','email-accounts:open-window':'open'}[channel];
        const event={country:'GB',type:'task-state',row,runId:String(++globalThis.fixtureSequence),action,active:true};
        globalThis.fixtureTasks.set(row,event);
        BrowserWindow.getAllWindows()[0].webContents.send('worker:event',event);
        if(channel==='email-accounts:open-window') {
          await new Promise(resolve=>setTimeout(resolve,1200));
          BrowserWindow.getAllWindows()[0].webContents.send('worker:event',{...event,active:false});
          globalThis.fixtureTasks.delete(row);
        }
        return {accepted: true};
      });
    }
  });
  await page.reload();
  await page.getByLabel('邮箱账号', {exact:true}).click();
  const sendComplete = (row) => app.evaluate(({BrowserWindow},row) => {
    for(const [id,event] of globalThis.fixtureTasks)if(row===undefined||id===row){
      BrowserWindow.getAllWindows()[0].webContents.send('worker:event',{...event,active:false});globalThis.fixtureTasks.delete(id);
    }
  },row);
  for (const [label, index] of [['启动',0], ['打开',0], ['邮箱注册',0], ['申诉',1]]) {
    const row = page.locator('.mail-accounts-table tbody tr').nth(index);
    const button = row.getByRole('button',{name:label,exact:true});
    const before = label === '启动' ? await page.locator('.file-picker-row').boundingBox() : null;
    const beforeButton = before ? await button.boundingBox() : null;
    await button.click();
    await page.getByLabel('邮箱账号', {exact:true}).click();
    await page.waitForFunction(({index,label}) => [...document.querySelectorAll('.mail-accounts-table tbody tr')][index]?.querySelectorAll('button') && [...document.querySelectorAll('.mail-accounts-table tbody tr')][index].querySelector('button[data-loading]'), {index,label});
    assert.equal(await button.getAttribute('data-loading'), 'true', label);
    if (before) {
      const after = await page.locator('.file-picker-row').boundingBox();
      assert.equal(after.y, before.y, 'Starting a row must not move the account list');
      assert.equal(after.height, before.height, 'Starting a row must not resize the account list toolbar');
      const afterButton = await button.boundingBox();
      assert.equal(afterButton.x, beforeButton.x, 'Starting a row must not move its action button');
      assert.equal(afterButton.width, beforeButton.width, 'The loading indicator must not resize its action button');
    }
    assert.equal(await page.locator('.mail-accounts-table tbody tr').nth(1-index).locator('button[data-loading]').count(),0,'Only the active row shows loading');
    if (label !== '打开') {
      await page.getByRole('status').filter({hasText:'其他账号可正常操作'}).waitFor();
      assert.equal(await page.locator('.mail-accounts-table tbody tr').nth(1-index).getByRole('button',{name:index===0?'申诉':'打开',exact:true}).isEnabled(),true);
    }
    if (label !== '打开') await sendComplete();
    await page.waitForFunction(({index,label}) => ![...document.querySelectorAll('.mail-accounts-table tbody tr')][index]?.querySelector('button[data-loading]'), {index,label});
  }
  const first=page.locator('.mail-accounts-table tbody tr').nth(0), second=page.locator('.mail-accounts-table tbody tr').nth(1);
  await first.getByRole('button',{name:'邮箱注册',exact:true}).click();
  await page.getByLabel('邮箱账号', {exact:true}).click();
  await second.getByRole('button',{name:'申诉',exact:true}).click();
  assert.equal(await page.locator('button[data-loading]').count(),2);
  await sendComplete(2);
  await second.getByRole('button',{name:'申诉',exact:true}).waitFor();
  await page.waitForFunction(()=>document.querySelectorAll('button[data-loading]').length===1);
  assert.equal(await first.getByRole('button',{name:'邮箱注册',exact:true}).getAttribute('data-loading'),'true');
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.send('worker:event',{country:'GB',type:'task-state',row:1,runId:'stale',active:false}));
  assert.equal(await first.getByRole('button',{name:'邮箱注册',exact:true}).getAttribute('data-loading'),'true');
  await sendComplete(1);
  await app.evaluate(({ipcMain}) => { ipcMain.removeHandler('appeal:start'); ipcMain.handle('appeal:start', () => { throw new Error('Fixture rejected'); }); });
  await page.locator('.mail-accounts-table tbody tr').nth(1).getByRole('button',{name:'申诉',exact:true}).click();
  await page.getByText(/Fixture rejected/).waitFor();
  assert.equal(await page.locator('button[data-loading]').count(),0);
  console.log('PASS four row loaders, other-row eligibility, overlapping tasks, out-of-order completion, stale event and rejected IPC cleanup');
} finally { await app.close(); }
