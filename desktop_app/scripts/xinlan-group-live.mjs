import assert from 'node:assert/strict';
import pg from 'pg';
import { assignXinlanSourceGroup, xinlanSourceGroup } from '../dist-electron/xinlan-groups.js';
const id=Number(process.argv[2]); assert.ok(Number.isSafeInteger(id)&&id>0);
const db=new pg.Client({host:'127.0.0.1',port:Number(process.env.VINTED_DESKTOP_DB_PORT??45432),user:'autovinted',database:'autovinted'});
await db.connect();
try {
  const batch=(await db.query('SELECT filename FROM email_imports WHERE id=$1 AND country_code=$2',[id,'GB'])).rows[0];assert.ok(batch);
  const rows=(await db.query('SELECT email FROM email_accounts WHERE import_id=$1 AND country_code=$2',[id,'GB'])).rows;
  const name=xinlanSourceGroup('GB',batch.filename);
  const first=await assignXinlanSourceGroup(rows.map(r=>r.email),name);
  console.log('EVIDENCE '+JSON.stringify({action:'Group the explicitly selected import and verify account fields and existing memberships',...first}));
  const repeat=await assignXinlanSourceGroup(rows.map(r=>r.email),name);
  assert.equal(repeat.writes,0);
  console.log('EVIDENCE '+JSON.stringify({action:'Verify group assignment is idempotent',...repeat}));
  await db.query('UPDATE email_accounts SET xinlan_verified_group=$1 WHERE country_code=$2 AND import_id=$3',[name,'GB',id]);
} finally {await db.end();}
