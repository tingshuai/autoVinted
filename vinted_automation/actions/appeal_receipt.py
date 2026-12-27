"""Open and review an official UK Vinted appeal in the selected iPhone's Safari."""

from datetime import datetime, timezone
import hashlib
import re
import time
import unicodedata
from urllib.parse import parse_qs, urljoin, urlsplit
from xml.etree import ElementTree as ET

from .errors import HumanRequired
from ..wda import WDAError


SAFARI = "com.apple.mobilesafari"
HOST = "www.vinted.co.uk"
_ID = re.compile(r"[a-zA-Z0-9-]{1,100}")
_ADDRESS = {"tabbaritemtitle", "address", "url", "address and search", "地址", "地址和搜索"}
_SENDERS = {"vinted support", "team vinted"}
_DECISION = re.compile(r"\b(?:account (?:banned|blocked)|blocked your account|permanently ban(?:ned)?)\b", re.I)
_RECEIPT = re.compile(r"(?:our team has received|we have received|we['’]ve received) your appeal[.!]?", re.I)
_ORIGINAL_DECISION = re.compile(
    r"^(?:account (?:banned|blocked) for|we (?:have )?(?:permanently )?(?:blocked|banned) your account|"
    r"we (?:have )?(?:decided to )?permanently ban your account|"
    r"your account (?:has been|is) (?:permanently )?(?:blocked|banned))\b", re.I,
)
_ABSOLUTE_ISO = re.compile(r"\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:Z|([+-])(\d{2}):(\d{2}))")
_ABSOLUTE_UK = re.compile(
    r"(\d{2})/(\d{2})/(\d{4}),?\s+(\d{2}:\d{2}:\d{2})\s+(UTC|GMT|BST|[+-]\d{2}:\d{2})", re.I,
)
_APPEAL_PATHS = {"/dsa/appeal_education", "/dsa/notice_appeal"}
_FORM_MARKERS = {"appeal a decision", "none of the above apply to my case", "i acknowledge and wish to continue",
                 "submit appeal"}


def inbox_conversation(url):
    if not isinstance(url, str) or len(url) > 2048 or re.search(r"[\\\x00-\x20]", url):
        raise ValueError("请输入 Vinted 英国站官方封禁通知或申诉链接")
    location = urlsplit(url)
    if location.scheme != "https" or location.netloc.casefold() != HOST or location.fragment:
        raise ValueError("请输入 Vinted 英国站官方封禁通知或申诉链接")
    path = location.path.rstrip("/")
    if path.startswith("/inbox/") and not location.query:
        decision = path.removeprefix("/inbox/")
    elif path in _APPEAL_PATHS:
        values = parse_qs(location.query).get("conversation_id", [])
        decision = values[0] if len(values) == 1 else ""
    else:
        decision = ""
    if not _ID.fullmatch(decision):
        raise ValueError("链接缺少可核对的官方通知编号")
    return decision


def body_digest(text):
    normalized = " ".join(unicodedata.normalize("NFC", text).split())
    if not normalized or len(normalized) > 10000:
        raise ValueError("请填写本次已提交的完整申诉正文")
    return hashlib.sha256(normalized.encode()).hexdigest()


def _visible(node):
    return node.get("visible") in {"true", "1"}


def _values(node):
    return {node.get(key, "").strip() for key in ("label", "name", "value")} - {""}


def _browser_and_content(root):
    webviews = [node for node in root.iter("XCUIElementTypeWebView") if _visible(node)]
    content = {node for view in webviews for node in view.iter()}
    chrome = [node for node in root.iter() if node not in content and _visible(node)]
    return chrome, webviews, content


def _current_address(chrome):
    addresses = {value for node in chrome
                 if {value.casefold() for value in _values(node)} & _ADDRESS
                 for value in _values(node) if value.startswith(("https://", "http://"))}
    return next(iter(addresses)) if len(addresses) == 1 else None


def _address_matches(chrome, target):
    return _current_address(chrome) in {target, target + "/"}


def _tap_toolbar(client, chrome, name):
    candidates = [node for node in chrome if name in _values(node)]
    if len(candidates) != 1:
        return False
    # Both toolbar labels are fixed here. Website text must not supply this selector.
    xpath = (f"//*[@visible='true' or @visible='1'][(@name='{name}' or @label='{name}') "
             "and not(ancestor::XCUIElementTypeWebView)]")
    client.click(client.find("xpath", xpath, timeout=1))
    return True


def _thread_messages(root):
    _, webviews, _ = _browser_and_content(root)
    if len(webviews) != 1:
        return
    for group in webviews[0].iter():
        if group.tag not in {"XCUIElementTypeCell", "XCUIElementTypeOther"} or not _visible(group):
            continue
        texts = [value for node in group if node.tag == "XCUIElementTypeStaticText" and _visible(node)
                 for value in _values(node)]
        senders = {value.casefold() for value in _values(group)}
        yield group, texts, senders


def _shop_token(shop_name):
    return re.compile(rf"(?<![\w.-]){re.escape(shop_name)}(?![\w-]|\.[\w.-])")


def parse_official_notice_time(text):
    if not isinstance(text, str):
        return None
    if match := _ABSOLUTE_UK.fullmatch(text):
        day, month, year, clock, zone = match.groups()
        offset = {"UTC": "+00:00", "GMT": "+00:00", "BST": "+01:00"}.get(zone.upper(), zone)
        text = f"{year}-{month}-{day}T{clock}{offset}"
    match = _ABSOLUTE_ISO.fullmatch(text)
    if not match:
        return None
    sign, hours, minutes = match.groups()
    if hours and (int(minutes) >= 60 or int(hours) * 60 + int(minutes) > 14 * 60
                  or (sign == "-" and hours == minutes == "00")):
        return None
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00")).astimezone(timezone.utc).isoformat(timespec="seconds")
    except (ValueError, OverflowError):
        return None


def _decision_notice_time(root, shop_name):
    shop_token = _shop_token(shop_name)
    decisions = [
        texts for _, texts, senders in _thread_messages(root)
        if senders & _SENDERS and any(_DECISION.search(text) for text in texts)
        and any(shop_token.search(text) for text in texts)
    ]
    if len(decisions) != 1:
        return None
    texts, = decisions
    if (not any(_ORIGINAL_DECISION.search(text) for text in texts)
            or any(_RECEIPT.search(text) for text in texts)):
        return None
    qualified = {value for text in texts if (value := parse_official_notice_time(text))}
    return next(iter(qualified)) if len(qualified) == 1 else None


def _read_screen(root, target, digest, shop_name, address_checked=False):
    chrome, _, _ = _browser_and_content(root)
    if not address_checked and not _address_matches(chrome, target):
        return False
    shop_token = _shop_token(shop_name)
    decision_seen = False
    outgoing_seen = False
    for _, texts, senders in _thread_messages(root):
        if senders & _SENDERS and any(_DECISION.search(text) for text in texts):
            decision_seen = any(shop_token.search(text) for text in texts)
            outgoing_seen = False
        if decision_seen and senders == {"you"} and any(body_digest(text) == digest for text in texts if len(text) <= 10000):
            outgoing_seen = True
        if outgoing_seen and senders & _SENDERS and any(_RECEIPT.fullmatch(text) for text in texts):
            return True
    return False


def _appeal_address(url, conversation):
    if not url:
        return False
    try:
        return (urlsplit(url).path.rstrip("/") in _APPEAL_PATHS and
                inbox_conversation(url) == conversation)
    except ValueError:
        return False


def _official_link(root, target, conversation, shop_name):
    decision_links = []
    shop_token = _shop_token(shop_name)
    for group, texts, senders in _thread_messages(root):
        if senders & _SENDERS and any(_DECISION.search(text) for text in texts) and any(
            shop_token.search(text) for text in texts
        ):
            decision_links.extend(node for node in group.iter("XCUIElementTypeLink") if _visible(node)
                                  and any(value.casefold() == "appeal" for value in _values(node)))
    if len(decision_links) != 1:
        return None
    link = decision_links[0]
    candidates = {urljoin(target, value) for key in ("url", "href", "value") if (value := link.get(key))
                  and value.startswith(("https://", "/dsa/"))}
    if len(candidates) != 1:
        return None
    address = next(iter(candidates))
    return address if _appeal_address(address, conversation) else None


def _form_visible(root):
    _, webviews, content = _browser_and_content(root)
    return len(webviews) == 1 and any(node.tag in {
        "XCUIElementTypeStaticText", "XCUIElementTypeButton", "XCUIElementTypeCheckBox", "XCUIElementTypeSwitch",
    } and _visible(node) and any(value.casefold().rstrip(".") in _FORM_MARKERS for value in _values(node))
        for node in content)


def _await_page(client, address_ok, inspect, timeout, sleep):
    deadline = time.monotonic() + timeout
    next_toolbar_check = 0
    while time.monotonic() < deadline:
        root = ET.fromstring(client.source())
        chrome, _, _ = _browser_and_content(root)
        if address_ok(_current_address(chrome)):
            if result := inspect(root):
                return result
        elif time.monotonic() >= next_toolbar_check:
            next_toolbar_check = time.monotonic() + 4
            try:
                if _tap_toolbar(client, chrome, "TabBarItemTitle"):
                    sleep(0.4)
                    expanded, _, _ = _browser_and_content(ET.fromstring(client.source()))
                    address_checked = address_ok(_current_address(expanded))
                    if address_checked and _tap_toolbar(client, expanded, "Cancel"):
                        sleep(0.3)
                        page = ET.fromstring(client.source())
                        new_chrome, _, _ = _browser_and_content(page)
                        if (new_address := _current_address(new_chrome)) and not address_ok(new_address):
                            continue
                        if result := inspect(page):
                            return result
            except WDAError:
                pass
        sleep(0.5)
    return None


def _open_safari(client, address):
    try:
        client.request("POST", client._session_path("/execute/sync"), {
            "script": "mobile: deepLink", "args": [{"url": address, "bundleId": SAFARI}],
        })
    except WDAError as exc:
        raise HumanRequired("Safari did not open the UK Vinted page",
                            page="需要在指定 iPhone 登录对应账号并打开原通知",
                            options=["open_official_vinted_notice"]) from exc


def _verified_subject(conversation, shop_name):
    shop = unicodedata.normalize("NFC", shop_name.strip())
    if not shop or not _ID.fullmatch(conversation):
        raise ValueError("Invalid appeal reference")
    return shop, f"https://{HOST}/inbox/{conversation}"


def open_appeal(run, client, *, conversation, shop_name, timeout=24, sleep=time.sleep):
    shop, target = _verified_subject(conversation, shop_name)

    def inspect_decision(page):
        link = _official_link(page, target, conversation, shop)
        return (link, _decision_notice_time(page, shop)) if link else None

    with run.step("Open the existing official moderation conversation in Safari"):
        _open_safari(client, target)
    with run.step("Find the appeal link on the selected shop's official moderation message") as step:
        decision = _await_page(client, lambda address: address in {target, target + "/"},
                               inspect_decision, timeout, sleep)
        if not decision:
            raise HumanRequired("No unique official appeal link matched the selected shop and decision",
                                page="该店铺的官方申诉入口待核实",
                                options=["review_official_moderation_conversation"])
        link, notice_at = decision
        run.record_evidence(step, {"official_conversation_matches": True, "decision_names_selected_shop": True,
                                   "absolute_notice_time": notice_at})
    with run.step("Open and verify the official appeal page for the same decision") as step:
        _open_safari(client, link)
        if not _await_page(client, lambda address: _appeal_address(address, conversation),
                           _form_visible, timeout, sleep):
            raise HumanRequired("The official appeal form for this decision was not verified",
                                page="官方申诉页面待核实", options=["review_official_appeal_form"])
        run.record_evidence(step, {"official_appeal_page_matches": True, "review_only": True})
        return {"appeal_opened": True, **({"official_notice_at": notice_at} if notice_at else {})}


def run(run, client, *, conversation, digest, shop_name, timeout=24, sleep=time.sleep):
    shop_name, target = _verified_subject(conversation, shop_name)
    if not re.fullmatch(r"[a-f0-9]{64}", digest):
        raise ValueError("Invalid appeal reference")

    def inspect_receipt(page):
        if _read_screen(page, target, digest, shop_name, address_checked=True):
            return (_decision_notice_time(page, shop_name),)
        return None

    with run.step("Open the existing official moderation conversation in Safari"):
        _open_safari(client, target)

    with run.step("Verify the official conversation, exact outgoing appeal and support receipt") as step:
        verified = _await_page(client, lambda address: address in {target, target + "/"},
                               inspect_receipt, timeout, sleep)
        if verified:
            notice_at, = verified
            run.record_evidence(step, {"official_conversation_matches": True, "decision_names_selected_shop": True,
                                       "outgoing_body_matches": True, "support_acknowledgement": True,
                                       "absolute_notice_time": notice_at})
            return {"appeal_receipt": True, **({"official_notice_at": notice_at} if notice_at else {})}
        raise HumanRequired("The current Safari page did not prove this appeal and its receipt",
                            page="官方申诉回执待核实",
                            options=["review_official_moderation_conversation"])
