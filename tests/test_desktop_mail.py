import time
import unittest

from vinted_automation.desktop_mail import _message_code


class DesktopMailboxTests(unittest.TestCase):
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
