// Isolated renderer acceptance. It never starts the production app or contacts heart-blue services.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'vite';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';

const evidence = process.env.AUTOVINTED_XINLAN_UI_EVIDENCE
  ?? 'D:/CodexData/CodexDownloads/vinted-test-evidence/shared-xinlan-ui';
await mkdir(evidence, { recursive: true });
const html = `<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div>
<script type="module">
import React from 'react'; import {createRoot} from 'react-dom/client';
import {MantineProvider} from '@mantine/core'; import '@mantine/core/styles.css';
import {SharedXinlan} from '/src/SharedXinlan.tsx';
createRoot(document.getElementById('root')).render(React.createElement(MantineProvider,{},React.createElement(SharedXinlan)));
</script></body></html>`;
const server = await createServer({
  root: process.cwd(), cacheDir: path.join(evidence, 'vite-cache'), configFile: false, server: { host: '127.0.0.1', port: 0 },
  plugins: [{ name: 'shared-xinlan-acceptance', configureServer(vite) {
    vite.middlewares.use('/__xinlan_acceptance', async (_req, response) => {
      response.setHeader('Content-Type', 'text/html');
      response.end(await vite.transformIndexHtml('/__xinlan_acceptance', html));
    });
  } }],
});
await server.listen();
const address = server.httpServer.address();
const url = `http://127.0.0.1:${address.port}/__xinlan_acceptance`;
const preload = path.join(evidence, 'fixture-preload.cjs');
const main = path.join(evidence, 'fixture-main.cjs');
await writeFile(preload, `const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('desktop',Object.fromEntries(['listSharedXinlan','connectSharedXinlan','updateSharedXinlan','checkSharedXinlan'].map(method=>[method,(...args)=>ipcRenderer.invoke(method,...args)])));`);
await writeFile(main, `const {app,BrowserWindow,ipcMain}=require('electron');
let profiles=[{id:'fixture-1',name:'共享测试账号',enabled:true,health:'available',region:'mainland',clientTimezone:'Asia/Shanghai',lastCheckedAt:new Date().toISOString(),failureReason:null,used:119,limit:300}];
ipcMain.handle('listSharedXinlan',()=>({profiles}));
ipcMain.handle('connectSharedXinlan',(_event,input={})=>{if(input.profileId){const p=profiles.find(p=>p.id===input.profileId);p.health='available';p.failureReason=null;return {profile:p};} const p={...profiles[0],id:'fixture-'+(profiles.length+1),name:input.name||'新共享账号'};profiles.push(p);return {profile:p};});
ipcMain.handle('updateSharedXinlan',(_event,id,input)=>{const p=profiles.find(p=>p.id===id);Object.assign(p,input);return {profile:p};});
ipcMain.handle('checkSharedXinlan',(_event,id)=>({profile:profiles.find(p=>p.id===id)}));
app.whenReady().then(async()=>{const win=new BrowserWindow({show:false,width:1100,height:900,webPreferences:{preload:${JSON.stringify(preload)},backgroundThrottling:false}});await win.loadURL(${JSON.stringify(url)});});
app.on('window-all-closed',()=>app.quit());`);
let app;
let other;
try {
  app = await electron.launch({ executablePath: electronPath, args: ['--user-data-dir='+path.join(evidence,'profile'),main], timeout: 30000 });
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  await page.getByLabel('共享心蓝', { exact: true }).click();
  await page.getByText('共享测试账号', { exact: true }).waitFor();
  const enabledSwitch=page.getByLabel('共享测试账号 启用');
  assert.equal(await enabledSwitch.isChecked(),true);
  // This controlled switch changes only after asynchronous IPC readback.
  await enabledSwitch.click();
  await page.getByText('已停用，不再分配新任务。', { exact: true }).waitFor();
  assert.equal(await enabledSwitch.isChecked(),false);
  const secondWindow = app.waitForEvent('window');
  const second = await app.evaluate(async ({ BrowserWindow }, input) => {
    const window = new BrowserWindow({show:false,width:1100,height:900,webPreferences:{preload:input.preload,backgroundThrottling:false}});
    await window.loadURL(input.url); return window.id;
  }, {preload,url});
  other = await secondWindow;
  other.setDefaultTimeout(10000);
  await other.getByLabel('共享心蓝', { exact: true }).click();
  await other.getByLabel('共享测试账号 启用').waitFor();
  assert.equal(await other.getByLabel('共享测试账号 启用').isChecked(), false);
  await page.getByLabel('名称（可选）').fill('第二共享账号');
  await page.getByRole('button', {name:'连接并共享心蓝',exact:true}).click();
  await page.getByText('第二共享账号',{exact:true}).waitFor();
  await other.getByRole('button',{name:'刷新列表',exact:true}).click();
  await other.getByText('第二共享账号',{exact:true}).waitFor();
  assert.equal(await other.locator('.shared-xinlan-card').count(),2);
  const savedIds=await page.evaluate(async()=>
    (await window.desktop.listSharedXinlan()).profiles.map(profile=>profile.id).sort());
  await page.keyboard.press('Escape');
  await page.getByRole('dialog',{name:'共享心蓝',exact:true}).waitFor({state:'hidden'});
  // The closing dialog and navigation share an accessible name. Target only
  // the navigation after its dialog has finished leaving the document.
  await page.locator('.rail-link[aria-label="共享心蓝"]').click();
  await page.getByText('共享账号 · 2',{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(async()=>
    (await window.desktop.listSharedXinlan()).profiles.map(profile=>profile.id).sort()),savedIds);
  const firstCard=page.locator('.shared-xinlan-card').filter({hasText:'共享测试账号'});
  await firstCard.getByRole('button',{name:'重新连接心蓝',exact:true}).click();
  await page.getByText('已更新原共享配置的心蓝授权。',{exact:true}).waitFor();
  assert.equal(await page.locator('.shared-xinlan-card').count(),2);
  await firstCard.getByRole('button',{name:'重命名',exact:true}).click();
  await firstCard.getByLabel('名称',{exact:true}).fill('主共享心蓝');
  await firstCard.getByRole('button',{name:'保存',exact:true}).click();
  await page.getByText('主共享心蓝',{exact:true}).waitFor();
  const minimumFont=await page.locator('.shared-xinlan').evaluate(root=>Math.min(...[...root.querySelectorAll('*')].filter(el=>el.children.length===0&&el.textContent.trim()).map(el=>parseFloat(getComputedStyle(el).fontSize))));
  assert.ok(minimumFont>=13,`minimum font ${minimumFont}`);
  await page.screenshot({path:path.join(evidence,'simulated-shared-manager.png'),fullPage:true});
  await writeFile(path.join(evidence,'result.json'),JSON.stringify({passed:true,simulated:true,sharedWindows:2,secondWindowId:second,profiles:2,minimumFont,checks:['two-window shared enabled state','connect new profile','close and reopen after connection','reconnect same profile','rename profile','minimum typography']},null,2));
  console.log(JSON.stringify({passed:true,simulated:true,evidence,minimumFont}));
} catch (error) {
  if(other) {
    await other.screenshot({path:path.join(evidence,'simulated-failure.png'),fullPage:true});
    console.error(await other.locator('body').innerText());
  }
  throw error;
} finally { await app?.close(); await server.close(); }
