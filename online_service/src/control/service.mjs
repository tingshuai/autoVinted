import { randomUUID } from 'node:crypto';
import { registrationStartReason } from './eligibility.mjs';
import {createWdaControl, wdaCapability} from './wda.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const COUNTRIES = new Set(['GB','IT']);
const PHASES = new Set(['dispatch','prepare','task-one','task-two','task-three','registration','email-verification','appeal','network-cleanup','finished']);
const STATES = new Set(['running','finished','interrupted','rejected','waiting_resources']);
const CODES = new Set(['started','completed','failed','start_rejected','resource_unavailable','interrupted','delivery_uncertain']);
const STATUSES = new Set(['未注册','注册失败','已注册','已封禁','正常','复查正常','已申诉','未核实','待验证邮箱','验证邮箱失败','待验证手机号','待验证身份ID','待验手机','未知','待复核']);
const READ_TOOLS = new Set(['list_executors','search_accounts','get_overview','list_batches','get_batch','get_task','get_wda_status','get_wda_maintenance']);
const WDA_TOOLS = new Set(['get_wda_status','get_wda_maintenance','install_wda','recover_ios_cleanup']);
const FIELD_KEYS = ['shop_status','registration_confirmed','registration_date','registration_submitted_at','registration_attempt',
  'registration_password_attempt','registration_rejected','registration_response_status','registration_response_path',
  'registration_response_at','registration_unregistered_confirmed','registration_cleanup_state','registration_review_job_id',
  'email_code_requested_at','registration_failure_kind'];
const projectedFields = `jsonb_build_object(${FIELD_KEYS.map(key=>`'${key}',e.fields->'${key}'`).join(',')})`;
export class ControlError extends Error {
  constructor(status, message, code='CONTROL_REQUEST_REJECTED') { super(message); this.status=status; this.code=code; }
}
const fail = (status,message,code) => { throw new ControlError(status,message,code); };
const uuid = (value,name) => typeof value==='string' && UUID.test(value) ? value.toLowerCase() : fail(400,`Invalid ${name}`);
const country = (value,optional=false) => value===undefined && optional ? null : COUNTRIES.has(value) ? value : fail(400,'Unsupported country');
const integer = (value,fallback,min,max) => value===undefined ? fallback : Number.isSafeInteger(value)&&value>=min&&value<=max ? value : fail(400,'Invalid numeric limit');
const accountId = value => /^(?:[1-9]\d{0,18})$/.test(String(value)) && BigInt(String(value))<=9223372036854775807n ? String(value) : fail(400,'Invalid account ID');
const cleanStatus = value => STATUSES.has(value) ? value : '未知';
const executionOutcome = value => ['passed','completed','failed','blocked','interrupted','stopped','cancelled'].includes(value)?value:'unknown';
const terminalCode = actual => ['passed','completed'].includes(actual.executionOutcome)?'completed':
  ['interrupted','stopped','cancelled'].includes(actual.executionOutcome)?'interrupted':'failed';
const json = value => JSON.stringify(value);
const taskDto = row => ({itemId:row.id,batchId:row.batch_id,country:row.country_code,accountId:String(row.account_id),
  route:row.route,taskId:row.task_id,claimToken:row.claim_token,state:row.state,phase:row.phase,code:row.code});
const batchDto = row => ({batchId:row.id,planId:row.plan_id,deviceId:row.device_id,country:row.country_code,route:row.route,
  concurrency:row.concurrency,state:row.status,createdAt:row.created_at,updatedAt:row.updated_at});

function capabilitiesOf(input={}) {
  const routes = {};
  for (const route of ['bit','ios']) routes[route] = [...new Set((Array.isArray(input.routes?.[route])?input.routes[route]:[])
    .filter(code=>COUNTRIES.has(code) && (route!=='ios'||code==='GB')))];
  const services = {};
  for (const key of ['worker','recorder','bitbrowser','online']) {
    const candidate = typeof input.services?.[key] === 'string' ? input.services[key] : input.services?.[key]?.state;
    services[key] = ['ready','unavailable','unknown'].includes(candidate) ? candidate : 'unknown';
  }
  const iosDevices = (Array.isArray(input.iosDevices)?input.iosDevices:[]).slice(0,50).flatMap(row=>
    typeof row?.udid==='string' && /^(?:[a-f\d]{40}|[a-f\d]{8}-[a-f\d]{16})$/i.test(row.udid)
      ? [{udid:row.udid.toLowerCase(),productType:/^iPhone\d+,\d+$/.test(row.productType??'')?row.productType:null,
        version:/^\d{1,2}(?:\.\d{1,2}){0,2}$/.test(row.version??'')?row.version:null,
        state:['ready','busy','setup','unavailable'].includes(row.state)?row.state:'unavailable',
        automationReadiness:['production','adapting','unsupported'].includes(row.automationReadiness)?row.automationReadiness:'unknown',
        automaticRegistration:typeof row.automaticRegistration==='boolean'?row.automaticRegistration:null}] : []);
  const networkCounts = {};
  for (const code of COUNTRIES) {
    const row=input.networkCounts?.[code];
    if(row && Number.isSafeInteger(row.total)&&row.total>=0 && Number.isSafeInteger(row.free)&&row.free>=0&&row.free<=row.total)
      networkCounts[code]={total:Math.min(row.total,10000),free:Math.min(row.free,10000)};
  }
  const wda = wdaCapability(input.wda);
  return {routes,services,iosDevices,networkCounts,...(wda ? {wda} : {})};
}

/** Fixed business operations. No model-supplied SQL, field names, credentials,
 * raw recorder content, network URLs or free-form errors cross this boundary. */
export function createControlService({authPool,businessPool}) {
  if(!authPool || !businessPool)throw new Error('Control service requires both pools');
  async function transaction(operation) {
    const client=await authPool.connect();
    try { await client.query('BEGIN'); const result=await operation(client); await client.query('COMMIT'); return result; }
    catch(error){await client.query('ROLLBACK'); if(error?.code==='23505')throw new ControlError(409,'Account or executor already reserved','CONTROL_CONFLICT');throw error;}
    finally{client.release();}
  }
  async function audit(client,user,action,target,outcome='accepted') {
    await client.query('INSERT INTO online_auth_control_audit(id,user_id,action,target_id,outcome) VALUES($1,$2,$3,$4,$5)',
      [randomUUID(),user.user_id,action,target??null,outcome]);
  }
  function identity(user){return uuid(user?.user_id,'user');}
  async function device(client,user,body,{lock=false,enabled=false}={}) {
    const id=uuid(body.deviceId,'deviceId'),instance=uuid(body.instanceId,'instanceId');
    const {rows:[row]}=await client.query(`SELECT * FROM online_auth_control_executors WHERE device_id=$1 AND user_id=$2${lock?' FOR UPDATE':''}`,[id,identity(user)]);
    if(!row)fail(404,'Executor not bound to this account','EXECUTOR_NOT_FOUND');
    if(row.instance_id!==instance)fail(409,'Executor instance changed','EXECUTOR_INSTANCE_CHANGED');
    if(enabled && (!row.enabled || Date.now()-new Date(row.last_seen_at).getTime()>60000))fail(409,'Executor is disabled or offline','EXECUTOR_UNAVAILABLE');
    return row;
  }
  const wda = createWdaControl({authPool,businessPool,transaction,audit,identity,uuid,device,fail});
  async function accounts(ids,code) {
    return (await businessPool.query(`SELECT e.id,e.email,e.enabled,e.registration_route,e.import_id,${projectedFields} AS fields,
      EXISTS(SELECT 1 FROM desktop_registration_tasks t WHERE t.country_code=e.country_code AND t.account_id=e.id AND t.status='running')
      OR EXISTS(SELECT 1 FROM desktop_ios_jobs j WHERE j.country_code=e.country_code AND j.account_id=e.id AND j.status='running') AS registration_task_running
      FROM email_accounts e WHERE e.country_code=$1 AND e.id=ANY($2::bigint[])`,[code,ids])).rows;
  }
  async function projection(item) {
    const {rows:[row]}=await businessPool.query(`SELECT t.status,t.outcome,t.finished_at,t.recorder_ids,
      COALESCE(t.result->'fields'->'shop_status'->>'value',CASE WHEN e.registration_task_id=t.id THEN e.fields->'shop_status'->>'value' END) AS business_status,
      COALESCE(t.result->'fields'->'registration_failure_kind'->>'value',CASE WHEN e.registration_task_id=t.id THEN e.fields->'registration_failure_kind'->>'value' END) AS failure_kind,
      j.evidence->'mailbox_quota'->>'code'='XINLAN_QUOTA_EXHAUSTED' AS mailbox_quota_exhausted,
      j.status AS ios_status,j.phase AS ios_phase,j.network_state,j.cleanup_state,j.recorder_runs,
      EXISTS(SELECT 1 FROM desktop_network_windows n WHERE n.run_token=$1) AS bit_held
      FROM desktop_registration_tasks t LEFT JOIN email_accounts e ON e.id=t.account_id AND e.country_code=t.country_code
      LEFT JOIN desktop_ios_jobs j ON j.id=t.id
      WHERE t.id=$1 AND t.country_code=$2 AND t.original_account_id=$3 AND t.device_id=$4 AND t.route=$5`,
      [item.task_id,item.country_code,item.account_id,item.device_id,item.route]);
    if(!row)return {known:false,businessStatus:null,execution:'unconfirmed',executionOutcome:null,reasonCode:'business_start_unconfirmed',cleanup:'unconfirmed',recorderIds:[]};
    const recorderIds=[...(Array.isArray(row.recorder_ids)?row.recorder_ids:[]),...Object.values(row.recorder_runs??{})]
      .filter(value=>typeof value==='string'&&UUID.test(value));
    const outcome=executionOutcome(row.outcome),status=cleanStatus(row.business_status);
    const reasonCode=row.mailbox_quota_exhausted?'mailbox_quota_exhausted':status==='已封禁'?'account_banned':
      ['待验证邮箱','验证邮箱失败'].includes(status)?'email_verification_pending':
      row.failure_kind==='pre-submission'?'pre_submission_failure':row.failure_kind==='form-rejected'?'registration_rejected':
      ['未知','待复核'].includes(status)?'submission_review_required':row.ios_status==='blocked'?'workflow_blocked':
      ['interrupted','stopped','cancelled'].includes(outcome)?'execution_interrupted':outcome==='failed'?'workflow_failed':
      row.status==='finished'&&['passed','completed'].includes(outcome)?'workflow_completed':'execution_in_progress';
    return {known:true,businessStatus:status,execution:row.status==='finished'?'finished':'running',executionOutcome:row.status==='finished'?outcome:null,reasonCode,
      finishedAt:row.finished_at??null,phase:PHASES.has(row.ios_phase)?row.ios_phase:item.phase,
      cleanup:item.route==='ios'?(row.network_state==='released'?'released':row.cleanup_state==='failed'||row.cleanup_state==='needs_attention'?'failed':'pending')
        :row.bit_held?'pending':row.status==='finished'?'released':'unconfirmed',recorderIds:[...new Set(recorderIds)]};
  }
  async function settleBatch(client,id) {
    const {rows:[batch]}=await client.query('SELECT * FROM online_auth_control_batches WHERE id=$1 FOR UPDATE',[id]);
    if(!batch)return;
    const {rows:[count]}=await client.query(`SELECT count(*)::int AS active FROM online_auth_control_items WHERE batch_id=$1
      AND state IN ('pending','claimed','running','interrupted')`,[id]);
    if(!count.active) {
      await client.query("UPDATE online_auth_control_batches SET status=CASE WHEN status='cancelled' THEN status ELSE 'finished' END,updated_at=now() WHERE id=$1",[id]);
      await client.query("DELETE FROM online_auth_control_gates WHERE device_id=$1 AND country_code=$2 AND kind='remote' AND token=$3",[batch.device_id,batch.country_code,id]);
    }
  }
  async function reconcile(user,batchId) {
    const {rows}=await authPool.query(`SELECT i.*,b.device_id,b.route FROM online_auth_control_items i JOIN online_auth_control_batches b ON b.id=i.batch_id
      WHERE b.user_id=$1 AND b.id=$2 AND i.state IN ('claimed','running','interrupted') ORDER BY i.position`,[identity(user),batchId]);
    for(const item of rows) {
      const actual=await projection(item);
      if(actual.execution==='finished')await transaction(async client=>{
        await ownedBatch(user,batchId,client,true);
        await client.query("UPDATE online_auth_control_items SET state='finished',phase='finished',code=$2,finished_at=COALESCE(finished_at,now()) WHERE id=$1 AND state IN ('claimed','running','interrupted')",[item.id,terminalCode(actual)]);
        await settleBatch(client,batchId);
      });
    }
  }
  async function ownedBatch(user,id,client=authPool,lock=false) {
    const {rows:[row]}=await client.query(`SELECT * FROM online_auth_control_batches WHERE id=$1 AND user_id=$2${lock?' FOR UPDATE':''}`,[uuid(id,'batchId'),identity(user)]);
    if(!row)fail(404,'Batch not found');return row;
  }
  async function readTask(user,id) {
    const {rows:[item]}=await authPool.query(`SELECT i.*,b.device_id,b.route FROM online_auth_control_items i JOIN online_auth_control_batches b ON b.id=i.batch_id
      WHERE i.id=$1 AND b.user_id=$2`,[uuid(id,'itemId'),identity(user)]);
    if(!item)fail(404,'Task not found');
    const actual=await projection(item);
    const {rows:events}=await authPool.query('SELECT phase,state,code,created_at FROM online_auth_control_events WHERE item_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100',[item.id]);
    const result=taskDto(item);delete result.claimToken;
    return {...result,actual,events:events.map(row=>({phase:row.phase,state:row.state,code:row.code,at:row.created_at}))};
  }
  async function readBatch(user,id) {
    await ownedBatch(user,id);await reconcile(user,id);
    const row=await ownedBatch(user,id);
    const {rows:items}=await authPool.query('SELECT id FROM online_auth_control_items WHERE batch_id=$1 ORDER BY position',[id]);
    return {...batchDto(row),items:await Promise.all(items.map(item=>readTask(user,item.id)))};
  }

  async function invoke(user,tool,args={}) {
    identity(user);
    if(!Array.isArray(user.scopes)||!user.scopes.includes(READ_TOOLS.has(tool)?'autovinted:read':'autovinted:control'))fail(403,'Insufficient MCP scope','INSUFFICIENT_SCOPE');
    if(!args||typeof args!=='object'||Array.isArray(args))fail(400,'Expected tool arguments');
    if(WDA_TOOLS.has(tool))return wda.invoke(user,tool,args);
    if(tool==='list_executors') {
      const {rows}=await authPool.query(`SELECT device_id,name,version,enabled,capabilities,last_seen_at FROM online_auth_control_executors WHERE user_id=$1 ORDER BY name,device_id`,[identity(user)]);
      return {executors:rows.map(row=>({deviceId:row.device_id,name:row.name,version:row.version,enabled:row.enabled,
        online:Date.now()-new Date(row.last_seen_at).getTime()<=60000,lastSeenAt:row.last_seen_at,capabilities:row.capabilities}))};
    }
    if(tool==='search_accounts') {
      const code=country(args.country,true),limit=integer(args.limit,50,1,100),offset=integer(args.offset,0,0,1000000);
      if(args.route!==undefined&&!['bit','ios'].includes(args.route))fail(400,'Invalid route');
      if(args.status!==undefined&&!STATUSES.has(args.status))fail(400,'Invalid status');
      if(args.query!==undefined&&(typeof args.query!=='string'||args.query.length>100))fail(400,'Invalid query');
      const source=args.importId===undefined?null:accountId(args.importId);
      const {rows}=await businessPool.query(`SELECT e.id,e.country_code,e.email,e.enabled,e.registration_route,e.import_id,
        e.fields->'shop_status'->>'value' AS business_status,e.registration_task_id,
        EXISTS(SELECT 1 FROM desktop_registration_tasks t WHERE t.id=e.registration_task_id AND t.status='running') AS running
        FROM email_accounts e WHERE ($1::text IS NULL OR e.country_code=$1)
        AND ($2::text IS NULL OR e.fields->'shop_status'->>'value'=$2)
        AND ($3::text IS NULL OR e.registration_route=$3) AND ($4::bigint IS NULL OR e.import_id=$4)
        AND ($5::text IS NULL OR position(lower($5) in lower(e.email))>0) ORDER BY e.id LIMIT $6 OFFSET $7`,
        [code,args.status??null,args.route??null,source,args.query??null,limit,offset]);
      return {accounts:rows.map(row=>({accountId:String(row.id),country:row.country_code,email:row.email,enabled:row.enabled,
        route:['bit','ios'].includes(row.registration_route)?row.registration_route:null,importId:String(row.import_id),
        businessStatus:cleanStatus(row.business_status),running:row.running,taskId:row.registration_task_id})),limit,offset};
    }
    if(tool==='get_overview') {
      const code=country(args.country,true);
      const times={since:args.since??args.from,until:args.until??args.to};
      const dates=['since','until'].map(key=>times[key]===undefined?null:typeof times[key]==='string'&&Number.isFinite(Date.parse(times[key]))?new Date(times[key]).toISOString():fail(400,'Invalid time range'));
      if(dates[0]&&dates[1]&&dates[0]>dates[1])fail(400,'Invalid time range');
      const {rows:counts}=await businessPool.query(`SELECT country_code,fields->'shop_status'->>'value' AS status,count(*)::int AS count
        FROM email_accounts WHERE ($1::text IS NULL OR country_code=$1) GROUP BY country_code,fields->'shop_status'->>'value' ORDER BY country_code`,[code]);
      const {rows:tasks}=await businessPool.query(`SELECT country_code,route,status,outcome,count(*)::int AS count FROM desktop_registration_tasks
        WHERE ($1::text IS NULL OR country_code=$1) AND ($2::timestamptz IS NULL OR created_at>=$2)
        AND ($3::timestamptz IS NULL OR created_at<$3) GROUP BY country_code,route,status,outcome ORDER BY country_code,route,status`,[code,...dates]);
      return {accountCounts:counts.map(row=>({country:row.country_code,status:cleanStatus(row.status),count:row.count})),
        tasks:tasks.map(row=>({country:row.country_code,route:row.route,state:row.status,outcome:executionOutcome(row.outcome),count:row.count})),
        since:dates[0],until:dates[1],note:'Account counts are current; task counts use creation time. Business outcome and cleanup are separate.'};
    }
    if(tool==='prepare_batch') {
      const code=country(args.country),id=uuid(args.deviceId,'deviceId');
      if(!['bit','ios'].includes(args.route)||args.route==='ios'&&code!=='GB')fail(400,'Unsupported route');
      const concurrency=integer(args.concurrency,1,1,16);
      if(!Array.isArray(args.accountIds)||!args.accountIds.length||args.accountIds.length>100)fail(400,'Select 1–100 account IDs');
      const ids=[...new Set(args.accountIds.map(accountId))];
      const {rows:[executor]}=await authPool.query('SELECT * FROM online_auth_control_executors WHERE device_id=$1 AND user_id=$2',[id,identity(user)]);
      if(!executor)fail(404,'Executor not found');
      if(!executor.enabled||Date.now()-new Date(executor.last_seen_at).getTime()>60000)fail(409,'Executor is disabled or offline','EXECUTOR_UNAVAILABLE');
      if(!executor.capabilities?.routes?.[args.route]?.includes(code))fail(409,'Executor does not support this route','UNSUPPORTED_CAPABILITY');
      const rows=await accounts(ids,code),byId=new Map(rows.map(row=>[String(row.id),row]));
      const {rows:reserved}=await authPool.query("SELECT account_id FROM online_auth_control_items WHERE country_code=$1 AND account_id=ANY($2::bigint[]) AND state IN ('pending','claimed','running','interrupted')",[code,ids]);
      const busy=new Set(reserved.map(row=>String(row.account_id))),accepted=[],rejected=[];
      for(const account of ids) { const reason=busy.has(account)?'account_queued':registrationStartReason(byId.get(account));if(reason)rejected.push({accountId:account,reason});else accepted.push(account); }
      if(!accepted.length)return {planId:null,accepted:[],rejected,expiresAt:null};
      const plan=randomUUID();
      const saved=await transaction(async client=>{
        const {rows:[row]}=await client.query(`INSERT INTO online_auth_control_plans(id,user_id,device_id,country_code,route,concurrency,account_ids,rejected,expires_at)
          VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,now()+interval '10 minutes') RETURNING expires_at`,[plan,identity(user),id,code,args.route,concurrency,json(accepted),json(rejected)]);
        await audit(client,user,tool,plan);return row;
      });
      return {planId:plan,deviceId:id,country:code,route:args.route,concurrency,accepted,rejected,expiresAt:saved.expires_at};
    }
    if(tool==='start_batch') {
      const planId=uuid(args.planId,'planId');
      const result=await transaction(async client=>{
        const {rows:[plan]}=await client.query('SELECT * FROM online_auth_control_plans WHERE id=$1 AND user_id=$2 FOR UPDATE',[planId,identity(user)]);
        if(!plan)fail(404,'Plan not found');
        const {rows:[existing]}=await client.query('SELECT * FROM online_auth_control_batches WHERE plan_id=$1',[planId]);
        if(existing)return batchDto(existing);
        if(new Date(plan.expires_at).getTime()<=Date.now())fail(409,'Plan expired; prepare a fresh plan','PLAN_EXPIRED');
        const {rows:[executor]}=await client.query('SELECT * FROM online_auth_control_executors WHERE device_id=$1 AND user_id=$2 FOR UPDATE',[plan.device_id,identity(user)]);
        if(!executor?.enabled||Date.now()-new Date(executor.last_seen_at).getTime()>60000)fail(409,'Executor is disabled or offline','EXECUTOR_UNAVAILABLE');
        if(!executor.capabilities?.routes?.[plan.route]?.includes(plan.country_code))fail(409,'Executor capabilities changed','UNSUPPORTED_CAPABILITY');
        const rows=await accounts(plan.account_ids,plan.country_code),byId=new Map(rows.map(row=>[String(row.id),row]));
        for(const id of plan.account_ids)if(registrationStartReason(byId.get(id)))fail(409,'Account eligibility changed; prepare a fresh plan','PLAN_CHANGED');
        const id=randomUUID();
        await client.query(`INSERT INTO online_auth_control_gates(device_id,country_code,kind,token) VALUES($1,$2,'remote',$3)`,[plan.device_id,plan.country_code,id]);
        const {rows:[batch]}=await client.query(`INSERT INTO online_auth_control_batches(id,plan_id,user_id,device_id,country_code,route,concurrency)
          VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,[id,planId,identity(user),plan.device_id,plan.country_code,plan.route,plan.concurrency]);
        for(const [position,account] of plan.account_ids.entries())await client.query(`INSERT INTO online_auth_control_items(id,batch_id,country_code,account_id,task_id,position)
          VALUES($1,$2,$3,$4,$5,$6)`,[randomUUID(),id,plan.country_code,account,randomUUID(),position]);
        await audit(client,user,tool,id);return batchDto(batch);
      });return result;
    }
    if(tool==='list_batches') {
      const code=country(args.country,true),limit=integer(args.limit,30,1,100),offset=integer(args.offset,0,0,1000000);
      const {rows}=await authPool.query(`SELECT * FROM online_auth_control_batches WHERE user_id=$1 AND ($2::text IS NULL OR country_code=$2)
        ORDER BY created_at DESC,id DESC LIMIT $3 OFFSET $4`,[identity(user),code,limit,offset]);
      for(const row of rows)await reconcile(user,row.id);
      const batches=[];for(const row of rows)batches.push(batchDto(await ownedBatch(user,row.id)));
      return {batches,limit,offset};
    }
    if(tool==='get_batch')return readBatch(user,uuid(args.batchId,'batchId'));
    if(tool==='get_task') {
      const item=await readTask(user,args.itemId);await reconcile(user,item.batchId);return readTask(user,args.itemId);
    }
    if(['pause_batch','resume_batch','cancel_pending_items'].includes(tool)) {
      const id=uuid(args.batchId,'batchId');await reconcile(user,id);
      await transaction(async client=>{
        const batch=await ownedBatch(user,id,client,true);
        if(['finished','cancelled'].includes(batch.status))return;
        if(tool==='cancel_pending_items') {
          // A claimed item has not received start authorization. start() locks the
          // same batch, so cancelling it cannot race an authorized business start.
          await client.query("UPDATE online_auth_control_items SET state='cancelled',finished_at=now() WHERE batch_id=$1 AND state IN ('pending','claimed')",[id]);
          await client.query("UPDATE online_auth_control_batches SET status='cancelled',updated_at=now() WHERE id=$1",[id]);
        }else {
          await client.query('UPDATE online_auth_control_batches SET status=$2,updated_at=now() WHERE id=$1',[id,tool==='pause_batch'?'paused':'dispatching']);
        }
        await audit(client,user,tool,id);await settleBatch(client,id);
      });return readBatch(user,id);
    }
    fail(404,'Unknown control tool');
  }

  async function executor(user,action,body={}) {
    identity(user);
    if(!body||typeof body!=='object'||Array.isArray(body))fail(400,'Expected executor body');
    if(action==='wdaclaim'||action==='wdafinish')return wda.executor(user,action,body);
    if(['register','heartbeat'].includes(action)) {
      const id=uuid(body.deviceId,'deviceId'),instance=uuid(body.instanceId,'instanceId');
      if(typeof body.enabled!=='boolean')fail(400,'Executor enablement is required');
      if(typeof body.name!=='string'||!body.name.trim()||body.name.length>100||/[\r\n\x00-\x1f]/.test(body.name))fail(400,'Invalid executor name');
      if(typeof body.version!=='string'||!/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(body.version))fail(400,'Invalid executor version');
      const capabilities=capabilitiesOf(body.capabilities);
      await transaction(async client=>{
        // Serialize first binding too; a stable install ID is an identifier,
        // not a credential or authorization to replace another user's executor.
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`control-device:${id}`]);
        const {rows:[existing]}=await client.query('SELECT * FROM online_auth_control_executors WHERE device_id=$1 FOR UPDATE',[id]);
        if(existing && existing.user_id!==identity(user))fail(403,'Executor belongs to another account','EXECUTOR_OWNER_MISMATCH');
        const changed=existing && existing.instance_id!==instance;
        const stale=existing && Date.now()-new Date(existing.last_seen_at).getTime()>60000;
        if(changed&&!stale)fail(409,'Another instance of this executor is online','EXECUTOR_INSTANCE_BUSY');
        if(action==='heartbeat'&&changed)fail(409,'Register the new executor instance first','EXECUTOR_INSTANCE_CHANGED');
        if(existing && (changed||stale||!body.enabled)) {
          await client.query("UPDATE online_auth_control_batches SET status='paused',updated_at=now() WHERE device_id=$1 AND status='dispatching'",[id]);
          if(changed) {
            // Claiming alone has no start permission. Fence the old instance and
            // return only never-authorized items to pending, without replaying work.
            await client.query(`UPDATE online_auth_control_items i SET state='pending',claim_token=NULL,claim_instance_id=NULL,claimed_at=NULL
              FROM online_auth_control_batches b WHERE b.id=i.batch_id AND b.device_id=$1 AND i.state='claimed'`,[id]);
            await client.query(`UPDATE online_auth_control_items i SET state='interrupted',code='delivery_uncertain'
              FROM online_auth_control_batches b WHERE b.id=i.batch_id AND b.device_id=$1 AND i.state='running'`,[id]);
          }
        }
        await client.query(`INSERT INTO online_auth_control_executors(device_id,user_id,name,version,enabled,instance_id,capabilities)
          VALUES($1,$2,$3,$4,$5,$6,$7::jsonb) ON CONFLICT(device_id) DO UPDATE SET name=EXCLUDED.name,version=EXCLUDED.version,
          enabled=EXCLUDED.enabled,instance_id=EXCLUDED.instance_id,capabilities=EXCLUDED.capabilities,last_seen_at=now()`,
          [id,identity(user),body.name.trim(),body.version,body.enabled,instance,json(capabilities)]);
        if(action==='register')await audit(client,user,'executor_register',id);
      });
      return {registered:true,deviceId:id,heartbeatMs:15000,offlineAfterMs:60000,wdaMaintenance:true};
    }
    if(action==='status') {
      const current=await device(authPool,user,body);
      const {rows:batches}=await authPool.query(`SELECT * FROM online_auth_control_batches WHERE user_id=$1 AND device_id=$2
        AND status<>'finished' ORDER BY created_at LIMIT 100`,[identity(user),current.device_id]);
      for(const batch of batches)await reconcile(user,batch.id);
      const {rows:items}=await authPool.query(`SELECT i.*,b.route FROM online_auth_control_items i JOIN online_auth_control_batches b ON b.id=i.batch_id
        WHERE b.user_id=$1 AND b.device_id=$2 AND i.claim_instance_id=$3 AND i.state='claimed' ORDER BY i.claimed_at,i.position`,
        [identity(user),current.device_id,current.instance_id]);
      const {rows:latest}=await authPool.query(`SELECT id,country_code,route,status FROM online_auth_control_batches WHERE user_id=$1 AND device_id=$2
        AND status<>'finished' ORDER BY created_at LIMIT 100`,[identity(user),current.device_id]);
      return {items:items.map(taskDto),batches:latest.map(row=>({id:row.id,country:row.country_code,route:row.route,status:row.status}))};
    }
    if(action==='gate') {
      const code=country(body.country),token=uuid(body.token,'token');
      if(!['acquire','release','recover'].includes(body.action))fail(400,'Invalid gate action');
      return transaction(async client=>{
        const current=await device(client,user,body,{lock:true});
        const {rows:[gate]}=await client.query('SELECT * FROM online_auth_control_gates WHERE device_id=$1 AND country_code=$2 FOR UPDATE',[current.device_id,code]);
        if(body.action==='release') {
          if(gate?.kind==='local'&&gate.token===token&&gate.instance_id===current.instance_id)
            await client.query("DELETE FROM online_auth_control_gates WHERE device_id=$1 AND country_code=$2 AND kind='local' AND token=$3 AND instance_id=$4",[current.device_id,code,token,current.instance_id]);
          return {released:!gate||gate.kind==='local'&&gate.token===token&&gate.instance_id===current.instance_id};
        }
        if(body.action==='recover') {
          if(!gate)return {released:true};
          if(gate.kind!=='local'||gate.instance_id===current.instance_id||gate.token!==token||body.previousProcessStopped!==true)
            fail(409,'Local gate requires verified previous process recovery','LOCAL_GATE_RECOVERY_REQUIRED');
          const {rows:[busy]}=await businessPool.query(`SELECT
            EXISTS(SELECT 1 FROM desktop_registration_tasks WHERE device_id=$1 AND country_code=$2 AND status='running')
            OR EXISTS(SELECT 1 FROM desktop_ios_jobs WHERE owner_device_id=$1 AND country_code=$2 AND status='running') AS busy`,[current.device_id,code]);
          if(busy.busy)fail(409,'Original business tasks must be recovered before releasing dispatch gate','LOCAL_TASKS_UNRESOLVED');
          await client.query("DELETE FROM online_auth_control_gates WHERE device_id=$1 AND country_code=$2 AND kind='local' AND token=$3",[current.device_id,code,token]);
          await audit(client,user,'local_gate_recovered',current.device_id);
          return {released:true};
        }
        if(gate && !(gate.kind==='local'&&gate.token===token&&gate.instance_id===current.instance_id))fail(409,'This country already has a local or remote dispatcher','DISPATCH_GATE_BUSY');
        if(!gate)await client.query(`INSERT INTO online_auth_control_gates(device_id,country_code,kind,token,instance_id) VALUES($1,$2,'local',$3,$4)`,[current.device_id,code,token,current.instance_id]);
        return {acquired:true};
      });
    }
    if(action==='recover') {
      const itemId=uuid(body.itemId,'itemId'),previous=uuid(body.previousInstanceId,'previousInstanceId'),claim=uuid(body.claimToken,'claimToken');
      if(body.previousProcessStopped!==true)fail(409,'Previous process exit must be verified','PROCESS_RECOVERY_REQUIRED');
      return transaction(async client=>{
        const bound=await device(client,user,body,{lock:true});
        if(previous===bound.instance_id)fail(409,'Current process cannot recover its own uncertain execution','PROCESS_RECOVERY_REQUIRED');
        const {rows:[owner]}=await client.query(`SELECT b.id FROM online_auth_control_batches b JOIN online_auth_control_items i ON i.batch_id=b.id
          WHERE i.id=$1 AND b.user_id=$2 AND b.device_id=$3`,[itemId,identity(user),bound.device_id]);
        if(!owner)fail(404,'Task not found');
        const batch=await ownedBatch(user,owner.id,client,true);
        const {rows:[item]}=await client.query('SELECT * FROM online_auth_control_items WHERE id=$1 FOR UPDATE',[itemId]);
        if(item.claim_instance_id!==previous||item.claim_token!==claim)fail(409,'Original task claim does not match','TASK_CLAIM_CHANGED');
        if(['finished','rejected','cancelled'].includes(item.state))return {recovered:true,state:item.state};
        const actual=await projection({...item,device_id:batch.device_id,route:batch.route});
        if(actual.execution==='running') {
          await client.query("UPDATE online_auth_control_items SET state='interrupted',code='delivery_uncertain' WHERE id=$1",[itemId]);
          return {recovered:false,state:'interrupted',reason:'business_task_unresolved'};
        }
        const state=actual.execution==='finished'?'finished':'rejected',code=actual.execution==='finished'?terminalCode(actual):'start_rejected';
        await client.query("UPDATE online_auth_control_items SET state=$2,phase='finished',code=$3,finished_at=COALESCE(finished_at,now()) WHERE id=$1",[itemId,state,code]);
        await audit(client,user,'task_process_recovered',itemId);await settleBatch(client,batch.id);
        return {recovered:true,state,actual};
      });
    }
    if(action==='claim') {
      const limit=integer(body.capacity,1,0,16);
      if(!limit)return {items:[]};
      // Reconcile business terminal facts before deciding concurrency capacity.
      const current=await device(authPool,user,body,{enabled:true});
      const {rows:open}=await authPool.query("SELECT id FROM online_auth_control_batches WHERE device_id=$1 AND user_id=$2 AND status IN ('dispatching','paused','cancelled')",[current.device_id,identity(user)]);
      for(const batch of open)await reconcile(user,batch.id);
      return transaction(async client=>{
        const bound=await device(client,user,body,{lock:true,enabled:true});
        const {rows:batches}=await client.query(`SELECT b.* FROM online_auth_control_batches b JOIN online_auth_control_gates g
          ON g.device_id=b.device_id AND g.country_code=b.country_code AND g.kind='remote' AND g.token=b.id
          WHERE b.device_id=$1 AND b.user_id=$2 AND b.status='dispatching' ORDER BY b.created_at FOR UPDATE OF b`,[bound.device_id,identity(user)]);
        const items=[];
        for(const batch of batches) {
          if(items.length>=limit)break;
          if(!bound.capabilities?.routes?.[batch.route]?.includes(batch.country_code))continue;
          const {rows:[count]}=await client.query("SELECT count(*)::int AS active FROM online_auth_control_items WHERE batch_id=$1 AND state IN ('claimed','running','interrupted')",[batch.id]);
          const available=Math.min(limit-items.length,batch.concurrency-count.active);
          if(available<=0)continue;
          const {rows:pending}=await client.query("SELECT * FROM online_auth_control_items WHERE batch_id=$1 AND state='pending' ORDER BY position LIMIT $2 FOR UPDATE",[batch.id,available]);
          for(const row of pending) {
            const reason=registrationStartReason((await accounts([String(row.account_id)],row.country_code))[0]);
            if(reason) {
              await client.query("UPDATE online_auth_control_items SET state='rejected',code='start_rejected',finished_at=now() WHERE id=$1",[row.id]);
              continue;
            }
            const {rows:[claimed]}=await client.query(`UPDATE online_auth_control_items SET state='claimed',claim_token=$2,claim_instance_id=$3,claimed_at=now()
              WHERE id=$1 RETURNING *`,[row.id,randomUUID(),bound.instance_id]);
            items.push(taskDto({...claimed,route:batch.route}));
          }
          await settleBatch(client,batch.id);
        }
        return {items};
      });
    }
    if(action==='start'||action==='event') {
      const itemId=uuid(body.itemId,'itemId'),claim=uuid(body.claimToken,'claimToken');
      return transaction(async client=>{
        const bound=await device(client,user,body,{lock:true,enabled:action==='start'});
        // Lock order is executor -> batch -> item for start and claim.
        const {rows:[owner]}=await client.query(`SELECT b.id FROM online_auth_control_batches b JOIN online_auth_control_items i ON i.batch_id=b.id
          WHERE i.id=$1 AND b.user_id=$2 AND b.device_id=$3`,[itemId,identity(user),bound.device_id]);
        if(!owner)fail(404,'Task not found');
        const batch=await ownedBatch(user,owner.id,client,true);
        const {rows:[item]}=await client.query('SELECT * FROM online_auth_control_items WHERE id=$1 FOR UPDATE',[itemId]);
        if(item.claim_token!==claim||item.claim_instance_id!==bound.instance_id)fail(409,'Task claim is stale','TASK_CLAIM_CHANGED');
        if(action==='start') {
          if(item.state==='running'||item.state==='interrupted') {
            // A lost authorization response is an unknown execution outcome.
            // Never issue authorization a second time, even to the same process.
            return {authorized:false,terminal:true,reason:'delivery_uncertain'};
          }
          if(item.state!=='claimed')return {authorized:false,terminal:true};
          if(batch.status!=='dispatching') {
            const state=batch.status==='cancelled'||batch.status==='finished'?'cancelled':'pending';
            await client.query('UPDATE online_auth_control_items SET state=$2,claim_token=NULL,claim_instance_id=NULL,claimed_at=NULL WHERE id=$1',[itemId,state]);
            await settleBatch(client,batch.id);
            return {authorized:false,terminal:state==='cancelled'};
          }
          if(!bound.capabilities?.routes?.[batch.route]?.includes(batch.country_code))fail(409,'Executor capabilities changed','UNSUPPORTED_CAPABILITY');
          const reason=registrationStartReason((await accounts([String(item.account_id)],item.country_code))[0]);
          if(reason) {
            await client.query("UPDATE online_auth_control_items SET state='rejected',code='start_rejected',finished_at=now() WHERE id=$1",[itemId]);
            await settleBatch(client,batch.id);return {authorized:false,terminal:true,reason};
          }
          await client.query("UPDATE online_auth_control_items SET state='running',started_at=now(),code='started' WHERE id=$1",[itemId]);
          await audit(client,user,'task_start_authorized',itemId);
          return {authorized:true,taskId:item.task_id};
        }
        const eventId=uuid(body.eventId,'eventId');
        if(!PHASES.has(body.phase)||!STATES.has(body.state)||!CODES.has(body.code))fail(400,'Invalid task event');
        const {rows:[previous]}=await client.query('SELECT item_id,phase,state,code FROM online_auth_control_events WHERE id=$1',[eventId]);
        if(previous) {
          if(previous.item_id!==itemId||previous.phase!==body.phase||previous.state!==body.state||previous.code!==body.code)fail(409,'Event ID already used','EVENT_CONFLICT');
          return {accepted:true};
        }
        if(!['claimed','running','interrupted','finished','rejected'].includes(item.state))fail(409,'Task has no start authorization','TASK_NOT_STARTED');
        if(item.state==='claimed'&&!['waiting_resources','rejected'].includes(body.state))fail(409,'Task has no start authorization','TASK_NOT_STARTED');
        const actual=await projection({...item,device_id:batch.device_id,route:batch.route});
        let state=item.state;
        if(actual.execution==='finished')state='finished';
        else if(body.state==='interrupted'&&!['finished','rejected'].includes(item.state))state='interrupted';
        // Rejected means this executor proves no business task was begun. It
        // cannot overwrite a recorded running/finished business task.
        else if(body.state==='rejected'&&!actual.known)state='rejected';
        await client.query('INSERT INTO online_auth_control_events(id,item_id,phase,state,code) VALUES($1,$2,$3,$4,$5)',[eventId,itemId,body.phase,body.state,body.code]);
        await client.query(`UPDATE online_auth_control_items SET state=$2,phase=$3,code=$4,
          finished_at=CASE WHEN $2 IN ('finished','rejected') THEN COALESCE(finished_at,now()) ELSE finished_at END WHERE id=$1`,
          [itemId,state,actual.execution==='finished'?'finished':body.phase,actual.execution==='finished'?terminalCode(actual):body.code]);
        await settleBatch(client,batch.id);return {accepted:true};
      });
    }
    fail(404,'Unknown executor action');
  }
  return {invoke,executor};
}
