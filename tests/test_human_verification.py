import unittest
from unittest.mock import patch

from vinted_automation.actions.safari_register import _email_verification_visible
from vinted_automation.actions.mailbox_verification import email_verification_visible
from vinted_automation.actions.google_signup import _classify_google_tesseract_text
from vinted_automation.actions.human_verification import resolve_human_verification


class _FakeClient:
    def __init__(self, source: str):
        self._source = source

    def source(self) -> str:
        return self._source


class HumanVerificationHelpersTests(unittest.TestCase):
    def test_email_verification_page_is_detected(self):
        source = """
        <App>
          <StaticText name="Email verification"/>
          <StaticText name="Enter the verification code that we sent you to this email address:"/>
          <Button name="Verify"/>
        </App>
        """
        self.assertTrue(_email_verification_visible(_FakeClient(source)))

    def test_slider_page_is_not_email_verification(self):
        source = """
        <App>
          <StaticText name="Verify you're human"/>
          <StaticText name="Slide right to secure your access"/>
          <StaticText name="Enter the verification code that we sent you to this email address:"/>
        </App>
        """
        self.assertFalse(_email_verification_visible(_FakeClient(source)))

    def test_shared_mailbox_detector_accepts_email_page_and_rejects_slider(self):
        email_page = """<App><StaticText name="Email verification"/>
          <StaticText name="Enter the verification code"/></App>"""
        slider_page = """<App><StaticText name="Verify you're human"/>
          <StaticText name="Enter the verification code"/></App>"""
        self.assertTrue(email_verification_visible(_FakeClient(email_page)))
        self.assertFalse(email_verification_visible(_FakeClient(slider_page)))

    def test_windows_runs_existing_slider_before_pausing(self):
        with patch("vinted_automation.actions.human_verification.challenge_visible", return_value=True), \
             patch("vinted_automation.actions.human_verification.os.name", "nt"), \
             patch("vinted_automation.actions.human_verification.solve_slider",
                   return_value={"cleared": False, "attempts": 2,
                                 "reason": "slider_still_visible"}) as slider, \
             patch("vinted_automation.actions.human_verification.solve_audio") as audio:
            result = resolve_human_verification(_FakeClient("<App/>"))
        self.assertEqual(result["mode"], "slider")
        self.assertEqual(result["attempts"], 2)
        self.assertEqual(result["slider_reason"], "slider_still_visible")
        slider.assert_called_once()
        audio.assert_not_called()

    def test_windows_continues_when_existing_slider_clears(self):
        with patch("vinted_automation.actions.human_verification.challenge_visible", return_value=True), \
             patch("vinted_automation.actions.human_verification.os.name", "nt"), \
             patch("vinted_automation.actions.human_verification.solve_slider",
                   return_value={"cleared": True, "attempts": 1}), \
             patch("vinted_automation.actions.human_verification.solve_audio") as audio:
            result = resolve_human_verification(_FakeClient("<App/>"))
        self.assertTrue(result["cleared"])
        audio.assert_not_called()

    def test_windows_google_ocr_classifies_cues_without_inventing_coordinates(self):
        flags = _classify_google_tesseract_text(
            "Google\nVerify you're human\nTry another way\nAuthenticator app")
        self.assertTrue(flags["captcha_visible"])
        self.assertTrue(flags["try_another_way_visible"])
        self.assertEqual(flags["authenticator_option_exact_count"], 1)
        self.assertIsNone(flags["try_another_way_position"])


if __name__ == "__main__":
    unittest.main()
