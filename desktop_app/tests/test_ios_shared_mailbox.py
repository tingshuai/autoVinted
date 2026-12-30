"""Offline ordering checks for the iOS adapter; no WDA or service is contacted."""
import sys
import unittest
import hashlib
import json
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'ios_automation'))
from vinted_automation.desktop_account import RemoteAccountBinding, active_account
from vinted_automation.desktop_store import DesktopReviewRequired
from vinted_automation.actions import mailbox_verification as verification


class Run:
    @contextmanager
    def step(self, *_args, **_kwargs):
        yield 'step'

    def record_evidence(self, *_args):
        pass


class SharedMailboxOrdering(unittest.TestCase):
    def binding(self, events):
        def request(method, payload):
            events.append(method)
            if method == 'account':
                return {'email':'ios@example.invalid','fields':{},
                        'registration_ui_submitted_at':100,'email_code_requested_at':101}
            if method in ('attempt','submission','resent'):
                return {'requested_at':1000,'taskId':'same-task'}
            if method == 'prepare-code':
                return {'taskId':'same-task','profileId':'same-profile'}
            if method == 'code':
                return {'code':'123456'}
        return RemoteAccountBinding(42, 'GB', request)

    def test_new_signup_password_comes_from_bound_desktop_and_is_not_sent_again_at_acceptance(self):
        calls=[]
        def request(method,payload):
            if method=='account': return {'email':'ios@example.invalid','fields':{}}
            calls.append((method,payload))
            return {'password':'signup-fixture-pass'} if method=='new-registration-password' else {'saved':True}
        binding=RemoteAccountBinding(42,'GB',request)
        class Checkpoint:
            def read_text(self,**_kwargs):
                return json.dumps({'row':42,'username':'actual-shop',
                    'account_sha256':hashlib.sha256(b'ios@example.invalid').hexdigest()})
        binding.checkpoint_path=lambda _slot:Checkpoint()
        self.assertEqual(binding.registration_password(),'signup-fixture-pass')
        binding.accepted_email_checkpoint('ios@example.invalid')
        self.assertEqual(calls,[('new-registration-password',{}),('accepted',{'username':'actual-shop'})])

    def test_existing_account_notice_never_sends_signup_candidate(self):
        calls=[]
        def request(method,payload):
            if method=='account': return {'email':'ios@example.invalid','fields':{}}
            calls.append((method,payload));return {'saved':True}
        binding=RemoteAccountBinding(42,'GB',request)
        binding.mark_existing_account('run','step')
        self.assertEqual(calls,[('existing-account',{'runId':'run','stepId':'step'})])

    def test_old_saved_timestamp_is_not_a_fresh_request(self):
        events=[]
        binding=self.binding(events)
        self.assertIsNone(binding.code_requested_at())
        with self.assertRaises(DesktopReviewRequired):
            binding.read_code('ios@example.invalid')
        self.assertNotIn('code',events)

    def test_attempt_records_before_the_action_click_and_keeps_request_time(self):
        events=[]; binding=self.binding(events)
        binding.mark_submitted(); events.append('click-continue'); binding.record_submission()
        self.assertEqual(events,['attempt','click-continue','submission'])
        self.assertEqual(binding.code_requested_at(),1000)

    def test_resend_records_request_before_click(self):
        events=[]; binding=self.binding(events)
        class Client:
            def find(self,*_args,**_kwargs): return 'button'
            def source(self): return 'ios@example.invalid'
            def attribute(self,*_args): return 'true'
            def click(self,_button): events.append('click-resend')
        scope=active_account.set(binding)
        try:
            with patch.object(verification,'email_verification_visible',return_value=True):
                verification.request_new_vinted_email_code(Run(),Client(),action_id='test',account_email='ios@example.invalid')
        finally: active_account.reset(scope)
        self.assertEqual(events,['resent','click-resend'])
        self.assertEqual(binding.prepared_task_id,'same-task')

    def test_disabled_resend_never_records_request_or_clicks(self):
        events=[];binding=self.binding(events)
        class Client:
            def find(self,*_args,**_kwargs):return 'button'
            def source(self):return 'ios@example.invalid'
            def attribute(self,*_args):return 'false'
            def click(self,_button):events.append('must-not-click')
        elapsed=[0]
        scope=active_account.set(binding)
        try:
            with patch.object(verification.time,'monotonic',side_effect=lambda:elapsed[0]), \
                 patch.object(verification.time,'sleep',side_effect=lambda value:elapsed.__setitem__(0,elapsed[0]+value)):
                with self.assertRaises(verification.HumanRequired):
                    verification.request_new_vinted_email_code(Run(),Client(),action_id='test',account_email='ios@example.invalid')
        finally:active_account.reset(scope)
        self.assertEqual(events,[])

    def test_resend_click_delay_precedes_recorded_time_and_actual_click(self):
        events=[]
        class Binding:
            shared_mailbox=False
            def mark_code_resent(self):events.append('record-time')
        class Client:
            def find(self,*_args,**_kwargs):return 'button'
            def source(self):return 'ios@example.invalid'
            def attribute(self,*_args):return 'true'
            def click(self,_button):events.append('click')
        scope=active_account.set(Binding())
        try:
            with patch.object(verification,'email_verification_visible',return_value=True), \
                 patch.object(verification.time,'sleep',side_effect=lambda _seconds:events.append('wait')):
                verification.request_new_vinted_email_code(Run(),Client(),action_id='test',account_email='ios@example.invalid')
        finally:active_account.reset(scope)
        self.assertEqual(events,['wait','record-time','click'])

    def test_phone_gate_false_receipt_is_not_treated_as_verified(self):
        binding=RemoteAccountBinding(42,'GB',lambda *_args:{'verified':False,'verification_review_required':True})
        with self.assertRaises(DesktopReviewRequired):binding.complete_at_phone_gate(binding.slot,'existing-shop')

    def test_phone_completion_forwards_only_observation_proof_and_username(self):
        calls=[]
        def request(method,payload):
            calls.append((method,payload));return {'verified':True,'shop_status':'待验证手机号'}
        binding=RemoteAccountBinding(42,'GB',request)
        proof={'runId':'test-run','phoneGateStepId':'phone-step'}
        result=binding.complete_at_phone_gate(binding.slot,'existing-shop',proof=proof)
        self.assertTrue(result['verified'])
        self.assertEqual(calls,[('complete',{'username':'existing-shop','proof':proof})])

    def test_home_false_receipt_is_not_treated_as_verified(self):
        binding=RemoteAccountBinding(42,'GB',lambda *_args:{'verified':False,'verification_review_required':True})
        with self.assertRaises(DesktopReviewRequired):
            binding.update(binding.slot,store_name='existing-shop',store_password=None,expected_store_password=None,
                           device_number=None,expected_device_number=None)

    def test_existing_no_fresh_mail_rule_still_performs_one_official_resend(self):
        events=[]; binding=self.binding(events);binding.mark_submitted()
        scope=active_account.set(binding)
        try:
            with patch.object(verification,'request_new_vinted_email_code') as resend:
                self.assertTrue(verification.refresh_stale_desktop_code(Run(),object(),action_id='test',first_lookup_empty=True))
                resend.assert_called_once()
        finally: active_account.reset(scope)

    def test_normal_flow_prepares_before_fetch_and_still_submits(self):
        events=[]; binding=self.binding(events);binding.mark_submitted()
        binding.accepted_email_checkpoint=lambda email: events.append('accepted')
        scope=active_account.set(binding)
        try:
            with patch.object(verification,'refresh_stale_desktop_code',return_value=False), \
                 patch.object(verification,'submit_email_verification_code',side_effect=lambda *_args,**_kwargs:events.append('submit')):
                verification.verify_with_mailbox_code(Run(),object(),account_email='ios@example.invalid',supplied_code=None,action_id='test')
        finally: active_account.reset(scope)
        self.assertLess(events.index('prepare-code'),events.index('code'))
        self.assertEqual(events[-1],'submit')


if __name__=='__main__':
    unittest.main()
