import unittest

from vinted_automation.device import app_is_installed, uninstall_app


class FakeAppiumClient:
    appium_mode = True
    session_id = "session"

    def __init__(self, apps):
        self.apps = dict(apps)
        self.calls = []

    def _session_path(self, suffix=""):
        return f"/session/{self.session_id}{suffix}"

    def request(self, method, path, payload=None):
        self.calls.append((method, path, payload))
        if payload and payload.get("script") == "mobile: listApps":
            return {"value": dict(self.apps)}
        if payload and payload.get("script") == "mobile: removeApp":
            self.apps.pop(payload["args"][0]["bundleId"], None)
            return {"value": True}
        raise AssertionError((method, path, payload))


class DeviceAppiumTests(unittest.TestCase):
    def test_inventory_requests_all_application_types(self):
        client = FakeAppiumClient({"lt.manodrabuziai.fr": {"CFBundleName": "Vinted"}})
        self.assertTrue(app_is_installed("windows-usbmux", "lt.manodrabuziai.fr", client=client))
        self.assertEqual(client.calls[0][2]["args"][0]["applicationType"], "")

    def test_uninstall_uses_appium_and_verifies_full_inventory(self):
        client = FakeAppiumClient({"lt.manodrabuziai.fr": {"CFBundleName": "Vinted"}})
        self.assertTrue(uninstall_app("windows-usbmux", "lt.manodrabuziai.fr", client=client))
        self.assertNotIn("lt.manodrabuziai.fr", client.apps)
        self.assertEqual(client.calls[1][2]["script"], "mobile: removeApp")


if __name__ == "__main__":
    unittest.main()
