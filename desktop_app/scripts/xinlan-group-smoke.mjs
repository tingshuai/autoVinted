import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import pg from 'pg';
import { syncStoredXinlanAccounts } from '../dist-electron/xinlan-inventory.js';
import { toStructuredAccount } from '../dist-electron/shared.js';

// API/DB integration only. Native controls and file selection are covered by xinlan-import-live.
const existing='existing@example.test', fresh='new@example.test', absent='absent@example.test';
const inventory=new Map([[existing,{email:existing,groups:[9],username:'keep-me'}]]);
const groups=[{id:9,parentId:0,name:'previous'},...['[GB] A.txt','[GB] B.txt','[IT] A.txt'].map((name,i)=>({id:i+1,parentId:0,name}))];
let credentialWrites=0;
const server=createServer((req,res)=>{
  const url=new URL(req.url,'http://localhost');
  let data;
  if(url.pathname==='/accountList') data={total:inventory.size,value:[...inventory.values()]};
  else if(url.pathname==='/groupList') data={total:groups.length,value:groups};
  else if(url.pathname==='/accountSet') {
    const email=url.searchParams.get('email');
    if(url.searchParams.has('groups')) {
      assert.ok(inventory.has(email));
      inventory.get(email).groups=url.searchParams.get('groups').split('|').map(name=>groups.find(g=>g.name===name).id);
    } else if(email===fresh) {
      assert.equal(url.searchParams.get('pass'),'fixture-pass');
      credentialWrites++;
      inventory.set(email,{email,groups:[],username:'new'});
    } else assert.equal(email,absent); // Acknowledge absent but never add it.
  } else {res.writeHead(400).end();return;}
  res.setHeader('Content-Type','application/json');
  res.end(JSON.stringify({code:0,data}));
});
const config={host:'127.0.0.1',port:Number(process.env.VINTED_DESKTOP_DB_PORT??45432),user:'autovinted'};
const admin=new pg.Client({...config,database:'autovinted'});
const dbName='autovinted_xinlan_acceptance_'+process.pid;
await admin.connect();
await admin.query('CREATE DATABASE '+dbName);
const db=new pg.Pool({...config,database:dbName});
try {
  await db.query('CREATE TABLE email_accounts(import_id bigint,email text,country_code text,xinlan_inventory_confirmed boolean,xinlan_verified_group text)');
  server.listen(0,'127.0.0.1');await once(server,'listening');
  process.env.XINLAN_BHMAILER_BASE='http://127.0.0.1:'+server.address().port;
  process.env.XINLAN_BHMAILER_UID='fixture';process.env.XINLAN_BHMAILER_SIGN='fixture';
  for(const [index,name] of ['[GB] A.txt','[GB] A.txt','[GB] B.txt','[IT] A.txt'].entries()) {
    const country=name.slice(1,3),importId=index+1;
    const accounts=[existing,fresh,absent].map(email=>toStructuredAccount({shop_email:email,shop_email_password:'fixture-pass',country}));
    for(const email of [existing,fresh,absent]) await db.query('INSERT INTO email_accounts(import_id,email,country_code) VALUES($1,$2,$3)',[importId,email,country]);
    const result=await syncStoredXinlanAccounts(db,country,accounts,{name,importId});
    assert.equal(result.confirmed.length,2);assert.equal(result.absent.length,1);
    assert.equal(result.groupVerified,2);assert.equal(result.groupError,undefined);
    assert.deepEqual([...result.groupMembers].sort(), [existing, fresh].sort());
    const rows=(await db.query('SELECT * FROM email_accounts WHERE import_id=$1',[importId])).rows;
    assert.equal(rows.filter(r=>r.xinlan_inventory_confirmed).length,2);
    assert.equal(rows.filter(r=>r.xinlan_verified_group===name).length,2);
    console.log('EVIDENCE '+JSON.stringify({action:'Verify isolated API/DB import and source membership',country,importId,verified:2,unverified:1,group:name}));
  }
  assert.equal(credentialWrites,1);
  assert.deepEqual(inventory.get(existing).groups,[9,1,2,3]);
  assert.equal(inventory.get(existing).username,'keep-me');
  assert.equal((await db.query("SELECT count(*)::int n FROM email_accounts WHERE country_code='GB' AND xinlan_verified_group LIKE '[IT]%' ")).rows[0].n,0);
  console.log('PASS duplicate reuse, preserved groups, authoritative read-back, source and country isolation');
} finally {
  server.closeAllConnections();server.close();await db.end();
  await admin.query('DROP DATABASE '+dbName+' WITH (FORCE)');await admin.end();
}
