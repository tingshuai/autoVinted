import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { MAIL_FIELDS, parseCodeMail, parseLoginCodeMail, validateTimezone } from './xinlan-mail.mjs';
import { XinlanPgStore } from './xinlan-store.mjs';
import {classifyXinlanQuota} from './xinlan-quota.mjs';

export const XINLAN_REGIONS = Object.freeze({
  mainland: 'https://bsh.bhdata.com:30015/bhmailer',
  hongkong: 'https://authhk.bhdata.com:30015/bhmailer',
});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const field = (account, key) => account.fields?.[key]?.value ?? '';
const publicProfile = p => ({ id:p.id, name:p.name, enabled:p.enabled, health:p.health,
  region:p.region, clientTimezone:p.client_timezone, lastCheckedAt:p.last_checked_at,
  failureReason:p.failure_reason, lastError:p.failure_reason, used:p.used, limit:p.quota_limit });

export class XinlanError extends Error {
  constructor(status, message, code = 'XINLAN_ERROR') { super(message); this.status = status; this.code = code; }
}
const bad = message => new XinlanError(400, message, 'XINLAN_INVALID_INPUT');

export function createXinlanVault(keyText) {
  const key = typeof keyText === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(keyText) ? Buffer.from(keyText, 'base64') : null;
  if (key?.length !== 32) throw new Error('ONLINE_XINLAN_ENCRYPTION_KEY must be a 32-byte base64 key');
  return {
    seal(value) {
      const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm',key,iv);
      const data = Buffer.concat([cipher.update(JSON.stringify(value),'utf8'),cipher.final()]);
      return Buffer.concat([iv,cipher.getAuthTag(),data]).toString('base64');
    },
    open(value) {
      try {
        const bytes = Buffer.from(value,'base64');
        const cipher = createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
        cipher.setAuthTag(bytes.subarray(12,28));
        return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString('utf8'));
      } catch { throw new XinlanError(503,'心蓝服务端授权存储不可读','XINLAN_VAULT_UNAVAILABLE'); }
    },
  };
}

// Only documented vendor destinations are accepted. Never return vendor messages or request URLs.
export async function callXinlan(region, authorization, action, parameters = {}, context = {}) {
  const base = XINLAN_REGIONS[region];
  if (!base) throw bad('心蓝区域无效');
  const query = new URLSearchParams({ uid:authorization.uid,sign:authorization.sign,t:String(Date.now()),...parameters });
  const started=Date.now();let phase='connect',httpStatus=null;
  try {
    // Receiving and searching can include a real mailbox login/sync. Preserve
    // the verified desktop's 45-second request budget rather than shortening it.
    const timeoutMs=['checkMail','mailReceive','mailFind'].includes(action) ? 45000 : 15000;
    const response = await fetch(`${base}/${action}?${query}`, { method:'GET',
      headers:{'User-Agent':'AutoVinted-Server-BHMailer'},signal:AbortSignal.timeout(timeoutMs),redirect:'error' });
    httpStatus=response.status;phase='http_response';
    if (!response.ok) throw new Error('Upstream HTTP response was unsuccessful');
    phase='decode_response';
    const result = await response.json();
    if (!result || !Number.isSafeInteger(result.code)) throw new Error('Invalid vendor response envelope');
    console.info(JSON.stringify({event:'xinlan.http_completed',taskId:context.taskId,requestId:context.requestId,
      action,region,httpStatus,elapsedMs:Date.now()-started}));
    return result;
  } catch(error) {
    const diagnostic={phase,httpStatus,elapsedMs:Date.now()-started,errorType:error.name,
      causeCode:/^[A-Z0-9_]+$/.test(error.cause?.code??'')?error.cause.code:undefined,
      errorStack:cleanVendorMessage(String(error.stack??error),authorization,parameters)};
    throw Object.assign(new XinlanError(503,'心蓝官方接口连接失败或超时','XINLAN_TRANSPORT'),{diagnostics:diagnostic});
  }
}

async function inventory(api, region, authorization) {
  const emails = new Set();
  let total;
  for (let page=1;page<=1000;page++) {
    const response = await api(region,authorization,'accountList',{page:String(page),top:'1000'});
    if (response.code !== 0) throw vendorError(response);
    const data = response.data;
    if (!Array.isArray(data?.value) || !Number.isSafeInteger(data.total) || data.total < 0 || data.total > 1000000
      || (total !== undefined && total !== data.total)) throw new XinlanError(503,'心蓝账号清单不完整','XINLAN_INCOMPLETE_INVENTORY');
    total = data.total;
    for (const row of data.value) {
      const email = typeof row?.email === 'string' ? row.email.trim().toLowerCase() : '';
      if (!email || emails.has(email)) throw new XinlanError(503,'心蓝账号清单无法唯一核实','XINLAN_INCOMPLETE_INVENTORY');
      emails.add(email);
    }
    if (emails.size === total) return emails;
    if (!data.value.length || emails.size > total) break;
  }
  throw new XinlanError(503,'心蓝账号清单不完整','XINLAN_INCOMPLETE_INVENTORY');
}
function cleanVendorMessage(value, authorization, parameters) {
  if (typeof value !== 'string') return '';
  let message = value;
  const sensitive = [authorization.sign, authorization.uid, parameters.id, parameters.email,
    parameters.pass, parameters.refreshtoken, parameters.clientid, parameters.tfakey, parameters.proofemail];
  for (const secret of sensitive.filter(Boolean)) {
    for (const form of [String(secret), encodeURIComponent(secret)]) {
      message = message.replaceAll(form, '[已隐藏]');
    }
  }
  return message.replace(/https?:\/\/[^\s"'<>]+/gi, '[链接已隐藏]')
    .replace(/\bBearer\s+[\w.~+/=-]+/gi, 'Bearer [已隐藏]')
    .replace(/(?:["']?(?:api[-_ ]?key|sign|uid|pass(?:word)?|(?:access|refresh)?[_ -]?token|tfakey|authorization|密码|密钥)["']?\s*[:=：]\s*)(?:"[^"]*"|'[^']*'|[^\s&,，；;]+)/gi, '[凭据已隐藏]')
    .replace(/[\w.!#$%&'*+/=?^_{|}~-]+@[\w.-]+/g, '[邮箱已隐藏]')
    .replace(/\b\d{4,8}\b/g, '[数字已隐藏]')
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ').trim();
}
function withVendorMessage(summary, response) {
  const msg = response.diagnosticMessage;
  return msg ? summary + '（心蓝：' + (msg.length > 160 ? msg.slice(0,160) + '…' : msg) + '）' : summary;
}
function quotaError(response){
  const quota=classifyXinlanQuota(response);
  if(!quota)return null;
  const error=new XinlanError(409,withVendorMessage(quota.message,response),quota.code);
  error.quotaScope=quota.scope;
  return error;
}
function vendorError(response) {
  const quota=quotaError(response);if(quota)return quota;
  const code=response.code;
  if (code === 4) return new XinlanError(503,withVendorMessage('心蓝客户端未在线',response),'XINLAN_OFFLINE');
  if (code === 3) return new XinlanError(503,withVendorMessage('心蓝授权失效，请重新连接心蓝',response),'XINLAN_AUTHORIZATION');
  return new XinlanError(503,withVendorMessage('心蓝业务码 '+code,response),'XINLAN_VENDOR_ERROR');
}
const healthOf = error => error.code === 'XINLAN_OFFLINE' ? 'offline' : error.code === 'XINLAN_AUTHORIZATION' ? 'authorization_error' : 'unknown';
const numberOrNull = x => Number.isSafeInteger(x) && x >= 0 ? x : null;

export function createXinlanService({ authPool,businessPool,encryptionKey = process.env.ONLINE_XINLAN_ENCRYPTION_KEY,
  store = new XinlanPgStore(authPool),api: requestVendor = callXinlan,now = Date.now }) {
  async function api(region, authorization, action, parameters = {}, taskId) {
    const requestId=randomUUID(),started=now();
    console.info(JSON.stringify({event:'xinlan.vendor_started',at:new Date(started).toISOString(),taskId,requestId,action,region}));
    let response;
    try { response=await requestVendor(region,authorization,action,parameters,{taskId,requestId}); }
    catch(error) {
      console.warn(JSON.stringify({event:'xinlan.vendor_failed',at:new Date(now()).toISOString(),taskId,requestId,action,
        elapsedMs:now()-started,outcome:'unknown',errorCode:error instanceof XinlanError?error.code:'UNEXPECTED_ERROR',
        diagnostic:error instanceof XinlanError?error.diagnostics:undefined}));
      throw error;
    }
    console.info(JSON.stringify({event:'xinlan.vendor_completed',at:new Date(now()).toISOString(),taskId,requestId,action,
      elapsedMs:now()-started,code:response.code}));
    // For pending responses msg is an operation ID. Successful mail payloads contain private content.
    if (response.code === 5 || (response.code === 0 && !classifyXinlanQuota(response))) return response;
    console.warn(JSON.stringify({event:'xinlan.vendor_response',action,taskId,requestId,code:response.code,
      msg:cleanVendorMessage(response.msg,authorization,parameters)}));
    return {...response,diagnosticMessage:cleanVendorMessage(response.msg,authorization,parameters)};
  }
  const vault = encryptionKey ? createXinlanVault(encryptionKey) : null;
  const requireVault = () => { if (!vault) throw new XinlanError(503,'服务端尚未配置心蓝共享存储','XINLAN_NOT_CONFIGURED'); };
  // Domain errors must commit evidence/uncertain-operation state before propagating to HTTP.
  async function locked(key, action) {
    const result = await store.locked(key, async repository => {
      try { return {value:await action(repository)}; }
      catch (error) { if (error instanceof XinlanError) return {error}; throw error; }
    });
    if (result.error) throw result.error;
    return result.value;
  }
  const stamp = () => new Date(now()).toISOString();
  const stateOf = task => vault.open(task.state_secret);
  const trace=(task,state,phase,fields={})=>{
    const entry={at:stamp(),phase,...fields};
    state.diagnostics=[...(state.diagnostics??[]),entry].slice(-200);
    console.info(JSON.stringify({event:'xinlan.mail_stage',taskId:task.id,accountId:task.account_id,
      country:task.country_code,profileId:task.profile_id,...entry}));
  };
  const saveTask = (repository,task,state) => repository.putTask({...task,state_secret:vault.seal(state)});

  async function detect(repository,p) {
    const authorization = vault.open(p.secret_blob);
    let failure, info;
    for (const region of [p.region,...Object.keys(XINLAN_REGIONS).filter(r => r !== p.region)]) {
      try {
        info = await api(region,authorization,'getApiInfo');
        if (info.code !== 0) throw vendorError(info);
        if (String(info.data?.uid) !== authorization.uid) throw new XinlanError(503,'心蓝授权身份不匹配','XINLAN_AUTHORIZATION');
        // Metadata can succeed in both regions even with an offline client.
        const emails = await inventory(api,region,authorization);
        p = {...p,region,health:'available',last_checked_at:stamp(),failure_reason:null,
          used:numberOrNull(info.data?.times),quota_limit:numberOrNull(info.data?.maxTimes)};
        await repository.putProfile(p);
        return {profile:p,authorization,emails};
      } catch (error) {
        if (!(error instanceof XinlanError)) throw error;
        // Prefer explicit authorization failure, then a real offline result, over a transport error.
        const priority=code => ({XINLAN_AUTHORIZATION:4,XINLAN_INCOMPLETE_INVENTORY:3,XINLAN_OFFLINE:2}[code] ?? 1);
        if (!failure || priority(error.code)>priority(failure.code)) failure=error;
      }
    }
    await repository.putProfile({...p,health:healthOf(failure),last_checked_at:stamp(),failure_reason:failure.message,
      used:numberOrNull(info?.data?.times) ?? p.used,quota_limit:numberOrNull(info?.data?.maxTimes) ?? p.quota_limit});
    throw failure;
  }

  function authorizationInput(body) {
    if (typeof body.uid !== 'string' || !/^\d{1,32}$/.test(body.uid.trim())
      || typeof body.sign !== 'string' || !/^[\x21-\x7e]{6,256}$/.test(body.sign.trim())) throw bad('心蓝授权格式无效');
    return {uid:body.uid.trim(),sign:body.sign.trim()};
  }
  function profileInput(body,p) {
    const name = body.name === undefined ? p?.name ?? '心蓝共享账号' : body.name;
    if (typeof name !== 'string' || !name.trim() || name.length > 100) throw bad('心蓝名称须为1至100个字符');
    const region = body.region ?? p?.region ?? 'mainland';
    if (!XINLAN_REGIONS[region]) throw bad('心蓝区域无效');
    if (body.enabled !== undefined && typeof body.enabled !== 'boolean') throw bad('心蓝启用状态无效');
    let zone;
    try { zone=validateTimezone(body.clientTimezone ?? p?.client_timezone ?? 'Asia/Shanghai'); }
    catch { throw bad('心蓝客户端时区无效'); }
    return {name:name.trim(),region,client_timezone:zone,enabled:body.enabled ?? p?.enabled ?? true};
  }
  const presentTask = t => ({id:t.id,profileId:t.profile_id,status:t.status,ready:t.status === 'ready' || t.status === 'received'});
  async function account(accountId,countryCode) {
    if (!Number.isSafeInteger(accountId) || accountId < 1 || !['GB','IT'].includes(countryCode)) throw bad('账号或国家无效');
    const row = (await businessPool.query('SELECT id,email,country_code,fields FROM email_accounts WHERE id=$1 AND country_code=$2',[accountId,countryCode])).rows[0];
    if (!row) throw new XinlanError(404,'当前国家没有该邮箱账号','XINLAN_ACCOUNT_NOT_FOUND');
    const email = String(row.email ?? '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad('账号邮箱无效');
    return {...row,email};
  }
  function credentialParameters(row) {
    const result = {};
    const pass=field(row,'shop_email_password');
    if (pass) result.pass=String(pass);
    const oauth=String(field(row,'login_credentials')).trim();
    if (oauth.startsWith('M.C') || oauth.length >= 120) {
      const uuid=oauth.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0];
      result.refreshtoken=uuid ? oauth.replace(new RegExp(`----+${uuid}$`),'').replace(/----+$/,'') : oauth;
      if (uuid) result.clientid=uuid;
    }
    for (const [key,source] of [['tfakey','two_factor_auth'],['proofemail','recovery_email']]) {
      if (field(row,source)) result[key]=String(field(row,source));
    }
    return result;
  }

  return {
    configured:Boolean(vault),
    async listProfiles() { requireVault(); return {profiles:(await store.listProfiles()).map(publicProfile)}; },
    async matchLocalClient(id,body) {
      requireVault();
      if(!UUID.test(id)||!body||typeof body.uidHash!=='string'||!/^[a-f\d]{64}$/.test(body.uidHash))throw bad('本机心蓝身份摘要无效');
      const profile=await store.profile(id);
      if(!profile)throw new XinlanError(404,'心蓝配置不存在');
      return {matched:profile.enabled===true&&profile.uid_hash===body.uidHash};
    },
    async saveProfile(body,id) {
      requireVault();
      if (id && !UUID.test(id)) throw bad('心蓝配置编号无效');
      return locked('profiles',async repository => {
        let p=id ? await repository.profile(id) : null;
        if (id && !p) throw new XinlanError(404,'心蓝配置不存在');
        const input=profileInput(body,p);
        const reconnect=body.uid !== undefined || body.sign !== undefined;
        const authorization=reconnect || !p ? authorizationInput(body) : vault.open(p.secret_blob);
        const hash=createHash('sha256').update(authorization.uid).digest('hex');
        if ((await repository.listProfiles()).some(other => other.id !== id && other.uid_hash === hash)) throw new XinlanError(409,'该心蓝已共享，请在原配置重新连接','XINLAN_DUPLICATE_PROFILE');
        p={...p,...input,id:id ?? randomUUID(),uid_hash:hash,secret_blob:vault.seal(authorization),
          revision:(p?.revision ?? 0)+(reconnect || !p || input.region !== p.region || input.client_timezone !== p.client_timezone ? 1 : 0),health:reconnect || !p ? 'unknown' : p.health,
          last_checked_at:p?.last_checked_at ?? null,failure_reason:null,used:p?.used ?? null,quota_limit:p?.quota_limit ?? null};
        await repository.putProfile(p);
        // Store successful connection even when the client goes offline during validation.
        if (reconnect || !id) { try { p=(await detect(repository,p)).profile; } catch (error) { if (!(error instanceof XinlanError)) throw error; p=await repository.profile(p.id); } }
        return {profile:publicProfile(p)};
      });
    },
    async checkProfile(id) {
      requireVault();
      if (!UUID.test(id)) throw bad('心蓝配置编号无效');
      return locked('profiles',async repository => {
        let p=await repository.profile(id);
        if (!p) throw new XinlanError(404,'心蓝配置不存在');
        if (p.last_checked_at && now()-new Date(p.last_checked_at).getTime() < 30000) return {profile:publicProfile(p)};
        try { p=(await detect(repository,p)).profile; } catch (error) { if (!(error instanceof XinlanError)) throw error; p=await repository.profile(id); }
        return {profile:publicProfile(p)};
      });
    },
    async prepare(userId,body) {
      requireVault();
      const purpose=body.purpose ?? 'email-verification';
      if (!['email-verification','login-activity'].includes(purpose)) throw bad('取码用途无效');
      if (!UUID.test(body.requestId ?? '')) throw bad('取码请求编号无效');
      if (body.previousTaskId != null && !UUID.test(body.previousTaskId)) throw bad('原取码任务编号无效');
      const row=await account(body.accountId,body.countryCode);
      // A shared lock serializes inventory read/add/readback across all devices and service processes.
      return locked('profiles',async repository => {
        const previous=await repository.taskByRequest(userId,body.requestId);
        if (previous) {
          if (String(previous.account_id) !== String(row.id) || previous.country_code !== row.country_code) throw new XinlanError(409,'请求编号已用于其他账号');
          if (new Date(previous.expires_at).getTime() < now()) throw new XinlanError(409,'取码准备已过期，请重新准备');
          if ((stateOf(previous).previousTaskId ?? null) !== (body.previousTaskId ?? null)) throw new XinlanError(409,'请求编号已用于其他取码上下文');
          if ((stateOf(previous).purpose ?? 'email-verification') !== purpose) throw new XinlanError(409,'请求编号已用于其他取码用途');
          return presentTask(previous);
        }
        let ancestor;
        let profiles;
        if (body.previousTaskId != null) {
          ancestor=await repository.task(body.previousTaskId);
          if (!ancestor || ancestor.user_id !== userId) throw new XinlanError(404,'原取码任务不存在');
          if (String(ancestor.account_id) !== String(row.id) || ancestor.country_code !== row.country_code) throw new XinlanError(409,'原取码任务不属于当前账号和国家');
          if (new Date(ancestor.expires_at).getTime() <= now()) throw new XinlanError(409,'原取码上下文已过期，请重新开始任务');
          const context=stateOf(ancestor),profile=await repository.profile(ancestor.profile_id);
          if ((context.purpose ?? 'email-verification') !== purpose) throw new XinlanError(409,'不能沿用其他用途的取码任务');
          if (!profile || profile.revision !== context.profileRevision || context.email !== row.email) throw new XinlanError(409,'原取码授权或邮箱已变更，请重新开始任务');
          // Disablement stops initial allocation; an already-started job retains its profile.
          profiles=[profile];
        } else profiles=(await repository.listProfiles()).filter(p => p.enabled)
          .sort((a,b) => Number(b.health === 'available')-Number(a.health === 'available'));
        if (!profiles.length) throw new XinlanError(503,'没有已启用的共享心蓝','XINLAN_NO_PROFILE');
        let selected,lastError;
        for (const p of profiles) {
          const recent=p.last_checked_at && now()-new Date(p.last_checked_at).getTime() < 60000;
          if (recent && p.health !== 'available') { lastError=new XinlanError(503,p.failure_reason ?? '共享心蓝暂不可用'); continue; }
          try {
            if (recent && p.health === 'available') {
              const authorization=vault.open(p.secret_blob);
              try { selected={profile:p,authorization,emails:await inventory(api,p.region,authorization)}; }
              catch { selected=await detect(repository,p); }
            } else selected=await detect(repository,p);
            break;
          }
          catch (error) { if (!(error instanceof XinlanError)) throw error; lastError=error; }
        }
        if (!selected) throw lastError;
        const {profile:p,authorization,emails}=selected;
        if (!emails.has(row.email)) {
          const parameters=credentialParameters(row);
          if (!parameters.pass && !parameters.refreshtoken) throw new XinlanError(409,'目标邮箱未在心蓝中，且没有可用邮箱凭据','XINLAN_MAILBOX_CREDENTIALS');
          // Do not retry an uncertain write; complete inventory readback is the authority.
          try {
            let result=await api(p.region,authorization,'accountSet',{email:row.email,...parameters});
            if (result.code === 1) result=await api(p.region,authorization,'setAccount',{email:row.email,...parameters});
          } catch (error) { if (!(error instanceof XinlanError)) throw error; }
          let verified;
          try { verified=await inventory(api,p.region,authorization); }
          catch (error) {
            if (error instanceof XinlanError) await repository.updateHealth(p.id,p.revision,healthOf(error),stamp(),error.message);
            throw error;
          }
          if (!verified.has(row.email)) throw new XinlanError(503,'补入后未能从完整清单核实目标邮箱','XINLAN_MAILBOX_NOT_READY');
        }
        const task={id:randomUUID(),user_id:userId,request_id:body.requestId,account_id:row.id,country_code:row.country_code,
          profile_id:p.id,status:'ready',created_at:stamp(),expires_at:new Date(Math.min(now()+60*60_000,
            ancestor ? new Date(ancestor.expires_at).getTime() : Infinity)).toISOString()};
        await saveTask(repository,task,{email:row.email,authorization,region:p.region,clientTimezone:p.client_timezone,
          profileRevision:p.revision,previousTaskId:body.previousTaskId ?? null,attempts:0,nextReadAt:0,purpose});
        return presentTask(task);
      });
    },
    async code(userId,id,body) {
      requireVault();
      if (!UUID.test(id)) throw bad('取码任务编号无效');
      if (body.sync !== undefined && typeof body.sync !== 'boolean') throw bad('同步复查参数无效');
      return locked('task:'+id,async repository => {
        const task=await repository.task(id);
        if (!task || task.user_id !== userId) throw new XinlanError(404,'取码任务不存在');
        if (new Date(task.expires_at).getTime() < now()) throw new XinlanError(409,'取码任务已过期');
        const state=stateOf(task);
        const loginActivity=state.purpose==='login-activity';
        const since=typeof body.requestedAfter === 'number' ? body.requestedAfter : Date.parse(body.requestedAfter);
        if (!Number.isFinite(since) || since < new Date(task.created_at).getTime()-60000 || since > now()+60000) throw bad('本次验证码请求时间无效');
        if (state.requestedAfter !== undefined && state.requestedAfter !== since) throw new XinlanError(409,'同一任务不能更换验证码请求时间');
        if (task.status === 'received') return {status:'received',receipt:state.receipt};
        if (task.status === 'failed') {
          const error=new XinlanError(409,state.failureReason ?? '取码任务已停止',state.failureCode ?? 'XINLAN_ERROR');
          if(state.quotaScope)error.quotaScope=state.quotaScope;
          throw error;
        }
        const current=await repository.profile(task.profile_id);
        if (!current || current.revision !== state.profileRevision) throw new XinlanError(409,'共享授权已变更，请重新准备取码');
        if (state.inflight) throw new XinlanError(409,'上次收信请求结果不明，停止重复请求','XINLAN_UNCERTAIN_REQUEST');
        if (state.syncStage === 'complete') return {status:'empty',reason:state.failureReason};
        // Finish an existing checkMail/getResult before starting the one fallback sync.
        if (body.sync && !state.syncStage && !state.checkId) {
          state.syncStage='receiving';state.syncStartedAt=stamp();state.nextReadAt=0;
          trace(task,state,'fallback_sync_started');
        }
        if (now() < state.nextReadAt) return {status:'pending',retryAfterMs:state.nextReadAt-now(),
          diagnostic:{phase:'backoff',attempts:state.attempts,nextReadAt:state.nextReadAt,taskId:task.id}};
        state.requestedAfter=since;
        const sender='no-reply@'+(task.country_code === 'GB' ? 'vinted.co.uk' : 'vinted.it');
        let response;
        try { if (state.checkId) {
          trace(task,state,'observe_original_async_operation',{attempt:state.attempts});
          response=await api(state.region,state.authorization,'getResult',{id:state.checkId},task.id);
        } else {
          const countsRead=!state.syncStage;
          if (countsRead && state.attempts >= 20) throw new XinlanError(409,'本次收信已达到查询次数上限','XINLAN_POLL_LIMIT');
          if (countsRead) state.attempts++;
          state.inflight=true;
          // Persist the dispatch marker outside this transaction before calling the vendor.
          // A lost process after dispatch must not silently send a second checkMail.
          await saveTask(repository,task,state);
          const action=state.syncStage === 'receiving' ? 'mailReceive' : state.syncStage === 'searching' ? 'mailFind' : 'checkMail';
          trace(task,state,'vendor_dispatch',{action,attempt:state.attempts,requestedAfter:new Date(since).toISOString()});
          await saveTask(repository,task,state);
          response=await api(state.region,state.authorization,action,action === 'mailReceive' ? {email:state.email} : {
            email:state.email,from:sender,sent:String(since),fields:MAIL_FIELDS,exmode:'1',
            ...(loginActivity?{title:'Verify your recent login'}:{})},task.id);
          state.inflight=false;
        } } catch (error) {
          trace(task,state,'vendor_request_failed',{attempt:state.attempts,inflight:state.inflight,
            reasonCode:error instanceof XinlanError?error.code:'UNEXPECTED_ERROR',outcome:'unknown',
            transport:error instanceof XinlanError?error.diagnostics:undefined});
          await saveTask(repository,task,state);
          if (error instanceof XinlanError) await repository.updateHealth(task.profile_id,state.profileRevision,healthOf(error),stamp(),error.message);
          throw error;
        }
        if (response.code === 5) {
          if (!state.checkId && (typeof response.msg !== 'string' || !response.msg || response.msg.length > 256)) throw new XinlanError(503,'心蓝异步任务编号缺失');
          state.checkId=state.checkId ?? response.msg;
          state.nextReadAt=now()+3000;
          trace(task,state,'async_operation_pending',{attempt:state.attempts,nextReadAt:state.nextReadAt});
          await saveTask(repository,task,state);
          return {status:'pending',retryAfterMs:3000};
        }
        state.checkId=null;
        const quota=quotaError(response);
        if(quota){
          task.status='failed';state.failureReason=quota.message;state.failureCode=quota.code;state.quotaScope=quota.quotaScope;
          await saveTask(repository,task,state);
          throw quota;
        }
        if (response.code !== 0 && response.code !== 7) {
          const error=vendorError(response);
          task.status='failed';state.failureReason=error.message;state.failureCode=error.code;
          await saveTask(repository,task,state);
          if (['XINLAN_OFFLINE','XINLAN_AUTHORIZATION'].includes(error.code)) {
            await repository.updateHealth(task.profile_id,state.profileRevision,healthOf(error),stamp(),error.message);
          }
          throw error;
        }
        if (state.syncStage === 'receiving') {
          state.syncStage='searching';state.nextReadAt=0;
          await saveTask(repository,task,state);
          return {status:'pending',retryAfterMs:0};
        }
        if (response.code === 0) {
          try {
            state.receipt=(loginActivity?parseLoginCodeMail:parseCodeMail)(response,state.email,sender,since,state.clientTimezone,now());
            task.status='received';
            trace(task,state,'receipt_accepted',{attempt:state.attempts,receivedAt:state.receipt.receivedAt,
              requestedAfter:state.receipt.requestedAfter,expiresAt:state.receipt.expiresAt,
              validForSeconds:state.receipt.validForSeconds,validitySource:state.receipt.validitySource,
              messageAgeMs:now()-Date.parse(state.receipt.receivedAt)});
            await saveTask(repository,task,state);
            return {status:'received',receipt:state.receipt};
          } catch (error) {
            state.failureReason=error.message;
            trace(task,state,'receipt_rejected',{attempt:state.attempts,
              reasonCode:error.code??(loginActivity&&error.message==='登录验证码已过期'?'XINLAN_CODE_EXPIRED':'MAIL_RECEIPT_INVALID')});
            if (error.code==='XINLAN_CODE_EXPIRED' || error.code==='XINLAN_CODE_VALIDITY_UNKNOWN'
                || loginActivity && error.message==='登录验证码已过期') {
              task.status='failed';state.failureCode=error.code??'XINLAN_CODE_EXPIRED';await saveTask(repository,task,state);
              throw new XinlanError(409,error.message,state.failureCode);
            }
          }
        } else state.failureReason=withVendorMessage('尚未收到当前邮箱本次请求的数字验证码',response);
        if (state.syncStage === 'searching' && response.code === 7 && /下载中|downloading/i.test(String(response.msg ?? ''))) {
          // The sync completed, but its message content is not ready. Observe
          // that same download instead of declaring an empty inbox or syncing again.
          state.nextReadAt=now()+3000;
          await saveTask(repository,task,state);
          return {status:'pending',retryAfterMs:3000,reason:state.failureReason};
        }
        if (state.syncStage === 'searching') {
          state.syncStage='complete';state.syncCompletedAt=stamp();
          await saveTask(repository,task,state);
          return {status:'empty',reason:state.failureReason};
        }
        state.nextReadAt=now()+Math.min(20000*2**(state.attempts-1),loginActivity?60000:120000);
        trace(task,state,'retry_scheduled',{attempt:state.attempts,code:response.code,nextReadAt:state.nextReadAt});
        await saveTask(repository,task,state);
        return {status:'pending',retryAfterMs:state.nextReadAt-now(),reason:state.failureReason};
      });
    },
    async refresh() {
      if (!vault) return;
      for (const p of await store.listProfiles()) {
        if (!p.enabled || (p.last_checked_at && now()-new Date(p.last_checked_at).getTime() < 60000)) continue;
        await this.checkProfile(p.id).catch(() => {});
      }
      await store.prune();
    },
  };
}
