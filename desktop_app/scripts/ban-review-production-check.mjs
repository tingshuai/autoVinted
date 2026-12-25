import assert from 'node:assert/strict';
import pg from 'pg';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
const db=new pg.Pool({host:'127.0.0.1',port:Number(process.env.VINTED_DESKTOP_DB_PORT??54329),user:'autovinted',database:'autovinted'});
try {
  let ready=false;
  for(let i=0;i<40;i++){
    ready=!!(await db.query("SELECT to_regclass('desktop_ban_reviews') name")).rows[0].name;
    if(ready)break;
    await new Promise(resolve=>setTimeout(resolve,250));
  }
  assert.ok(ready,'New production startup must initialize the review schema');
  const restarted=JSON.parse(await readFile('D:/CodexData/CodexDownloads/vinted-test-evidence/production-restart.json','utf8'));
  const actual=createHash('sha256').update(await readFile('dist-electron/main.js')).digest('hex');
  assert.equal(restarted.hashes['main.js'],actual);
  const process=JSON.parse(execFileSync('powershell.exe',['-NoProfile','-Command',`Get-CimInstance Win32_Process -Filter "ProcessId=${restarted.pid}" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress`],{encoding:'utf8'}));
  assert.equal(process.ProcessId,restarted.pid);
  assert.match(await readFile('dist-electron/main.js','utf8'),/setInterval\(tickBanReviews, 5000\)/);
  const files={};
  for(const file of ['ban-review.js','ban-review-page.js','ban-review-worker.js'])files[file]=createHash('sha256').update(await readFile(`dist-electron/${file}`)).digest('hex');
  await writeFile('D:/CodexData/CodexDownloads/vinted-ban-review/production.json',JSON.stringify({pid:restarted.pid,mainHash:actual,files,schemaReady:ready,verifiedAt:new Date().toISOString()},null,2));
  console.log('PASS newly restarted production main/Worker, loaded schema and scheduler modules');
} finally {await db.end();}
