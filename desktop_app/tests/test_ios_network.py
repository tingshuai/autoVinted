"""Isolated network evidence tests. Synthetic sources are never real scene evidence."""
import json
from pathlib import Path
import sys
import unittest
from contextlib import contextmanager
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'ios_automation'))
from vinted_automation.actions import shadowrocket_network as network
from vinted_automation.wda import WDAError


def source(values, app='Safari', hidden=False):
    import xml.sax.saxutils as xml
    nodes = ''.join('<XCUIElementTypeStaticText visible="' + ('false' if hidden else 'true') +
                    '" value=' + xml.quoteattr(json.dumps(value)) + '/>' for value in values)
    return '<AppiumAUT><XCUIElementTypeApplication name="' + app + '">' + nodes + '</XCUIElementTypeApplication></AppiumAUT>'


class EvidenceTests(unittest.TestCase):
    def test_actual_safari_json_requires_unique_public_ip_and_country(self):
        data = {'ip':'8.8.8.8','country':'GB','city':'Bristol'}
        result = network.parse_ipinfo_source(source([data, data]))
        self.assertEqual(result, {'ip':'8.8.8.8','country':'GB','city':'Bristol','family':4})
        for invalid in [source([data], app='Shadowrocket'), source([data], hidden=True),
                        source([data, {**data, 'ip':'1.1.1.1'}]), source([{**data, 'country':''}]),
                        source([{**data, 'ip':'127.0.0.1'}]), source([{**data, 'ip':'192.168.1.1'}])]:
            with self.subTest(invalid=invalid), self.assertRaises(WDAError):
                network.parse_ipinfo_source(invalid)

    def test_ipv6_and_protocol_assignment_validation(self):
        result = network.parse_ipinfo_source(source([{'ip':'2001:4860:4860::8888','country':'GB','city':'London'}]))
        self.assertEqual(result['family'], 6)
        assignment={'country':'GB','pairKey':'a'*64,'proxy':{'host':'example.invalid','port':1080}}
        self.assertEqual(network.node_name(network.validate_assignment(assignment)), 'AutoVinted GB ' + 'a'*12)
        for invalid in [{**assignment,'country':'IT'},{**assignment,'pairKey':'x'},
                        {**assignment,'proxy':{'host':'example.invalid','port':0}}]:
            with self.assertRaises(WDAError):network.validate_assignment(invalid)

    def test_home_waits_for_save_transition_without_clicking_an_unknown_control(self):
        class Client:
            calls=[]
            sources=iter(['<AppiumAUT/>','<AppiumAUT><XCUIElementTypeStaticText name="Global Routing" visible="true" enabled="true"/></AppiumAUT>'])
            def launch(self,app):self.calls.append(app)
            def source(self):return next(self.sources)
        client=Client()
        with patch.object(network.time,'sleep'):
            network.home(client)
        self.assertEqual(client.calls,[network.SHADOWROCKET])

    def test_xpath_literal_preserves_both_quote_kinds(self):
        self.assertEqual(network.literal('abc'),'"abc"')
        self.assertTrue(network.literal('a\'b"c').startswith('concat('))

    def test_connectivity_does_not_accept_the_latency_from_an_earlier_test(self):
        def page(delay):
            return '<AppiumAUT><XCUIElementTypeCell><XCUIElementTypeStaticText name="owned"/><XCUIElementTypeSwitch value="1"/></XCUIElementTypeCell><XCUIElementTypeCell><XCUIElementTypeStaticText name="Use Server owned"/><XCUIElementTypeStaticText visible="true" value="'+delay+'"/></XCUIElementTypeCell></AppiumAUT>'
        class Client:
            samples=iter([page('120 ms'),page('120 ms'),page('Testing'),page('120 ms')])
            def source(self):return next(self.samples)
        class Run:
            evidence={}
            @contextmanager
            def step(self,*args,**kwargs):yield 'synthetic'
            def record_evidence(self,sid,value):self.evidence=value
        run=Run()
        with patch.object(network,'home'),patch.object(network,'click_name'),patch.object(network.time,'sleep'):
            result=network.connectivity_test(run,Client(),'owned')
        self.assertTrue(result['passed']);self.assertTrue(run.evidence['fresh_result'])

    def test_clipped_safari_json_retains_only_complete_required_fields_and_actual_provider(self):
        import xml.sax.saxutils as xml
        text='{"ip":"2001:4860:4860::8888","success":true,"country":"United Kingdom","country_code":"GB","city":"Bristol","flag":{"img":"https://cdn.'
        page='<AppiumAUT><XCUIElementTypeApplication name="Safari"><XCUIElementTypeStaticText visible="true" value='+xml.quoteattr(text)+'/></XCUIElementTypeApplication></AppiumAUT>'
        self.assertEqual(network.parse_ipinfo_source(page,'ipwhois')['country'],'GB')
        with self.assertRaises(WDAError):network.parse_ipinfo_source(page,'ipinfo')
        with self.assertRaises(WDAError):network.parse_ipinfo_source(page.replace('Bristol',''),'ipwhois')

    def test_selected_native_label_does_not_require_a_selected_trait_or_create_another_node(self):
        class Client:
            def source(self):return '<AppiumAUT><XCUIElementTypeCell><XCUIElementTypeStaticText name="Use Server AutoVinted GB test"/></XCUIElementTypeCell></AppiumAUT>'
        self.assertEqual(network.verify_selection(Client(),'AutoVinted GB test'),{'selection_method':'native-use-server-label'})

    def test_exit_retry_makes_a_fresh_lookup_without_rotating_again(self):
        class Client:
            appium_mode=True
            urls=[]
            def _session_path(self,path):return '/session/synthetic'+path
            def request(self,method,path,payload):
                self.urls.append(payload['args'][0]['url'])
                return {'value':None}
            def source(self):
                return source([{'ip':'8.8.8.8' if len(self.urls)<2 else '1.1.1.1','country':'GB','city':'Bristol'}])
        class Run:
            run_id='synthetic'
            evidence={}
            @contextmanager
            def step(self,*args,**kwargs):yield 'synthetic-step'
            def record_evidence(self,sid,value):self.evidence=value
        clock=[0.0];client=Client();run=Run()
        with patch.object(network.time,'monotonic',side_effect=lambda:clock[0]), \
             patch.object(network.time,'sleep',side_effect=lambda seconds:clock.__setitem__(0,clock[0]+seconds)), \
             patch.object(network,'capture_scene',return_value=None):
            result=network.phone_exit(run,client,{'country':'GB','pairKey':'a'*64},'after-refresh',
                previous={'ip':'8.8.8.8','family':4},expected={'ip':'1.1.1.1','family':4})
        self.assertEqual(result['ip'],'1.1.1.1');self.assertEqual(result['lookup_retries'],1)
        self.assertEqual(len(client.urls),2);self.assertNotEqual(client.urls[0],client.urls[1])

    def test_legacy_settings_cell_has_the_same_wifi_summary_semantics(self):
        from vinted_automation.actions import wlan,reinstall
        page='<AppiumAUT><XCUIElementTypeCell label="WLAN" name="WLAN" visible="true" value="Not Connected"/></AppiumAUT>'
        self.assertEqual(reinstall._wifi_overview_state(page),'enabled')
        self.assertFalse(wlan._network_connected(page))
        self.assertTrue(wlan._network_connected(page.replace('Not Connected','saved-test-network')))
        self.assertEqual(reinstall._wifi_overview_state(page.replace('Not Connected','Off')),'off')
        connected='<AppiumAUT><XCUIElementTypeSwitch name="WLAN" value="1" visible="true"/><XCUIElementTypeCell traits="Button, Selected" visible="true"><XCUIElementTypeImage name="selected" visible="true"/></XCUIElementTypeCell></AppiumAUT>'
        self.assertTrue(wlan._network_connected(connected))
        self.assertFalse(wlan._network_connected(connected.replace('name="selected"','name="lock"')))


if __name__ == '__main__':unittest.main()
