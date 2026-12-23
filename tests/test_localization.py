import unittest
import copy
import json
import plistlib
import tempfile
import socket
import hashlib
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch
from xml.sax.saxutils import quoteattr
from vinted_automation.localization import catalog, labels, find_localized, has_localized, infer_ui_language
from vinted_automation.offline_ocr import _classify_tsv
from vinted_automation.wda import WDAClient, WDAError
from vinted_automation.optimizer import localization_followups
from vinted_automation.localization_optimizer import optimize_store_labels, discover_store_resources
from vinted_automation.actions import wlan

class FakeClient:
    def __init__(self, source): self.xml = source
    def source(self): return self.xml
    def find(self, strategy, value, **kwargs): return 'element'

def xml(*texts):
    return '<App>' + ''.join('<XCUIElementTypeButton label=%s visible="true" enabled="true"/>' % quoteattr(t) for t in texts) + '</App>'

def tsv(button='Install', extra='', confidence=95):
    head = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n'
    def row(level, x,y,w,h,conf,text): return f'{level}\t1\t1\t1\t1\t1\t{x}\t{y}\t{w}\t{h}\t{conf}\t{text}\n'
    return head + row(1,0,0,600,1000,-1,'') + row(5,10,30,80,20,98,'App') + row(5,100,30,80,20,98,'Store') + row(5,10,100,80,20,98,'Vinted') + row(5,100,850,100,30,confidence,button) + (row(5,10,400,100,20,99,extra) if extra else '')

def screen_tsv(lines):
    header = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n'
    out = [header, '1\t1\t0\t0\t0\t0\t0\t0\t600\t1000\t-1\t\n']
    for line_no, line in enumerate(lines, 1):
        for i, word in enumerate(line.split(), 1):
            out.append(f'5\t1\t1\t1\t{line_no}\t{i}\t{i*60}\t{line_no*80}\t50\t30\t96\t{word}\n')
    return ''.join(out)

class LocalizationTests(unittest.TestCase):
    def test_24_locales_have_nonempty_labels_for_every_key(self):
        c = catalog()
        self.assertEqual(len(c['locales']), 24)
        self.assertTrue(all(len(row) == len(c['keys']) and all(row) for row in c['locales'].values()))
    def test_each_locale_resolves_action_labels_exactly(self):
        c = catalog()
        keys = ('search', 'get', 'install', 'sign_in', 'next', 'continue',
                'show_password', 'try_another_way', 'always_require', 'another_account', 'apple_sign_in')
        for locale, row in c['locales'].items():
            for key in keys:
                value = row[c['keys'].index(key)]
                with self.subTest(locale=locale, key=key):
                    self.assertEqual(find_localized(FakeClient(xml(value)), key, timeout=.1), 'element')
                    self.assertTrue(has_localized(xml(value), key))
    def test_unknown_and_ambiguous_controls_fail_closed(self):
        hidden_duplicate = ('<App><XCUIElementTypeButton label="Next" visible="true"/>'
                            '<XCUIElementTypeButton label="Next" visible="false"/></App>')
        for document in (xml('Invented text'), xml('Next', 'Next'),
                         '<App><XCUIElementTypeButton label="Next" visible="true"/>'
                         '<XCUIElementTypeButton label="Next" visible="true"/></App>'):
            with self.assertRaises(WDAError): find_localized(FakeClient(document), 'next', timeout=.01)
        self.assertEqual(find_localized(FakeClient(hidden_duplicate), 'next', timeout=.1), 'element')
    def test_device_socket_timeout_is_a_recordable_wda_error(self):
        with patch('vinted_automation.wda.urlopen', side_effect=socket.timeout('timed out')):
            with self.assertRaises(WDAError): WDAClient('http://localhost:1').status()
    def test_wifi_summary_does_not_confuse_bluetooth_with_wlan(self):
        connected = '<App><XCUIElementTypeButton label="WLAN, test network"/><XCUIElementTypeButton label="Bluetooth, Not Connected"/></App>'
        self.assertTrue(wlan._network_connected(connected))
        self.assertFalse(wlan._network_connected('<App><XCUIElementTypeButton label="WLAN, Not Connected"/></App>'))
    def test_wifi_connection_on_current_wlan_page_ignores_stale_summary(self):
        switch = '<XCUIElementTypeSwitch label="WLAN" value="1" visible="true"/>'
        selected = ('<XCUIElementTypeCell traits="Selected, Button" visible="true">'
                    '<XCUIElementTypeImage name="checkmark" visible="true"/>'
                    '</XCUIElementTypeCell>')
        stale = '<XCUIElementTypeButton label="WLAN, Not Connected" visible="false"/>'
        self.assertTrue(wlan._network_connected('<App>'+switch+selected+stale+'</App>'))
        self.assertFalse(wlan._network_connected('<App>'+switch+stale+'</App>'))
        self.assertFalse(wlan._network_connected('<App>'+switch+selected*2+'</App>'))
        self.assertFalse(wlan._network_connected('<App>'+switch.replace('value="1"','value="0"')+selected+'</App>'))
        self.assertFalse(wlan._network_connected('<App>'+switch+selected.replace('visible="true"','visible="false"')+'</App>'))
    def test_wifi_overview_ignores_hidden_disconnected_rows(self):
        from vinted_automation.actions.reinstall import _wifi_overview_state
        source = ('<App><XCUIElementTypeButton label="WLAN, Off" visible="false"/>'
                  '<XCUIElementTypeCell><XCUIElementTypeButton label="WLAN, test network" visible="true">'
                  '<XCUIElementTypeStaticText label="test network"/>'
                  '</XCUIElementTypeButton></XCUIElementTypeCell></App>')
        self.assertTrue(wlan._network_connected(source))
        self.assertEqual(_wifi_overview_state(source), 'enabled')
    def test_wifi_switch_uses_live_ax_frame_without_stale_element_lookup(self):
        class SwitchClient:
            def __init__(self):
                self.taps = []
            def source(self):
                return ('<App><XCUIElementTypeSwitch label="WLAN" x="323" y="348" '
                        'width="51" height="32" value="1" visible="true"/></App>')
            def request(self, method, path):
                self.assert_path = (method, path)
                return {'value': {'width': 414, 'height': 896}}
            def _session_path(self, suffix): return '/session/current' + suffix
            def tap_relative(self, x, y): self.taps.append((x, y))
            def attribute(self, *args): raise AssertionError('stale element attribute lookup used')
        client = SwitchClient()
        self.assertEqual(wlan._switch(client), '1')
        wlan._tap_switch(client)
        self.assertEqual(len(client.taps), 1)
        self.assertAlmostEqual(client.taps[0][0], 348.5 / 414)
        self.assertAlmostEqual(client.taps[0][1], 364 / 896)
    def test_wifi_switch_fails_closed_when_multiple_live_switches_match(self):
        class SwitchClient:
            def source(self):
                return ('<App><XCUIElementTypeSwitch label="WLAN" x="1" y="1" width="5" height="5" value="1"/>'
                        '<XCUIElementTypeSwitch label="WLAN" x="2" y="2" width="5" height="5" value="0"/></App>')
        with self.assertRaises(WDAError): wlan._switch(SwitchClient())

    def test_wifi_wait_handles_a_temporary_missing_switch(self):
        class SwitchClient:
            snapshots = iter(('<App/>',
                              '<App><XCUIElementTypeSwitch label="WLAN" x="323" y="348" '
                              'width="51" height="32" value="1"/></App>'))

            def source(self):
                return next(self.snapshots)

        wlan._wait_switch(SwitchClient(), '1', timeout=2)

    def test_wifi_navigation_ignores_hidden_switch_from_previous_page(self):
        class Client:
            opened = False
            def source(self):
                visibility = 'true' if self.opened else 'false'
                return ('<App><XCUIElementTypeSwitch label="WLAN" value="0" '
                        f'visible="{visibility}" x="1" y="1" width="50" height="30"/></App>')
            def find(self, using, selector, **kwargs):
                if selector != wlan.ROW_XPATH:
                    raise AssertionError('Hidden switch must not be used as a navigation control')
                return 'row'
            def click(self, element):
                self.opened = True
        with patch('vinted_automation.actions.wlan.time.sleep'):
            self.assertEqual(wlan._open_wlan(Client()), 'opened_from_settings')

    def test_wifi_restores_after_interrupted_off_step(self):
        class FakeRun:
            @contextmanager
            def step(self, *a, **k): yield 'step'
            def record_evidence(self, *a): pass
        class FakeWifi:
            def __init__(self): self.value='1'; self.fail=False; self.airplane='0'
            def find(self, using, value, **kw):
                if value == wlan.SWITCH_XPATH: return 'wifi'
                raise WDAError('unexpected selector')
            def source(self):
                if self.fail:
                    self.fail=False
                    raise WDAError('simulated device interruption')
                return (f'<App><XCUIElementTypeSwitch label="WLAN" x="323" y="348" '
                        f'width="51" height="32" value="{self.value}"/></App>')
            def request(self, method, path): return {'value': {'width': 414, 'height': 896}}
            def _session_path(self, suffix): return '/session/current' + suffix
            def tap_relative(self, x, y):
                self.value = '0' if self.value == '1' else '1'
                if self.value == '0': self.fail=True
        client=FakeWifi()
        with self.assertRaises(WDAError): wlan.run(FakeRun(), client)
        self.assertEqual(client.value, '1')
        self.assertEqual(client.airplane, '0')
    def test_google_result_labels_are_detected_in_each_catalog_locale(self):
        c = catalog()
        for locale, row in c['locales'].items():
            for key in ('verify_identity', 'wrong_password', 'recovery_email', 'terms_of_service'):
                with self.subTest(locale=locale, key=key):
                    self.assertTrue(has_localized(xml(row[c['keys'].index(key)]), key))
    def test_tesseract_classifier_requires_context_confidence_and_no_password(self):
        self.assertEqual(_classify_tsv(tsv('Install'))['state'], 'install')
        for fixture in (tsv('Install', extra='Password'), tsv('Install', confidence=40), tsv('Other')):
            self.assertEqual(_classify_tsv(fixture)['state'], 'unknown')
    def test_localized_sensitive_sheets_require_specific_context(self):
        wireless = screen_tsv(['Vinted', 'Données sans fil', 'Wi-Fi et données mobiles'])
        self.assertEqual(_classify_tsv(wireless, ('wireless_permission',))['state'], 'wireless_permission')
        self.assertEqual(_classify_tsv(wireless.replace('Vinted', 'Other'), ('wireless_permission',))['state'], 'unknown')
        self.assertEqual(_classify_tsv(wireless.replace('mobiles', 'uniquement'), ('wireless_permission',))['state'], 'unknown')
        self.assertEqual(_classify_tsv(screen_tsv(['Vinted', 'Données sans fil', 'Wi-Fi et données mobiles', 'Wi-Fi et données mobiles']), ('wireless_permission',))['state'], 'unknown')
        auth = screen_tsv(['App Store', 'Se connecter', 'laozanm311@163.com', 'Mot de passe'])
        self.assertEqual(_classify_tsv(auth, ('authorized_password',))['state'], 'authorized_password')
        self.assertEqual(_classify_tsv(auth.replace('laozanm311@163.com', 'other@example.com'), ('authorized_password',))['state'], 'unknown')
        self.assertEqual(_classify_tsv(auth.replace('\tApp\n', '\tOther\n'), ('authorized_password',), account_verified_by_vision=True)['state'], 'unknown')
    def test_followups_do_not_infer_language(self):
        runs = [{'id':'a','labels_json':'["action:vinted.reinstall"]'}]
        steps = [{'metadata_json':'{"category":"unrecognized_screen","action_id":"vinted.reinstall","device_region_locale":"fr_FR"}'}]
        with patch('vinted_automation.optimizer._get', return_value=steps):
            result = localization_followups(runs)
        self.assertEqual(result[0]['ui_language_guess'], 'unknown')
        self.assertEqual(result[0]['device_region_locale'], 'fr_FR')
        self.assertEqual(result[0]['count'], 1)
    def test_language_detection_never_sends_fields_addresses_or_codes(self):
        source = ('<App><XCUIElementTypeTextField value="privatepass"/>'
                  '<XCUIElementTypeStaticText label="person@example.com"/>'
                  '<XCUIElementTypeStaticText label="code 123456"/>'
                  '<XCUIElementTypeStaticText label="Ceci est un texte de test français assez long pour identifier sa langue sans saisir de données."/>'
                  '</App>')
        from types import SimpleNamespace
        fake = SimpleNamespace(returncode=0, stdout=b'{"language":"fr","confidence":0.99}')
        with patch('vinted_automation.localization.subprocess.run', return_value=fake) as call:
            guess = infer_ui_language(source)
        payload = call.call_args.kwargs['input'].decode()
        for secret in ('privatepass', 'person@example.com', '123456'):
            self.assertNotIn(secret, payload)
        self.assertEqual(guess, {'language':'fr', 'confidence':.99, 'authoritative':False})
    def test_auto_optimization_only_retains_safe_coverage_improvements(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp); store = root/'resources'/'fr.lproj'; store.mkdir(parents=True)
            source = store/'Localizable.strings'
            target = root/'catalog.json'
            original = copy.deepcopy(catalog())
            target.write_text(json.dumps(original, ensure_ascii=False), encoding='utf-8')
            with source.open('wb') as f:
                plistlib.dump({'ITEM_OFFER_BUTTON_GRATIS':'NEW-STORE-GET-TEST',
                               'ITEM_OFFER_BUTTON_INSTALL':'INSTALLER'}, f)
            result = optimize_store_labels(root/'resources', catalog_path=target)
            self.assertEqual(result['status'], 'updated')
            self.assertGreater(result['after'], result['before'])
            updated = json.loads(target.read_text(encoding='utf-8'))
            self.assertEqual(updated['locales'], original['locales'])
            self.assertIn('NEW-STORE-GET-TEST', updated['variants']['fr']['get'])
            self.assertEqual(optimize_store_labels(root/'resources', catalog_path=target)['status'], 'no_improvement')
            before = target.read_bytes()
            with source.open('wb') as f:
                plistlib.dump({'ITEM_OFFER_BUTTON_GRATIS':'Password',
                               'ITEM_OFFER_BUTTON_INSTALL':'INSTALLER'}, f)
            self.assertEqual(optimize_store_labels(root/'resources', catalog_path=target)['status'], 'rejected_safety')
            self.assertEqual(target.read_bytes(), before)
    def test_cached_ios_resources_require_matching_version_and_digest(self):
        from types import SimpleNamespace
        with tempfile.TemporaryDirectory() as temp:
            home=Path(temp); root=home/'CodexData/CodexDownloads/vinted-ios/runtime-18.5/store-resources'
            file=root/'fr.lproj/Localizable.strings';file.parent.mkdir(parents=True)
            file.write_bytes(b'good')
            manifest={'ios_version':'18.5','files':{'fr':hashlib.sha256(b'good').hexdigest()}}
            (root/'manifest.json').write_text(json.dumps(manifest))
            with patch('vinted_automation.localization_optimizer.codex_downloads_dir',
                       return_value=home/'CodexData/CodexDownloads'), \
                 patch('vinted_automation.localization_optimizer.subprocess.run', return_value=SimpleNamespace(stdout=b'{"runtimes":[]}')):
                self.assertEqual(discover_store_resources('18.5'), root)
                self.assertIsNone(discover_store_resources('18.6'))
                file.write_bytes(b'tampered')
                self.assertIsNone(discover_store_resources('18.5'))
    def test_media_optimization_never_adds_password_as_confirmation(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp); source=root/'resources/fr.lproj/Localizable.strings'
            source.parent.mkdir(parents=True);target=root/'catalog.json'
            target.write_text(json.dumps(copy.deepcopy(catalog()),ensure_ascii=False), encoding='utf-8')
            with source.open('wb') as f:
                plistlib.dump({'ALWAYS_REQUIRE_OPTION':'NEW-MEDIA-CONFIRM-TEST',
                               'SIGN_IN_BUTTON_TITLE':'Se connecter'},f)
            self.assertEqual(optimize_store_labels(root/'resources',catalog_path=target,kind='media')['status'],'updated')
            before=target.read_bytes()
            with source.open('wb') as f:
                plistlib.dump({'ALWAYS_REQUIRE_OPTION':'Password','SIGN_IN_BUTTON_TITLE':'Se connecter'},f)
            self.assertEqual(optimize_store_labels(root/'resources',catalog_path=target,kind='media')['status'],'rejected_safety')
            self.assertEqual(target.read_bytes(),before)

if __name__ == '__main__': unittest.main()
