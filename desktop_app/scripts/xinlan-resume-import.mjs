import assert from 'node:assert/strict';
import pg from 'pg';
import { syncStoredXinlanAccounts } from '../dist-electron/xinlan-inventory.js';
import { xinlanSourceGroup } from '../dist-electron/xinlan-groups.js';
const id=Number(process.argv[2]);
assert.ok(Number.isSafeInteger(id)&&id>0,'Specify the existing GB import ID');
const db=new pg.Pool({host:'127.0.0.1',port:Number(process.env.VINTED_DESKTOP_DB_PORT??45432),database:'autovinted',user:'autovinted'});
try {
  const rows=(await db.query(`SELECT e.fields,i.filename FROM email_accounts e JOIN email_imports i
    ON (i.country_code,i.id)=(e.country_code,e.import_id) WHERE e.country_code=$1 AND e.import_id=$2 ORDER BY e.id`,['GB',id])).rows;
  assert.ok(rows.length);
  const receipt=await syncStoredXinlanAccounts(db,'GB',rows.map(r=>r.fields),{name:xinlanSourceGroup('GB',rows[0].filename),importId:id});
  console.log('EVIDENCE '+JSON.stringify({action:'Resume official API synchronization of an existing batch',batchId:id,count:rows.length,confirmed:receipt.confirmed.length,groupVerified:receipt.groupVerified,error:receipt.error??receipt.groupError??null,noNewArchive:true}));
  assert.equal(receipt.confirmed.length,rows.length);
  assert.equal(receipt.error,undefined);
  assert.equal(receipt.groupError,undefined);
  assert.equal(receipt.groupVerified,rows.length);
} finally {await db.end();}
