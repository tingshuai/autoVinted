import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountLocks } from '../dist-electron/account-locks.js';

test('different accounts and countries proceed while the same account/window is reserved',()=>{
 const locks=new AccountLocks();
 locks.acquire('a','GB',[{row:1,windowId:'a'}]);
 locks.acquire('b','GB',[{row:2,windowId:'b'}]);
 locks.acquire('c','IT',[{row:1,windowId:'c'}]);
 assert.throws(()=>locks.acquire('dup','GB',[{row:'1'}]),/正在执行/);
 assert.throws(()=>locks.acquire('window','IT',[{row:3,windowId:'a'}]),/正在执行/);
 locks.release('a');assert.equal(locks.busy('GB',1),false);assert.equal(locks.busy('GB',2),true);
 locks.acquire('new','GB',[{row:1,windowId:'a'}]);locks.release('a');assert.equal(locks.busy('GB',1),true);
});
test('batch reservations are atomic and completed rows release independently',()=>{
 const locks=new AccountLocks();locks.acquire('a','GB',[{row:1}]);
 assert.throws(()=>locks.acquire('batch','GB',[{row:2},{row:1}]),/正在执行/);
 assert.equal(locks.busy('GB',2),false);
 locks.acquire('batch','GB',[{row:2},{row:3}]);locks.release('batch',2);
 assert.equal(locks.busy('GB',2),false);assert.equal(locks.busy('GB',3),true);
});
test('late window bindings and stale owners cannot overwrite another account lock',()=>{
 const locks=new AccountLocks();locks.acquire('a','GB',[{row:1}]);locks.acquire('b','GB',[{row:2,windowId:'bound'}]);
 assert.throws(()=>locks.bind('a',1,'bound'),/另一账号/);
 locks.bind('a',1,'new');assert.equal(locks.busy('IT',99,'new'),true);
 assert.throws(()=>locks.bind('a',2,'wrong'),/归属/);
 assert.deepEqual(locks.exclusions().accounts.sort(),['GB:1','GB:2']);
 locks.release('a');assert.throws(()=>locks.bind('a',1,'new'),/已结束/);
});
