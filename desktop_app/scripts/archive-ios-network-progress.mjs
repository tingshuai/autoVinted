// Read-only business summary for the user's requested pause/archive.
import {mkdir,writeFile} from 'node:fs/promises';
import {onlineLoginStore} from '../dist-electron/online-login-store.js';
import {RemotePool} from '../dist-electron/remote-db.js';
const destination=process.argv[2];
if(!destination?.replaceAll('\\','/').startsWith('D:/CodexData/CodexDownloads/ios-network-evidence/archive-'))throw Error('Unexpected archive directory');
await mkdir(destination,{recursive:true});
const endpoint='https://43.139.54.101/api/v1';
const result={capturedAt:new Date().toISOString(),readOnly:true};let db;
try{
  const auth=await onlineLoginStore(process.env.APPDATA+'/autovinted',endpoint).read();
  db=new RemotePool(endpoint);await db.login(auth.username,auth.password);
  result.accounts=(await db.query(`SELECT id,country_code,registration_route,ios_device_udid,
    fields->'shop_status'->>'value' AS shop_status,fields->'registration_confirmed'->>'value' AS registration_confirmed,
    fields->'registration_submitted_at'->>'value' AS submitted_at
    FROM email_accounts WHERE country_code='GB' AND id=ANY($1::bigint[]) ORDER BY id`,[[285,288,289,290]])).rows;
  result.activePhoneLeases=(await db.query(`SELECT id,account_id,udid,status,phase,network_state
    FROM desktop_ios_jobs WHERE lower(udid)=ANY($1::text[]) AND (status='running' OR network_state<>'released')`,
    [['00008030-00192d4402d9802e','00008101-000a4d4c116a001e']])).rows;
  result.latestJobs=(await db.query(`SELECT id,account_id,udid,status,phase,network_state,recorder_runs
    FROM desktop_ios_jobs WHERE country_code='GB' AND account_id=ANY($1::bigint[]) ORDER BY created_at DESC LIMIT 12`,[[285,288,289,290]])).rows;
}catch(error){result.readError=String(error);}
finally{await db?.end();await writeFile(destination+'/online-summary.json',JSON.stringify(result,null,2));}
console.log(JSON.stringify({onlineSummarySaved:true,activePhoneLeases:result.activePhoneLeases?.length,readError:result.readError}));
