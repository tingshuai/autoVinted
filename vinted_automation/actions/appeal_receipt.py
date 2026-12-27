"""Read an existing UK Vinted appeal receipt in the selected iPhone's Safari."""

import hashlib
import re
import time
import unicodedata
from urllib.parse import parse_qs, urlsplit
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


def inbox_conversation(url):
    if not isinstance(url, str) or len(url) > 2048 or re.search(r"[\\\x00-\x20]", url):
        raise ValueError("请输入 Vinted 英国站官方封禁通知或申诉链接")
    location = urlsplit(url)
    if location.scheme != "https" or location.netloc.casefold() != HOST or location.fragment:
        raise ValueError("请输入 Vinted 英国站官方封禁通知或申诉链接")
    path = location.path.rstrip("/")
    if path.startswith("/inbox/") and not location.query:
        decision = path.removeprefix("/inbox/")
    elif path in {"/dsa/appeal_education", "/dsa/notice_appeal"}:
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


def _address_matches(chrome, target):
    location = {value for node in chrome
                if {value.casefold() for value in _values(node)} & _ADDRESS for value in _values(node)
                if value.startswith(("https://", HOST + "/"))}
    return bool(location and location <= {target, target + "/"})


def _tap_toolbar(client, chrome, name):
    candidates = [node for node in chrome if name in _values(node)]
    if len(candidates) != 1:
        return False
    # Both toolbar labels are fixed here. Website text must not supply this selector.
    xpath = (f"//*[@visible='true' or @visible='1'][(@name='{name}' or @label='{name}') "
             "and not(ancestor::XCUIElementTypeWebView)]")
    client.click(client.find("xpath", xpath, timeout=1))
    return True


def _read_screen(root, target, digest, shop_name, address_checked=False):
    chrome, webviews, _ = _browser_and_content(root)
    if not address_checked and not _address_matches(chrome, target):
        return False
    if len(webviews) != 1:
        return False
    shop_token = re.compile(rf"(?<![\w.-]){re.escape(shop_name)}(?![\w-]|\.[\w.-])")
    decision_seen = False
    outgoing_seen = False
    for group in webviews[0].iter():
        if group.tag not in {"XCUIElementTypeCell", "XCUIElementTypeOther"} or not _visible(group):
            continue
        texts = [value for node in group if node.tag == "XCUIElementTypeStaticText" and _visible(node)
                 for value in _values(node)]
        senders = {value.casefold() for value in _values(group)}
        if senders & _SENDERS and any(_DECISION.search(text) for text in texts):
            decision_seen = any(shop_token.search(text) for text in texts)
            outgoing_seen = False
        if decision_seen and senders == {"you"} and any(body_digest(text) == digest for text in texts if len(text) <= 10000):
            outgoing_seen = True
        if outgoing_seen and senders & _SENDERS and any(_RECEIPT.fullmatch(text) for text in texts):
            return True
    return False


def run(run, client, *, conversation, digest, shop_name, timeout=24, sleep=time.sleep):
    shop_name = unicodedata.normalize("NFC", shop_name.strip())
    if not shop_name or not _ID.fullmatch(conversation) or not re.fullmatch(r"[a-f0-9]{64}", digest):
        raise ValueError("Invalid appeal reference")
    target = f"https://{HOST}/inbox/{conversation}"
    with run.step("Open the existing official moderation conversation in Safari"):
        try:
            client.request("POST", client._session_path("/execute/sync"), {
                "script": "mobile: deepLink", "args": [{"url": target, "bundleId": SAFARI}],
            })
        except WDAError as exc:
            raise HumanRequired("Safari did not open the UK Vinted conversation",
                                page="需要在指定 iPhone 登录对应账号并打开原通知",
                                options=["open_official_vinted_notice"]) from exc

    with run.step("Verify the official conversation, exact outgoing appeal and support receipt") as step:
        deadline = time.monotonic() + timeout
        next_toolbar_check = 0
        while time.monotonic() < deadline:
            root = ET.fromstring(client.source())
            verified = _read_screen(root, target, digest, shop_name)
            chrome, _, _ = _browser_and_content(root)
            if not verified and not _address_matches(chrome, target) and time.monotonic() >= next_toolbar_check:
                next_toolbar_check = time.monotonic() + 4
                try:
                    if _tap_toolbar(client, chrome, "TabBarItemTitle"):
                        sleep(0.4)
                        expanded, _, _ = _browser_and_content(ET.fromstring(client.source()))
                        address_checked = _address_matches(expanded, target)
                        if address_checked and _tap_toolbar(client, expanded, "Cancel"):
                            sleep(0.3)
                            verified = _read_screen(ET.fromstring(client.source()), target, digest, shop_name,
                                                    address_checked=True)
                except WDAError:
                    pass
            if verified:
                run.record_evidence(step, {"official_conversation_matches": True, "decision_names_selected_shop": True,
                                           "outgoing_body_matches": True, "support_acknowledgement": True})
                return {"appeal_receipt": True}
            sleep(0.5)
        raise HumanRequired("The current Safari page did not prove this appeal and its receipt",
                            page="官方申诉回执待核实",
                            options=["review_official_moderation_conversation"])
