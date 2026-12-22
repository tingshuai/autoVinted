import io
import os
import unittest
from unittest.mock import patch

from PIL import Image, ImageDraw, ImageFont

from vinted_automation.offline_ocr import BINARY, _sign_in_button_state, recognize_install, recognize_sheet
from vinted_automation.actions import reinstall
from vinted_automation.wda import WDAError


class WindowsOcrRuntimeTests(unittest.TestCase):
    def test_ocr_sign_in_distinguishes_disabled_and_enabled_button(self):
        decision = {"state": "apple_sign_in", "x": .5, "y": .56, "engine": "tesseract"}
        for fill, expected in (((145, 147, 148), "apple_sign_in_disabled"),
                               ((0, 122, 255), "apple_sign_in")):
            with self.subTest(fill=fill):
                image = Image.new("RGB", (400, 900), "white")
                ImageDraw.Draw(image).rounded_rectangle((150, 482, 250, 526), radius=8, fill=fill)
                encoded = io.BytesIO()
                image.save(encoded, format="PNG")
                result = _sign_in_button_state(encoded.getvalue(), decision)
                self.assertEqual(result["state"], expected)

    def test_final_install_authentication_does_not_reissue_get(self):
        self.assertFalse(reinstall._should_reissue_get_after_auth(
            authentication_dismissed=True,
            get_retried_after_auth=True,
            final_install_auth_submitted=False,
        ))
        self.assertFalse(reinstall._should_reissue_get_after_auth(
            authentication_dismissed=True,
            get_retried_after_auth=False,
            final_install_auth_submitted=True,
        ))
        self.assertTrue(reinstall._should_reissue_get_after_auth(
            authentication_dismissed=True,
            get_retried_after_auth=False,
            final_install_auth_submitted=False,
        ))

    def test_tesseract_reads_synthetic_app_store_install_button(self):
        self.assertTrue(BINARY.is_file(), f"Tesseract is missing at {BINARY}")
        image = Image.new("RGB", (600, 1000), "white")
        draw = ImageDraw.Draw(image)
        font = ImageFont.load_default(size=48)
        draw.text((35, 90), "Vinted", fill="black", font=font)
        draw.text((35, 170), "App Store", fill="black", font=font)
        draw.text((430, 875), "Install", fill="black", font=font)
        buffer = io.BytesIO()
        image.save(buffer, format="PNG")
        result = recognize_install(buffer.getvalue())
        self.assertEqual(result.get("state"), "install", result)
        self.assertEqual(result.get("engine"), "tesseract")

    def test_tesseract_classifies_apple_account_transaction_prompt_quickly(self):
        self.assertTrue(BINARY.is_file(), f"Tesseract is missing at {BINARY}")
        image = Image.new("RGB", (828, 1792), "white")
        draw = ImageDraw.Draw(image)
        font = ImageFont.load_default(size=40)
        draw.text((80, 500), "App Store", fill="black", font=font)
        draw.text((220, 640), "Sign in to Apple Account", fill="black", font=font)
        draw.text((80, 710), "Enter the password for laozanm311@163.com", fill="black", font=font)
        draw.text((235, 760), "to authorize this transaction.", fill="black", font=font)
        draw.text((330, 1000), "Sign In", fill="black", font=font)
        buffer = io.BytesIO()
        image.save(buffer, format="PNG")
        result = recognize_sheet(buffer.getvalue(), modes=("authorized_password",))
        self.assertEqual(result.get("state"), "authorized_password", result)
        self.assertEqual(result.get("engine"), "tesseract-known-apple-sheet-layout")
        self.assertEqual((result.get("x"), result.get("y")), (0.5, 0.49))

    def test_windows_apple_password_is_consumed_once_from_process_environment(self):
        with patch.dict(os.environ, {"VINTED_APP_STORE_PASSWORD": "one-run-fixture"}):
            self.assertEqual(reinstall._apple_password(), "one-run-fixture")
            self.assertNotIn("VINTED_APP_STORE_PASSWORD", os.environ)

    def test_windows_apple_password_falls_back_to_credential_manager(self):
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("VINTED_APP_STORE_PASSWORD", None)
            with patch.object(reinstall.credential_store, "read", return_value="vault-fixture"):
                self.assertEqual(reinstall._apple_password(), "vault-fixture")

    def test_store_password_fallback_verifies_field_before_sign_in(self):
        class Client:
            def __init__(self):
                self.value = "Password"
                self.clicks = []

            def find(self, *args, **kwargs):
                return "secure-field"

            def click(self, element):
                self.clicks.append(element)

            def send_keys(self, element, text):
                pass  # Simulate Appium acknowledging input without entering it.

            def attribute(self, element, name):
                return self.value

            def _session_path(self, suffix):
                return suffix

            def request(self, method, path, payload):
                self.value = "••••••••"
                return {"value": None}

        client = Client()
        with patch.object(reinstall, "_apple_password", return_value="fixture-secret"), \
                patch.object(reinstall, "find_localized", return_value="sign-in"), \
                patch.object(reinstall.time, "sleep"):
            method = reinstall._type_store_password(client)
        self.assertEqual(method, "wda_keys_fallback")
        self.assertEqual(client.clicks, ["secure-field", "sign-in"])

    def test_store_password_does_not_submit_when_field_stays_empty(self):
        class Client:
            clicks = []

            def find(self, *args, **kwargs):
                return "secure-field"

            def click(self, element):
                self.clicks.append(element)

            def send_keys(self, element, text):
                pass

            def attribute(self, element, name):
                return "Password"

            def _session_path(self, suffix):
                return suffix

            def request(self, method, path, payload):
                return {"value": None}

        client = Client()
        with patch.object(reinstall, "_apple_password", return_value="fixture-secret"), \
                patch.object(reinstall, "find_localized", return_value="sign-in"), \
                patch.object(reinstall.time, "sleep"), self.assertRaises(WDAError):
            reinstall._type_store_password(client)
        self.assertEqual(client.clicks, ["secure-field"])

    def test_ocr_store_password_enters_and_submits_injected_credential(self):
        class Client:
            def __init__(self):
                self.calls = []

            def tap_relative(self, x, y):
                self.calls.append(("tap", x, y))

            def _session_path(self, suffix):
                return suffix

            def request(self, method, path, payload):
                self.calls.append((method, path, payload))
                return {"value": None}

            def tap_relative(self, x, y):
                self.calls.append(("tap", x, y))

        client = Client()
        with (patch.object(reinstall, "_apple_password", return_value="fixture-secret"),
              patch.object(reinstall.time, "sleep"),
              patch.object(reinstall, "_detect_install_sheet", side_effect=[
                  {"state": "unknown"},
                  {"state": "apple_sign_in", "x": 0.49, "y": 0.53},
              ]) as detect):
            reinstall._submit_ocr_store_password(client, {"x": 0.5, "y": 0.6})
        self.assertEqual(detect.call_count, 2)
        self.assertEqual(client.calls[0], ("tap", 0.5, 0.6))
        self.assertEqual(client.calls[1][1:], ("/execute/sync", {
            "script": "mobile: keys", "args": [{"keys": list("fixture-secret")}],
        }))
        self.assertEqual(client.calls[2], ("tap", 0.49, 0.53))


if __name__ == "__main__":
    unittest.main()
