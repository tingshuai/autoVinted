"""App Store startup uses a separate HTTP timeout on the affected device."""
import io
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'ios_automation'))
from vinted_automation.wda import WDAClient, WDAError


class StoreSessionTest(unittest.TestCase):
    def test_timeout_is_scoped_to_app_store_session_creation(self):
        cases = [
            ('iPhone12,1', '18.5', True, 'com.apple.AppStore', 20, 90),
            ('iPhone12,1', '18.5', True, 'com.apple.AppStore', 120, 120),
            ('iPhone12,1', '18.5', True, 'com.apple.Preferences', 20, 20),
            ('iPhone12,1', '18.5', False, 'com.apple.AppStore', 20, 20),
            ('iPhone13,2', '16.6', True, 'com.apple.AppStore', 20, 20),
        ]
        for model, os_version, appium, bundle, command_timeout, start_timeout in cases:
            with self.subTest(model=model, appium=appium, bundle=bundle, timeout=command_timeout):
                client = WDAClient('http://localhost:4723', appium_mode=appium,
                                   platform_version=os_version, product_type=model, timeout=command_timeout)
                responses = [io.BytesIO(b'{"value":{"sessionId":"store-test"}}'), io.BytesIO(b'{"value":null}')]
                with patch.object(client, '_foreground_app_store') as foreground, \
                        patch('vinted_automation.wda.urlopen', side_effect=responses) as send:
                    self.assertEqual(client.create_session(bundle_id=bundle), 'store-test')
                    client.quit()
                    calls = [(req.get_method(), req.selector, kwargs['timeout'])
                             for (req,), kwargs in send.call_args_list]
                    self.assertEqual(calls, [('POST', '/session', start_timeout),
                                             ('DELETE', '/session/store-test', command_timeout)])
                    caps = json.loads(send.call_args_list[0].args[0].data)['capabilities']['alwaysMatch']
                    prefix = 'appium:' if appium else ''
                    attach = appium and model == 'iPhone12,1' and bundle == 'com.apple.AppStore'
                    self.assertEqual(caps[prefix + 'forceAppLaunch'], not attach)
                    self.assertTrue(caps[prefix + 'shouldTerminateApp'])
                    if attach:
                        foreground.assert_called_once_with(bundle)
                    else:
                        foreground.assert_not_called()

    def test_launches_once_if_needed_and_checks_the_foreground_of_the_leased_phone(self):
        store = 'com.apple.AppStore'
        device_url = 'http://localhost:51810'
        for already_open in (True, False):
            with self.subTest(already_open=already_open):
                client = WDAClient('http://localhost:4723', appium_wda_url=device_url)
                steps = [('GET', '/wda/locked', False),
                         ('GET', '/wda/activeAppInfo', {'bundleId':store if already_open else 'com.apple.springboard'})]
                if not already_open:
                    steps.extend([('POST', '/wda/apps/launchUnattached', None),
                                  ('GET', '/wda/activeAppInfo', {'bundleId':store})])
                replies = [io.BytesIO(json.dumps({'value':value}).encode()) for _, _, value in steps]
                with patch('vinted_automation.wda.urlopen', side_effect=replies) as send:
                    client._foreground_app_store(store)
                observed = [(req.get_method(), req.full_url) for (req,), _ in send.call_args_list]
                self.assertEqual(observed, [(method, device_url + path) for method, path, _ in steps])

    def test_locked_or_unconfirmed_foreground_stops_before_creating_a_session(self):
        client = WDAClient('http://localhost:4723', appium_mode=True, platform_version='18.5', product_type='iPhone12,1')
        for values, times, error in [
            ([True], [], '解锁'),
            ([False, {'bundleId':'com.apple.springboard'}, None, {'bundleId':'com.apple.springboard'}],
             [0, 1, 31], '未确认它在前台'),
        ]:
            with self.subTest(error=error), patch('vinted_automation.wda.time.monotonic', side_effect=times), \
                    patch('vinted_automation.wda.time.sleep'), patch('vinted_automation.wda.urlopen',
                        side_effect=[io.BytesIO(json.dumps({'value':v}).encode()) for v in values]) as send:
                with self.assertRaisesRegex(WDAError, error):
                    client.create_session(bundle_id='com.apple.AppStore')
                self.assertNotIn('/session', [req.selector for (req,), _ in send.call_args_list])

    def test_transport_timeout_and_driver_rejection_are_distinct_and_not_retried(self):
        client = WDAClient('http://localhost:4723', appium_mode=True, platform_version='18.5',
                           product_type='iPhone12,1')
        errors = [(TimeoutError(), '90 秒'), (HTTPError(client.base_url, 500, 'Error', {}, None), 'HTTP 500')]
        for error, detail in errors:
            with self.subTest(detail=detail), patch.object(client, '_foreground_app_store'), \
                    patch('vinted_automation.wda.urlopen', side_effect=error) as send:
                with self.assertRaisesRegex(WDAError, detail):
                    client.create_session(bundle_id='com.apple.AppStore')
                send.assert_called_once()
                self.assertIsNone(client.session_id)


if __name__ == '__main__':
    unittest.main()
