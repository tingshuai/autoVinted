import pg from 'pg';
import {chromium} from 'playwright';
import {writeFile,mkdir,readFile} from 'node:fs/promises';
import {BitBrowserApi} from '../dist-electron/adapters.js';
import {scenarioScreenshot} from '../dist-electron/registration-evidence.js';
import {closeAccountWindow} from '../dist-electron/window-cleanup.js';
import {waitForAccountAppeal} from './batch-email-await-appeal.mjs';
const id=Number(process.argv[2]),country=process.env.BATCH_EMAIL_COUNTRY??'GB';
const db=new pg.Client({host:'127.0.0.1',port:45432,user:'autovinted',database:'autovinted'});await db.connect();
const dir='D:/CodexData/CodexDownloads/vinted-test-evidence/batch-email';await mkdir(dir,{recursive:true});
const app=await chromium.connectOverCDP('http://127.0.0.1:9337');
try{
 const {rows:[a]}=await db.query(`SELECT * FROM email_accounts WHERE id=$1 AND country_code=$2`,[id,country]);
 if(!a)throw new Error('Account disappeared from its country');
 const confirmed=a.fields.registration_confirmed?.value==='true';
 const submitted=a.fields.registration_submitted_at?.value;
 const windowId=a.bitbrowser_window_id;
 const api=new BitBrowserApi();let screenshot=null;
 if(windowId){
  const [port,socket]=(await readFile(`D:/bitbrowser-cache/${windowId}/DevToolsActivePort`,'utf8')).trim().split(/\r?\n/);
  const browser=await chromium.connectOverCDP(`ws://127.0.0.1:${port}${socket}`);
  try{const page=browser.contexts()[0].pages().find(p=>p.url().startsWith('https://www.vinted.co.uk/'));if(page)screenshot=await scenarioScreenshot(page,{account_row:id,action:'full-launch-terminal-after-renderer-loss'});}finally{await browser.close();}
  await waitForAccountAppeal(id,()=>{});
  await closeAccountWindow(api,windowId);
 }
 const output={id,country,import_id:a.import_id,filename:(await db.query('SELECT filename FROM email_imports WHERE id=$1 AND country_code=$2',[a.import_id,country])).rows[0]?.filename,status:a.fields.shop_status?.value,registration_confirmed:a.fields.registration_confirmed?.value,submitted_at:submitted,registration_attempt:a.fields.registration_attempt?.value,username:a.fields.shop_name?.value,windowId,windowSeq:a.bitbrowser_window_seq,screenshot,recordedAt:new Date().toISOString(),action:'terminal_reconcile_after_renderer_loss'};
 await writeFile(`${dir}/${id}-final.json`,JSON.stringify(output,null,2));
 console.log('EVIDENCE '+JSON.stringify({action:'Persist terminal state after renderer closed; do not repeat registration',...output}));
}finally{await app.close();await db.end();}
process.exit();
