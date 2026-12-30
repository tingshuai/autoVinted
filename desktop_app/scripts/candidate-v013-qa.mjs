import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {_electron as electron} from 'playwright';
import {onlineLoginStore} from '../dist-electron/online-login-store.js';
import runtime from './python-runtime.cjs';
const base='D:/CodexData/CodexDownloads/av13build/win-unpacked';
const output='D:/CodexData/CodexDownloads/av13qa';await fs.mkdir(output,{recursive:true});
const saved=await onlineLoginStore(path.join(process.env.APPDATA,'autovinted'),'https://43.139.54.101/api/v1').read();
assert.ok(saved.username&&saved.password,'Saved authorized login is unavailable');
assert.equal(await runtime.digest(path.join(base,'resources/python')), (await fs.readFile(runtime.receipt,'utf8')).trim());
const {createRequire}=await import('node:module');const require=createRequire(import.meta.url);
const asar=require('@electron/asar');const archive=path.join(base,'resources/app.asar');
assert.equal(JSON.parse(asar.extractFile(archive,'package.json').toString()).version,'0.1.13');
let checked=0;
for(const file of await fs.readdir('dist-electron'))if(file.endsWith('.js')){assert.deepEqual(asar.extractFile(archive,'dist-electron/'+file),await fs.readFile('dist-electron/'+file));checked++;}
const app=await electron.launch({executablePath:path.join(base,'AutoVinted.exe'),args:['--user-data-dir='+path.join(output,'profile')],env:{...process.env,AUTOVINTED_ACCEPTANCE_MODE:'1',VITE_DEV_SERVER_URL:'',VINTED_DESKTOP_DATABASE:'',VINTED_TEST_DB_URL:''}});
try{
 const page=await app.firstWindow();
 const version=await app.evaluate(({app})=>({version:app.getVersion(),packaged:app.isPackaged,userData:app.getPath('userData')}));assert.equal(version.version,'0.1.13');assert.equal(version.packaged,true);
 await page.locator('input[autocomplete="username"]').fill(saved.username);
 await page.locator('input[autocomplete="current-password"]').fill(saved.password);
 await page.getByRole('button',{name:'登录',exact:true}).click();
 await page.getByRole('button',{name:'系统配置',exact:true}).waitFor({timeout:20000});
 const accounts=await page.evaluate(()=>window.desktop.listEmailAccounts('GB'));
 const health=await page.evaluate(()=>window.desktop.serviceStatus());
 await page.screenshot({path:path.join(output,'candidate-dashboard.png')});
 const report={...version,electronModulesCompared:checked,pythonDigest:await runtime.digest(path.join(base,'resources/python')),gbAccounts:accounts.emails.length,health,onlineReadback:true};
 await fs.writeFile(path.join(output,'candidate-qa.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}finally{await app.close();}
