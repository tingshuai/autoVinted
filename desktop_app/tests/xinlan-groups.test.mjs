import test from 'node:test';
import assert from 'node:assert/strict';
import { assignXinlanSourceGroup, xinlanSourceGroup } from '../dist-electron/xinlan-groups.js';

function fixture() {
  const groups=[{id:1,parentId:0,name:'existing'}, {id:2,parentId:0,name:'[GB] source.txt'}];
  const records=new Map([['one@example.test',{groups:[1],username:'one',OtpSecurityKey:'fixture'}],
    ['other@example.test',{groups:[],username:'other'}]]);
  const writes=[];
  return {groups,records,writes,api:{
    groups:async()=>structuredClone(groups),
    accountRecords:async()=>structuredClone(records),
    setAccount:async input=>{
      writes.push(input);
      records.get(input.email).groups=input.groups.split('|').map(name=>groups.find(g=>g.name===name).id);
      return {code:0};
    },
  }};
}
test('source group isolates countries and rejects API separator injection',()=>{
  assert.equal(xinlanSourceGroup('GB','source.txt'),'[GB] source.txt');
  assert.notEqual(xinlanSourceGroup('IT','source.txt'),xinlanSourceGroup('GB','source.txt'));
  assert.throws(()=>xinlanSourceGroup('GB','source|other.txt'));
});
test('group assignment preserves previous memberships and fields, excludes outsiders and is idempotent',async()=>{
  const f=fixture();
  const result=await assignXinlanSourceGroup(['ONE@example.test','one@example.test'],'[GB] source.txt',f.api);
  assert.equal(result.verified,1);
  assert.deepEqual(f.writes,[{email:'one@example.test',groups:'existing|[GB] source.txt'}]);
  assert.deepEqual(f.records.get('other@example.test').groups,[]);
  assert.equal((await assignXinlanSourceGroup(['one@example.test'],'[GB] source.txt',f.api)).writes,0);
});
test('unknown original membership and duplicate names stop without a write',async()=>{
  for(const change of [f=>f.records.get('one@example.test').groups.push(999),f=>f.groups.push({id:3,parentId:0,name:'existing'})]) {
    const f=fixture(); change(f);
    await assert.rejects(assignXinlanSourceGroup(['one@example.test'],'[GB] source.txt',f.api));
    assert.equal(f.writes.length,0);
  }
});
test('acknowledgment without membership and changed account fields cannot report success',async()=>{
  const f=fixture(); f.api.setAccount=async()=>({code:0});
  await assert.rejects(assignXinlanSourceGroup(['one@example.test'],'[GB] source.txt',f.api),/读回失败/);
  const g=fixture(); const write=g.api.setAccount;
  g.api.setAccount=async input=>{await write(input);g.records.get(input.email).username='changed';};
  await assert.rejects(assignXinlanSourceGroup(['one@example.test'],'[GB] source.txt',g.api),/字段发生变化/);
});
