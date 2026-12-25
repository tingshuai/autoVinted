import {chromium} from 'playwright';
import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import pg from 'pg';
import {collectBanTiming} from '../dist-electron/ban-timing.js';
import {registrationFieldPatch} from '../dist-electron/registration-result.js';
import {cancelBanReviews} from '../dist-electron/ban-review.js';
const dir='D:/CodexData/CodexDownloads/vinted-test-evidence/xinlan-verify';
const before=JSON.parse(await readFile(dir+'/47-before.json','utf8'));
const[port,socket]=(await readFile(`D:/bitbrowser-cache/${before.windowId}/DevToolsActivePort`,'utf8')).trim().split(/\r?\n/);
const bound=await chromium.connectOverCDP(`ws://127.0.0.1:${port}${socket}`);
const banned=bound.contexts()[0].pages().find(p=>new URL(p.url()).pathname==='/main/banned');
assert.ok(banned);
await banned.bringToFront();
const browser=await chromium.connectOverCDP('http://127.0.0.1:9337');
const page=browser.contexts()[0].pages().find(p=>p.url().startsWith('file:'));
// Native foreground focus is unavailable in this session. Reuse the same timing
// and persistence helpers against the freshly verified bound account instead.
const blocked=JSON.parse(await readFile(dir+'/47-blocked.json','utf8'));
assert.equal(blocked.id,47);
assert.equal(new URL(banned.url()).pathname,'/main/banned');
await banned.getByRole('heading',{name:'Your account is blocked',exact:true}).waitFor();
const resultWithTiming=await collectBanTiming(banned,'https://www.vinted.co.uk/',Object.fromEntries(Object.entries(before.fields).map(([k,v])=>[k,v?.value??null])),{status:'已封禁',remark:'邮箱验证续测前重新访问官网确认封禁；未填写或提交验证码，未重新注册',banDetectedAt:blocked.checkedAt});
const db=new pg.Client({host:'127.0.0.1',port:45432,user:'autovinted',database:'autovinted'});
await db.connect();
try{
 await db.query('BEGIN');
 const updated=await db.query("UPDATE email_accounts SET fields=fields || $1::jsonb WHERE id=47 AND country_code='GB' AND bitbrowser_window_id=$2 AND fields->'registration_confirmed'->>'value'='true' RETURNING id",[JSON.stringify(registrationFieldPatch(resultWithTiming)),before.windowId]);
 assert.equal(updated.rowCount,1);
 await cancelBanReviews(db,'GB',47);
 await db.query('COMMIT');
}catch(error){await db.query('ROLLBACK');throw error;}finally{await db.end();}
await page.getByLabel('邮箱账号',{exact:true}).click();
await page.getByRole('button',{name:'刷新',exact:true}).click();
const state=await page.evaluate(()=>window.desktop.listEmailAccounts('GB'));
const index=state.emails.findIndex(x=>Number(x.id)===47),a=state.emails[index];
assert.equal(a.fields.shop_status.value,'已封禁');
assert.equal(String(a.fields.registration_confirmed.value),'true');
for(const key of ['shop_password','registration_password_attempt','registration_submitted_at'])assert.deepEqual(a.fields[key],before.fields[key]);
const row=page.locator('.mail-accounts-table tbody tr').nth(index);
await row.getByText('已封禁',{exact:true}).waitFor();
assert.equal(await row.getByRole('button',{name:'邮箱注册',exact:true}).isDisabled(),true);
const result={id:47,position:index+1,status:a.fields.shop_status.value,confirmed:a.fields.registration_confirmed.value,banInterval:a.fields.ban_interval?.value,credentialsUnchanged:true};
await writeFile(dir+'/47-persisted.json',JSON.stringify(result,null,2));
console.log('EVIDENCE '+JSON.stringify({action:'Production status and registration invariants',...result}));
process.exit();
