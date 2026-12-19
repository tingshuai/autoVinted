import unittest

from vinted_automation.actions.google_signup import (
    _find_vinted_form_control,
    _google_mailbox,
    _vinted_email_signup_form,
)


class Task3RegistrationRouteTests(unittest.TestCase):
    def test_google_consumer_mailboxes_keep_google_oauth_route(self):
        self.assertTrue(_google_mailbox("person@gmail.com"))
        self.assertTrue(_google_mailbox("person@googlemail.com"))

    def test_non_google_mailbox_uses_vinted_email_route(self):
        self.assertFalse(_google_mailbox("person@tutamail.com"))
        self.assertFalse(_google_mailbox("person@example.org"))

    def test_email_signup_form_requires_all_three_named_fields(self):
        form = (
            '<App><XCUIElementTypeTextField name="username_input_text_field" visible="true"/>'
            '<XCUIElementTypeTextField name="email_input_text_field" visible="true"/>'
            '<XCUIElementTypeSecureTextField name="password_input_password_field" visible="true"/>'
            '</App>'
        )
        self.assertTrue(_vinted_email_signup_form(form))
        self.assertFalse(_vinted_email_signup_form(form.replace("password_input_password_field", "other")))
        self.assertFalse(_vinted_email_signup_form(form.replace("<App>", '<App><XCUIElementTypeWebView name="accounts.google.com"/>')))

    def test_password_locator_accepts_secure_and_revealed_ios_control_types(self):
        class FakeWDA:
            def __init__(self, node_type):
                self.node_type = node_type
                self.selectors = []

            def source(self):
                return (f'<App><{self.node_type} name="password_input_password_field" '
                        'visible="true" enabled="true"/></App>')

            def find(self, using, value, *, timeout):
                self.selectors.append((using, value))
                return "current-element"

        accepted_types = ("XCUIElementTypeSecureTextField", "XCUIElementTypeTextField")
        for node_type in accepted_types:
            with self.subTest(node_type=node_type):
                wda = FakeWDA(node_type)
                self.assertEqual(
                    _find_vinted_form_control(
                        wda, "password_input_password_field", accepted_types,
                        return_type=True),
                    ("current-element", node_type),
                )
                self.assertEqual(len(wda.selectors), 1)
                self.assertEqual(wda.selectors[0][0], "xpath")


if __name__ == "__main__":
    unittest.main()
