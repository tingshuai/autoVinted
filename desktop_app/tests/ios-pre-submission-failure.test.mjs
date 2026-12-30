import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {provenIosFormPreSubmissionFailure,saveUncertainIosOutcome} from '../dist-electron/ios-registration-outcome.js';

function fixture() {
  const job={id:randomUUID(),udid:'a'.repeat(40),accountId:4,country:'GB'};
  const runId=randomUUID();
  const run={id:runId,status:'failed',device_id:createHash('sha256').update(job.udid).digest('hex').slice(0,24),
    labels_json:JSON.stringify(['action:vinted.google_register','cycle:'+job.id])};
  const step=(seq,action,status,extra={})=>({seq,action,status,run_id:runId,...extra});
  const steps=[step(8,'Choose Vinted email and password registration method','passed'),
    step(9,'Fill Vinted email registration credentials and random username','failed',
      {error_type:'WDAError',error_message:'field readback failed'})];
  const recorder={request:async(_method,path)=>path.startsWith('/runs/')?run:steps};
  return {job,runId,run,steps,step,recorder};
}

test('recorded failure before native email submit is separately proven',async()=>{
  const f=fixture();
  assert.equal(await provenIosFormPreSubmissionFailure(f.recorder,f.job,f.runId),true);
  const queries=[];
  await saveUncertainIosOutcome({query:async(sql,params)=>{queries.push([sql,params]);return {rowCount:1};}},
    f.job,'failed','task-three',f.runId,f.recorder);
  assert.equal(queries[0][1][4],true);
  assert.match(queries[0][1][2],/未提交注册/);
});

test('missing, ambiguous, unfinished or wrong-account evidence stays in review',async()=>{
  for(const change of [
    f=>f.run.status='running',f=>f.run.device_id='wrong',f=>f.run.labels_json='[]',
    f=>f.steps[0].status='failed',f=>f.steps[1].error_message='',
    f=>f.steps.push(f.step(10,'Submit Vinted email registration','failed')),
    f=>f.steps.push(f.step(10,'Continue Vinted signup after selecting the suggested name and both options','passed')),
    f=>f.steps.push(f.step(10,'another step','running')),
    f=>f.steps[1].run_id=randomUUID(),
  ]) {
    const f=fixture();change(f);
    assert.equal(await provenIosFormPreSubmissionFailure(f.recorder,f.job,f.runId),false);
    const calls=[];
    await saveUncertainIosOutcome({query:async(sql,params)=>{calls.push(params);return {rowCount:1};}},
      f.job,'failed','task-three',f.runId,f.recorder);
    assert.equal(calls[0][4],false);
    assert.match(calls[0][5],/人工核实/);
  }
  const f=fixture();
  assert.equal(await provenIosFormPreSubmissionFailure({request:async()=>{throw Error('offline');}},f.job,f.runId),false);
});
