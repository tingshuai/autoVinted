import test from 'node:test';
import assert from 'node:assert/strict';
import {isAppealAcknowledgement} from '../dist-electron/appeal.js';
test('official appeal acknowledgement includes observed queued-support response without treating an arbitrary ticket as receipt',()=>{
 assert.ok(isAppealAcknowledgement('Our team has received your appeal.'));
 const reply='Hello account, This is an automated response. Unfortunately, it’s taking a bit longer than usual. Our team is working on your request. Please allow up to 5 days for us to reply. You don’t need to create another ticket for this issue in the meantime. Best regards, Team Vinted';
 assert.ok(isAppealAcknowledgement(reply));
 for(const fragment of ['This is an automated response.','Our team is working on your request. Please allow up to 5 days for us to reply.','Please review my ban. Team Vinted','You don’t need to create another ticket for this issue.'])assert.equal(isAppealAcknowledgement(fragment),false);
 assert.equal(isAppealAcknowledgement(reply.replace('Team Vinted','Example support')),false);
});
