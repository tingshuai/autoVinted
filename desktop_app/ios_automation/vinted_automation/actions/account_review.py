"""Read the explicitly selected Vinted account on its iPhone without changing it."""

import base64
import re
import subprocess
import time
import unicodedata
from xml.etree import ElementTree as ET

from ..localization import labels, normalize
from ..wda import WDAError
from .errors import HumanRequired


_ACCOUNT_NOTICES = {
    "verify your email": "待验证邮箱",
    "confirm your email": "待验证邮箱",
    "email not verified": "待验证邮箱",
    "you haven't confirmed your email": "待验证邮箱",
    "verify your phone number": "待验证手机号",
    "add a phone number": "待验证手机号",
    "add your phone number": "待验证手机号",
    "phone number not verified": "待验证手机号",
    "verify your identity": "待验证身份ID",
    "identity verification required": "待验证身份ID",
    "your account is blocked": "已封禁",
    "your account has been suspended": "已封禁",
}
_WALLET = {"balance", "vinted balance", "wallet"}
_SETTINGS = {"settings", "设置"}
_ACCOUNT_SETTINGS = {"security", "account settings", "安全", "账号设置"}
_PROFILE = {"profile", "个人主页", "个人资料"}
_EMAIL = {"email", "email address"}
_PHONE = {"phone number", "mobile number"}
_EMAIL_ADDRESS = re.compile(r"[\w.!#$%&'*+/=?^_\x60{|}~-]+@[\w.-]+\.[\w-]+")
_PROVIDER = re.compile(
    r"\bvinted balance (?:is )?(?:being )?managed by\s+(vinted\s*pay|mango\s*pay|mongo\s*pay)\b",
    re.IGNORECASE,
)
_PROVIDER_NAMES = {"vintedpay": "VintedPay", "mangopay": "MangoPay", "mongopay": "MongoPay"}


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
    return _visible_nodes(ET.fromstring(client.source()))


def _visible_nodes(root):
    return [node for node in root.iter() if node.get("visible") in {"true", "1"}]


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


def _navigation(nodes, names):
    bars = [node for node in nodes if node.tag == "XCUIElementTypeNavigationBar"
            and _labels(node) & names]
    return bars[0] if len(bars) == 1 else None


def _wait_for_screen(client, names, timeout, sleep, required_controls=None):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        nodes = _visible(client)
        if _navigation(nodes, names) is not None and (
            required_controls is None or _button(nodes, required_controls) is not None
        ):
            return nodes
        if "已封禁" in _notices(nodes):
            return nodes
        sleep(0.4)
    return []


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


def ban_notice_evidence(root):
    """Shared semantic proof; never retain arbitrary text, field values or page XML."""
    nodes=_visible_nodes(root)
    candidates=[n for n in nodes if n.get('name')=='banned_account_title']
    def title_matches(node):return ' '.join(node.get('label','').split()).casefold().rstrip('.!。')=='your account is blocked'
    headings=[n for n in candidates if n.tag in {'XCUIElementTypeOther','XCUIElementTypeStaticText'} and title_matches(n)]
    actions={n.get('name') for n in nodes if n.tag=='XCUIElementTypeButton' and n.get('enabled')!='false'}
    required={'banned_account_logout','banned_account_action_inbox'}
    text_match="已封禁" in _notices(nodes)
    native_match=len(candidates)==1 and len(headings)==1 and required.issubset(actions)
    reason=('matched' if text_match or native_match else 'native_title_missing' if not candidates else
            'native_title_ambiguous' if len(candidates)!=1 else 'native_title_or_type_mismatch' if not headings else 'native_actions_missing')
    return {'account_ban_visible':text_match or native_match,
            'ban_match_rule':'explicit_text' if text_match else 'native_title_and_actions' if native_match else 'not_matched',
            'ban_match_reason':reason,'native_title_candidate_count':len(candidates),
            'native_title_candidates':[{'node_type':n.tag,'known_title':title_matches(n)} for n in candidates[:8]],
            'native_heading_count':len(headings),'native_heading_types':sorted({n.tag for n in headings}),
            'native_actions_found':sorted(required & actions),
            'observation_status':'observed'}


def has_visible_ban_notice(root, route=None):
    # Device transport remains route-specific; identical native evidence does not.
    return ban_notice_evidence(root)['account_ban_visible']


def _wallet_provider(nodes):
    providers = {_PROVIDER_NAMES["".join(value.split()).casefold()]
                 for node in nodes if node.tag == "XCUIElementTypeStaticText"
                 for text in _labels(node) for value in _PROVIDER.findall(" ".join(text.split()))}
    return next(iter(providers)) if len(providers) == 1 else None


def _contact_evidence(nodes, email):
    pending, verified, _matches = _contact_evidence_details(nodes, email)
    return pending, verified


def _contact_evidence_details(nodes, email):
    expected_email = email.strip().casefold()
    verified = set()
    pending = set()
    email_addresses = set()
    for node in nodes:
        if node.tag not in {"XCUIElementTypeCell", "XCUIElementTypeButton", "XCUIElementTypeStaticText"}:
            continue
        labels = set()
        for child in node.iter():
            if child.get("visible") in {"true", "1"}:
                for label_text in _labels(child):
                    labels.update(piece.strip() for piece in re.split(r"[,\n]", label_text))
        has_email_field = bool(labels & _EMAIL)
        has_phone_field = bool(labels & _PHONE)
        if has_email_field == has_phone_field:
            continue
        addresses = {address for label_text in labels for address in _EMAIL_ADDRESS.findall(label_text)}
        if has_email_field:
            email_addresses.update(addresses)
        field = "待验证邮箱" if has_email_field else "待验证手机号"
        if has_email_field and addresses and addresses != {expected_email}:
            continue
        if labels & {"not verified", "unverified", "verify", "not added"}:
            pending.add(field)
        elif "verified" in labels and (has_phone_field or addresses == {expected_email}):
            verified.add(field)
    return pending, verified - pending, bool(expected_email and email_addresses == {expected_email})


def _verification_status(notices, email_verified, phone_verified):
    if "已封禁" in notices:
        return "已封禁"
    if "待验证邮箱" in notices:
        return "待验证邮箱"
    if email_verified and "待验证手机号" in notices:
        return "待验证手机号"
    if email_verified and phone_verified and "待验证身份ID" in notices:
        return "待验证身份ID"
    return None


def _account_settings(client, nodes, timeout, sleep):
    settings = _button(nodes, _SETTINGS)
    if settings is None:
        return []
    _tap(client, settings)
    nodes = _wait_for_screen(client, _SETTINGS, timeout, sleep, required_controls=_ACCOUNT_SETTINGS)
    if "已封禁" in _notices(nodes):
        return nodes
    security = _button(nodes, _ACCOUNT_SETTINGS)
    if security is None:
        return []
    _tap(client, security)
    return _wait_for_screen(client, _ACCOUNT_SETTINGS, timeout, sleep)


def _allow_vinted_wireless_data(run, client):
    try:
        alert = client.request("GET", client._session_path("/alert/text")).get("value")
    except WDAError:
        return False
    if not isinstance(alert, str):
        return False
    prompt = normalize(alert)
    if "vinted" not in prompt or not any(cue in prompt for cue in labels("wireless_data")):
        return False
    if client.appium_mode:
        buttons = client.request("POST", client._session_path("/execute/sync"), {
            "script": "mobile: alert", "args": [{"action": "getButtons"}],
        }).get("value")
    else:
        buttons = client.request("GET", client._session_path("/wda/alert/buttons")).get("value")
    if not isinstance(buttons, list):
        return False
    choices = [name for name in buttons if isinstance(name, str) and normalize(name) in labels("wifi_mobile")]
    if len(choices) != 1:
        return False
    with run.step("Allow WLAN and Mobile for Vinted account review", target="iOS wireless data prompt",
                  metadata={"choice": "WLAN & Mobile"}):
        if client.appium_mode:
            client.request("POST", client._session_path("/execute/sync"), {
                "script": "mobile: alert", "args": [{"action": "accept", "buttonLabel": choices[0]}],
            })
        else:
            client.request("POST", client._session_path("/alert/accept"), {"name": choices[0]})
    return True


def run(run, client, *, bundle_id, store_name, email="", require_verified_email=False, timeout=30, sleep=time.sleep):
    expected = username_key(store_name)
    if not expected:
        raise ValueError("Mobile review requires a verified shop name")
    with run.step("Open Vinted Profile and verify the selected shop identity") as step:
        identity_step_id = step
        client.launch(bundle_id)
        deadline = time.monotonic() + timeout
        next_alert_check = 0
        wireless_allowed = False
        while time.monotonic() < deadline:
            profile = _button(_visible(client), _PROFILE)
            if profile is not None:
                _tap(client, profile)
                break
            if not wireless_allowed and time.monotonic() >= next_alert_check:
                wireless_allowed = _allow_vinted_wireless_data(run, client)
                next_alert_check = time.monotonic() + 3
                if wireless_allowed:
                    deadline = time.monotonic() + timeout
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
                                for name in _WALLET | _SETTINGS | {"view my profile"})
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

    notices = _notices(nodes)
    subpage_timeout = min(timeout, 12)
    on_profile = True
    with run.step("Read the wallet provider disclosure without changing the wallet") as step:
        provider = None
        wallet = _button(nodes, _WALLET)
        if wallet is not None and "已封禁" not in notices:
            _tap(client, wallet)
            on_profile = False
            deadline = time.monotonic() + subpage_timeout
            while time.monotonic() < deadline:
                nodes = _visible(client)
                if "已封禁" in _notices(nodes):
                    notices.add("已封禁")
                    break
                if any(_labels(node) & _WALLET for node in nodes if node.tag in {
                        "XCUIElementTypeStaticText", "XCUIElementTypeNavigationBar"}):
                    provider = _wallet_provider(nodes)
                if provider:
                    break
                sleep(0.5)
        run.record_evidence(step, {"payment_provider": provider, "wallet_entry_visible": wallet is not None})

    with run.step("Read verification notices on the selected account's settings") as step:
        settings_step_id = step
        settings_nodes = []
        if "已封禁" not in notices:
            wallet_bar = _navigation(nodes, _WALLET)
            if wallet_bar is not None:
                back = _button(list(wallet_bar.iter())[1:], {"back"} | _PROFILE)
                if back is not None and back.get("visible") in {"true", "1"}:
                    _tap(client, back)
                    deadline = time.monotonic() + subpage_timeout
                    while time.monotonic() < deadline:
                        nodes = _visible(client)
                        if _button(nodes, _SETTINGS) is not None and (
                            _navigation(nodes, _PROFILE) is not None or
                            any(expected in _values(node) for node in nodes if node.tag == "XCUIElementTypeStaticText")
                        ):
                            on_profile = True
                            break
                        sleep(0.4)
            if on_profile:
                settings_nodes = _account_settings(client, nodes, subpage_timeout, sleep)
            notices |= _notices(settings_nodes)
        pending, verified, bound_email_matches = _contact_evidence_details(settings_nodes, email)
        notices |= pending
        settings_reached = _navigation(settings_nodes, _ACCOUNT_SETTINGS) is not None
        email_verified = "待验证邮箱" in verified and bound_email_matches and settings_reached
        phone_verified = "待验证手机号" in verified
        status = _verification_status(notices, email_verified, phone_verified)
        run.record_evidence(step, {"explicit_status": status, "verification_notices": sorted(notices),
                                   "account_settings_reached": settings_reached,
                                   "bound_email_matches_selected": bound_email_matches,
                                   "phone_pending_in_settings": "待验证手机号" in pending,
                                   "selected_email_verified": email_verified, "phone_verified": phone_verified})
        if require_verified_email and not email_verified:
            raise HumanRequired("The selected store's verified email could not be confirmed",
                                page="未核实此店铺绑定的已验证邮箱，账号仍待复核",
                                options=["open_matching_signed_in_profile"])
    result = {"account_status": status, "payment_method": provider}
    if require_verified_email:
        result["selected_email_verified"] = email_verified
        result["protected_settings_evidence"] = {
            "runId": run.run_id, "identityStepId": identity_step_id,
            "settingsStepId": settings_step_id,
        }
    return result
