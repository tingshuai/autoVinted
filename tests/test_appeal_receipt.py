from contextlib import nullcontext
from unittest import TestCase
from unittest.mock import Mock, patch
from xml.etree import ElementTree
from xml.sax.saxutils import quoteattr

from vinted_automation.actions.appeal_receipt import (
    _official_link, _read_screen, body_digest, inbox_conversation, open_appeal, parse_official_notice_time, run,
)
from vinted_automation.actions.errors import HumanRequired


BASE = "https://www.vinted.co.uk"
CONVERSATION = "fixture-decision-1"
TARGET = f"{BASE}/inbox/{CONVERSATION}"
BODY = "Fixture request to review the original decision."
RECEIPT = "We have received your appeal."
SHOP = "fixture.shop"
APPEAL = f"{BASE}/dsa/appeal_education?conversation_id={CONVERSATION}"


def message(sender, text, timestamp=None):
    date = f'<XCUIElementTypeStaticText label={quoteattr(timestamp)} visible="true"/>' if timestamp else ''
    return (f'<XCUIElementTypeCell name="{sender}" visible="true">'
            f'<XCUIElementTypeStaticText label="{text}" visible="true"/>{date}</XCUIElementTypeCell>')


def screen(address=TARGET, outgoing=BODY, sender="Vinted Support", *, receipt_first=False, shop=SHOP,
           decision_time=None, receipt_time=None, additional_decision=""):
    messages = [message("You", outgoing), message(sender, RECEIPT, receipt_time)]
    if receipt_first:
        messages.reverse()
    return (f'<tree><XCUIElementTypeTextField name="URL" value="{address}" visible="true"/>'
            f'<XCUIElementTypeWebView visible="true">{message("Vinted Support", f"Account banned for {shop}.", decision_time)}'
            f'{additional_decision}'
            f'{"".join(messages)}</XCUIElementTypeWebView></tree>')


def decision_page(*links, shop=SHOP, timestamp=None):
    entries = "".join(f'<XCUIElementTypeLink name="Appeal" href={quoteattr(link)} visible="true"/>' for link in links)
    date = f'<XCUIElementTypeStaticText label={quoteattr(timestamp)} visible="true"/>' if timestamp else ''
    return (f'<tree><XCUIElementTypeTextField name="URL" value="{TARGET}" visible="true"/>'
            '<XCUIElementTypeWebView visible="true"><XCUIElementTypeCell name="Vinted Support" visible="true">'
            f'<XCUIElementTypeStaticText label="Account banned for {shop}." visible="true"/>{date}{entries}'
            '</XCUIElementTypeCell></XCUIElementTypeWebView></tree>')


class AppealReceiptTests(TestCase):
    def test_only_absolute_explicitly_zoned_notice_times_are_normalized(self):
        for raw, expected in [
            ("27/12/2026, 09:16:40 GMT", "2026-12-27T09:16:40+00:00"),
            ("27/07/2026 09:16:40 BST", "2026-07-27T08:16:40+00:00"),
            ("2026-12-27T17:16:40+08:00", "2026-12-27T09:16:40+00:00"),
            ("2026-12-27T09:16:40Z", "2026-12-27T09:16:40+00:00"),
        ]:
            self.assertEqual(parse_official_notice_time(raw), expected)
        for raw in ("Yesterday at 09:16", "27/12/2026, 09:16:40", "31/02/2026 09:16:40 GMT",
                    "2026-12-27T09:16:40+01:90", "2026-12-27T09:16:40-00:00"):
            self.assertIsNone(parse_official_notice_time(raw))

    def test_receipt_uses_the_original_notice_time_and_ignores_ambiguous_decisions(self):
        recorder = Mock(step=Mock(return_value=nullcontext("step")))
        client = Mock()
        decision_at = "2026-12-27T09:16:40Z"
        receipt_at = "2026-12-27T10:06:00Z"
        client.source.return_value = screen(decision_time=decision_at, receipt_time=receipt_at)
        args = dict(conversation=CONVERSATION, digest=body_digest(BODY), shop_name=SHOP)
        self.assertEqual(run(recorder, client, **args),
                         {"appeal_receipt": True, "official_notice_at": "2026-12-27T09:16:40+00:00"})
        client.source.return_value = screen(receipt_time=receipt_at)
        self.assertEqual(run(recorder, client, **args), {"appeal_receipt": True})
        client.source.return_value = screen(
            decision_time=decision_at, receipt_time=receipt_at,
            additional_decision=message("Vinted Support", f"Review of the account blocked for {SHOP}.", receipt_at),
        )
        self.assertEqual(run(recorder, client, **args), {"appeal_receipt": True})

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

    def test_open_requires_one_link_in_the_matching_official_decision_for_the_same_case(self):
        self.assertEqual(_official_link(ElementTree.fromstring(decision_page(APPEAL)), TARGET, CONVERSATION, SHOP), APPEAL)
        for page in [
            decision_page(APPEAL, shop="wrong.shop"),
            decision_page(APPEAL, APPEAL),
            decision_page(APPEAL.replace(CONVERSATION, "another-conversation")),
            decision_page(APPEAL.replace(BASE, "https://example.invalid")),
            decision_page(TARGET),
        ]:
            self.assertIsNone(_official_link(ElementTree.fromstring(page), TARGET, CONVERSATION, SHOP))

    def test_open_leaves_the_verified_appeal_page_available_without_clicking_through(self):
        recorder = Mock(step=Mock(side_effect=lambda *_args: nullcontext("step")))
        client = Mock()
        form = (f'<tree><XCUIElementTypeTextField name="URL" value={quoteattr(APPEAL)} visible="true"/>'
                '<XCUIElementTypeWebView visible="true"><XCUIElementTypeStaticText label="Appeal a decision" '
                'visible="true"/></XCUIElementTypeWebView></tree>')
        client.source.side_effect = [decision_page(APPEAL, timestamp="27/12/2026, 09:16:40 GMT"), form]
        self.assertEqual(open_appeal(recorder, client, conversation=CONVERSATION, shop_name=SHOP),
                         {"appeal_opened": True, "official_notice_at": "2026-12-27T09:16:40+00:00"})
        self.assertEqual([call.args[-1]['args'][0]['url'] for call in client.request.call_args_list], [TARGET, APPEAL])
        client.click.assert_not_called()
