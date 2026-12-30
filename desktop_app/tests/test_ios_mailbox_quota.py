"""Offline quota-RPC tests; no vendor request, code resend or phone action."""
import io
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'ios_automation'))
import run_task_three as bridge
from vinted_automation.desktop_account import active_account
from vinted_automation.desktop_mail import MailboxQuotaExhausted,NoFreshMailboxCode
from vinted_automation.actions import mailbox_verification as verification
from vinted_automation.actions.errors import HumanRequired

class QuotaRpcTests(unittest.TestCase):
    def invoke(self,response,operation='code'):
        bridge.sequence=0
        output=io.StringIO()
        with patch.object(bridge.sys,'stdin',io.StringIO(json.dumps(response)+'\n')),patch.object(bridge.sys,'stdout',output):
            try:result=bridge.request(operation,{'email':'fixture@example.invalid'})
            except Exception as exc:result=exc
        requests=[json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual(len(requests),1)
        self.assertEqual(requests[0]['type'],'rpc');self.assertEqual(requests[0]['method'],operation)
        self.assertEqual(requests[0]['requestId'],'1')
        return result,requests

    def test_explicit_quota_response_is_one_rpc_and_not_the_no_fresh_code_retry_exception(self):
        result,requests=self.invoke({'requestId':'1','error':'额度不足','errorCode':'XINLAN_QUOTA_EXHAUSTED','quotaScope':'ms_helper'})
        self.assertIsInstance(result,MailboxQuotaExhausted)
        self.assertNotIsInstance(result,NoFreshMailboxCode);self.assertNotIsInstance(result,HumanRequired)
        self.assertEqual(result.scope,'ms_helper');self.assertEqual(requests[0]['payload']['email'],'fixture@example.invalid')

    def test_prepare_quota_uses_the_same_explicit_type_and_unknown_scope_stays_unknown(self):
        result,_=self.invoke({'requestId':'1','error':'额度不足','errorCode':'XINLAN_QUOTA_EXHAUSTED','quotaScope':'untrusted-scope'},'prepare-code')
        self.assertIsInstance(result,MailboxQuotaExhausted);self.assertEqual(result.scope,'unknown')

    def test_missing_or_other_error_code_cannot_infer_quota_from_the_message(self):
        for code in [None,'XINLAN_VENDOR_ERROR','XINLAN_TRANSPORT']:
            with self.subTest(code=code):
                result,_=self.invoke({'requestId':'1','error':'MS辅助插件额度不足','errorCode':code})
                self.assertIsInstance(result,RuntimeError);self.assertNotIsInstance(result,MailboxQuotaExhausted)

    def test_existing_no_fresh_mapping_and_success_result_are_unchanged(self):
        missing,_=self.invoke({'requestId':'1','error':'未收到新验证码','errorCode':'no_fresh_code'})
        self.assertIsInstance(missing,NoFreshMailboxCode);self.assertNotIsInstance(missing,MailboxQuotaExhausted)
        result,_=self.invoke({'requestId':'1','result':{'code':'123456'}})
        self.assertEqual(result,{'code':'123456'})

    def test_wrong_rpc_reply_identity_cannot_become_a_quota_outcome(self):
        result,_=self.invoke({'requestId':'another','error':'额度不足','errorCode':'XINLAN_QUOTA_EXHAUSTED'})
        self.assertIsInstance(result,RuntimeError);self.assertNotIsInstance(result,MailboxQuotaExhausted)

    def test_quota_propagates_out_of_code_acquisition_without_the_no_fresh_resend_branch(self):
        token=active_account.set(None)
        try:
            with patch.object(verification,'refresh_stale_desktop_code',return_value=False) as stale, \
                 patch.object(verification,'acquire_email_verification_code',side_effect=MailboxQuotaExhausted('synthetic quota','ms_helper')) as acquire, \
                 patch.object(verification,'request_new_vinted_email_code') as resend, \
                 patch.object(verification,'submit_email_verification_code') as submit:
                with self.assertRaises(MailboxQuotaExhausted):
                    verification.verify_with_mailbox_code(object(),object(),account_email='fixture@example.invalid',supplied_code=None,action_id='vinted.email_verify')
                self.assertEqual(stale.call_count,1);self.assertEqual(acquire.call_count,1)
                resend.assert_not_called();submit.assert_not_called()
        finally:active_account.reset(token)

if __name__=='__main__':unittest.main()
