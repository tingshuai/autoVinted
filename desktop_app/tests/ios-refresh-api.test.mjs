import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

test('iOS rotation uses the observed JSON API, waits for cooldown and requires distinct addresses',async()=>{
  const source=await readFile(new URL('../dist-electron/ip-refresh.js',import.meta.url),'utf8');
  const state={now:1000,calls:0,reports:[],same:false};
  globalThis.__iosApiRefresh={BrowserWindow:class{constructor(){assert.fail('iOS JSON API must not launch a browser');}},session:{},
    get now(){return state.now;},delay:async ms=>{state.now+=ms;},fetch:async()=>{
      state.calls++;
      const message=state.calls===1?{message:'cannot change IP under 5 minute limit'}:
        {message:'IP changed',old_public_ip:'2001:4860::1',new_public_ip:state.same?'2001:4860::1':'2001:4860::2'};
      return {ok:true,status:200,text:async()=>JSON.stringify(message)};
    }};
  try{
    const code=source.replace(/import \{ BrowserWindow, session \} from 'electron';/,'const {BrowserWindow,session}=globalThis.__iosApiRefresh;')
      .replace(/import \{ setTimeout as delay \} from 'node:timers\/promises';/,'const {delay}=globalThis.__iosApiRefresh;')
      .replaceAll('Date.now()','globalThis.__iosApiRefresh.now').replaceAll('await fetch(','await globalThis.__iosApiRefresh.fetch(');
    const {IpRefresh}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
    const client=new IpRefresh(status=>state.reports.push(status),true);
    const url='https://rotate.changeip.cloud/backend/api_v1/proxy/change-ip?license=synthetic';
    const result=await client.run(url);
    assert.equal(state.calls,2);assert.equal(result.phase,'changed');assert.notEqual(result.before,result.after);
    assert.ok(state.reports.some(s=>s.phase==='cooldown'));assert.ok(state.now>300000);
    state.same=true;
    await assert.rejects(client.run(url),/不同的前后 IP/);
    assert.equal(state.reports.at(-1).phase,'failed');
  }finally{delete globalThis.__iosApiRefresh;}
});
