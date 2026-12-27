from contextlib import nullcontext
from unittest import TestCase
from unittest.mock import Mock, patch
from xml.etree import ElementTree

from vinted_automation.actions.appeal_receipt import _read_screen, body_digest, inbox_conversation, run
from vinted_automation.actions.errors import HumanRequired


BASE = "https://www.vinted.co.uk"
CONVERSATION = "fixture-decision-1"
TARGET = f"{BASE}/inbox/{CONVERSATION}"
BODY = "Fixture request to review the original decision."
RECEIPT = "We have received your appeal."
SHOP = "fixture.shop"


def message(sender, text):
    return (f'<XCUIElementTypeCell name="{sender}" visible="true">'
            f'<XCUIElementTypeStaticText label="{text}" visible="true"/></XCUIElementTypeCell>')


def screen(address=TARGET, outgoing=BODY, sender="Vinted Support", *, receipt_first=False, shop=SHOP):
    messages = [message("You", outgoing), message(sender, RECEIPT)]
    if receipt_first:
        messages.reverse()
    return (f'<tree><XCUIElementTypeTextField name="URL" value="{address}" visible="true"/>'
            f'<XCUIElementTypeWebView visible="true">{message("Vinted Support", f"Account banned for {shop}.")}'
            f'{"".join(messages)}</XCUIElementTypeWebView></tree>')


class AppealReceiptTests(TestCase):
    def test_accepts_only_supported_official_links_with_an_unambiguous_decision(self):
        self.assertEqual(inbox_conversation(TARGET), CONVERSATION)
        self.assertEqual(inbox_conversation(f"{BASE}/dsa/notice_appeal?conversation_id={CONVERSATION}"), CONVERSATION)
        for url in [
            TARGET.replace("www.vinted.co.uk", "www.vinted.co.uk.example.invalid"),
            TARGET.replace("https:", "http:"),
            TARGET + "?unexpected=1",
            f"{BASE}/dsa/notice_appeal?conversation_id=one&conversation_id=two",
        ]:
            with self.subTest(url=url), self.assertRaises(ValueError):
                inbox_conversation(url)

    def test_requires_matching_official_location_outgoing_body_and_later_support_acknowledgement(self):
        digest = body_digest(BODY)
        self.assertTrue(_read_screen(ElementTree.fromstring(screen()), TARGET, digest, SHOP))
        for source in [
            screen(address=TARGET + "-other"),
            screen(address=TARGET.removeprefix("https://")),
            screen(outgoing="A different submission"),
            screen(sender="A member"),
            screen(receipt_first=True),
            screen().replace('name="URL" value=', 'name="Web content" value='),
            screen(shop="fixture.shop-other"),
        ]:
            self.assertFalse(_read_screen(ElementTree.fromstring(source), TARGET, digest, SHOP))

    def test_runner_only_opens_the_official_conversation(self):
        recorder = Mock(step=Mock(return_value=nullcontext("step")))
        client = Mock()
        client.source.return_value = screen()
        result = run(recorder, client, conversation=CONVERSATION, digest=body_digest(BODY), shop_name=SHOP)
        self.assertEqual(result, {"appeal_receipt": True})
        client.request.assert_called_once()
        self.assertEqual(client.request.call_args.args[-1]["args"][0]["url"], TARGET)

    def test_missing_receipt_stops_without_sending_anything(self):
        recorder = Mock(step=Mock(return_value=nullcontext("step")))
        client = Mock()
        client.source.return_value = screen(outgoing="Different text")
        with patch("vinted_automation.actions.appeal_receipt.time.monotonic", side_effect=range(10)):
            with self.assertRaises(HumanRequired):
                run(recorder, client, conversation=CONVERSATION, digest=body_digest(BODY), shop_name=SHOP,
                    timeout=4, sleep=lambda _: None)
        client.request.assert_called_once()

    def test_expands_safari_chrome_to_verify_hidden_address_details(self):
        recorder = Mock(step=Mock(return_value=nullcontext("step")))
        client = Mock()
        collapsed = screen(address="vinted.co.uk").replace('name="URL"', 'name="TabBarItemTitle"')
        expanded = screen().replace("<tree>", '<tree><XCUIElementTypeButton name="Cancel" visible="true"/>')
        client.source.side_effect = [collapsed, expanded, collapsed]
        client.find.side_effect = ["address", "cancel"]
        result = run(recorder, client, conversation=CONVERSATION, digest=body_digest(BODY), shop_name=SHOP, sleep=lambda _: None)
        self.assertEqual(result, {"appeal_receipt": True})
        self.assertEqual([call.args[0] for call in client.click.call_args_list], ["address", "cancel"])
        client.request.assert_called_once()
