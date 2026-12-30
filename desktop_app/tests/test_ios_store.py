"""Exact App Store controls observed on the supported iOS versions."""
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'ios_automation'))
from vinted_automation.actions.reinstall import _store_action_button
from vinted_automation.wda import WDAError

class StoreControls(unittest.TestCase):
    def test_post_email_wait_uses_the_notification_handler_and_then_confirms_the_phone_page(self):
        from contextlib import contextmanager
        from types import SimpleNamespace
        from vinted_automation.actions import google_signup
        class Run:
            @contextmanager
            def step(self,*args,**kwargs):yield 'synthetic'
            def record_evidence(self,*args):pass
        client=SimpleNamespace(source=lambda:'<App/>')
        with patch.object(google_signup,'phone_registration_gate_visible',side_effect=[False,True]), \
             patch.object(google_signup,'_dismiss_pending_vinted_notifications',return_value=True) as dismiss:
            self.assertEqual(google_signup._wait_for_post_email_phone_gate(Run(),client,action_id='offline'),'<App/>')
        dismiss.assert_called_once()

    def test_system_scope_is_restored_when_no_known_notification_or_a_denial_error_occurs(self):
        from types import SimpleNamespace
        from vinted_automation.actions import reinstall
        class Client:
            device_route=SimpleNamespace(id='iphone12-ios16.6-legacy-v1')
            def __init__(self):self.requests=[]
            def source(self):return '<App/>'
            def _session_path(self,path):return '/session/synthetic'+path
            def request(self,method,path,payload=None):
                self.requests.append((method,payload));return {'value':{'defaultActiveApplication':'auto'}}
        c=Client()
        self.assertFalse(reinstall._dismiss_pending_vinted_notifications(None,c))
        self.assertEqual(c.requests[-1][1],{'settings':{'defaultActiveApplication':'auto'}})
        c=Client()
        with patch.object(reinstall,'_vinted_notification_deny',side_effect=[None,"Don't Allow"]), \
             patch.object(reinstall,'_deny_vinted_notification_in_scope',side_effect=WDAError('touch failed')):
            with self.assertRaises(WDAError):reinstall._dismiss_pending_vinted_notifications(None,c)
        self.assertEqual(c.requests[-1][1],{'settings':{'defaultActiveApplication':'auto'}})

    def test_retained_notification_recovery_only_matches_vinted_and_two_known_buttons(self):
        from vinted_automation.actions.reinstall import _vinted_notification_deny
        page='''<App><XCUIElementTypeAlert visible="true"><XCUIElementTypeStaticText label='“Vinted” Would Like to Send You Notifications' visible="true"/><XCUIElementTypeButton name="Don't Allow" label="Don't Allow" visible="true" enabled="true"/><XCUIElementTypeButton name="Allow" label="Allow" visible="true" enabled="true"/></XCUIElementTypeAlert></App>'''
        self.assertEqual(_vinted_notification_deny(page),"Don't Allow")
        for invalid in [page.replace('Vinted','Another App'),page.replace('Send You Notifications','Add VPN Configurations'),
                        page.replace('name="Allow" label="Allow" visible="true"','name="Allow" label="Allow" visible="false"'),
                        page.replace('</App>',page[5:])]:
            self.assertIsNone(_vinted_notification_deny(invalid))

    def test_get_and_the_observed_legacy_cloud_download_are_unambiguous(self):
        class Client:
            from vinted_automation.device_routes import resolve_device_route
            device_route=resolve_device_route('iPhone13,2','16.6')
            def find(self,using,value,timeout):return value
        for label in ['GET','Get, In-App Purchases','redownload']:
            page='<AppiumAUT><XCUIElementTypeButton name="UIA.AppStore.OfferButton" label="'+label+'" visible="true" enabled="true"/></AppiumAUT>'
            self.assertIn(label,_store_action_button(Client(),'get',source=page))
            with self.assertRaises(WDAError):_store_action_button(Client(),'get',source=page.replace('visible="true"','visible="false"'))
            with self.assertRaises(WDAError):_store_action_button(Client(),'get',source=page.replace('enabled="true"','enabled="false"'))
            with self.assertRaises(WDAError):_store_action_button(Client(),'get',source=page.replace('</AppiumAUT>',page[11:]))

if __name__=='__main__':unittest.main()
