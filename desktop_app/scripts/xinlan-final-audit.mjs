import assert from 'node:assert/strict';
import pg from 'pg';
import { readFile,writeFile } from 'node:fs/promises';
import { BhMailerApi } from '../dist-electron/bhmailer-api.js';
const db=new pg.Client({host:'127.0.0.1',port:Number(process.env.VINTED_DESKTOP_DB_PORT??45432),user:'autovinted',database:'autovinted'});
await db.connect();
try {
 const api=BhMailerApi.fromEnv();assert.ok(api);
 const groups=await api.groups(), inventory=await api.accountRecords();
 const results=[];
 for(let i=1;i<=5;i++) {
  const filename=`邮箱批次0${i}_20条.txt`;
  const batches=(await db.query('SELECT id FROM email_imports WHERE country_code=$1 AND filename=$2',['GB',filename])).rows;
  assert.equal(batches.length,i<=3?1:0);
  if(i>3)continue;
  const rows=(await db.query('SELECT email,xinlan_inventory_confirmed,xinlan_verified_group,fields,bitbrowser_window_id FROM email_accounts WHERE country_code=$1 AND import_id=$2',['GB',batches[0].id])).rows;
  assert.equal(rows.length,20);
  const name='[GB] '+filename;const matched=groups.filter(g=>g.name===name&&g.parentId===0);assert.equal(matched.length,1);
  const addresses=rows.map(r=>r.email.toLowerCase()).sort();
  assert.deepEqual([...inventory].filter(([,r])=>r.groups.includes(matched[0].id)).map(([email])=>email).sort(),addresses);
  for(const row of rows) {
   assert.equal(row.xinlan_inventory_confirmed,true);assert.equal(row.xinlan_verified_group,name);
   assert.equal(row.fields.shop_status.value,'未注册');assert.equal(row.bitbrowser_window_id,null);
  }
  results.push({filename,batchId:batches[0].id,groupId:matched[0].id,verified:20,groupMembers:20});
 }
 const restart=JSON.parse(await readFile('D:/CodexData/CodexDownloads/vinted-test-evidence/production-restart.json','utf8'));
 const version=await fetch('http://127.0.0.1:9337/json/version').then(r=>r.json());assert.ok(version.Browser);
 const report={passed:true,batches:results,totalVerified:60,remainingFiles:2,remainingMailboxes:40,registeredByTest:0,restartPid:restart.pid};
 console.log('EVIDENCE '+JSON.stringify({action:'Final read-only audit of all tested source files and group memberships',...report}));
 await writeFile('D:/CodexData/CodexDownloads/vinted-test-evidence/xinlan-group-final.json',JSON.stringify(report,null,2));
} finally {await db.end();}
