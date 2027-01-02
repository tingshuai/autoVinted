import test from 'node:test';
import assert from 'node:assert/strict';
import {createBackendLogger,safeBackendMessage} from '../ios_automation/vinted_automation/backend_logging.mjs';

test('backend logging retains failure stage and stack without raw parameters or credentials',()=>{
  const entries=[],logger=createBackendLogger(line=>entries.push(JSON.parse(line)));
  logger.warn('XCTest timed out waiting for idle; password=private-password token=private-token code 123456 user@example.test');
  logger.error(new Error('RemoteXPC channel closed'));
  logger.debug({text:'secret-input',cookie:'secret-cookie'});
  const output=JSON.stringify(entries);
  for(const value of ['private-password','private-token','123456','user@example.test','secret-input','secret-cookie'])assert(!output.includes(value));
  assert(output.includes('XCTest timed out'));
  assert(output.includes('RemoteXPC channel closed'));
  assert(entries.every(entry=>entry.event==='wda_host'&&entry.at));
});

test('raw AX structures are omitted rather than copied into logs',()=>{
  assert.equal(safeBackendMessage(['<XCUIElementTypeTextField value="private-input"/>']),'[page structure omitted]');
});
