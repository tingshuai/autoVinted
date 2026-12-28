import unittest
import os
import json
import tempfile
from pathlib import Path
from unittest.mock import MagicMock, patch

from vinted_automation.actions.google_signup import (
    EmailVerificationCheckpoint,
    HumanRequired,
    _complete_vinted_registration,
    _stop_at_human_verification,
    _wait_for_post_slider_email_page,
    _wait_for_post_email_phone_gate,
    _complete_at_phone_registration_gate,
    _find_vinted_form_control,
    _google_mailbox,
    _vinted_email_signup_form,
    _save_task3_username_checkpoint,
    _load_task3_username_checkpoint,
)


class Task3RegistrationRouteTests(unittest.TestCase):
    def test_phone_gate_writes_pending_phone_status_and_completes_registration(self):
        source = ('<App><StaticText label="Add a phone number to secure your account"/>'
                  '<Button label="Add phone number"/></App>')
        run = MagicMock()
        binding = MagicMock()
        binding.complete_at_phone_gate.return_value = {"shop_status": "待验证手机号"}
        with patch("vinted_automation.actions.google_signup.active_account") as active, \
             patch("vinted_automation.actions.google_signup._load_task3_username_checkpoint",
                   return_value="fixture-shop"), \
             patch("vinted_automation.actions.google_signup._delete_task3_username_checkpoint"):
            active.get.return_value = binding
            result = _complete_at_phone_registration_gate(
                run, source, "vinted.google_register", account_row=3,
                account_email="owner@outlook.com")
        binding.complete_at_phone_gate.assert_called_once_with(3, "fixture-shop")
        self.assertEqual(result["shop_status"], "待验证手机号")
        self.assertTrue(run.record_evidence.call_args.args[1]["phone_number_required"])

    def test_acceptance_resolves_slider_before_email_verification(self):
        client = MagicMock()
        client.stop_at_email_verification = True
        with patch("vinted_automation.actions.human_verification.challenge_visible", return_value=True), \
             patch("vinted_automation.actions.human_verification.resolve_human_verification",
                   return_value={"cleared": True, "mode": "slider", "attempts": 1}) as resolve:
            cleared = _stop_at_human_verification(MagicMock(), client, "", action_id="vinted.google_register")
        self.assertTrue(cleared)
        resolve.assert_called_once_with(client)

    def test_post_slider_transition_waits_for_native_email_page(self):
        run, client = MagicMock(), MagicMock()
        client.source.side_effect = ["stale slider", "rendered email page"]
        with patch("vinted_automation.actions.google_signup.email_verification_visible",
                   side_effect=[False, True]) as visible, patch(
                   "vinted_automation.actions.google_signup.phone_registration_gate_visible",
                   return_value=False), patch("vinted_automation.actions.google_signup.time.sleep"):
            source = _wait_for_post_slider_email_page(run, client,
                                                      action_id="vinted.google_register")
        self.assertEqual(source, "rendered email page")
        self.assertEqual(visible.call_count, 2)
        self.assertTrue(run.record_evidence.call_args.args[1]["challenge_transition_confirmed"])

    def test_post_email_transition_waits_for_native_phone_gate(self):
        run, client = MagicMock(), MagicMock()
        client.source.side_effect = ["code form closed", "rendered phone page"]
        with patch("vinted_automation.actions.google_signup.phone_registration_gate_visible",
                   side_effect=[False, True]) as visible, patch(
                   "vinted_automation.actions.google_signup.time.sleep"):
            source = _wait_for_post_email_phone_gate(run, client,
                                                     action_id="vinted.google_register")
        self.assertEqual(source, "rendered phone page")
        self.assertEqual(visible.call_count, 2)
        self.assertTrue(run.record_evidence.call_args.args[1]["email_verification_transition_confirmed"])

    def test_registration_commits_the_phone_gate_returned_by_post_email_wait(self):
        run, client = MagicMock(), MagicMock()
        client.source.return_value = "email page"
        expected = {"result": "email_verified_phone_pending"}
        with patch("vinted_automation.actions.google_signup.phone_registration_gate_visible",
                   return_value=False), patch(
                   "vinted_automation.actions.google_signup.email_verification_visible",
                   return_value=True), patch(
                   "vinted_automation.actions.google_signup.verify_with_mailbox_code"), patch(
                   "vinted_automation.actions.google_signup._wait_for_post_email_phone_gate",
                   return_value="phone page"), patch(
                   "vinted_automation.actions.google_signup._stop_at_human_verification",
                   return_value=False), patch(
                   "vinted_automation.actions.google_signup._is_google_auth_surface",
                   return_value=False), patch(
                   "vinted_automation.actions.google_signup._complete_at_phone_registration_gate",
                   side_effect=[None, expected]) as complete:
            result = _complete_vinted_registration(
                run, client, store_password=None, account_index=1,
                action_id="vinted.google_register", account_row=3,
                account_email="owner@outlook.com", registered_username="fixture-shop")
        self.assertEqual(result, expected)
        self.assertEqual(complete.call_args.args[1], "phone page")

    def test_acceptance_stops_before_retrieving_or_submitting_email_code(self):
        client = MagicMock()
        client.stop_at_email_verification = True
        client.source.return_value = ('<App><Text visible="true" label="Email verification"/>'
                                      '<Text visible="true" label="Enter verification code"/></App>')
        run = MagicMock()
        with patch("vinted_automation.actions.google_signup.verify_with_mailbox_code") as verify:
            with self.assertRaises(EmailVerificationCheckpoint):
                _complete_vinted_registration(run, client, store_password=None, account_index=1,
                                              action_id="vinted.google_register", account_row=3)
        verify.assert_not_called()
        self.assertTrue(run.record_evidence.call_args.args[1]["email_verification_visible"])

    def test_unexpected_failure_creates_diagnostic_step_and_is_reraised(self):
        from vinted_automation.runner import execute_action

        run = MagicMock()
        run.__enter__.return_value = run
        with patch("vinted_automation.runner.Recorder", return_value=run) as recorder, patch(
                "vinted_automation.wda_bootstrap.ensure_wda",
                side_effect=AttributeError("checkpoint compatibility failure")):
            with self.assertRaisesRegex(AttributeError, "checkpoint compatibility failure"):
                execute_action("vinted.google_register", desktop_device=True)
        self.assertEqual(run.step.call_args.args[0], "Record unexpected automation failure")
        self.assertIn("flow:iOS流程", recorder.call_args.kwargs["labels"])

    def test_checkpoint_roundtrip_without_fchmod_and_rejects_wrong_binding(self):
        with tempfile.TemporaryDirectory() as directory, patch.dict(
                os.environ, {"VINTED_TASK3_CHECKPOINT_DIR": directory}), patch.object(
                os, "fchmod", side_effect=AssertionError("Unix-only API"), create=True):
            _save_task3_username_checkpoint(account_row=6, account_email="test@example.org",
                                           username="savedusername")
            self.assertEqual(_load_task3_username_checkpoint(
                account_row=6, account_email="test@example.org"), "savedusername")
            self.assertIsNone(_load_task3_username_checkpoint(
                account_row=6, account_email="other@example.org"))
            path = Path(directory) / "suggested-username-row-6.json"
            payload = json.loads(path.read_text())
            payload["created_at"] = "2000-01-01T00:00:00+00:00"
            path.write_text(json.dumps(payload))
            self.assertIsNone(_load_task3_username_checkpoint(
                account_row=6, account_email="test@example.org"))
            self.assertEqual(len(list(Path(directory).iterdir())), 1)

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
