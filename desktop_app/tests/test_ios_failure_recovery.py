"""Offline regressions: no USB, mailbox, database or account operations."""
from contextlib import contextmanager, closing
from datetime import datetime, timezone
from io import StringIO
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase, main
from unittest.mock import patch
import json
import os
import sys
import tempfile
import uuid
import xml.etree.ElementTree as ET

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'ios_automation'))
from vinted_automation import diagnostics
from vinted_automation.wda import WDAClient,WDAError
from vinted_automation.actions.account_review import ban_notice_evidence
from vinted_automation.actions.mailbox_verification import check_code_validity
from vinted_automation.actions.reinstall import _switch_session,_open_official_vinted_listing


class Failures(TestCase):
    def receipt(self):
        return SimpleNamespace(shared_mailbox=True,last_code_receipt={
            'requestedAfter':'2026-12-31T12:35:59.975Z','expiresAt':'2026-12-31T13:05:59.975Z',
            'validForSeconds':1800,'validitySource':'mail-body','expiryBasis':'request-time-conservative'})

    def test_explicit_30_minute_receipt_passes_at_18_minutes_and_fails_at_boundary(self):
        binding=self.receipt()
        with patch('vinted_automation.actions.mailbox_verification.time.time',return_value=datetime(2026,12,31,12,54,36,tzinfo=timezone.utc).timestamp()):
            self.assertEqual(check_code_validity(binding)['valid_for_seconds'],1800)
        with patch('vinted_automation.actions.mailbox_verification.time.time',return_value=datetime(2026,12,31,13,6,tzinfo=timezone.utc).timestamp()):
            with self.assertRaises(WDAError) as error:check_code_validity(binding)
            self.assertEqual(error.exception.diagnostics['reason_code'],'email_code_expired')

    def test_missing_or_inconsistent_validity_never_authorizes_entry(self):
        for key in ['expiresAt','validForSeconds','validitySource','expiryBasis']:
            binding=self.receipt();binding.last_code_receipt.pop(key)
            with self.assertRaises(WDAError) as error:check_code_validity(binding)
            self.assertEqual(error.exception.diagnostics['reason_code'],'email_code_validity_unknown')

    def test_common_ban_match_requires_unique_native_title_and_both_actions(self):
        root=ET.fromstring('<App><XCUIElementTypeOther name="banned_account_title" label="Your account is blocked" visible="true"/><XCUIElementTypeButton name="banned_account_logout" visible="true"/><XCUIElementTypeButton name="banned_account_action_inbox" visible="true"/><XCUIElementTypeTextField value="private-input" visible="true"/></App>')
        evidence=ban_notice_evidence(root)
        self.assertTrue(evidence['account_ban_visible'])
        self.assertNotIn('private-input',json.dumps(evidence))
        root.append(ET.fromstring('<XCUIElementTypeOther name="banned_account_title" label="Your account is blocked" visible="true"/>'))
        self.assertFalse(ban_notice_evidence(root)['account_ban_visible'])
        root.remove(root[-1]);root.remove(root[2])
        self.assertFalse(ban_notice_evidence(root)['account_ban_visible'])

    def test_185_timeout_blocks_followup_requests_instead_of_replaying(self):
        client=WDAClient('http://127.0.0.1:9999',session_id='original',appium_mode=True,platform_version='18.5',product_type='iPhone12,1')
        with patch('vinted_automation.wda.urlopen',side_effect=TimeoutError('timed out')) as request:
            with self.assertRaises(WDAError):client.source()
            self.assertEqual(request.call_args.kwargs['timeout'],60)
            with self.assertRaises(WDAError):client.source()
            client.quit()
            self.assertEqual(request.call_count,1)
            self.assertEqual(client.session_id,'original')

    def test_185_app_switch_reuses_the_original_session(self):
        class Client:
            device_route=SimpleNamespace(reuse_app_session=True,source_timeout_seconds=60)
            session_id='original';transport_uncertain=False
            def _session_path(self,path):return '/session/original'+path
            def request(self,*args,**kwargs):calls.append(args)
            def device_request(self,*args):return {'value':{'bundleId':'com.apple.Preferences'}}
            def quit(self):raise AssertionError('must not destroy original session')
        class Run:
            @contextmanager
            def step(self,*args,**kwargs):yield 'step'
        calls=[]
        with patch('vinted_automation.actions.reinstall.time.sleep'):
            _switch_session(Run(),Client(),'com.apple.Preferences','Settings')
        self.assertEqual(calls[0][1],'/session/original/execute/sync')

    def test_store_lookup_never_requests_full_xml_on_185(self):
        class Client:
            device_route=SimpleNamespace(reuse_app_session=True)
            def _session_path(self,path):return '/session/original'+path
            def request(self,method,path,payload):
                if path.endswith('/url'):return {'value':None}
                self_test.assertEqual(payload['using'],'-ios predicate string')
                return {'value':[{'ELEMENT':'developer' if "'Vinted Limited'" in payload['value'] else 'get-button'}]}
            def source(self):raise AssertionError('full XML must not be requested')
        self_test=self
        with patch('vinted_automation.actions.reinstall.app_is_installed',return_value=False):
            self.assertEqual(_open_official_vinted_listing(Client(),'device'),('download_action_ready','get-button'))

    def test_backend_logs_keep_timing_but_omit_input_and_payload(self):
        with tempfile.TemporaryDirectory() as root,patch.dict(os.environ,{'AUTOVINTED_DRIVER_LOG_DIR':root}),closing(SimpleNamespace(close=diagnostics.close)):
            path=diagnostics.configure(run_id=str(uuid.uuid4()),account_id=1,cycle_id='offline-cycle')
            reader=diagnostics.capture_backend(StringIO('[HTTP] --> POST /session/example/element/field/value {"text":"private-password-123456"}\n[HTTP] <-- POST /session/example/element/field/value 200 45 ms\n'),'appium')
            reader.join(2)
            content=Path(path).read_text(encoding='utf-8')
            self.assertNotIn('private-password',content)
            self.assertNotIn('123456',content)
            self.assertIn('http_status',content)
            self.assertIn('offline-cycle',content)
            diagnostics.close()


if __name__=='__main__':main()
