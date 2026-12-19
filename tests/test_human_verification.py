import unittest

from vinted_automation.actions.safari_register import _email_verification_visible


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


if __name__ == "__main__":
    unittest.main()
