import unittest

from vinted_automation.actions.environment_refresh import (
    NEW_DEVICE_XPATH, run,
)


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
