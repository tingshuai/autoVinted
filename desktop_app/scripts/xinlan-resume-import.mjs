import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { RemotePool } from '../dist-electron/remote-db.js';
import { syncStoredXinlanAccounts } from '../dist-electron/xinlan-inventory.js';
import { xinlanSourceGroup } from '../dist-electron/xinlan-groups.js';
const id=Number(process.argv[2]);
assert.ok(Number.isSafeInteger(id)&&id>0,'Specify the existing GB import ID');
const passwordFile = process.env.AUTOVINTED_OPERATOR_PASSWORD_FILE;
if (!passwordFile) throw new Error('Set AUTOVINTED_OPERATOR_PASSWORD_FILE to the protected operator password file.');
const db = new RemotePool(process.env.AUTOVINTED_ONLINE_API_URL ?? 'https://43.139.54.101/api/v1');
try {
  await db.login('operator', (await readFile(passwordFile, 'utf8')).trim());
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
