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
    for (const channel of ['queue:start', 'registration:start', 'appeal:start', 'email-accounts:open-window']) {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async () => {
        if (globalThis.rejectAction) throw new Error('Fixture rejected');
        if (channel === 'email-accounts:open-window') await new Promise(resolve => setTimeout(resolve, 1200));
        else BrowserWindow.getAllWindows()[0].webContents.send('worker:event', {country: 'GB',type:'queue',status:'running'});
        return {accepted: true};
      });
    }
  });
  await page.reload();
  await page.getByLabel('邮箱账号', {exact:true}).click();
  const sendComplete = () => app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].webContents.send('worker:event',{country:'GB',type:'queue',status:'completed'}));
  for (const [label, index] of [['启动',0], ['打开',0], ['邮箱注册',0], ['申诉',1]]) {
    const row = page.locator('.mail-accounts-table tbody tr').nth(index);
    const button = row.getByRole('button',{name:label,exact:true});
    await button.click();
    await page.getByLabel('邮箱账号', {exact:true}).click();
    await page.waitForFunction(({index,label}) => [...document.querySelectorAll('.mail-accounts-table tbody tr')][index]?.querySelectorAll('button') && [...document.querySelectorAll('.mail-accounts-table tbody tr')][index].querySelector('button[data-loading]'), {index,label});
    assert.equal(await button.getAttribute('data-loading'), 'true', label);
    if (label !== '打开') await sendComplete();
    await page.waitForFunction(({index,label}) => ![...document.querySelectorAll('.mail-accounts-table tbody tr')][index]?.querySelector('button[data-loading]'), {index,label});
  }
  await app.evaluate(({ipcMain}) => { ipcMain.removeHandler('appeal:start'); ipcMain.handle('appeal:start', () => { throw new Error('Fixture rejected'); }); });
  await page.locator('.mail-accounts-table tbody tr').nth(1).getByRole('button',{name:'申诉',exact:true}).click();
  await page.getByText(/Fixture rejected/).waitFor();
  assert.equal(await page.locator('button[data-loading]').count(),0);
  console.log('PASS all four row action loaders, completion and rejected IPC cleanup');
} finally { await app.close(); }
