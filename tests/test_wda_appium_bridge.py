import unittest
from unittest.mock import Mock

from vinted_automation.runner import record_device_context
from vinted_automation.wda import WDAClient
from vinted_automation.wda_bootstrap import WDALease, desktop_device_key


class WDAAppiumBridgeTests(unittest.TestCase):
    def setUp(self):
        self.client = WDAClient("http://127.0.0.1:4723", appium_mode=True,
                                platform_version="18.5",
                                appium_wda_url="http://127.0.0.1:51876")
        self.client.session_id = "session-id"

    def test_translates_session_caps_to_preinstalled_wda(self):
        method, path, payload = self.client._translate_appium_request("POST", "/session", {
            "capabilities": {"alwaysMatch": {
                "automationName": "XCUITest", "udid": "device-id", "bundleId": "app.id",
                "noReset": True, "shouldTerminateApp": False, "forceAppLaunch": False,
            }}
        })
        caps = payload["capabilities"]["alwaysMatch"]
        self.assertEqual((method, path), ("POST", "/session"))
        self.assertEqual(caps["appium:platformVersion"], "18.5")
        self.assertEqual(caps["appium:webDriverAgentUrl"], "http://127.0.0.1:51876")
        self.assertEqual(caps["appium:bundleId"], "app.id")
        self.assertEqual(caps["appium:shouldTerminateApp"], False)
        self.assertEqual(caps["appium:newCommandTimeout"], 900)

    def test_maps_wda_app_activation_to_appium(self):
        method, path, payload = self.client._translate_appium_request(
            "POST", "/wda/apps/launch", {"bundleId": "app.id"})
        self.assertEqual((method, path), ("POST", "/session/session-id/execute/sync"))
        self.assertEqual(payload, {"script": "mobile: activateApp", "args": [{"bundleId": "app.id"}]})

    def test_maps_reference_tap_to_touch_action(self):
        method, path, payload = self.client._translate_appium_request(
            "POST", "/session/session-id/wda/tap", {"x": 11.4, "y": 22.6})
        self.assertEqual((method, path), ("POST", "/session/session-id/actions"))
        self.assertEqual(payload["actions"][0]["actions"][0]["x"], 11)
        self.assertEqual(payload["actions"][0]["actions"][0]["y"], 23)

    def test_maps_wda_device_info_to_appium_mobile_command(self):
        method, path, payload = self.client._translate_appium_request(
            "GET", "/wda/device/info", None)
        self.assertEqual((method, path), ("POST", "/session/session-id/execute/sync"))
        self.assertEqual(payload, {"script": "mobile: deviceInfo", "args": []})

    def test_desktop_recorder_distinguishes_iphones_with_the_same_os_version(self):
        context = []
        for udid, product in (("TEST-PHONE-ONE", "iPhone12,1"), ("test-phone-two", "iPhone10,4")):
            lease = WDALease("http://127.0.0.1:4723", "windows-usbmux", udid, "18.5",
                             appium_mode=True, product_type=product)
            run = Mock()
            record_device_context(run, lease, desktop_device=True)
            fields = run.update_context.call_args.kwargs
            self.assertEqual(fields["device_id"], desktop_device_key(udid.lower()))
            self.assertEqual(fields["metadata"]["device_model"], product)
            self.assertNotIn(udid, repr(fields))
            context.append(fields)
        self.assertNotEqual(context[0]["device_id"], context[1]["device_id"])
        self.assertNotEqual(context[0]["metadata"]["environment_fingerprint"],
                            context[1]["metadata"]["environment_fingerprint"])


if __name__ == "__main__":
    unittest.main()
