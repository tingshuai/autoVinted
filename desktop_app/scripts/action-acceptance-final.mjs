import assert from 'node:assert/strict';
import pg from 'pg';
import {readFile,writeFile} from 'node:fs/promises';
const ids=(process.env.VINTED_LIVE_ACCOUNT_IDS??'').split(',').map(Number);
assert.ok(ids.length>=3&&ids.every(id=>Number.isSafeInteger(id)&&id>0),'Provide explicit tested account IDs');
const db=new pg.Pool({host:'127.0.0.1',port:54329,database:'autovinted',user:'autovinted'});
try {
 const {rows}=await db.query("SELECT id,bitbrowser_window_id,bitbrowser_window_seq,fields FROM email_accounts WHERE country_code='GB' AND id=ANY($1::bigint[]) ORDER BY id",[ids]);
 assert.equal(rows.length,ids.length);
 assert.equal(new Set(rows.map(row=>row.bitbrowser_window_id)).size,ids.length);
 const evidence=[];
 for(const row of rows){
  const status=row.fields.shop_status?.value;
  assert.ok(['正常','已申诉','待验证手机号'].includes(status));
  assert.ok(row.bitbrowser_window_id&&row.bitbrowser_window_seq);
  assert.ok(row.fields.shop_name?.value);
  assert.ok(row.fields.shop_password?.value,'Accepted registration password must persist');
  if(status==='待验证手机号') assert.ok(row.fields.payment_method?.value);
  const [port,socket]=(await readFile(`D:/bitbrowser-cache/${row.bitbrowser_window_id}/DevToolsActivePort`,'utf8')).trim().split(/\r?\n/);
  assert.match(port,/^\d+$/);
  const actual=await(await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  assert.equal(new URL(actual.webSocketDebuggerUrl).pathname,socket);
  const tabs=(await(await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter(tab=>tab.type==='page');
  assert.ok(tabs.length>0);
  assert.equal(tabs.filter(tab=>tab.url==='about:blank').length,0,'Launch must not leave blank startup tabs');
  evidence.push({id:row.id,window:row.bitbrowser_window_seq,status,paymentMethod:row.fields.payment_method?.value??null,tabs:tabs.length,paths:tabs.map(tab=>new URL(tab.url).pathname)});
 }
 await writeFile('D:/CodexData/CodexDownloads/vinted-test-evidence/action-launch-final.json',JSON.stringify(evidence,null,2));
 console.log(JSON.stringify(evidence));
}finally{await db.end();}
