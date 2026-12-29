"""Offline safety checks for real email entry and existing-session recovery."""
import sys
import unittest
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch
from xml.etree import ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'ios_automation'))
from vinted_automation.desktop_account import active_account
from vinted_automation.actions import mailbox_verification as verification, account_review, email_verification_resume
from vinted_automation.actions.errors import HumanRequired
from vinted_automation.wda import WDAError


class Run:
    def __init__(self): self.run_id='run-proof';self.evidence={};self.steps=[];self.passed=set()
    @contextmanager
    def step(self,name,*_args,**_kwargs):
        step_id='step-'+str(len(self.steps)+1);self.steps.append((step_id,name))
        yield step_id
        self.passed.add(step_id)
    def record_evidence(self,step,value): self.evidence[step]=value


class Clock:
    def __init__(self): self.now=0;self.sleeps=[]
    def sleep(self,seconds): self.now+=seconds;self.sleeps.append(seconds)
    def monotonic(self): return self.now


class Client:
    def __init__(self,*,auto=False,mismatch=False,busy=False,advance_on_lookup=False,submit_advances=True,blocked=False,disabled_empty=False,disabled_full=False):
        self.typed='';self.advanced=False;self.clicks=[];self.keys=[];self.auto=auto;self.mismatch=mismatch
        self.busy=busy;self.advance_on_lookup=advance_on_lookup;self.submit_advances=submit_advances;self.blocked=blocked
        self.disabled_empty=disabled_empty;self.disabled_full=disabled_full
    def source(self):
        disabled=(self.disabled_empty and not self.typed) or (self.disabled_full and len(self.typed)==6)
        return '<App>'+('<XCUIElementTypeStaticText visible="true" value="Your session has been blocked"/>' if self.blocked else '')+('<XCUIElementTypeActivityIndicator visible="true"/>' if self.busy and len(self.typed)==6 else '')+f'<XCUIElementTypeButton visible="true" name="Verify" enabled="{str(not disabled).lower()}"/></App>'
    def click(self,element):
        self.clicks.append(element)
        if element=='verify' and self.submit_advances:self.advanced=True
    def send_keys(self,_field,text):
        self.keys.append(text);self.typed+=text
        if self.auto and len(self.typed)==6:self.advanced=True
    def attribute(self,_field,_name): return 'mismatch' if self.mismatch else self.typed
    def find(self,*_args,**_kwargs):
        if self.advance_on_lookup:self.advanced=True
        return 'verify'


class InputSafety(unittest.TestCase):
    def invoke(self,client):
        run=Run();clock=Clock()
        with patch.object(verification,'_code_field',return_value='field'), \
             patch.object(verification,'email_verification_visible',side_effect=lambda c,*_args:not c.advanced), \
             patch.object(verification.time,'sleep',clock.sleep), \
             patch.object(verification.time,'monotonic',clock.monotonic), \
             patch.object(verification.random,'uniform',return_value=.1):
            verification.submit_email_verification_code(run,client,'123456',action_id='offline')
        return run,clock
    def test_each_character_waited_and_full_readback_precedes_single_manual_submit(self):
        client=Client();run,clock=self.invoke(client)
        self.assertEqual(client.keys,list('123456'));self.assertEqual(client.clicks,['field','verify'])
        self.assertGreaterEqual(len(clock.sleeps),10)
        evidence=list(run.evidence.values())[-1]
        self.assertTrue(evidence['code_readback_verified']);self.assertEqual(evidence['explicit_submit_clicks'],1)
        self.assertFalse(evidence['mailbox_code_recorded']);self.assertNotIn('123456',str(evidence))
    def test_last_digit_auto_submission_is_not_followed_by_button_click(self):
        client=Client(auto=True);run,_clock=self.invoke(client)
        self.assertEqual(client.clicks,['field'])
        self.assertEqual(list(run.evidence.values())[-1]['explicit_submit_clicks'],0)
    def test_readback_mismatch_never_submits(self):
        client=Client(mismatch=True)
        with self.assertRaises(WDAError):self.invoke(client)
        self.assertEqual(client.clicks,['field'])
    def test_preexisting_digits_do_not_trigger_a_second_uncertain_operation(self):
        client=Client();client.typed='654321'
        with self.assertRaises(HumanRequired):self.invoke(client)
        self.assertEqual(client.keys,[]);self.assertEqual(client.clicks,[])
    def test_one_to_three_leftover_digits_are_not_appended_to(self):
        for leftover in ('1','12','123'):
            with self.subTest(length=len(leftover)):
                client=Client();client.typed=leftover
                with self.assertRaises(HumanRequired):self.invoke(client)
                self.assertEqual(client.keys,[]);self.assertEqual(client.clicks,[])
    def test_disabled_verify_for_empty_field_does_not_block_normal_typing(self):
        client=Client(disabled_empty=True);self.invoke(client)
        self.assertEqual(client.keys,list('123456'));self.assertEqual(client.clicks,['field','verify'])
    def test_disabled_verify_after_full_entry_prevents_another_submission(self):
        client=Client(disabled_full=True)
        with self.assertRaises(HumanRequired):self.invoke(client)
        self.assertEqual(client.keys,list('123456'));self.assertEqual(client.clicks,['field'])
    def test_transition_during_button_lookup_never_submits_again(self):
        client=Client(advance_on_lookup=True);self.invoke(client)
        self.assertEqual(client.clicks,['field'])
    def test_existing_busy_submit_stops_without_another_click(self):
        client=Client(busy=True)
        with self.assertRaises(HumanRequired):self.invoke(client)
        self.assertEqual(client.clicks,['field'])
    def test_rejected_manual_submission_is_never_clicked_twice(self):
        client=Client(submit_advances=False)
        with self.assertRaises(HumanRequired):self.invoke(client)
        self.assertEqual(client.clicks,['field','verify'])
    def test_explicit_session_block_stops_before_any_input(self):
        client=Client(blocked=True)
        with self.assertRaises(HumanRequired):self.invoke(client)
        self.assertEqual(client.keys,[]);self.assertEqual(client.clicks,[])


class ProtectedEvidence(unittest.TestCase):
    def settings(self,email='selected@example.invalid'):
        root=ET.fromstring(f'<App><XCUIElementTypeNavigationBar visible="true" name="Security"/>'
          f'<XCUIElementTypeCell visible="true"><XCUIElementTypeStaticText visible="true" name="Email"/>'
          f'<XCUIElementTypeStaticText visible="true" value="{email}"/><XCUIElementTypeStaticText visible="true" name="Verified"/></XCUIElementTypeCell>'
          '<XCUIElementTypeCell visible="true"><XCUIElementTypeStaticText visible="true" name="Phone number"/>'
          '<XCUIElementTypeStaticText visible="true" name="Not added"/></XCUIElementTypeCell></App>')
        return account_review._visible_nodes(root)
    def test_contact_evidence_requires_the_actual_selected_email(self):
        pending,verified,matches=account_review._contact_evidence_details(self.settings(),'selected@example.invalid')
        self.assertTrue(matches);self.assertIn('待验证邮箱',verified);self.assertIn('待验证手机号',pending)
        _pending,verified,matches=account_review._contact_evidence_details(self.settings('other@example.invalid'),'selected@example.invalid')
        self.assertFalse(matches);self.assertNotIn('待验证邮箱',verified)
    def test_successful_review_returns_proof_ids_for_real_identity_and_settings_steps(self):
        root=ET.fromstring('<App><XCUIElementTypeButton visible="true" enabled="true" name="Profile" x="1" y="1" width="10" height="10"/>'
          '<XCUIElementTypeStaticText visible="true" name="selected-shop"/>'
          '<XCUIElementTypeButton visible="true" enabled="true" name="Settings" x="1" y="1" width="10" height="10"/></App>')
        class ProfileClient:
            def launch(self,_bundle):pass
            def source(self):return ET.tostring(root,encoding='unicode')
            def request(self,*_args):return {}
            def _session_path(self,path):return path
        run=Run()
        with patch.object(account_review,'_account_settings',return_value=self.settings()):
            result=account_review.run(run,ProfileClient(),bundle_id='fixture',store_name='selected-shop',email='selected@example.invalid',require_verified_email=True)
        proof=result['protected_settings_evidence']
        self.assertEqual(proof['runId'],run.run_id)
        self.assertTrue(run.evidence[proof['identityStepId']]['identity_matches_selected_shop'])
        settings=run.evidence[proof['settingsStepId']]
        self.assertTrue(settings['account_settings_reached'] and settings['bound_email_matches_selected'] and settings['selected_email_verified'])
        self.assertTrue(settings['phone_pending_in_settings']);self.assertFalse(settings['phone_verified'])
    def test_diagnostic_screenshot_is_skipped_while_sensitive_input_is_visible(self):
        from vinted_automation.runner import _capture_safe_blocked_screenshot
        class InputClient:
            session_id='existing'
            def source(self):return '<App><XCUIElementTypeTextField visible="true" value=""/></App>'
            def request(self,*_args):raise AssertionError('must not capture sensitive input screenshot')
        run=Run()
        self.assertIsNone(_capture_safe_blocked_screenshot(InputClient(),run,run.run_id))
        self.assertEqual(list(run.evidence.values())[-1]['reason'],'sensitive_input_field_visible')


PHONE_SOURCE=('<App><XCUIElementTypeNavigationBar visible="true" '
              'name="VintedVerificationImplementation.PhoneVerificationPromptView"/>'
              '<XCUIElementTypeStaticText visible="true" name="Add a phone number to secure your account"/>'
              '<XCUIElementTypeButton visible="true" name="Log out"/>'
              '<XCUIElementTypeButton visible="true" name="Add phone number"/></App>')


class PhoneCompletion(unittest.TestCase):
    def binding(self,run,events,*,verified=True):
        class Binding:
            shared_mailbox=True
            slot=44
            def read(self):
                return {'email':'selected@example.invalid','fields':{
                    'registration_confirmed':'true','registration_submitted_at':'known','shop_name':'selected-shop'}}
            def complete_at_phone_gate(self,slot,username,*,proof):
                self_test.assertEqual(slot,self.slot)
                self_test.assertEqual(username,'selected-shop')
                self_test.assertEqual(proof['runId'],run.run_id)
                step=proof['phoneGateStepId']
                self_test.assertIn(step,run.passed,'proof must be persisted as passed before the RPC')
                self_test.assertEqual(run.evidence[step],{
                    'phone_gate_visible':True,'phone_number_entered':False,'current_device_session':True})
                events.append('save-linked-phone-proof')
                return {'verified':verified,'shop_status':'待验证手机号' if verified else '待验证邮箱'}
        self_test=self
        return Binding()

    def test_email_recovery_uses_existing_verify_then_existing_phone_wait(self):
        from vinted_automation.actions import google_signup
        run=Run();events=[];binding=self.binding(run,events)
        class Client:
            def source(self):return '<App/>'
        scope=active_account.set(binding)
        try:
            with patch.object(email_verification_resume,'_code_page_state',return_value=(True,False)), \
                 patch.object(email_verification_resume,'verify_with_mailbox_code',side_effect=lambda *_a,**_k:events.append('verify-current-session')), \
                 patch.object(google_signup,'_wait_for_post_email_phone_gate',side_effect=lambda *_a,**_k:events.append('wait-existing-phone-recognizer') or PHONE_SOURCE):
                result=email_verification_resume.run(run,Client())
        finally:active_account.reset(scope)
        self.assertEqual(events,['verify-current-session','wait-existing-phone-recognizer','save-linked-phone-proof'])
        self.assertTrue(result['email_verified_phone_pending'])
        self.assertFalse(result['registration_submit_attempted']);self.assertFalse(result['automatic_login_attempted'])
        self.assertFalse(result['phone_number_entered'])

    def test_existing_phone_page_completes_only_with_persisted_chain_without_new_code_actions(self):
        run=Run();events=[];binding=self.binding(run,events)
        class Client:
            def source(self):return PHONE_SOURCE
        scope=active_account.set(binding)
        try:
            with patch.object(email_verification_resume,'verify_with_mailbox_code',side_effect=AssertionError('must not request, fetch or fill another code')), \
                 patch.object(email_verification_resume,'_code_page_state',side_effect=AssertionError('must not enter email flow')):
                result=email_verification_resume.run(run,Client())
        finally:active_account.reset(scope)
        self.assertEqual(events,['save-linked-phone-proof']);self.assertTrue(result['email_verified'])

    def test_bare_phone_gate_rejected_by_delivery_chain_validation_is_not_success(self):
        run=Run();events=[];binding=self.binding(run,events,verified=False)
        class Client:
            def source(self):return PHONE_SOURCE
        scope=active_account.set(binding)
        try:
            with patch.object(email_verification_resume,'verify_with_mailbox_code',side_effect=AssertionError('no new code')):
                with self.assertRaises(HumanRequired):email_verification_resume.run(run,Client())
        finally:active_account.reset(scope)
        self.assertEqual(events,['save-linked-phone-proof'])
        self.assertFalse(any(value.get('same_account_code_chain_verified') for value in run.evidence.values()))

    def test_unrecognized_existing_page_never_saves_or_starts_registration(self):
        run=Run();events=[];binding=self.binding(run,events)
        class Client:
            def source(self):return '<App/>'
        scope=active_account.set(binding)
        try:
            with patch.object(email_verification_resume,'_code_page_state',return_value=(False,False)), \
                 patch.object(email_verification_resume,'verify_with_mailbox_code',side_effect=AssertionError('no verification page')):
                with self.assertRaises(HumanRequired):email_verification_resume.run(run,Client())
        finally:active_account.reset(scope)
        self.assertEqual(events,[])

    def test_rejected_chain_preserves_registration_username_checkpoint(self):
        from vinted_automation.actions import google_signup
        from vinted_automation.desktop_store import DesktopReviewRequired
        run=Run();binding=self.binding(run,[])
        scope=active_account.set(binding)
        try:
            with patch.object(binding,'complete_at_phone_gate',side_effect=DesktopReviewRequired('unmatched chain')), \
                 patch.object(google_signup,'_delete_task3_username_checkpoint') as delete:
                with self.assertRaises(HumanRequired):
                    google_signup._complete_at_phone_registration_gate(run,PHONE_SOURCE,'offline',
                        account_row=binding.slot,account_email='selected@example.invalid',registered_username='selected-shop')
                delete.assert_not_called()
        finally:active_account.reset(scope)


if __name__=='__main__':unittest.main()
