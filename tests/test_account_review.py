import base64
from contextlib import nullcontext
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch

from vinted_automation.actions.account_review import run, username_key
from vinted_automation.actions.errors import HumanRequired
from vinted_automation.runner import _capture_safe_blocked_screenshot


def button(name):
    return (f'<XCUIElementTypeButton name="{name}" visible="true" enabled="true" '
            'x="30" y="40" width="90" height="42"/>')


def label(value, visible=True):
    return f'<XCUIElementTypeStaticText label="{value}" visible="{str(visible).lower()}"/>'


def bar(name, controls=""):
    return f'<XCUIElementTypeNavigationBar name="{name}" visible="true">{controls}</XCUIElementTypeNavigationBar>'


def contact(title, value, state):
    return f'<XCUIElementTypeCell visible="true">{label(title)}{label(value)}{label(state)}</XCUIElementTypeCell>'


class MobileAccountReviewTests(TestCase):
    def test_first_launch_permissions_allow_only_vinted_wlan_and_mobile(self):
        client = Mock(appium_mode=True)
        client._session_path.side_effect = lambda path: "/session/fixture" + path
        client.source.side_effect = [
            '<tree/>',
            f'<tree>{button("Profile")}</tree>',
            f'<tree>{label("my.shop")}{button("View my profile")}</tree>',
        ]
        client.request.side_effect = [
            {"value": "Allow “Vinted” to use wireless data?"},
            {"value": ["WLAN & Mobile", "WLAN Only", "Don’t Allow"]},
            {"value": None},
            {"value": None},
        ]
        recorder = Mock(step=Mock(side_effect=lambda *args, **kwargs: nullcontext("step")))
        result = run(recorder, client, bundle_id="lt.manodrabuziai.fr", store_name="my.shop",
                     sleep=lambda _: None)
        self.assertEqual(result, {"account_status": None, "payment_method": None})
        client.request.assert_any_call("POST", "/session/fixture/execute/sync", {
            "script": "mobile: alert", "args": [{"action": "accept", "buttonLabel": "WLAN & Mobile"}],
        })

    def test_unrelated_vinted_alert_is_not_accepted(self):
        from vinted_automation.actions.account_review import _allow_vinted_wireless_data

        client = Mock(appium_mode=True)
        client.request.return_value = {"value": "Allow “Vinted” to send you notifications?"}
        self.assertFalse(_allow_vinted_wireless_data(Mock(), client))
        self.assertEqual(client.request.call_count, 1)

    def test_ban_screenshot_preserves_original_only_when_the_notice_remains_visible(self):
        image = b"\x89PNG\r\n\x1a\noriginal"
        client = Mock()
        client.request.return_value = {"value": base64.b64encode(image).decode()}
        client.source.side_effect = [
            f'<tree>{label("Your account is blocked", visible=False)}{label("Password")}</tree>',
            f'<tree>{label("Your account is blocked")}</tree>',
        ]
        recorder = Mock(step=Mock(return_value=nullcontext("evidence-step")))
        with TemporaryDirectory() as folder:
            path = Path(folder) / "outside-proof.png"
            with patch("vinted_automation.runner.blocked_evidence_path", return_value=path):
                self.assertIsNone(_capture_safe_blocked_screenshot(client, recorder, "fixture", require_ban_notice=True))
                self.assertFalse(path.exists())
                self.assertEqual(_capture_safe_blocked_screenshot(client, recorder, "fixture", require_ban_notice=True), str(path))
                self.assertEqual(path.read_bytes(), image)
        client.request.assert_called_once()

    def test_profile_and_current_wallet_disclosure_are_verified_before_returning_a_provider(self):
        client = Mock()
        client.source.side_effect = [
            f'<tree>{button("Profile, 5 of 5")}</tree>',
            f'<tree>{label("my.shop")}{button("Settings")}{button("Vinted Balance")}</tree>',
            f'<tree>{label("Vinted Balance")}{label("Vinted Balance is managed by Vinted Pay")}'
            f'{label("Vinted Balance is managed by MangoPay", visible=False)}'
            f'{label("Verify your identity")}{button("Activate balance")}</tree>',
        ]
        recorder = Mock(step=Mock(side_effect=lambda *args: nullcontext("step")))
        result = run(recorder, client, bundle_id="lt.manodrabuziai.fr", store_name="my.shop")
        self.assertEqual(result, {"account_status": None, "payment_method": "VintedPay"})
        self.assertEqual(client.request.call_count, 2)

    def test_selects_the_first_verified_account_status_after_reading_the_wallet(self):
        profile = f'<tree>{label("my.shop")}{button("Settings, Action needed")}{button("Vinted Balance")}</tree>'
        for test_email, phone_state, notice, expected_status in [
            ("member@example.test", "Verified", "Verify your identity", "待验证身份ID"),
            ("member@example.test", "Not verified", "Verify your identity", "待验证手机号"),
            ("other@example.test", "Not verified", "Verify your identity", None),
            ("member@example.test", "Not verified", "Confirm your email", "待验证邮箱"),
            ("member@example.test", "Not verified", "Your account is blocked", "已封禁"),
        ]:
            with self.subTest(mailbox_matches=test_email.startswith("member"), phone=phone_state, notice=notice):
                client = Mock()
                client.source.side_effect = [
                    f'<tree>{button("Profile")}</tree>',
                    profile,
                    f'<tree>{bar("Vinted Balance", button("Back"))}'
                    f'{label("Vinted Balance is managed by MongoPay")}{button("Activate balance")}</tree>',
                    profile,
                    f'<tree>{bar("Settings")}{button("Security")}</tree>',
                    f'<tree>{bar("Security")}{button("Password")}{label(notice)}'
                    f'{contact("Email", test_email, "Verified")}'
                    f'{contact("Phone number", "Phone suffix", phone_state)}</tree>',
                ]
                recorder = Mock(step=Mock(side_effect=lambda *args: nullcontext("step")))
                result = run(recorder, client, bundle_id="lt.manodrabuziai.fr", store_name="my.shop",
                             email="member@example.test")
                self.assertEqual(result, {"account_status": expected_status, "payment_method": "MongoPay"})
                self.assertEqual(client.request.call_count, 5)

    def test_verified_label_outside_any_contact_row_does_not_authorize_phone_status(self):
        client = Mock()
        client.source.side_effect = [
            f'<tree>{button("Profile")}</tree>',
            f'<tree>{label("my.shop")}{button("Settings")}</tree>',
            f'<tree>{bar("Settings")}{button("Security")}</tree>',
            f'<tree>{bar("Security")}{label("Verified")}{label("member@example.test")}'
            f'{label("Verify your phone number")}</tree>',
        ]
        recorder = Mock(step=Mock(side_effect=lambda *args: nullcontext("step")))
        result = run(recorder, client, bundle_id="lt.manodrabuziai.fr", store_name="my.shop",
                     email="member@example.test")
        self.assertIsNone(result["account_status"])
        self.assertEqual(client.request.call_count, 3)

    def test_recovery_requires_the_selected_verified_email_on_the_matching_profile(self):
        for email in ("member@example.test", "other@example.test"):
            with self.subTest(email=email):
                client = Mock()
                client.source.side_effect = [
                    f'<tree>{button("Profile")}</tree>',
                    f'<tree>{label("my.shop")}{button("Settings")}</tree>',
                    f'<tree>{bar("Settings")}{button("Security")}</tree>',
                    f'<tree>{bar("Security")}{contact("Email", email, "Verified")}</tree>',
                ]
                recorder = Mock(step=Mock(return_value=nullcontext("step")))
                if email == "member@example.test":
                    result = run(recorder, client, bundle_id="lt.manodrabuziai.fr", store_name="my.shop",
                                 email="member@example.test", require_verified_email=True)
                    self.assertIs(result["selected_email_verified"], True)
                else:
                    with self.assertRaisesRegex(HumanRequired, "verified email"):
                        run(recorder, client, bundle_id="lt.manodrabuziai.fr", store_name="my.shop",
                            email="member@example.test", require_verified_email=True)

    def test_profile_with_different_punctuation_cannot_authorize_review(self):
        client = Mock()
        client.source.side_effect = [f'<tree>{button("Profile")}</tree>'] + [
            f'<tree>{label("myshop")}{button("Settings")}{button("Vinted Balance")}</tree>'] * 5
        recorder = Mock(step=Mock(side_effect=lambda *args: nullcontext("step")))
        with patch("vinted_automation.actions.account_review.time.monotonic", side_effect=range(20)), \
             patch("vinted_automation.actions.account_review.profile_username_from_image", return_value=False):
            with self.assertRaises(HumanRequired):
                run(recorder, client, bundle_id="lt.manodrabuziai.fr", store_name="my.shop", timeout=3,
                    sleep=lambda _: None)
        self.assertNotEqual(username_key("my.shop"), username_key("myshop"))
        self.assertEqual(client.request.call_count, 1)
