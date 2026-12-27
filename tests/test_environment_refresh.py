import unittest
from unittest.mock import Mock, patch

from vinted_automation.actions.environment_refresh import (
    ChromeRefresh, DesktopRefresh, NEW_DEVICE_XPATH, WindowsChromeRefresh, run,
)
from vinted_automation.actions.errors import HumanRequired
from vinted_automation.wda import WDAError


class FakeRun:
    def __init__(self):
        self.steps = []
        self.evidence = []

    class _Step:
        def __init__(self, outer, name): self.outer, self.name = outer, name
        def __enter__(self):
            self.outer.steps.append(self.name)
            return f"step-{len(self.outer.steps)}"
        def __exit__(self, *_): return False

    def step(self, name, **_): return self._Step(self, name)
    def record_evidence(self, step_id, evidence): self.evidence.append((step_id, evidence))


class FakeWDA:
    def __init__(self, _url):
        self.app = None
        self.proxy = "0"
        self.taps = 0
        self.relative_taps = 0
        self.in_backups = False
        self.session_id = None
        self.preserve_app = False
        self.hide_new_device_control = False

    def create_session(self, *, bundle_id, udid, preserve_app=False):
        self.app, self.session_id = bundle_id, "session"
        self.preserve_app = preserve_app
    def _session_path(self, suffix=""): return f"/session/{self.session_id}{suffix}"

    def source(self):
        if self.app == "com.liguangming.Shadowrocket":
            return f'<App><XCUIElementTypeSwitch label="Proxy" name="Proxy" visible="true" value="{self.proxy}" /></App>'
        if self.in_backups:
            return '<App><XCUIElementTypeNavigationBar><XCUIElementTypeButton label="Back" visible="true" /></XCUIElementTypeNavigationBar></App>'
        new_device = ('' if self.hide_new_device_control else
                      '<XCUIElementTypeStaticText label="一键新机" name="一键新机" visible="true" />')
        return ('<App><XCUIElementTypeStaticText label="备份记录" name="备份记录" visible="true" />'
                + new_device + '</App>')

    def find(self, using, value, *, timeout): return value
    def attribute(self, _element, name): return self.proxy if name == "value" else ""
    def request(self, method, path, payload=None):
        if method == "POST" and path.endswith("/wda/tap"):
            self.relative_taps += 1
            self.proxy = "1"
            return {"value": None}
        return {"value": {"width": 414, "height": 896}}
    def click(self, _element):
        if self.app == "com.liguangming.Shadowrocket": self.proxy = "1"
        elif _element == NEW_DEVICE_XPATH:
            self.taps += 1
            self.hide_new_device_control = True
    def quit(self): self.session_id = None


class FakeBrowser:
    def __init__(self, result=True): self.result, self.calls = result, 0
    def reload_existing(self): self.calls += 1; return self.result


class EnvironmentRefreshTests(unittest.TestCase):
    def test_desktop_refresh_runs_with_proxy_on_and_stops_before_amg_without_confirmation(self):
        client = FakeWDA("local")
        observe = Mock()

        def refresh():
            self.assertEqual(client.proxy, "1")
            return {"state": "unknown", "cooldown": 0}

        with self.assertRaises(WDAError):
            run(FakeRun(), wda_url="http://127.0.0.1:4723", udid="device", device_id="device",
                browser=DesktopRefresh(refresh, observe), client_factory=lambda _: client)
        observe.assert_called_once_with("pending", 0)
        self.assertEqual(client.taps, 0)

    def test_desktop_verified_receipt_preserves_provider_cooldown(self):
        observe = Mock()
        refresh = DesktopRefresh(lambda: {"state": "verified", "cooldown": 73}, observe)
        self.assertTrue(refresh.reload_existing())
        self.assertEqual([c.args for c in observe.call_args_list], [("pending", 0), ("verified", 73)])
    def test_invalid_assigned_refresh_tab_stops_before_opening_the_proxy(self):
        browser = WindowsChromeRefresh(selector="a" * 64, observe=Mock())
        browser.last_result = {"page_loaded": True, "link_valid": False, "service_error_notice_present": True}
        browser.inspect_existing_result = Mock(return_value=False)
        client_factory = Mock()
        recorder = FakeRun()
        with self.assertRaises(HumanRequired):
            run(recorder, wda_url="http://127.0.0.1:4723", udid="device", device_id="device",
                browser=browser, client_factory=client_factory)
        browser.inspect_existing_result.assert_called_once()
        browser.observe.assert_not_called()
        client_factory.assert_not_called()
        self.assertEqual(recorder.evidence[-1][1]["phone_network_changed"], False)
    def test_uses_forwarded_amg_api_for_both_identity_reads(self):
        reader = Mock(side_effect=["previous", "new"])
        appium_url = "http://127.0.0.1:4723"
        amg_api_url = "http://127.0.0.1:54321"
        client = FakeWDA(appium_url)

        run(FakeRun(), wda_url=appium_url, udid="device", device_id="device",
            browser=FakeBrowser(), client_factory=lambda _: client,
            amg_current_record_reader=reader, amg_api_url=amg_api_url)

        self.assertEqual(reader.call_count, 2)
        for call in reader.call_args_list:
            self.assertEqual(call.args, (appium_url,))
            self.assertEqual(call.kwargs, {"api_url": amg_api_url})
        self.assertEqual(client.taps, 1)

    def test_ip_refresh_requires_explicit_ready_state_before_reloading(self):
        class Browser(ChromeRefresh):
            def __init__(self):
                super().__init__()
                self.reload_requests = 0
            def inspect_existing_result(self):
                self.last_result.update({"page_loaded": True, "link_valid": True,
                                         "can_refresh_now_present": False,
                                         "cooldown_seconds_remaining": 0})
                return False
            def _read_existing_result(self, *, reload_page):
                if reload_page:
                    self.reload_requests += 1
                return True
        browser = Browser()
        with patch("vinted_automation.actions.environment_refresh.time.sleep") as sleep, \
                patch("vinted_automation.actions.environment_refresh.time.monotonic",
                      side_effect=[0, 0, 60]):
            with self.assertRaisesRegex(Exception, "no refresh request was sent"):
                browser.reload_existing()
        sleep.assert_called_once_with(1)
        self.assertEqual(browser.reload_requests, 0)

    def test_ip_refresh_waits_through_transient_unknown_readiness(self):
        class Browser(ChromeRefresh):
            def __init__(self):
                super().__init__()
                self.inspections = 0
                self.reload_requests = 0
            def inspect_existing_result(self):
                self.inspections += 1
                self.last_result.update({"page_loaded": True,
                                         "cooldown_notice_present": False,
                                         "can_refresh_now_present": self.inspections > 2})
                return self.inspections > 2
            def _read_existing_result(self, *, reload_page):
                if reload_page:
                    self.reload_requests += 1
                return True
        browser = Browser()
        with patch("vinted_automation.actions.environment_refresh.time.sleep") as sleep, \
                patch("vinted_automation.actions.environment_refresh.time.monotonic",
                      side_effect=[0, 0, 1]):
            self.assertTrue(browser.reload_existing())
        sleep.assert_called_once_with(1)
        self.assertEqual(browser.inspections, 3)
        self.assertEqual(browser.reload_requests, 1)

    def test_ip_refresh_rechecks_ready_state_after_cooldown(self):
        class Browser(ChromeRefresh):
            def __init__(self):
                super().__init__()
                self.inspections = 0
                self.reload_requests = 0
            def inspect_existing_result(self):
                self.inspections += 1
                self.last_result.update({"page_loaded": True,
                                         "cooldown_seconds_remaining": 2 if self.inspections == 1 else 0,
                                         "can_refresh_now_present": self.inspections > 1})
                return self.inspections > 1
            def _read_existing_result(self, *, reload_page):
                if reload_page:
                    self.reload_requests += 1
                return True
        browser = Browser()
        with patch("vinted_automation.actions.environment_refresh.time.sleep") as sleep:
            self.assertTrue(browser.reload_existing())
        sleep.assert_called_once_with(4)
        self.assertEqual(browser.inspections, 2)
        self.assertEqual(browser.reload_requests, 1)

    def test_ip_refresh_waits_for_cooldown_notice_to_clear_without_countdown(self):
        class Browser(ChromeRefresh):
            def __init__(self):
                super().__init__()
                self.inspections = 0
                self.reload_requests = 0
            def inspect_existing_result(self):
                self.inspections += 1
                self.last_result.update({"cooldown_seconds_remaining": 0,
                                         "cooldown_notice_present": self.inspections <= 2,
                                         "can_refresh_now_present": self.inspections > 2})
                return self.inspections > 1
            def _read_existing_result(self, *, reload_page):
                if reload_page:
                    self.reload_requests += 1
                return True
        browser = Browser()
        with patch("vinted_automation.actions.environment_refresh.time.sleep") as sleep:
            self.assertTrue(browser.reload_existing())
        sleep.assert_called_once_with(1)
        self.assertEqual(browser.inspections, 3)
        self.assertEqual(browser.reload_requests, 1)

    def test_happy_path_uses_backup_count_after_control_disappears(self):
        runlog, browser = FakeRun(), FakeBrowser()
        clients = []
        def factory(url):
            client = FakeWDA(url)
            clients.append(client)
            return client
        def current_record(_url):
            return "new" if len(clients) > 1 and clients[1].taps else "old"
        result = run(runlog, wda_url="http://wda.invalid", udid="test-udid",
                     device_id="test-device", browser=browser,
                     client_factory=factory, sleep=lambda _: None,
                     amg_current_record_reader=current_record)
        self.assertEqual(result["action_id"], "environment.refresh")
        self.assertTrue(result["proxy_enabled"])
        self.assertEqual(browser.calls, 1)
        self.assertEqual(len(clients), 3)
        self.assertEqual(clients[1].taps, 1)
        self.assertEqual(len(runlog.steps), 7)
        self.assertTrue(clients[0].preserve_app)
        self.assertTrue(clients[2].preserve_app)
        encoded = repr(runlog.evidence)
        self.assertNotIn("authorized-query-secret", encoded.lower())

    def test_missing_authorized_tab_stops_before_amg(self):
        runlog, browser = FakeRun(), FakeBrowser(result=False)
        client = FakeWDA("http://wda.invalid")
        with self.assertRaisesRegex(Exception, "[Aa]uthorized IP refresh tab"):
            run(runlog, wda_url="http://wda.invalid", udid="test-udid",
                device_id="test-device", browser=browser,
                client_factory=lambda _: client, sleep=lambda _: None)
        self.assertEqual(browser.calls, 1)
        self.assertEqual(len(runlog.steps), 3)
        self.assertEqual(client.taps, 0)

    def test_ambiguous_proxy_switch_fails_closed(self):
        from vinted_automation.actions.environment_refresh import _unique_visible, SWITCH_XPATH
        client = FakeWDA("http://wda.invalid")
        client.app = "com.liguangming.Shadowrocket"
        client.source = lambda: ('<App><XCUIElementTypeSwitch label="A" visible="true" />'
                                 '<XCUIElementTypeSwitch label="B" visible="true" /></App>')
        with self.assertRaisesRegex(Exception, "one visible semantic control"):
            _unique_visible(client, SWITCH_XPATH)

    def test_hidden_ax_switch_uses_reference_frame_only(self):
        from vinted_automation.actions.environment_refresh import _unique_visible, SWITCH_XPATH
        client = FakeWDA("http://wda.invalid")
        client.app = "com.liguangming.Shadowrocket"
        client.source = lambda: ('<App><XCUIElementTypeCell visible="true">'
                                 '<XCUIElementTypeSwitch label="Not Connected" name="Not Connected" '
                                 'visible="false" x="323" y="118" width="51" height="32" />'
                                 '</XCUIElementTypeCell></App>')
        element, diagnostic = _unique_visible(client, SWITCH_XPATH)
        self.assertIsNone(element)
        self.assertTrue(diagnostic["reference_geometry_used"])

    def test_amg_text_control_is_supported_by_exact_label(self):
        from vinted_automation.actions.environment_refresh import _unique_visible, NEW_DEVICE_XPATH
        client = FakeWDA("http://wda.invalid")
        client.app = "com.superdev.AMG"
        client.source = lambda: ('<App><XCUIElementTypeStaticText label="一键新机" '
                                 'name="一键新机" visible="true" /></App>')
        element, diagnostic = _unique_visible(client, NEW_DEVICE_XPATH)
        self.assertEqual(element, NEW_DEVICE_XPATH)
        self.assertFalse(diagnostic["reference_geometry_used"])

    def test_transiently_hidden_amg_control_waits_for_visible_semantics(self):
        from vinted_automation.actions.environment_refresh import _unique_visible, NEW_DEVICE_XPATH
        client = FakeWDA("http://wda.invalid")
        client.app = "com.superdev.AMG"
        sources = iter((
            '<App><XCUIElementTypeOther visible="true">'
            '<XCUIElementTypeStaticText label="一键新机" name="一键新机" visible="false" '
            'x="16" y="306" width="116" height="21" /></XCUIElementTypeOther></App>',
            '<App><XCUIElementTypeOther visible="true">'
            '<XCUIElementTypeStaticText label="一键新机" name="一键新机" visible="true" '
            'x="16" y="306" width="116" height="21" /></XCUIElementTypeOther></App>',
        ))
        client.source = lambda: next(sources)
        element, diagnostic = _unique_visible(client, NEW_DEVICE_XPATH,
                                              wait_timeout=1, sleep=lambda _: None)
        self.assertEqual(element, NEW_DEVICE_XPATH)
        self.assertTrue(diagnostic["accessibility_visible"])
        self.assertFalse(diagnostic["reference_geometry_used"])
        self.assertEqual(client.taps, 0)

    def test_persistently_hidden_amg_control_stops_without_coordinate_tap(self):
        from vinted_automation.actions.environment_refresh import _unique_visible, NEW_DEVICE_XPATH
        client = FakeWDA("http://wda.invalid")
        client.app = "com.superdev.AMG"
        client.source = lambda: ('<App><XCUIElementTypeOther visible="true">'
                                 '<XCUIElementTypeStaticText label="一键新机" name="一键新机" '
                                 'visible="false" x="16" y="306" width="116" height="21" />'
                                 '</XCUIElementTypeOther></App>')
        with self.assertRaisesRegex(Exception, "no tap was sent"):
            _unique_visible(client, NEW_DEVICE_XPATH, wait_timeout=0, sleep=lambda _: None)
        self.assertEqual(client.taps, 0)

    def test_hidden_switch_uses_verified_frame_and_toggles_once(self):
        runlog, browser = FakeRun(), FakeBrowser()
        clients = []
        def factory(url):
            c=FakeWDA(url); clients.append(c)
            original=c.source
            def source():
                if c.app == "com.liguangming.Shadowrocket":
                    return (f'<App><XCUIElementTypeCell visible="true"><XCUIElementTypeSwitch '
                            f'label="Not Connected" name="Not Connected" visible="false" '
                            f'x="323" y="118" width="51" height="32" value="{c.proxy}" />'
                            f'</XCUIElementTypeCell></App>')
                return original()
            c.source=source
            return c
        def current_record(_url):
            return "new" if len(clients) > 1 and clients[1].taps else "old"
        result=run(runlog,wda_url="http://wda.invalid",udid="test-udid",
                   device_id="test-device",browser=browser,client_factory=factory,sleep=lambda _:None,
                   amg_current_record_reader=current_record)
        self.assertTrue(result["proxy_enabled"])
        self.assertEqual(clients[0].relative_taps,1)
        self.assertEqual(clients[0].taps,0)

    def test_postcondition_uses_current_record_identity_not_visible_cell_count(self):
        runlog, browser = FakeRun(), FakeBrowser()
        clients = []
        def factory(url):
            client = FakeWDA(url); clients.append(client); return client
        def current_record(_url):
            # Simulate a list that only exposes a subset of backups while AMG's
            # current-record API reports the actual selected backup identity.
            return "record-after-action" if clients[1].taps else "record-before-action"
        result = run(runlog, wda_url="http://wda.invalid", udid="test-udid",
                     device_id="test-device", browser=browser, client_factory=factory,
                     sleep=lambda _: None, amg_current_record_reader=current_record)
        evidence = next(value for _, value in runlog.evidence if "current_record_changed" in value)
        self.assertTrue(evidence["current_record_changed"])
        self.assertEqual(clients[1].taps, 1)
        self.assertEqual(result["action_id"], "environment.refresh")


if __name__ == "__main__": unittest.main()
