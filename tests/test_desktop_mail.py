import time
import unittest
from datetime import datetime
from unittest.mock import MagicMock, patch

from vinted_automation.desktop_mail import NoFreshMailboxCode, _message_code, desktop_code
from vinted_automation.actions.mailbox_verification import (
    phone_registration_gate_visible, request_new_vinted_email_code, verify_with_mailbox_code)
from vinted_automation.wda import WDAError


class DesktopMailboxTests(unittest.TestCase):
    def test_mailbox_is_synced_before_searching_for_new_code(self):
        from urllib.parse import urlsplit
        from urllib.request import Request
        now = time.time()
        mailbox = "fixture@example.test"
        sender = "no-reply@vinted.co.uk"
        operations = []

        class Response:
            def __init__(self, value):
                self.value = value

            def __enter__(self):
                return self

            def __exit__(self, *_):
                return False

            def read(self):
                import json
                return json.dumps(self.value).encode()

        def open_url(url, timeout):
            operation = urlsplit(url).path.rsplit("/", 1)[-1]
            operations.append(operation)
            if operation == "mailReceive":
                return Response({"code": 0})
            return Response({"code": 0, "data": {"time": now, "result": "||".join((
                mailbox, sender, mailbox, "", "Verify your email",
                "Use this code to verify your email address on Vinted: 123456"))}})

        opener = MagicMock()
        opener.open.side_effect = open_url
        with patch("vinted_automation.desktop_mail.build_opener", return_value=opener), patch(
                "vinted_automation.desktop_mail.time.sleep"):
            code = desktop_code({"base": "https://bsh.bhdata.com:30015/bhmailer",
                                 "uid": "fixture", "sign": "fixture"}, mailbox, sender, now - 1)
        self.assertEqual(code, "123456")
        self.assertEqual(operations, ["mailReceive", "checkMail"])

    def test_mailbox_sync_repeats_when_delivery_follows_first_lookup(self):
        import json
        from urllib.parse import urlsplit
        now = time.time()
        account, sender = "fixture@example.test", "no-reply@vinted.co.uk"
        operations = []

        class Response:
            def __init__(self, payload):
                self.payload = payload

            def __enter__(self):
                return self

            def __exit__(self, *_):
                return False

            def read(self):
                return json.dumps(self.payload).encode()

        def open_url(url, timeout):
            operation = urlsplit(url).path.rsplit("/", 1)[-1]
            operations.append(operation)
            if operation == "mailReceive":
                return Response({"code": 0})
            if operations.count("checkMail") == 1:
                return Response({"code": 7})
            return Response({"code": 0, "data": {"time": now, "result": "||".join((
                account, sender, account, "", "Verify your email",
                "Use this code to verify your email address on Vinted: 123456"))}})

        opener = MagicMock()
        opener.open.side_effect = open_url
        with patch("vinted_automation.desktop_mail.build_opener", return_value=opener), patch(
                "vinted_automation.desktop_mail.time.sleep"):
            self.assertEqual(desktop_code({"base": "https://bsh.bhdata.com:30015/bhmailer",
                                           "uid": "fixture", "sign": "fixture"}, account, sender, now - 1),
                             "123456")
        self.assertEqual(operations, ["mailReceive", "checkMail", "mailReceive", "checkMail"])

    def test_phone_gate_locales_require_heading_and_phone_action(self):
        native_source = ('<App><XCUIElementTypeNavigationBar '
                         'name="VintedVerificationImplementation.PhoneVerificationPromptView"/>'
                         '<XCUIElementTypeOther label="Untranslated phone prompt"/>'
                         '<XCUIElementTypeButton label="Log out"/>'
                         '<XCUIElementTypeButton label="Continue"/></App>')
        self.assertTrue(phone_registration_gate_visible(native_source))
        self.assertFalse(phone_registration_gate_visible(native_source.replace(
            '<XCUIElementTypeButton label="Continue"',
            '<XCUIElementTypeButton visible="false" label="Continue"')))
        examples = (
            ("Add a phone number to secure your account", "Add phone number"),
            ("Aggiungi un numero di telefono per proteggere il tuo account", "Aggiungi numero di telefono"),
            ("Ajoutez un numéro de téléphone pour sécuriser votre compte", "Ajouter un numéro de téléphone"),
            ("Füge eine Telefonnummer hinzu, um dein Konto zu sichern", "Telefonnummer hinzufügen"),
            ("Añade un número de teléfono para proteger tu cuenta", "Añadir número de teléfono"),
            ("添加手机号以保护账号安全", "添加手机号"),
        )
        for heading, button in examples:
            source = (f'<App><StaticText label="{heading}"/>'
                      f'<Button label="{button}"/></App>')
            self.assertTrue(phone_registration_gate_visible(source), heading)
            self.assertFalse(phone_registration_gate_visible(source.replace(
                "<Button", '<Button visible="false"')), heading)
        self.assertFalse(phone_registration_gate_visible(
            '<App><StaticText label="Add a phone number to secure your account"/>'
            '<Button label="Verify email"/></App>'))

    def test_resend_returns_to_code_page_without_navigating_back_to_signup(self):
        run, client = MagicMock(), MagicMock()
        client.find.side_effect = [WDAError("No resend button on code page"),
                                   "help-link", "resend-button"]
        with patch("vinted_automation.actions.mailbox_verification.email_verification_visible",
                   return_value=True), patch("vinted_automation.actions.mailbox_verification.time.sleep"):
            request_new_vinted_email_code(run, client, action_id="vinted.google_register")
        self.assertEqual([call.args[0] for call in client.click.call_args_list],
                         ["help-link", "resend-button"])
        client.back.assert_not_called()
        self.assertTrue(run.record_evidence.call_args.args[1]["verification_page_restored"])

    def test_empty_first_lookup_requests_one_new_code_then_submits(self):
        unavailable = NoFreshMailboxCode("No matching code", page="Vinted email verification")
        run, client = MagicMock(), MagicMock()
        with patch("vinted_automation.actions.mailbox_verification.refresh_stale_desktop_code",
                   side_effect=[False, True]) as resend, patch(
                   "vinted_automation.actions.mailbox_verification.acquire_email_verification_code",
                   side_effect=[unavailable, "123456"]) as acquire, patch(
                   "vinted_automation.actions.mailbox_verification.submit_email_verification_code") as submit:
            verify_with_mailbox_code(run, client, account_email="owner@outlook.com",
                                     supplied_code=None, action_id="vinted.google_register")
        self.assertEqual(resend.call_count, 2)
        self.assertTrue(resend.call_args.kwargs["first_lookup_empty"])
        self.assertEqual(acquire.call_count, 2)
        submit.assert_called_once_with(run, client, "123456", action_id="vinted.google_register")

    def test_empty_lookup_after_expiry_resend_stops_without_second_resend(self):
        unavailable = NoFreshMailboxCode("No matching code", page="Vinted email verification")
        with patch("vinted_automation.actions.mailbox_verification.refresh_stale_desktop_code",
                   return_value=True) as resend, patch(
                   "vinted_automation.actions.mailbox_verification.acquire_email_verification_code",
                   side_effect=unavailable):
            with self.assertRaises(NoFreshMailboxCode):
                verify_with_mailbox_code(MagicMock(), MagicMock(),
                                         account_email="owner@outlook.com", supplied_code=None,
                                         action_id="vinted.google_register")
        resend.assert_called_once()

    def test_desktop_code_requires_matching_mailbox_recipient_sender_and_current_attempt(self):
        now = time.time()
        target = "fixture@example.test"
        sender = "no-reply@vinted.co.uk"

        def payload(*, mailbox=target, source=sender, recipient=target, stamp=now, body=None):
            return {"code": 0, "data": {"time": stamp, "result": "||".join((
                mailbox, source, recipient, "ignored formatting", "Verify your email",
                body or "Use this code to verify your email address on Vinted: 123456This code expires.",
            ))}}

        self.assertEqual(_message_code(payload(), target, sender, now - 1), "123456")
        self.assertIsNone(_message_code(payload(mailbox="another@example.test"), target, sender, now - 1))
        self.assertIsNone(_message_code(payload(recipient="another@example.test"), target, sender, now - 1))
        self.assertIsNone(_message_code(payload(source="sender@example.test"), target, sender, now - 1))
        self.assertIsNone(_message_code(payload(stamp=now - 10), target, sender, now - 1))
        self.assertIsNone(_message_code(payload(body="verification code: 123456. Security code: 999999"),
                                        target, sender, now - 1))
        self.assertEqual(_message_code(payload(body=(
            "The code expires in 30 minutes and can only be used once.\n123456\n"
            "If you didn't request this code, ignore this email.")), target, sender, now - 1), "123456")

    def test_mail_receipt_uses_received_field_when_api_omits_numeric_time(self):
        now = time.time()
        target = "fixture@example.test"
        sender = "no-reply@vinted.co.uk"
        received = datetime.fromtimestamp(now).strftime("%Y-%m-%d %H:%M:%S")
        payload = {"code": 0, "data": {"result": "||".join((
            target, sender, target, received, "Verify your email",
            "Use this code to verify your email address on Vinted: 123456"))}}
        self.assertEqual(_message_code(payload, target, sender, now - 5), "123456")
