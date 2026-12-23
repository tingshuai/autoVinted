import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { registerEmail } from '../dist-electron/registration.js';
import { collectBanTiming } from '../dist-electron/ban-timing.js';
import { registrationFieldPatch } from '../dist-electron/registration-result.js';
const closed = spawnSync('powershell.exe',['-NoProfile','-Command',"$p=Get-Process electron -ErrorAction SilentlyContinue | Where-Object MainWindowTitle -eq 'AutoVinted'; foreach($a in $p){[void]$a.CloseMainWindow(); if(!$a.WaitForExit(10000)){throw 'Desktop did not close'}}; exit 0"],{encoding:'utf8'});
assert.equal(closed.status,0,closed.stderr);
const app = await electron.launch({executablePath:electronPath,args:['.'],cwd:process.cwd()});
try {
  const ui = await app.firstWindow();
  await ui.getByLabel('邮箱账号',{exact:true}).click();
  await ui.getByRole('columnheader',{name:'封禁间隔',exact:true}).waitFor();
  const saved = await ui.evaluate(() => window.desktop.listEmailAccounts('GB'));
  const expected = JSON.parse(await readFile('D:/CodexData/CodexDownloads/vinted-ban-audit/backfill-result.json','utf8'));
  for (const item of expected) {
    const row = saved.emails.find(r=>String(r.id)===String(item.id));
    assert.equal(row.fields.ban_interval.value,item.interval);
    const tableRow=ui.locator('tbody tr').filter({hasText:row.email});
    await tableRow.getByRole('cell',{name:item.interval,exact:true}).waitFor();
  }
  assert.ok(await ui.evaluate(()=>document.documentElement.scrollHeight<=innerHeight));
  const th=ui.getByRole('columnheader',{name:'封禁间隔',exact:true});
  assert.ok(await th.evaluate(e=>parseFloat(getComputedStyle(e).fontSize)>=13));
  const opened=app.waitForEvent('window');
  await app.evaluate(({BrowserWindow})=>{const w=new BrowserWindow({show:true});void w.loadURL('about:blank');});
  const page=await opened;
  page.context().newPage=async()=>{
    const next=app.waitForEvent('window');
    await app.evaluate(({BrowserWindow})=>{const w=new BrowserWindow({show:false});void w.loadURL('about:blank');});
    return next;
  };
  let posts=0, originalTime;
  await page.context().route('https://www.vinted.co.uk/**',async route=>{
    const path=new URL(route.request().url()).pathname;
    let body='';
    if(route.request().method()==='POST') {posts++;body='<script>location.replace("/main/banned")</script>';}
    else if(path==='/member/register/email') body='<form method="POST" action="/submit"><input name="login" required><input name="email" type="email" required><input name="password" type="password" minlength="8" required><label><input type="checkbox" required>Terms</label><button type="submit">Continue</button></form>';
    else if(path==='/main/banned') body='<h1>Your account is blocked</h1>';
    else if(path==='/inbox') body='<span title="23/12/2026, 22:00:00">Latest appeal</span><a href="/inbox/ban" data-testid="inbox-list-item-description">Account banned</a>';
    else body=`<div data-testid="conversation-content"><div><span title="${originalTime}">now</span><p>Dear fixture, Your account has been permanently banned</p></div><div><span title="23/12/2026, 22:00:00">Appeal receipt</span></div></div>`;
    await route.fulfill({contentType:'text/html',body:`<html lang="en"><body>${body}</body></html>`});
  });
  const writes=[];
  await page.goto('https://www.vinted.co.uk/member/register/email');
  await page.bringToFront();
  const result=await registerEmail(page,{country:'GB',platformUrl:'https://www.vinted.co.uk/',email:'fixture@example.test'},async(name,op)=>{try{return await op();}catch(error){console.error(name,error);throw error;}},async r=>writes.push(registrationFieldPatch(r)));
  console.log(JSON.stringify({fixtureResult:result.status,remark:result.remark,posts}));
  assert.equal(result.status,'已封禁');assert.equal(posts,1);
  assert.ok(writes[0].registration_submitted_at,'Timestamp persisted before submit');
  const when=new Date(Math.round(Date.parse(result.registrationSubmittedAt)/1000)*1000+27000);
  const tz=await page.evaluate(()=>Intl.DateTimeFormat().resolvedOptions().timeZone);
  originalTime=new Intl.DateTimeFormat('en-GB',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(when);
  const timed=await collectBanTiming(page,'https://www.vinted.co.uk/',{},result);
  assert.equal(timed.banTimeSource,'official-message');assert.equal(timed.banInterval,'27秒');
  assert.equal(registrationFieldPatch(timed).ban_interval.value,'27秒');
  assert.equal(posts,1,'Timing reads must never submit an appeal or repeat registration');
  await writeFile('D:/CodexData/CodexDownloads/vinted-ban-audit/ui-acceptance.json',JSON.stringify({accounts:expected.length,field:'封禁间隔',fixtureInterval:timed.banInterval,posts,timezone:tz},null,2));
  console.log('PASS live six-account UI values, minimum typography, fixed page; registration submission and original-message timing fixture, single POST');
} finally {await app.close();}
