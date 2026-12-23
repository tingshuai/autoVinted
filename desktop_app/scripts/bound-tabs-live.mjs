import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import pg from 'pg';
import {readFile,writeFile} from 'node:fs/promises';
import {closeEmptyStartupTabs} from '../dist-electron/browser-tabs.js';
const row=Number(process.env.VINTED_LIVE_ACCOUNT_ID);
assert.ok(Number.isSafeInteger(row)&&row>0);
const db=new pg.Pool({host:'127.0.0.1',port:54329,database:'autovinted',user:'autovinted'});
const evidence={row,passes:[]};
try {
 const {rows:[account]}=await db.query("SELECT bitbrowser_window_id FROM email_accounts WHERE id=$1 AND country_code='GB'",[row]);
 assert.ok(account?.bitbrowser_window_id);
 const [port,socket]=(await readFile(`D:/bitbrowser-cache/${account.bitbrowser_window_id}/DevToolsActivePort`,'utf8')).trim().split(/\r?\n/);
 assert.match(port,/^\d+$/);assert.match(socket,/^\/devtools\/browser\/[a-z0-9-]+$/i);
 const actual=await(await fetch(`http://127.0.0.1:${port}/json/version`)).json();
 assert.equal(new URL(actual.webSocketDebuggerUrl).pathname,socket);
 for(let attempt=0;attempt<3;attempt++){
  const browser=await chromium.connectOverCDP(`ws://127.0.0.1:${port}${socket}`);
  try {
   const context=browser.contexts()[0];
   const keep=context.pages().find(p=>p.url().startsWith('https://www.vinted.co.uk/'));
   assert.ok(keep,'Must preserve the account business page');
   const before=context.pages().map(p=>p.url().split('?')[0]);
   const closed=await closeEmptyStartupTabs(context,keep);
   const after=context.pages().map(p=>p.url().split('?')[0]);
   assert.deepEqual(after.filter(url=>url!=='about:blank').sort(),before.filter(url=>url!=='about:blank').sort());
   assert.ok(!after.includes('about:blank'));
   if(attempt) assert.equal(closed,0,'Reconnect must not add blank tabs');
   evidence.passes.push({attempt,before:before.length,closed,after:after.length,paths:after.map(url=>new URL(url).pathname)});
  } finally {await browser.close();}
 }
 await writeFile(`D:/CodexData/CodexDownloads/vinted-test-evidence/bound-tabs-${row}.json`,JSON.stringify(evidence,null,2));
 console.log(JSON.stringify(evidence));
} finally {await db.end();}
