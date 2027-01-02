const PHONE = /^(?:[a-f\d]{40}|[a-f\d]{8}-[a-f\d]{16})$/i;
const resultCodes = new Set([
  'updated', 'current', 'verified_cleanup_released', 'verified_cleanup_pending',
  'cleanup_released', 'cleanup_pending', 'device_busy', 'device_not_ready',
  'cleanup_not_eligible', 'package_unavailable', 'sync_failed', 'install_failed',
  'install_unconfirmed', 'executor_paused', 'executor_error',
]);
const resultMessages = {
  updated:'已安装，并通过这台手机的 USB 连接确认签名。',
  current:'已通过 USB 确认手机上的签名可用。',
  verified_cleanup_released:'已核实手机签名和原代理断开，原占用已释放。',
  verified_cleanup_pending:'已核实手机签名，原代理断开尚未确认，保留占用。',
  cleanup_released:'原任务的手机和网络占用已释放。',
  cleanup_pending:'尚未核实原代理断开，保留占用。',
  device_busy:'手机正在使用，或原网络仍在保留期内。请等待原流程。',
  device_not_ready:'指定手机的 USB 控制通道未就绪。',
  cleanup_not_eligible:'原任务与指定手机不符，或原任务尚未结束。',
  package_unavailable:'没有覆盖指定手机的签名包，需要公司 Mac 签发。',
  sync_failed:'未能读取或同步现有签名目录，请查看 Windows 客户端的同步提示。',
  install_failed:'更新未完成，请在 Windows 客户端查看这台手机的维护结果。',
  install_unconfirmed:'安装结果待核实，请勿重发。请在 Windows 客户端查看这台手机的维护结果。',
  executor_paused:'客户端正在退出、更新或配置手机连接，未启动维护。',
  executor_error:'客户端未能报告维护结果，请先核实原请求。',
};
const buildPattern = /^[0-9]{8}T[0-9]{12}Z-[a-f0-9]{8}$/;

function date(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString() : null;
}

function signature(value) {
  if (!value || !buildPattern.test(value.buildId ?? '') ||
      !/^[A-Z0-9]{10}$/.test(value.teamId ?? '') || !date(value.expiresAt)) return null;
  return {buildId:value.buildId, teamId:value.teamId, expiresAt:date(value.expiresAt)};
}

export function wdaCapability(value) {
  if (value?.version !== 1 || !Array.isArray(value.phones)) return undefined;
  return {
    version:1, syncedAt:date(value.syncedAt), syncFailed:value.syncFailed === true,
    phones:value.phones.slice(0,50).flatMap(row => {
      if (typeof row?.udid !== 'string' || !PHONE.test(row.udid)) return [];
      const verifiedAt = date(row.installed?.verifiedAt);
      const installed = signature(row.installed);
      return [{
        udid:row.udid.toLowerCase(), connected:row.connected === true, ready:row.ready === true,
        installed:installed && verifiedAt ? {...installed, verifiedAt} : null,
        available:signature(row.available),
      }];
    }),
  };
}

function cleanResult(value) {
  const code = value?.code;
  if (!resultCodes.has(code)) return null;
  const verifiedAt = date(value.verifiedAt);
  const installed = signature(value);
  if (['updated','current','verified_cleanup_released','verified_cleanup_pending'].includes(code) &&
      (!verifiedAt || !installed)) return null;
  return {code,...(installed && verifiedAt ? {...installed, verifiedAt} : {})};
}

function receipt(row) {
  let state = row.state;
  if (state === 'queued' && Date.now() - new Date(row.created_at).getTime() >= 600_000) state = 'expired';
  if (state === 'running' && Date.now() - new Date(row.started_at).getTime() >= 1_200_000) state = 'unknown';
  return {
    requestId:row.id, deviceId:row.device_id, udid:row.udid, action:row.action,
    cleanupTaskId:row.cleanup_task_id, state,
    result:row.result ? {...row.result,message:resultMessages[row.result.code]} : null,
    createdAt:row.created_at,
    startedAt:row.started_at, finishedAt:row.finished_at,
  };
}

export function createWdaControl({authPool, businessPool, transaction, audit, identity, uuid, device, fail}) {
  async function ownedRequest(client,user,id) {
    const {rows:[row]} = await client.query('SELECT * FROM online_auth_control_wda WHERE id=$1 AND user_id=$2',[id,identity(user)]);
    return row;
  }

  async function snapshot(user, deviceId) {
    const {rows:[row]} = await authPool.query('SELECT name,enabled,capabilities,last_seen_at FROM online_auth_control_executors WHERE device_id=$1 AND user_id=$2',[deviceId,identity(user)]);
    if (!row) fail(404,'Executor not found','EXECUTOR_NOT_FOUND');
    return {
      deviceId, name:row.name, online:Date.now()-new Date(row.last_seen_at).getTime()<=60000,
      enabled:row.enabled, reportedAt:row.last_seen_at, wda:row.capabilities?.wda ?? null,
    };
  }

  async function invoke(user,tool,args) {
    if (tool === 'get_wda_status') return snapshot(user,uuid(args.deviceId,'deviceId'));
    const id = uuid(args.requestId,'requestId');
    if (tool === 'get_wda_maintenance') {
      const row = await ownedRequest(authPool,user,id);
      if (!row) fail(404,'Maintenance request not found','WDA_REQUEST_NOT_FOUND');
      return receipt(row);
    }
    const deviceId = uuid(args.deviceId,'deviceId');
    if (typeof args.udid !== 'string' || !PHONE.test(args.udid)) fail(400,'Invalid phone UDID','WDA_INVALID_PHONE');
    const udid = args.udid.toLowerCase();
    const action = tool === 'install_wda' ? 'install' : 'recover';
    let taskId = null;
    if (args.itemId !== undefined) {
      const {rows:[item]} = await authPool.query(`SELECT i.task_id FROM online_auth_control_items i
        JOIN online_auth_control_batches b ON b.id=i.batch_id WHERE i.id=$1 AND b.user_id=$2 AND b.route='ios'`,
      [uuid(args.itemId,'itemId'),identity(user)]);
      if (!item) fail(404,'Original iOS task not found','WDA_ORIGINAL_TASK_NOT_FOUND');
      taskId = item.task_id;
    }
    if (action === 'recover' && !taskId) fail(400,'Original iOS task is required','WDA_ORIGINAL_TASK_NOT_FOUND');
    return transaction(async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`wda-phone:${udid}`]);
      const previous = await ownedRequest(client,user,id);
      if (previous) {
        if (previous.device_id !== deviceId || previous.udid !== udid ||
            previous.action !== action || previous.cleanup_task_id !== taskId) fail(409,'Maintenance request ID already used','WDA_REQUEST_CONFLICT');
        return receipt(previous);
      }
      const {rows:[owner]} = await client.query('SELECT enabled,capabilities,last_seen_at FROM online_auth_control_executors WHERE device_id=$1 AND user_id=$2 FOR UPDATE',[deviceId,identity(user)]);
      if (!owner?.enabled || Date.now()-new Date(owner.last_seen_at).getTime()>60000) fail(409,'Executor unavailable','EXECUTOR_UNAVAILABLE');
      if (owner.capabilities?.wda?.version !== 1) fail(409,'Executor does not support maintenance','WDA_CLIENT_UPDATE_REQUIRED');
      if (!owner.capabilities.wda.phones.some(phone=>phone.udid===udid && phone.connected && phone.ready)) fail(409,'Target phone is not ready on this executor','WDA_DEVICE_NOT_READY');
      if (taskId) {
        const {rows:[job]} = await businessPool.query('SELECT status FROM desktop_ios_jobs WHERE id=$1 AND lower(udid)=$2',[taskId,udid]);
        if (!job || job.status==='running') fail(409,'Original task is missing, belongs to a different phone or is still running','WDA_CLEANUP_NOT_ELIGIBLE');
      }
      await client.query(`UPDATE online_auth_control_wda SET state='expired',finished_at=now()
        WHERE udid=$1 AND state='queued' AND created_at<=now()-interval '10 minutes'`,[udid]);
      const {rows:[active]} = await client.query("SELECT id FROM online_auth_control_wda WHERE udid=$1 AND state IN ('queued','running')",[udid]);
      if (active) fail(409,'A maintenance request already owns this phone','WDA_DEVICE_BUSY');
      const {rows:[row]} = await client.query(`INSERT INTO online_auth_control_wda(id,user_id,device_id,udid,action,cleanup_task_id)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,[id,identity(user),deviceId,udid,action,taskId]);
      await audit(client,user,'wda_'+action,id);
      return receipt(row);
    });
  }

  async function executor(user,action,body) {
    return transaction(async client => {
      const bound = await device(client,user,body,{lock:true, enabled:action==='wdaclaim'});
      if (action === 'wdaclaim') {
        if (bound.capabilities?.wda?.version !== 1) return {job:null};
        const {rows:[previous]} = await client.query(`SELECT id,udid,action,cleanup_task_id FROM online_auth_control_wda
          WHERE device_id=$1 AND instance_id=$2 AND state='running'`,[bound.device_id,bound.instance_id]);
        const row = previous ?? (await client.query(`UPDATE online_auth_control_wda SET state='running',started_at=now(),instance_id=$2
          WHERE id=(SELECT id FROM online_auth_control_wda WHERE device_id=$1 AND state='queued'
            AND created_at>now()-interval '10 minutes' ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED)
            AND state='queued' RETURNING id,udid,action,cleanup_task_id`,[bound.device_id,bound.instance_id])).rows[0];
        return {job:row ? {requestId:row.id,udid:row.udid,action:row.action,cleanupTaskId:row.cleanup_task_id} : null};
      }
      const result = cleanResult(body.result);
      if (!result) fail(400,'Invalid maintenance result','WDA_INVALID_RESULT');
      const id = uuid(body.requestId,'requestId');
      const {rows:[row]} = await client.query(`SELECT state,result FROM online_auth_control_wda
        WHERE id=$1 AND device_id=$2 AND user_id=$3 AND instance_id=$4 FOR UPDATE`,[id,bound.device_id,identity(user),bound.instance_id]);
      if (!row) fail(409,'Original maintenance claim does not match','WDA_CLAIM_CHANGED');
      if (row.state === 'finished') {
        if (JSON.stringify(cleanResult(row.result)) !== JSON.stringify(result)) fail(409,'Maintenance receipt already recorded','WDA_RECEIPT_CONFLICT');
        return {accepted:true};
      }
      if (row.state !== 'running') fail(409,'Maintenance request was not running','WDA_CLAIM_CHANGED');
      await client.query("UPDATE online_auth_control_wda SET state='finished',finished_at=now(),result=$2::jsonb WHERE id=$1",[id,JSON.stringify(result)]);
      return {accepted:true};
    });
  }

  return {invoke,executor};
}
