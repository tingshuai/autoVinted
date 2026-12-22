import unittest

from vinted_automation.wda import WDAClient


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


if __name__ == "__main__":
    unittest.main()
