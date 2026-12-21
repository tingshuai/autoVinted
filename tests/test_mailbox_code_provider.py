import io
import json
import os
import unittest
from unittest.mock import patch

from vinted_automation.actions.errors import HumanRequired
from vinted_automation.actions.mailbox_code_provider import fetch_code


class _Response:
    def __init__(self, data):
        self.data = data

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False

    def read(self):
        return self.data


class MailboxCodeProviderTests(unittest.TestCase):
    @patch.dict(os.environ, {
        "VINTED_BHMAILER_BASE_URL": "https://mail-api.example.test",
        "VINTED_BHMAILER_UID": "private-uid",
        "VINTED_BHMAILER_SIGN": "private-sign",
    }, clear=False)
    @patch("vinted_automation.actions.mailbox_code_provider.urlopen")
    def test_returns_only_fresh_extracted_code_for_selected_email(self, urlopen):
        urlopen.return_value = _Response(json.dumps({
            "code": 0, "data": {"result": "492163", "time": 1_800_000_000_000}
        }).encode())
        self.assertEqual(fetch_code("selected@example.test", now=1_800_000_001), "492163")
        request_url = urlopen.call_args.args[0]
        self.assertIn("selected%40example.test", request_url)
        self.assertIn("mailFind", request_url)

    @patch.dict(os.environ, {
        "VINTED_BHMAILER_BASE_URL": "https://mail-api.example.test",
        "VINTED_BHMAILER_UID": "private-uid",
        "VINTED_BHMAILER_SIGN": "private-sign",
    }, clear=False)
    @patch("vinted_automation.actions.mailbox_code_provider.urlopen")
    def test_rejects_stale_message(self, urlopen):
        urlopen.return_value = _Response(json.dumps({
            "code": 0, "data": {"result": "123456", "time": 1_799_000_000_000}
        }).encode())
        with self.assertRaises(HumanRequired):
            fetch_code("selected@example.test", now=1_800_000_001)

    @patch.dict(os.environ, {}, clear=True)
    def test_missing_api_configuration_stops_without_network_call(self):
        with self.assertRaises(HumanRequired):
            fetch_code("selected@example.test", now=1_800_000_001)


if __name__ == "__main__":
    unittest.main()
