"""Offline native-form checks; fixture credentials never leave this process."""
import sys
import unittest
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'ios_automation'))
from vinted_automation.actions import google_signup as flow
from vinted_automation.actions.errors import HumanRequired
from vinted_automation.credentials import TestAccount
from vinted_automation.desktop_account import active_account


class Run:
    @contextmanager
    def step(self, *_args, **_kwargs):
        yield 'step'
    def record_evidence(self, *_args):
        pass


class Client:
    def __init__(self):
        self.values={'username_input_text_field':'','email_input_text_field':'','password_input_password_field':''}
        self.calls=[]
    def source(self):
        return '<App>'+''.join(f'<XCUIElementTypeTextField name="{key}" visible="true"/>' for key in self.values)+'</App>'
    def _session_path(self,path): return path
    def request(self,_method,path,_payload):
        field=path.split('/')[2];self.values[field]='';return {}
    def click(self,field): self.calls.append(('click',field))
    def send_keys(self,field,value):
        assert len(value)==1
        self.values[field]+=value
    def attribute(self,field,_name): return self.values[field]
    def find(self,*_args,**_kwargs): return 'continue'


class Binding:
    def __init__(self): self.calls=[]
    def registration_password(self): self.calls.append('generate');return 'Random-Store-42!'
    def prepare_code(self): self.calls.append('prepare-mail');return {'taskId':'fixture'}
    def mark_submitted(self): self.calls.append('save-candidate')
    def record_submission(self): self.calls.append('submission-recorded')


class NativePasswordTests(unittest.TestCase):
    def account(self):
        return TestAccount('fixture@example.invalid','different-mailbox-password','fixture',
                           datetime.now(timezone.utc),sheet_row=42)

    def test_native_form_uses_independent_candidate_and_checks_before_one_submit(self):
        client=Client();binding=Binding();scope=active_account.set(binding)
        def find(_client,name,kind,**options):
            return (name,'XCUIElementTypeSecureTextField') if options.get('return_type') else name
        try:
            with patch.object(flow,'_find_vinted_form_control',side_effect=find), \
                 patch.object(flow,'_load_task3_username_checkpoint',return_value=None), \
                 patch.object(flow,'_save_task3_username_checkpoint'), \
                 patch.object(flow.time,'sleep'):
                flow._submit_vinted_email_registration(Run(),client,self.account(),action_id='fixture')
        finally:active_account.reset(scope)
        self.assertEqual(client.values['password_input_password_field'],'Random-Store-42!')
        self.assertNotEqual(client.values['password_input_password_field'],self.account().password)
        self.assertEqual(binding.calls,['generate','prepare-mail','save-candidate','submission-recorded'])
        self.assertEqual(client.calls.count(('click','continue')),1)

    def test_unbound_email_form_stops_without_using_mailbox_password(self):
        client=Client();scope=active_account.set(None)
        try:
            with self.assertRaises(HumanRequired):
                flow._submit_vinted_email_registration(Run(),client,self.account(),action_id='fixture')
        finally:active_account.reset(scope)
        self.assertFalse(client.calls)

    def test_changed_form_stops_after_mailbox_preparation_before_submit(self):
        class ChangedClient(Client):
            username_reads=0
            def attribute(self,field,name):
                if field=='username_input_text_field':
                    self.username_reads+=1
                    if self.username_reads>1:return 'different-user'
                return super().attribute(field,name)
        client=ChangedClient();binding=Binding();scope=active_account.set(binding)
        def find(_client,name,kind,**options):
            return (name,'XCUIElementTypeSecureTextField') if options.get('return_type') else name
        try:
            with patch.object(flow,'_find_vinted_form_control',side_effect=find), \
                 patch.object(flow,'_load_task3_username_checkpoint',return_value=None), \
                 patch.object(flow,'_save_task3_username_checkpoint'),patch.object(flow.time,'sleep'):
                with self.assertRaises(flow.WDAError):
                    flow._submit_vinted_email_registration(Run(),client,self.account(),action_id='fixture')
        finally:active_account.reset(scope)
        self.assertEqual(binding.calls,['generate','prepare-mail'])
        self.assertNotIn(('click','continue'),client.calls)


if __name__=='__main__':unittest.main()
