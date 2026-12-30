import sys
import unittest
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'ios_automation'))
from vinted_automation.actions import existing_account as flow
from vinted_automation.actions.errors import HumanRequired


class Recorder:
    def __init__(self): self.run_id='run'; self.evidence={}; self.passed=set(); self.names={}
    @contextmanager
    def step(self,name,**_kwargs):
        sid='s'+str(len(self.names)+1);self.names[sid]=name
        yield sid
        self.passed.add(sid)
    def record_evidence(self,sid,value): self.evidence[sid]=value


class Binding:
    def __init__(self,recorder,password='saved-store-pass'):
        self.recorder=recorder;self.password=password;self.marked=False;self.saved=None
    def mark_existing_account(self,run_id,sid):
        assert sid in self.recorder.passed and self.recorder.evidence[sid]['matched_entered_email']
        self.marked=True;return {'saved':True}
    def read(self):
        assert self.marked
        return {'fields':{'shop_password':self.password,'shop_email_password':'mail-password'}}
    def save_existing_login(self,run_id,sid,username):
        assert sid in self.recorder.passed
        self.saved=(self.recorder.evidence[sid],username)
        return {'saved':True}


class Client:
    def __init__(self): self.state='register';self.values={'email':'','password':''};self.revealed=False;self.submits=0;self.keys=[]
    def source(self):
        if self.state=='register': return '<App><XCUIElementTypeTextField visible="true" name="email_input_text_field" value="fixture@example.invalid"/><XCUIElementTypeStaticText visible="true" label="This email is already registered on Vinted"/><XCUIElementTypeButton visible="true" enabled="true" name="login_entry" label="Log in"/></App>'
        if self.state=='chooser': return '<App><XCUIElementTypeButton visible="true" enabled="true" name="email_choice" label="Continue with email"/></App>'
        if self.state=='form':
            typ='XCUIElementTypeTextField' if self.revealed else 'XCUIElementTypeSecureTextField'
            eye='Hide password' if self.revealed else 'Show password'
            return f'<App><XCUIElementTypeTextField visible="true" name="email_input_text_field"/><{typ} visible="true" name="password_input_password_field"/><XCUIElementTypeButton visible="true" name="eye" label="{eye}"/><XCUIElementTypeButton visible="true" name="submit" label="Log in"/></App>'
        if self.state=='home': return '<App><XCUIElementTypeButton visible="true" label="Profile" x="1" y="1" width="10" height="10"/></App>'
        if self.state=='profile': return '<App><XCUIElementTypeStaticText visible="true" name="profile_username" value="actual-shop"/><XCUIElementTypeButton visible="true" label="Settings" x="1" y="1" width="10" height="10"/></App>'
        if self.state=='settings': return '<App><XCUIElementTypeNavigationBar visible="true" label="Settings"/><XCUIElementTypeButton visible="true" label="Security" x="1" y="1" width="10" height="10"/></App>'
        return '<App><XCUIElementTypeNavigationBar visible="true" label="Security"/><XCUIElementTypeCell visible="true"><XCUIElementTypeStaticText visible="true" label="Email"/><XCUIElementTypeStaticText visible="true" label="fixture@example.invalid"/><XCUIElementTypeStaticText visible="true" label="Verified"/></XCUIElementTypeCell><XCUIElementTypeCell visible="true"><XCUIElementTypeStaticText visible="true" label="Phone number"/><XCUIElementTypeStaticText visible="true" label="Not added"/></XCUIElementTypeCell></App>'
    def find(self,_kind,query,**_kwargs):
        for key in ('login_entry','email_choice','email_input_text_field','password_input_password_field','eye','submit'):
            if key in query:return key
        raise AssertionError(query)
    def click(self,element):
        if element=='login_entry':self.state='chooser'
        elif element=='email_choice':self.state='form'
        elif element=='eye':self.revealed=not self.revealed
        elif element=='submit':self.submits+=1;self.state='home'
    def _session_path(self,path):return path
    def request(self,_method,path,_body):
        if '/clear' in path:self.values['email' if 'email_input' in path else 'password']=''
        return {}
    def send_keys(self,element,value):
        self.keys.append((element,value));self.values['email' if 'email_input' in element else 'password']+=value
    def attribute(self,element,_key):
        if 'email_input' in element:return self.values['email']
        return self.values['password'] if self.revealed else '••••'


class ExistingAccountTest(unittest.TestCase):
    def test_notice_requires_the_same_visible_email_and_an_explicit_notice(self):
        client=Client();source=client.source()
        self.assertTrue(flow.existing_email_notice(source,'fixture@example.invalid'))
        self.assertFalse(flow.existing_email_notice(source,'other@example.invalid'))
        self.assertFalse(flow.existing_email_notice(source.replace('This email is already registered on Vinted','I already have an account'),'fixture@example.invalid'))

    def test_existing_account_is_saved_then_logged_in_once_and_settings_are_verified(self):
        run=Recorder();client=Client();binding=Binding(run);sleeps=[]
        def tap(c,node):
            label=node.get('label')
            c.state={'Profile':'profile','Settings':'settings','Security':'security'}[label]
        with patch.object(flow.account_review,'_tap',side_effect=tap),patch.object(flow.random,'uniform',return_value=.1):
            result=flow.handle_if_existing(run,client,client.source(),'fixture@example.invalid',binding,action_id='fixture',sleep=sleeps.append)
        self.assertTrue(binding.marked);self.assertEqual(client.submits,1)
        self.assertEqual(result['shop_status'],'待验证手机号')
        proof,username=binding.saved
        self.assertTrue(proof['bound_email_matches']);self.assertEqual(username,'actual-shop')
        self.assertEqual(''.join(value for key,value in client.keys if 'password' in key),'saved-store-pass')
        self.assertNotIn('mail-password',str(client.keys));self.assertGreater(len(sleeps),len(client.keys))

    def test_missing_store_password_preserves_fact_and_never_clicks_login(self):
        run=Recorder();client=Client();binding=Binding(run,'')
        with self.assertRaises(HumanRequired):
            flow.handle_if_existing(run,client,client.source(),'fixture@example.invalid',binding,action_id='fixture',sleep=lambda _n:None)
        self.assertTrue(binding.marked);self.assertEqual(client.state,'register');self.assertEqual(client.submits,0)


if __name__=='__main__':unittest.main()
