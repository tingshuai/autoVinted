"""Read the explicitly selected Vinted account on its iPhone without changing it."""

import base64
import re
import subprocess
import time
import unicodedata
from xml.etree import ElementTree as ET

from .errors import HumanRequired


_ACCOUNT_NOTICES = {
    "verify your email": "待验证邮箱",
    "confirm your email": "待验证邮箱",
    "verify your phone number": "待验证手机号",
    "verify your identity": "待验证身份ID",
    "your account is blocked": "已封禁",
    "your account has been suspended": "已封禁",
}
_WALLET = {"balance", "vinted balance", "wallet"}
_PROVIDER = re.compile(
    r"\bvinted balance (?:is )?(?:being )?managed by\s+(vinted\s*pay|mango\s*pay)\b", re.IGNORECASE
)


def username_key(value):
    return unicodedata.normalize("NFC", value.strip())


def profile_username_from_image(client, binary, expected):
    encoded = client.request("GET", client._session_path("/screenshot")).get("value", "")
    result = subprocess.run([str(binary), "stdin", "stdout", "-l", "eng", "--psm", "6"],
                            input=base64.b64decode(encoded), capture_output=True, timeout=30, check=False)
    if result.returncode:
        return False
    lines = result.stdout.decode("utf-8", errors="replace").splitlines()
    return bool(expected and sum(username_key(line) == expected for line in lines) == 1)


def _visible(client):
    return [node for node in ET.fromstring(client.source()).iter()
            if node.get("visible") in {"true", "1"}]


def _labels(node):
    return {value.casefold() for value in _values(node)}


def _values(node):
    return {username_key(node.get(key, "")) for key in ("label", "name", "value")}


def _button(nodes, names):
    controls = [node for node in nodes if node.tag in {"XCUIElementTypeButton", "XCUIElementTypeCell"}
                and node.get("enabled") not in {"false", "0"}
                and any(label.split(",", 1)[0] in names for label in _labels(node))]
    if len(controls) == 1:
        return controls[0]
    return None


def _tap(client, node):
    x, y, width, height = (float(node.get(key, "0")) for key in ("x", "y", "width", "height"))
    if width <= 0 or height <= 0:
        raise HumanRequired("The selected Vinted control has no visible frame",
                            page="Vinted App 复查控件不可用", options=["review_current_vinted_page"])
    client.request("POST", client._session_path("/wda/tap/0"), {"x": x + width / 2, "y": y + height / 2})


def _notices(nodes):
    return {_ACCOUNT_NOTICES[label.rstrip(".!。")]
            for node in nodes if node.tag in {"XCUIElementTypeStaticText", "XCUIElementTypeAlert"}
            for label in _labels(node) if label.rstrip(".!。") in _ACCOUNT_NOTICES}


def _wallet_provider(nodes):
    providers = {"VintedPay" if value.casefold().startswith("vinted") else "MangoPay"
                 for node in nodes if node.tag == "XCUIElementTypeStaticText"
                 for text in _labels(node) for value in _PROVIDER.findall(" ".join(text.split()))}
    return next(iter(providers)) if len(providers) == 1 else None


def run(run, client, *, bundle_id, store_name, timeout=30, sleep=time.sleep):
    expected = username_key(store_name)
    if not expected:
        raise ValueError("Mobile review requires a verified shop name")
    with run.step("Open Vinted Profile and verify the selected shop identity") as step:
        client.launch(bundle_id)
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            profile = _button(_visible(client), {"profile", "个人主页", "个人资料"})
            if profile is not None:
                _tap(client, profile)
                break
            sleep(0.5)
        else:
            raise HumanRequired("The Vinted profile was unavailable",
                                page="Vinted App 未进入可核对账号的个人主页",
                                options=["open_matching_signed_in_profile"])
        deadline = time.monotonic() + min(timeout, 10)
        verified_by = None
        profile_ready = False
        names = []
        while time.monotonic() < deadline:
            nodes = _visible(client)
            profile_ready = any(_button(nodes, {name}) is not None
                                for name in _WALLET | {"settings", "view my profile", "设置"})
            names = [node for node in nodes if node.tag == "XCUIElementTypeStaticText" and expected in _values(node)]
            if profile_ready and len(names) == 1:
                verified_by = "accessibility"
                break
            sleep(0.4)
        if verified_by is None and profile_ready and not names:
            from ..offline_ocr import BINARY
            try:
                if BINARY.is_file() and profile_username_from_image(client, BINARY, expected):
                    verified_by = "offline_tesseract"
            except (OSError, subprocess.TimeoutExpired):
                pass
        if verified_by is None:
            raise HumanRequired("The visible Vinted profile did not uniquely match the selected shop name",
                                page="Vinted App 无法确认当前登录店铺",
                                options=["open_matching_signed_in_profile"])
        run.record_evidence(step, {"identity_matches_selected_shop": True, "shop_name_recorded": False,
                                   "identity_check": verified_by})

    with run.step("Read explicit account notices and the wallet provider disclosure") as step:
        notices = _notices(nodes)
        provider = None
        wallet = _button(nodes, _WALLET)
        if wallet is not None and not notices:
            _tap(client, wallet)
            deadline = time.monotonic() + min(timeout, 12)
            while time.monotonic() < deadline:
                current = _visible(client)
                if any(_labels(node) & _WALLET for node in current if node.tag in {
                        "XCUIElementTypeStaticText", "XCUIElementTypeNavigationBar"}):
                    provider = _wallet_provider(current)
                if provider:
                    break
                sleep(0.5)
        status = next(iter(notices)) if len(notices) == 1 else None
        run.record_evidence(step, {"explicit_status": status, "payment_provider": provider,
                                   "wallet_entry_visible": wallet is not None,
                                   "account_or_wallet_changed": False})
    return {"account_status": status, "payment_method": provider}
