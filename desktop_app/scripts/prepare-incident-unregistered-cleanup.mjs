import assert from 'node:assert/strict';
import path from 'node:path';
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { RemotePool } from '../dist-electron/remote-db.js';
import { onlineLoginStore } from '../dist-electron/online-login-store.js';
import { RecorderService } from '../dist-electron/recorder-service.js';
import { registrationFieldPatch } from '../dist-electron/registration-result.js';
import { registrationEligibility } from '../dist-electron/registration-eligibility.js';
import { classifyRegistrationRejection } from '../dist-electron/registration-rejection.js';

// Explicit remediation of only the two user-reported incidents. This prepares
// durable evidence; the actual application Open entry performs and verifies cleanup.
const directory = 'D:/CodexData/CodexDownloads/vinted-test-evidence/session-blocked-2026-12-29';
const appData = path.join(process.env.APPDATA, 'autovinted');
const endpoint = 'https://43.139.54.101/api/v1';
const deviceId = (await readFile(path.join(appData, 'device-id'), 'utf8')).trim();
const source = JSON.parse(await readFile(path.join(directory,'submission-auth-audit.json'),'utf8'));
const reportedScreenshot = path.join(directory, 'user-reported-session-blocked.png');
await copyFile('C:/Users/ADMINI~1/AppData/Local/Temp/codex-clipboard-7592457e-2b0c-4ad5-ba7b-e7be8174e551.png',reportedScreenshot);
const recorder = new RecorderService({ python: path.resolve('runtime/python/python.exe'),
  script: path.resolve('../db/local_service.py'), database: path.join(appData,'recorder/evidence.sqlite3') });
const db = new RemotePool(endpoint);
const runId = randomUUID(), results = [];
let seq = 0;
try {
  // Keep credentials inside the credential-store client and HTTPS transport.
  const credentials = await onlineLoginStore(appData,endpoint).read();
  assert.ok(credentials.remember && credentials.username && credentials.password);
  await db.login(credentials.username,credentials.password);
  await recorder.request('POST','/runs',{id:runId,project:'Vinted BitBrowser Desktop',flow_name:'原注册拒绝响应与用户阻断现场归档',
    flow_version:'incident-unregistered-proof-v1',status:'running',labels_json:['historical-incident','user-reported-screenshot'],
    metadata_json:{accounts:[291,292],country:'GB',reported_screenshot:reportedScreenshot,observed_now:false,
      source_note:'用户明确说明两个账号均呈现同类阻断页；附件浏览器编号为3186，292缺少单独历史阻断截图；不作为新版实时识别通过。'}});
  for(const [row,windowId,originalRun] of [[291,'a06ba66ec405487abdfd6b4226f354e4','2030f235-6204-4413-85a6-0404b6664d38'],
    [292,'a01b02e0bd2e487289eea92a43c2427b','71fa46ba-4c74-4c8b-90ca-be41f80da531']]){
    const recorded=source.find(item=>item.run===originalRun);
    assert.ok(recorded?.steps.some(step=>step.responseStatus===403&&step.responsePath==='/web/api/auth/email-register'));
    const stepId=randomUUID();
    await recorder.request('POST','/steps',{id:stepId,run_id:runId,seq:++seq,action:'核实原注册拒绝响应并线上保存未注册清理证据',status:'running',
      metadata_json:{account_row:row,window_id:windowId,source_run_id:originalRun,screenshot:reportedScreenshot,evidence_source:'user-reported-historical-blocked-page'}});
    const client=await db.connect();
    try{
      await client.query('BEGIN');
      const {rows:[account]}=await client.query(`SELECT id,fields,registration_route,bitbrowser_window_id,bitbrowser_device_id
        FROM email_accounts WHERE country_code='GB' AND id=$1 FOR UPDATE`,[row]);
      assert.ok(account && account.bitbrowser_window_id===windowId && account.bitbrowser_device_id===deviceId);
      assert.notEqual(registrationEligibility(account.fields),'registered');
      assert.ok(!['shop_name','shop_password','registration_date'].some(key=>account.fields[key]?.value));
      const at=account.fields.registration_submitted_at?.value;
      assert.ok(at);
      const result=classifyRegistrationRejection({status:'session blocked',registrationSubmittedAt:at,
        remark:`核查原始 Recorder ${originalRun}，同次注册接口 HTTP 403；用户提供对应阻断现场。仅认定本次未注册成功，不推断邮箱历史归属。`},
        {status:403,path:'/web/api/auth/email-register'},'/member/register/email');
      if(row===291){result.loginFailure='incorrect-credentials';result.candidatePasswordRejected=true;result.remark+='；后续原候选凭据单次登录明确提示 Incorrect username or password，不再次尝试该候选密码。';}
      const patch=registrationFieldPatch(result), remark=patch.registration_remark.value;
      delete patch.registration_remark;
      patch.registration_cleanup_evidence_run={value:runId};
      patch.registration_cleanup_window_id={value:windowId};
      await client.query(`UPDATE email_accounts SET fields=fields || $2::jsonb ||
        jsonb_build_object('registration_remark',jsonb_build_object('label','备注','value',concat_ws(E'\\n',
          NULLIF(fields->'registration_remark'->>'value',''),$3::text)))
        WHERE country_code='GB' AND id=$1 AND bitbrowser_window_id=$4 AND bitbrowser_device_id=$5`,
      [row,JSON.stringify(patch),remark,windowId,deviceId]);
      await client.query('COMMIT');
      const {rows:[fresh]}=await db.query(`SELECT fields->'shop_status'->>'value' AS status,
        fields->'registration_cleanup_state'->>'value' AS cleanup,fields->'registration_confirmed'->>'value' AS confirmed
        FROM email_accounts WHERE country_code='GB' AND id=$1`,[row]);
      assert.equal(fresh.status,'未注册');assert.equal(fresh.cleanup,'pending');assert.notEqual(fresh.confirmed,'true');
      results.push({row,windowId,originalRun,...fresh});
      await recorder.request('PATCH','/steps/'+stepId,{status:'passed',ended_at:new Date().toISOString()});
    }catch(error){await client.query('ROLLBACK');await recorder.request('PATCH','/steps/'+stepId,{status:'failed',error_message:error.message});throw error;}
    finally{client.release();}
  }
  await recorder.request('PATCH','/runs/'+runId,{status:'passed',ended_at:new Date().toISOString(),result_code:'historical_refusal_evidence_verified',summary:'原403和用户历史阻断现场已归档；清理待由正式打开入口执行，不重复注册或登录'});
  const receipt={runId,recordedAt:new Date().toISOString(),results,windowDeletionsByThisScript:0};
  await writeFile(path.join(directory,'incident-proof-receipt.json'),JSON.stringify(receipt,null,2));
  console.log(JSON.stringify(receipt));
} finally { await recorder.stop();await db.end(); }
