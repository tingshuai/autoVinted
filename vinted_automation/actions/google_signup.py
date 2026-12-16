"""Vinted's official Google OAuth registration path with explicit safe stops."""

from __future__ import annotations

import time
import re
import string
import secrets
import unicodedata
import base64
import csv
import io
import json
from pathlib import Path
import subprocess
import xml.etree.ElementTree as ET

from ..credentials import (load_preliminary_google_account, load_registration_account_from_local_workbook,
                           load_temporary_account)
from ..wda import WDAClient, WDAError
from ..localization import _xpath_literal, find_localized, has_localized
from ..workflow_config import WorkflowResources
from .reinstall import _detect_install_sheet
from .tencent_docs import (TencentDocsReviewRequired, increment_trailing_number,
                           update_store_record, _read_xlsx_sheet)

VINTED_BUNDLE_ID = "lt.manodrabuziai.fr"
GOOGLE_AUTH_OCR = Path(__file__).resolve().parents[1] / "native" / "google_auth_ocr.swift"
TRY_ANOTHER_WAY = [
    ("accessibility id", "Try another way"),
    ("accessibility id", "试试其他方式"),
    ("xpath", "//XCUIElementTypeButton[contains(@label, 'Try another way') or contains(@label, '试试其他方式')]")
]


class HumanRequired(WDAError):
    def __init__(self, message: str, *, page: str, options: list[str] | None = None):
        super().__init__(message)
        self.page = page
        self.options = options or []


def _click_next(client: WDAClient):
    client.click(find_localized(client, 'next', timeout=8))


def _visible_accessibility_text(source: str) -> str:
    """Return visible element labels only, excluding input values and hidden stale nodes."""
    try:
        root = ET.fromstring(source)
    except ET.ParseError:
        return ""
    labels = []
    for node in root.iter():
        if node.get("visible") in ("false", "0"):
            continue
        if node.tag in {"XCUIElementTypeTextField", "XCUIElementTypeSecureTextField"}:
            continue
        label = node.get("label") or node.get("name") or ""
        if label:
            labels.append(label)
    return " ".join(labels).casefold()


def _classify_auth_page(source: str) -> dict:
    """Return safe page/option flags without persisting screen text or field values."""
    lower = source.casefold()
    visible = _visible_accessibility_text(source)
    flags = {
        "try_another_way_visible": any(term in visible for term in
                                       ("try another way", "试试其他方式", "尝试其他方式")),
        "identity_verification_visible": any(
            term in visible for term in ("verify your identity", "verify it's you", "verify it’s you",
                                       "验证您的身份", "验证是您本人", "证明您是本人")),
        "recovery_email_option_visible": any(term in visible for term in
                                              ("recovery email", "辅助邮箱", "恢复邮箱")),
        "recovery_phone_option_visible": any(term in visible for term in ("phone", "电话号码", "短信")),
        "account_chooser_visible": any(term in visible for term in
                                        ("choose an account", "select an account", "选择账号", "选择帐户")),
        "device_confirmation_option_visible": any(term in visible for term in
                                                   ("qr", "二维码", "check your phone", "检查您的手机")),
        "terms_page_visible": "accounts.google.com" not in lower and (
            has_localized(source, "terms_of_service") or any(
                term in lower for term in ("agree to the terms", "同意服务条款"))),
        "vinted_registration_form_visible": any(term in lower for term in ("username", "用户名", "昵称")),
        "vinted_home_visible": any(term in lower for term in ("home_tab", "profile_tab")),
        "wrong_password_visible": has_localized(source, "wrong_password") or "wrong password" in lower,
        "screen_content_recorded": False,
    }
    if flags["identity_verification_visible"]:
        flags["page_category"] = "google_identity_verification"
    elif flags["terms_page_visible"]:
        flags["page_category"] = "legal_terms"
    elif flags["wrong_password_visible"]:
        flags["page_category"] = "credential_rejected"
    elif flags["vinted_registration_form_visible"]:
        flags["page_category"] = "vinted_registration_form"
    elif flags["vinted_home_visible"]:
        flags["page_category"] = "vinted_home"
    else:
        flags["page_category"] = "other_recognized_or_unknown"
    return flags


def _wait_after_password(client: WDAClient, timeout: float = 30, previous: str | None = None) -> str:
    """Wait for a recognizable result; never treat a loading page as success."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        source = client.source()
        lower = source.lower()
        visible = _visible_accessibility_text(source)
        is_google_page = "accounts.google.com" in lower
        terms_result = not is_google_page and has_localized(source, 'terms_of_service')
        if source != previous and (any(term in visible for term in (
            "try another way", "试试其他方式", "verify it’s you", "verify it's you",
            "verify your identity", "验证您的身份", "couldn’t sign you in", "couldn't sign you in",
            "sign up form", "agree to the terms", "同意服务条款",
            "wrong password", "密码错误", "recovery email", "辅助邮箱",
            "check your phone", "检查您的手机", "verification code", "验证码",
            "验证是您本人", "证明您是本人", "选择验证方式", "无法登录", "无法验证", "密码有误",
            "continue to vinted", "继续前往", "home_tab", "profile_tab",
            "username", "用户名", "昵称", "get started", "welcome_view"
        )) or terms_result or (is_google_page and any(term in visible for term in (
            "phone number", "verification code", "try another way", "verify it’s you",
            "verify it's you", "verify your identity", "check your phone")))):
            return source
        time.sleep(0.5)
    raise WDAError("Google sign-in did not reach a recognizable result before timeout")


def _google_ocr_phrase_position(client: WDAClient, expected_phrase: str):
    """Find one exact visible English Google control with offline OCR."""
    try:
        from ..offline_ocr import BINARY
        if not BINARY.is_file():
            return None
        encoded = client.request("GET", client._session_path("/screenshot")).get("value", "")
        image = base64.b64decode(encoded)
        result = subprocess.run([str(BINARY), "stdin", "stdout", "-l", "eng", "--psm", "11", "tsv"],
                                input=image, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                timeout=20)
        if result.returncode:
            return None
        rows = list(csv.DictReader(io.StringIO(result.stdout.decode("utf-8", errors="replace")),
                                   delimiter="\t"))
        if not rows:
            return None
        # Tesseract TSV width/height describe the first recognized word box,
        # not the screenshot. Use the PNG header so taps map to screen ratios.
        if image[:8] != b"\x89PNG\r\n\x1a\n" or len(image) < 24:
            return None
        width = int.from_bytes(image[16:20], "big")
        height = int.from_bytes(image[20:24], "big")
        if width <= 0 or height <= 0:
            return None
        lines = {}
        for row in rows:
            value = row.get("text", "").strip()
            try:
                confidence = float(row.get("conf", "-1"))
            except ValueError:
                continue
            if value and confidence >= 55:
                key = tuple(row.get(k, "") for k in ("page_num", "block_num", "par_num", "line_num"))
                lines.setdefault(key, []).append(row)
        expected = re.sub(r"[^a-z ]", "", expected_phrase.casefold()).strip()
        matches = []
        for line in lines.values():
            phrase = " ".join(word["text"].strip() for word in line).casefold()
            phrase = re.sub(r"[^a-z ]", "", phrase).strip()
            scores = [float(word["conf"]) for word in line]
            if phrase != expected or sum(scores) / len(scores) < 78:
                continue
            left = min(int(word["left"]) for word in line)
            top = min(int(word["top"]) for word in line)
            right = max(int(word["left"]) + int(word["width"]) for word in line)
            bottom = max(int(word["top"]) + int(word["height"]) for word in line)
            matches.append(((left + right) / 2 / width, (top + bottom) / 2 / height))
        return matches[0] if len(matches) == 1 else None
    except (OSError, ValueError, KeyError, subprocess.SubprocessError, WDAError):
        return None


def _try_another_way_position(client: WDAClient):
    """Find the exact Google recovery option via OCR if WebView AX omits it."""
    position = _google_ocr_phrase_position(client, "Try another way")
    if position:
        return position
    flags = _google_vision_page_flags(client)
    candidate = flags.get("try_another_way_position")
    if (flags.get("try_another_way_exact_count") == 1 and isinstance(candidate, dict)
            and all(isinstance(candidate.get(axis), (int, float)) for axis in ("x", "y"))
            and all(0 <= candidate[axis] <= 1 for axis in ("x", "y"))):
        return candidate["x"], candidate["y"]
    return None


def _google_ocr_page_text(client: WDAClient) -> str:
    """Read transient Google page text for classification only; never persist it."""
    try:
        from ..offline_ocr import BINARY
        if not BINARY.is_file():
            return ""
        encoded = client.request("GET", client._session_path("/screenshot")).get("value", "")
        image = base64.b64decode(encoded)
        result = subprocess.run([str(BINARY), "stdin", "stdout", "-l", "eng", "--psm", "11"],
                                input=image, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                timeout=20)
        return result.stdout.decode("utf-8", errors="replace").casefold() if result.returncode == 0 else ""
    except (OSError, ValueError, subprocess.SubprocessError, WDAError):
        return ""


def _google_vision_page_flags(client: WDAClient) -> dict:
    """Classify authentication and CAPTCHA screen cues with Apple Vision, without returning page text."""
    empty = {"engine": "vision", "recognized_line_count": 0,
             "identity_verification_cue": False, "try_another_way_visible": False,
             "captcha_visible": False, "account_chooser_visible": False,
             "email_entry_visible": False, "password_entry_visible": False,
             "oauth_consent_visible": False, "generic_google_error_visible": False,
             "google_something_went_wrong": False, "google_signin_rejected": False,
             "google_browser_rejected": False, "google_retry_later": False,
             "recovery_email_option_visible": False, "recovery_phone_option_visible": False,
             "device_confirmation_option_visible": False, "authenticator_option_visible": False,
             "try_another_way_exact_count": 0, "try_another_way_position": None,
             "recovery_email_option_exact_count": 0, "recovery_email_option_position": None,
             "try_again_exact_count": 0, "try_again_position": None,
             "authenticator_option_exact_count": 0, "authenticator_option_position": None}
    try:
        encoded = client.request("GET", client._session_path("/screenshot")).get("value", "")
        image = base64.b64decode(encoded, validate=True)
        result = subprocess.run(["xcrun", "swift", str(GOOGLE_AUTH_OCR)], input=image,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                timeout=30, check=False)
        if result.returncode != 0:
            return {**empty, "engine": "vision_unavailable"}
        parsed = json.loads(result.stdout.decode("utf-8"))
        return {key: parsed.get(key, default) for key, default in empty.items()}
    except (OSError, ValueError, subprocess.SubprocessError, WDAError, json.JSONDecodeError):
        return {**empty, "engine": "vision_unavailable"}


def _human_verification_visible(client: WDAClient, source: str) -> bool:
    """Detect a visible human-verification checkpoint without inspecting its answer."""
    visible = _visible_accessibility_text(source)
    cues = ("verify you're human", "verify you are human", "captcha", "i'm not a robot",
            "i am not a robot", "please type the numbers you hear")
    if any(cue in visible for cue in cues):
        return True
    return bool(_google_vision_page_flags(client).get("captcha_visible"))


def _stop_at_human_verification(run, client: WDAClient, source: str, *, action_id: str) -> None:
    """Record a CAPTCHA checkpoint and stop for the user; never attempt to solve it here."""
    if not _human_verification_visible(client, source):
        return
    with run.step("Detect Vinted human-verification checkpoint", target="Vinted CAPTCHA",
                  metadata={"action_id": action_id, "page_text_recorded": False,
                            "challenge_answer_recorded": False}) as step_id:
        run.record_evidence(step_id, {"page_category": "vinted_captcha",
                                      "human_verification_visible": True,
                                      "challenge_answer_recorded": False})
    raise HumanRequired("Vinted presented a human-verification challenge",
                        page="Vinted CAPTCHA", options=["complete_current_vinted_captcha"])


def _is_google_auth_surface(client: WDAClient, source: str) -> bool:
    lower = source.casefold()
    if "accounts.google.com" in lower or "safariwebview" in lower:
        return True
    if any(term in lower for term in ("terms of service", "terms and conditions", "agree to the terms")):
        visual = _google_ocr_page_text(client)
        return "accounts.google.com" in visual or any(term in visual for term in (
            "verify it’s you", "verify it's you", "verify your identity",
            "choose how you want to sign in", "sign in with google",
        ))
    return False


def _has_try_another_way(client: WDAClient, source: str) -> bool:
    visible = _visible_accessibility_text(source)
    return (any(term in visible for term in ("try another way", "试试其他方式", "尝试其他方式"))
            or _try_another_way_position(client) is not None)


def _click_google_try_another_way(run, client: WDAClient, *, action_id: str) -> None:
    with run.step("Select Google's Try another way option",
                  target="Google identity verification options",
                  metadata={"action_id": action_id, "choice": "Try another way"}) as step_id:
        try:
            option = find_localized(client, "try_another_way", timeout=3)
        except WDAError:
            position = _try_another_way_position(client)
            if not position:
                raise HumanRequired("Google's alternate verification control could not be uniquely located",
                                    page="Google identity verification",
                                    options=["review_available_verification_methods"])
            client.tap_relative(*position)
            locator = "offline_ocr_exact_phrase"
        else:
            client.click(option)
            locator = "accessibility"
        run.record_evidence(step_id, {"alternate_method_control_unique": True,
                                      "locator": locator, "page_text_recorded": False})


def _google_option(client: WDAClient, source: str, cues: tuple[str, ...]):
    """Return one exact Google option by semantic text, or None if absent."""
    try:
        root = ET.fromstring(source)
    except ET.ParseError:
        return None
    candidates = []
    text_candidates = []
    for node in root.iter():
        if node.tag not in {"XCUIElementTypeButton", "XCUIElementTypeCell", "XCUIElementTypeOther",
                            "XCUIElementTypeStaticText"}:
            continue
        if node.get("visible") in ("false", "0") or node.get("enabled") in ("false", "0"):
            continue
        label = node.get("label") or node.get("name") or ""
        if any(cue.casefold() in label.casefold() for cue in cues):
            target = text_candidates if node.tag == "XCUIElementTypeStaticText" else candidates
            target.append((node.tag, label))
    # Google often nests a button inside a cell. Deduplicate identical visible
    # labels while still refusing two distinct choices with the same wording.
    candidates = list(dict.fromkeys(candidates)) or list(dict.fromkeys(text_candidates))
    if len(candidates) != 1:
        return None
    tag, label = candidates[0]
    literal = _xpath_literal(label)
    return client.find("xpath", f"//{tag}[@label={literal} or @name={literal}]", timeout=2)


def _unique_google_field(client: WDAClient, source: str, cues: tuple[str, ...], *,
                         allow_single_unlabelled: bool = False):
    try:
        root = ET.fromstring(source)
    except ET.ParseError as exc:
        raise HumanRequired("Google verification fields were not readable",
                            page="Google identity verification") from exc
    nodes = [node for node in root.iter()
             if node.tag in {"XCUIElementTypeTextField", "XCUIElementTypeSecureTextField"}
             and node.get("visible") not in ("false", "0") and node.get("enabled") not in ("false", "0")]
    matches = [node for node in nodes if any(cue.casefold() in " ".join(
        (node.get("label", ""), node.get("name", ""), node.get("value", ""))).casefold()
        for cue in cues)]
    if len(matches) == 1:
        node = matches[0]
    elif not matches and allow_single_unlabelled and len(nodes) == 1:
        node = nodes[0]
    else:
        raise HumanRequired("Google verification input was not uniquely identified",
                            page="Google identity verification",
                            options=["review_google_verification_input"])
    label = node.get("label") or node.get("name")
    if label:
        literal = _xpath_literal(label)
        return client.find("xpath", f"//{node.tag}[@label={literal} or @name={literal}]", timeout=3)
    return client.find("xpath", f"//{node.tag}", timeout=3)


def _complete_recovery_email(run, client: WDAClient, account, *, action_id: str) -> str:
    if not account.recovery_email:
        raise HumanRequired("The selected mailbox row has no auxiliary email value",
                            page="Google recovery email verification",
                            options=["review_selected_account_row"])
    source = client.source()
    with run.step("Enter the selected row's authorized recovery email",
                  target="Google recovery email verification",
                  metadata={"action_id": action_id, "source": "configured_local_workbook",
                            "email_value_recorded": False}) as step_id:
        # Google transitions from the method picker asynchronously. Poll for
        # the post-selection input instead of inspecting the stale picker tree.
        field = None
        deadline = time.monotonic() + 15
        last_source = source
        while time.monotonic() < deadline:
            last_source = client.source()
            try:
                field = _unique_google_field(client, last_source,
                    ("recovery email", "email address", "auxiliary email", "辅助邮箱",
                     "辅助电子邮箱", "恢复邮箱"), allow_single_unlabelled=True)
                break
            except HumanRequired:
                time.sleep(0.5)
        if field is None:
            raise HumanRequired("Google recovery email input did not become uniquely available",
                                page="Google recovery email verification",
                                options=["review_google_verification_input"])
        source = last_source
        current = client.attribute(field, "value").strip()
        if current and current.casefold() != account.recovery_email.casefold():
            raise HumanRequired("Google recovery email field contains an unexpected value",
                                page="Google recovery email verification")
        if not current:
            client.click(field)
            client.send_keys(field, account.recovery_email)
        if client.attribute(field, "value").strip().casefold() != account.recovery_email.casefold():
            raise WDAError("Google recovery email was not entered in the expected field")
        run.record_evidence(step_id, {"selected_row_value_used": True,
                                      "email_value_recorded": False})
    with run.step("Submit the selected recovery email", target="Google verification Continue",
                  metadata={"action_id": action_id, "verification_value_recorded": False}):
        _click_next(client)
    return _wait_after_password(client, timeout=45, previous=source)


def _complete_authenticator(run, client: WDAClient, account, *, action_id: str) -> str:
    if not account.totp_secret:
        raise HumanRequired("The selected mailbox row has no 2FA secret or otpauth link",
                            page="Google authenticator verification",
                            options=["review_selected_account_row"])
    with run.step("Generate the Google authenticator code in the authorized Chrome tab",
                  target="BaseToolbox 2FA page",
                  metadata={"action_id": action_id, "source": "configured_local_workbook",
                            "secret_recorded": False, "code_recorded": False}) as step_id:
        from ..basetoolbox import generate_otp_in_open_chrome
        otp = generate_otp_in_open_chrome(account.totp_secret)
        run.record_evidence(step_id, {"authorized_tab_matched": True,
                                      "unique_six_digit_code_generated": True,
                                      "secret_recorded": False, "code_recorded": False})
    source = client.source()
    with run.step("Enter the current Google authenticator code",
                  target="Google authenticator code field",
                  metadata={"action_id": action_id, "code_value_recorded": False}) as step_id:
        field = _unique_google_field(client, source,
                                     ("authenticator", "verification code", "security code", "2-step",
                                      "2fa", "验证码", "验证器", "安全码"),
                                     allow_single_unlabelled=True)
        client.click(field)
        client.send_keys(field, otp)
        if client.attribute(field, "value").strip() != otp:
            raise WDAError("Google authenticator code was not entered in the expected field")
        run.record_evidence(step_id, {"code_entered_and_verified_in_memory": True,
                                      "code_value_recorded": False})
    with run.step("Submit the Google authenticator code", target="Google verification Continue",
                  metadata={"action_id": action_id, "code_value_recorded": False}):
        _click_next(client)
    return _wait_after_password(client, timeout=45, previous=source)


def _resolve_google_verification(run, client: WDAClient, source: str, account, *,
                                 action_id: str, tried_alternate: bool = False,
                                 vision_flags: dict | None = None,
                                 retried_google_error: bool = False) -> str:
    """Handle no challenge, authorized recovery email, or authenticator branches."""
    lower = source.casefold()
    visible_lower = _visible_accessibility_text(source)
    google_context = _is_google_auth_surface(client, source)
    visual_text = _google_ocr_page_text(client) if google_context else ""
    # Accessibility/OCR can recognize the challenge headline but miss its
    # available methods. Always inspect the live screen for method choices.
    if vision_flags is None and google_context:
        vision_flags = _google_vision_page_flags(client)
    elif vision_flags is None:
        vision_flags = {}
    challenge = any(term in visible_lower for term in (
        "verify it’s you", "verify it's you", "verify your identity", "recovery email",
        "confirm your recovery email", "authenticator", "2-step verification",
        "verification code", "try another way", "验证您的身份", "辅助邮箱", "恢复邮箱",
        "验证器", "两步验证", "验证码",
    )) or any(term in visual_text for term in (
        "verify it’s you", "verify it's you", "verify your identity", "confirm your recovery email",
        "recovery email", "try another way", "verification code", "choose how you want to sign in",
    )) or (google_context and any(term in visual_text for term in
                                  ("verification", "verify", "recovery", "security check"))) or any(
        vision_flags.get(key, False) for key in (
            "identity_verification_cue", "try_another_way_visible", "recovery_email_option_visible",
            "recovery_phone_option_visible", "device_confirmation_option_visible",
            "authenticator_option_visible", "captcha_visible", "generic_google_error_visible"))
    if vision_flags.get("captcha_visible"):
        raise HumanRequired("Google presented a CAPTCHA for account security",
                            page="Google CAPTCHA", options=["complete_current_google_captcha"])
    if google_context and not tried_alternate and (
            "try another way" in visual_text or vision_flags.get("try_another_way_visible")
            or _has_try_another_way(client, source)):
        _click_google_try_another_way(run, client, action_id=action_id)
        time.sleep(2)
        return _resolve_google_verification(run, client, client.source(), account,
                                            action_id=action_id, tried_alternate=True)
    if not challenge:
        if google_context and vision_flags.get("oauth_consent_visible"):
            with run.step("Continue through the verified Google OAuth consent screen",
                          target="Google OAuth consent", metadata={"action_id": action_id,
                          "page_category": "oauth_consent", "page_text_recorded": False}):
                _click_next(client)
            return _wait_for_existing_google_result(client)
        if google_context and not any(term in visible_lower or term in visual_text for term in (
                "continue to vinted", "继续前往", "oauth consent", "授权 Vinted")):
            raise HumanRequired("Google authorization page could not be classified as a completed sign-in",
                page="Unclassified Google authorization checkpoint",
                options=["review_current_google_authorization_page"])
        with run.step("Classify Google authentication as requiring no extra verification",
                      target="Google authentication result",
                      metadata={"action_id": action_id, "branch": "no_additional_verification"}) as step_id:
            run.record_evidence(step_id, {"branch": "no_additional_verification",
                                          "page_category": _classify_auth_page(source)["page_category"],
                                          "page_text_recorded": False})
        return source

    with run.step("Classify Google's additional verification branch",
                  target="Google identity verification",
                  metadata={"action_id": action_id, "page_text_recorded": False}) as step_id:
        flags = _classify_auth_page(source)
        run.record_evidence(step_id, {"branch": "additional_verification",
                                      "recovery_email_option_visible": flags["recovery_email_option_visible"],
                                      "authenticator_option_visible": any(term in visible_lower for term in
                                          ("authenticator", "2-step verification", "verification code",
                                           "验证器", "两步验证", "验证码"))
                                      or vision_flags.get("authenticator_option_visible", False),
                                      "recovery_phone_option_visible": vision_flags.get(
                                          "recovery_phone_option_visible", False),
                                      "device_confirmation_option_visible": vision_flags.get(
                                          "device_confirmation_option_visible", False),
                                      "try_another_way_visible": "try another way" in visual_text
                                          or vision_flags.get("try_another_way_visible", False),
                                      "google_signin_rejected": vision_flags.get(
                                          "google_signin_rejected", False),
                                      "visual_identity_cue": vision_flags.get("identity_verification_cue", False),
                                      "visual_recovery_email_option": vision_flags.get(
                                          "recovery_email_option_visible", False),
                                      "page_text_recorded": False})

    recovery_cues = ("confirm your recovery email", "recovery email", "辅助邮箱", "辅助电子邮箱", "恢复邮箱")
    recovery_option = _google_option(client, source, recovery_cues)
    try:
        root = ET.fromstring(source)
        visible_google_fields = [node for node in root.iter()
            if node.tag in ("XCUIElementTypeTextField", "XCUIElementTypeSecureTextField")
            and node.get("visible") not in ("false", "0")
            and node.get("enabled") not in ("false", "0")]
    except ET.ParseError:
        visible_google_fields = []
    has_email_field = bool(visible_google_fields)
    vision_recovery_position = vision_flags.get("recovery_email_option_position")
    if (google_context and not recovery_option and not has_email_field
            and vision_flags.get("recovery_email_option_exact_count") == 1
            and isinstance(vision_recovery_position, dict)
            and all(isinstance(vision_recovery_position.get(axis), (int, float))
                    and 0 <= vision_recovery_position[axis] <= 1 for axis in ("x", "y"))):
        with run.step("Select the uniquely recognized Google recovery email method",
                      target="Google identity verification options",
                      metadata={"action_id": action_id, "choice": "recovery_email",
                                "locator": "apple_vision_unique_phrase",
                                "page_text_recorded": False}):
            client.tap_relative(vision_recovery_position["x"], vision_recovery_position["y"])
        time.sleep(1)
        source = client.source()
        lower = source.casefold()
        visual_text = _google_ocr_page_text(client)
        recovery_option = "selected_recovery_email_method"
        try:
            root = ET.fromstring(source)
            visible_google_fields = [node for node in root.iter()
                if node.tag in ("XCUIElementTypeTextField", "XCUIElementTypeSecureTextField")
                and node.get("visible") not in ("false", "0")
                and node.get("enabled") not in ("false", "0")]
        except ET.ParseError:
            visible_google_fields = []
        has_email_field = bool(visible_google_fields)
    if google_context and not recovery_option and not has_email_field and any(
            phrase in visual_text for phrase in ("confirm your recovery email", "recovery email")):
        position = _google_ocr_phrase_position(client, "Confirm your recovery email")
        if position:
            with run.step("Choose the selected row's Google recovery email method",
                          target="Google identity verification options",
                          metadata={"action_id": action_id, "choice": "recovery_email",
                                    "locator": "offline_ocr_exact_phrase",
                                    "screen_text_recorded": False}):
                client.tap_relative(*position)
            time.sleep(1)
            source = client.source()
            lower = source.casefold()
            visual_text = _google_ocr_page_text(client)
            recovery_option = "selected_recovery_email_method"
            try:
                root = ET.fromstring(source)
                visible_google_fields = [node for node in root.iter()
                    if node.tag in ("XCUIElementTypeTextField", "XCUIElementTypeSecureTextField")
                    and node.get("visible") not in ("false", "0")
                    and node.get("enabled") not in ("false", "0")]
            except ET.ParseError:
                visible_google_fields = []
            has_email_field = bool(visible_google_fields)
    if (google_context and recovery_option is None and not has_email_field
            and (any(term in visual_text for term in recovery_cues)
                 or vision_flags.get("recovery_email_option_visible", False))):
        raise HumanRequired("Google recovery email option was visible but not uniquely actionable",
                            page="Google identity verification options",
                            options=["review_available_verification_methods"])
    if recovery_option and recovery_option != "selected_recovery_email_method" and not has_email_field:
        with run.step("Choose Google recovery email verification",
                      target="Google identity verification options",
                      metadata={"action_id": action_id, "choice": "recovery_email"}):
            client.click(recovery_option)
        source = client.source()
    recovery_input_context = (has_email_field and any(
        term in _visible_accessibility_text(source) or term in visual_text for term in recovery_cues))
    if recovery_option == "selected_recovery_email_method" or recovery_option is not None or recovery_input_context:
        source = _complete_recovery_email(run, client, account, action_id=action_id)
        # If Google asks for a code sent to that mailbox, no mailbox access is
        # inferred from the address alone.
        recovered_visible = _visible_accessibility_text(source)
        if any(term in recovered_visible for term in ("verification code", "enter the code", "验证码")):
            raise HumanRequired("Google sent a code to the selected recovery mailbox",
                                page="Google recovery email code",
                                options=["account_holder_must_retrieve_recovery_email_code"])
        if any(term in recovered_visible for term in ("try another way", "authenticator", "2-step verification")):
            return _resolve_google_verification(run, client, source, account, action_id=action_id,
                                                tried_alternate=True)
        return source

    auth_cues = ("authenticator", "2-step verification", "verification code", "验证器", "两步验证", "验证码")
    auth_option = _google_option(client, source, auth_cues)
    if auth_option:
        with run.step("Choose Google authenticator verification",
                      target="Google identity verification options",
                      metadata={"action_id": action_id, "choice": "authenticator"}):
            client.click(auth_option)
        source = client.source()
        return _complete_authenticator(run, client, account, action_id=action_id)
    vision_auth_position = vision_flags.get("authenticator_option_position")
    if (google_context and vision_flags.get("authenticator_option_exact_count") == 1
            and isinstance(vision_auth_position, dict)
            and all(isinstance(vision_auth_position.get(axis), (int, float))
                    and 0 <= vision_auth_position[axis] <= 1 for axis in ("x", "y"))):
        with run.step("Select the uniquely recognized Google authenticator method",
                      target="Google identity verification options",
                      metadata={"action_id": action_id, "choice": "authenticator",
                                "locator": "apple_vision_unique_phrase",
                                "page_text_recorded": False}):
            client.tap_relative(vision_auth_position["x"], vision_auth_position["y"])
        return _complete_authenticator(run, client, account, action_id=action_id)
    if any(term in visible_lower for term in auth_cues):
        return _complete_authenticator(run, client, account, action_id=action_id)

    if (google_context and vision_flags.get("authenticator_option_visible")
            and vision_flags.get("authenticator_option_exact_count") != 1):
        raise HumanRequired("Google showed an authenticator method that could not be uniquely selected",
                            page="Google authenticator verification options",
                            options=["review_available_verification_methods"])

    if not tried_alternate and _has_try_another_way(client, source):
        _click_google_try_another_way(run, client, action_id=action_id)
        source = _wait_after_password(client, timeout=30, previous=source)
        return _resolve_google_verification(run, client, source, account, action_id=action_id)

    if vision_flags.get("generic_google_error_visible"):
        if vision_flags.get("google_browser_rejected"):
            raise HumanRequired("Google rejected the embedded browser for sign-in",
                page="Google secure-browser restriction", options=["review_google_sign_in_options"])
        if vision_flags.get("google_signin_rejected"):
            raise HumanRequired("Google rejected sign-in and exposed no supported recovery choice",
                page="Google sign-in rejection", options=["review_available_verification_methods"])
        retry_position = vision_flags.get("try_again_position")
        if (vision_flags.get("google_something_went_wrong") and not retried_google_error
                and vision_flags.get("try_again_exact_count") == 1
                and isinstance(retry_position, dict)
                and all(isinstance(retry_position.get(axis), (int, float))
                        and 0 <= retry_position[axis] <= 1 for axis in ("x", "y"))):
            with run.step("Retry the uniquely identified transient Google error",
                          target="Google retry control",
                          metadata={"action_id": action_id, "locator": "apple_vision_unique_phrase",
                                    "retry_count": 1, "page_text_recorded": False}):
                client.tap_relative(retry_position["x"], retry_position["y"])
            time.sleep(3)
            return _resolve_google_verification(run, client, client.source(), account,
                action_id=action_id, tried_alternate=tried_alternate,
                retried_google_error=True)
        page = ("Google temporary error" if vision_flags.get("google_something_went_wrong")
                or vision_flags.get("google_retry_later") else "Google authorization error")
        raise HumanRequired("Google displayed an error that could not be safely retried",
                            page=page, options=["review_current_google_error"])

    raise HumanRequired("Google requested an unsupported or holder-only verification method",
                        page="Google identity verification",
                        options=["review_available_verification_methods"])


def _verified_password_entry(run, client: WDAClient, password: str, *, recovery: bool = False,
                             action_id: str = "vinted.google_signup"):
    field = client.find_any([
        ("xpath", "//XCUIElementTypeSecureTextField"),
        ("xpath", "//XCUIElementTypeWebView//XCUIElementTypeSecureTextField"),
        ("xpath", "//XCUIElementTypeWebView//XCUIElementTypeTextField[contains(@label, 'password') or contains(@label, 'Password') or contains(@label, '密码') or @name='Passwd']"),
        ("xpath", "//XCUIElementTypeTextField[contains(@label, 'password') or contains(@label, 'Password') or contains(@label, '密码') or @name='Passwd']"),
    ], timeout=30)
    client.click(field)
    client.send_keys(field, password)
    with run.step("Verify password entry without saving its content", target="Google show-password control",
                  metadata={"action_id": action_id, "verification": "in-memory comparison"}):
        show = find_localized(client, 'show_password', timeout=5,
                              element_types=('XCUIElementTypeButton', 'XCUIElementTypeSwitch'))
        client.click(show)
        try:
            source = ET.fromstring(client.source())
            visible_values = [element.attrib.get("value", "")
                              for webview in source.iter("XCUIElementTypeWebView")
                              for element in webview.iter("XCUIElementTypeTextField")]
            if password not in visible_values:
                raise WDAError("Typed password did not match the authorized local credential")
        finally:
            client.click(show)


def _existing_google_account_rows(source: str):
    root = ET.fromstring(source)
    rows = []
    for element_type in ("XCUIElementTypeCell", "XCUIElementTypeButton"):
        for node in root.iter(element_type):
            if node.get("visible") in ("false", "0") or node.get("enabled") in ("false", "0"):
                continue
            labels = [node.get("label", ""), node.get("name", "")]
            labels.extend(value for child in node.iter()
                          for value in (child.get("label", ""), child.get("name", "")))
            if re.search(r"[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}", " ".join(labels), re.I):
                rows.append(element_type)
        if rows:
            return rows
    return rows


def _registration_buttons(client: WDAClient, source: str | None = None) -> list[str]:
    """Find only visible, enabled controls whose button label means registration."""
    source = source if source is not None else client.source()
    try:
        root = ET.fromstring(source)
    except ET.ParseError as exc:
        raise WDAError("Vinted registration controls were not readable") from exc
    cues = ("sign up", "sign-up", "signup", "register", "create account", "join now",
            "join vinted", "注册", "立即加入")
    matches = []
    for node in root.iter("XCUIElementTypeButton"):
        if node.get("visible") in ("false", "0") or node.get("enabled") in ("false", "0"):
            continue
        labels = [node.get("label", ""), node.get("name", "")]
        chosen = next((label for label in labels
                       if label and any(cue in label.casefold() for cue in cues)), None)
        if chosen:
            matches.append(chosen)
    if len(matches) > 1:
        raise HumanRequired("Vinted exposed multiple registration choices",
                            page="Vinted registration entry",
                            options=["select_the_intended_registration_method"])
    if not matches:
        return []
    label = matches[0]
    literal = _xpath_literal(label)
    return [client.find("xpath", f"//XCUIElementTypeButton[@label={literal} or @name={literal}]", timeout=3)]


def _wait_for_existing_google_result(client: WDAClient, timeout: float = 45) -> str:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        source = client.source()
        lower = source.lower()
        if any(term in lower for term in (
            "home_tab", "profile_tab", "authorization_options_view",
            "continue to vinted", "terms of service", "terms and conditions",
            "verify your identity", "verify it’s you", "verify it's you",
            "try another way", "recovery email", "check your phone",
            "couldn’t sign you in", "couldn't sign you in", "wrong password",
            "choose an account", "select an account",
        )) or "XCUIElementTypeSecureTextField" in source:
            return source
        time.sleep(0.5)
    raise WDAError("Google sign-in did not reach a recognizable result before timeout")


def set_vinted_password_for_task4(run, client: WDAClient, *, account_index: int,
                                  account_row: int, action_id: str,
                                  resources: WorkflowResources) -> dict:
    """Run the measured Task 4 Settings > Security > Password sequence."""
    if account_row < resources.tencent_first_data_row or account_row > 30:
        raise HumanRequired("Task 4 requires an explicitly selected workbook row",
                            page="Task 4 account selection", options=["select_account_row"])
    workbook_path = Path(resources.tencent_local_workbook_path).expanduser()
    password_column = resources.tencent_store_password_column
    number_column = resources.tencent_device_number_column

    def swipe_up():
        rect = client.request("GET", client._session_path("/window/rect")).get("value", {})
        width, height = rect.get("width"), rect.get("height")
        if not isinstance(width, (int, float)) or not isinstance(height, (int, float)):
            raise WDAError("WDA did not return screen dimensions for Settings scroll")
        client.request("POST", client._session_path("/actions"), {"actions": [{
            "type": "pointer", "id": "touch", "parameters": {"pointerType": "touch"},
            "actions": [{"type": "pointerMove", "duration": 0,
                         "x": round(width * 0.5), "y": round(height * 0.78)},
                        {"type": "pointerDown", "button": 0},
                        {"type": "pause", "duration": 150},
                        {"type": "pointerMove", "duration": 650,
                         "x": round(width * 0.5), "y": round(height * 0.30)},
                        {"type": "pointerUp", "button": 0}],
        }]})

    def visible_button(labels, target, timeout=12, scroll=False):
        deadline = time.monotonic() + timeout
        scrolls = 0
        while time.monotonic() < deadline:
            root = ET.fromstring(client.source())
            found = []
            for node in root.iter():
                if node.tag not in ("XCUIElementTypeButton", "XCUIElementTypeCell"):
                    continue
                if node.get("visible") in ("false", "0"):
                    continue
                label = (node.get("label") or node.get("name") or "").strip()
                if any(label.casefold() == value.casefold() for value in labels):
                    found.append((node.tag, label))
            found = list(dict.fromkeys(found))
            if len(found) == 1:
                tag, label = found[0]
                locator = f"//{tag}[@label={_xpath_literal(label)} or @name={_xpath_literal(label)}]"
                return client.find("xpath", locator, timeout=2)
            if len(found) > 1:
                raise HumanRequired(f"{target} was ambiguous", page=target,
                                    options=["review_current_vinted_page"])
            if scroll and scrolls < 4:
                swipe_up()
                scrolls += 1
            time.sleep(0.4)
        raise HumanRequired(f"{target} was not visible", page=target,
                            options=["review_current_vinted_page"])

    def click_named(labels, target, scroll=False):
        control = visible_button(labels, target, timeout=8 if scroll else 3, scroll=scroll)
        client.click(control)

    with run.step("Verify selected Task 4 account and increment source",
                  target=f"local workbook row {account_row}",
                  metadata={"action_id": action_id, "password_value_recorded": False,
                            "number_value_recorded": False}):
        rows = _read_xlsx_sheet(workbook_path, resources.tencent_sheet_name)
        row_values = rows.get(account_row, {})
        store_name = row_values.get(resources.tencent_store_name_column, "").strip()
        old_store_password = row_values.get(password_column, "").strip()
        if not store_name or not old_store_password:
            raise HumanRequired("Task 4 row must already contain the registered shop name and password",
                                page="Task 4 workbook precondition", options=["review_selected_row"])
        number_header_row = resources.tencent_first_data_row - 1
        if rows.get(number_header_row, {}).get(number_column, "").strip() != resources.tencent_device_number_field:
            raise HumanRequired("Task 4 AD/phone-number header differs from the configured mapping",
                                page="Task 4 workbook precondition", options=["review_number_header"])
        current_number = row_values.get(number_column, "").strip()
        previous_row = None
        for candidate_row in range(account_row - 1, resources.tencent_first_data_row - 1, -1):
            previous_number = rows.get(candidate_row, {}).get(number_column, "").strip()
            if previous_number:
                previous_row = candidate_row
                try:
                    next_number = increment_trailing_number(previous_number)
                except ValueError as exc:
                    raise HumanRequired(str(exc), page="Task 4 number precondition",
                                        options=["review_previous_number"]) from exc
                break
        if previous_row is None:
            raise HumanRequired("No earlier AD/phone number is available for increment",
                                page="Task 4 number precondition", options=["review_previous_number"])
        if current_number not in {"", next_number}:
            raise HumanRequired("Task 4 number target contains a conflicting value",
                                page="Task 4 number precondition", options=["review_selected_row"])

    with run.step("Open Vinted Profile settings", target="Vinted Profile tab",
                  metadata={"action_id": action_id}):
        click_named(("Profile", "个人主页", "个人资料"), "Vinted Profile tab")
        click_named(("Settings", "设置"), "Vinted Settings", scroll=True)
        click_named(("Security", "安全"), "Vinted Security settings")
        click_named(("Password", "密码"), "Vinted Password settings")

    alphabet = string.ascii_letters + string.digits + "!@#$%^&*"
    chars = [secrets.choice(string.ascii_letters), secrets.choice(string.digits),
             secrets.choice("!@#$%^&*")]
    chars.extend(secrets.choice(alphabet) for _ in range(5))
    secrets.SystemRandom().shuffle(chars)
    store_password = "".join(chars)

    with run.step("Generate and copy the Task 4 shop password",
                  target="local clipboard", metadata={"length": 8,
                  "contains_letters_digits_special": True, "password_value_recorded": False}):
        subprocess.run(["pbcopy"], input=store_password.encode(), check=True)

    with run.step("Enter and submit new Vinted shop password",
                  target="Vinted Password form", metadata={"field_count": 2,
                  "password_value_recorded": False}) as step_id:
        root = ET.fromstring(client.source())
        fields = [node for node in root.iter("XCUIElementTypeSecureTextField")
                  if node.get("visible") not in ("false", "0")]
        if len(fields) != 2:
            raise HumanRequired("Vinted Password form did not expose exactly two secure fields",
                                page="Vinted Password form", options=["review_password_form"])
        for index, node in enumerate(fields, 1):
            label = node.get("label") or node.get("name")
            locator = (f"//XCUIElementTypeSecureTextField[@label={_xpath_literal(label)} or "
                       f"@name={_xpath_literal(label)}]") if label else (
                           f"(//XCUIElementTypeSecureTextField)[{index}]")
            field = client.find("xpath", locator, timeout=3)
            client.click(field)
            client.send_keys(field, store_password)
        click_named(("Change password", "修改密码", "更改密码"), "Change password")
        deadline = time.monotonic() + 18
        confirmed = False
        while time.monotonic() < deadline:
            source = client.source().casefold()
            has_password_form = "xcuielementtypesecuretextfield" in source
            on_security = "security" in source or "安全" in source
            success_message = any(value in source for value in (
                "password changed", "password updated", "密码修改成功", "密码已更新"))
            if success_message or (not has_password_form and on_security):
                confirmed = True
                break
            if any(value in source for value in ("passwords do not match", "密码不一致", "设置失败")):
                break
            time.sleep(0.5)
        if not confirmed:
            raise HumanRequired("Vinted did not return to verified Security state after password submit",
                                page="Vinted Password result", options=["review_password_update_status"])
        run.record_evidence(step_id, {"password_change_verified": True,
                                      "password_value_recorded": False})

    with run.step("Write the changed password to the selected workbook row",
                  target=f"{resources.tencent_store_password_column}{account_row}",
                  metadata={"action_id": action_id, "password_value_recorded": False}) as step_id:
        try:
            result = update_store_record(
                document_name=resources.tencent_doc_name, account_index=account_index,
                account_row=account_row, store_password=store_password,
                expected_store_password=old_store_password)
        except TencentDocsReviewRequired as exc:
            raise HumanRequired(str(exc), page="Task 4 password writeback",
                                options=["review_target_workbook_or_cells"]) from exc
        run.record_evidence(step_id, {"password_cell": result["password_cell"],
                                      "writeback_verified": result["verified"],
                                      "password_value_recorded": False})

    with run.step("Increment AD/phone number after password writeback",
                  target=f"{number_column}{account_row}",
                  metadata={"action_id": action_id, "increment": 1,
                            "source_row": previous_row,
                            "number_value_recorded": False}) as step_id:
        try:
            number_result = update_store_record(
                document_name=resources.tencent_doc_name, account_index=account_index,
                account_row=account_row, device_number=next_number,
                expected_device_number=current_number)
        except TencentDocsReviewRequired as exc:
            raise HumanRequired(str(exc), page="Task 4 number writeback",
                                options=["review_target_workbook_or_cells"]) from exc
        run.record_evidence(step_id, {"cell": number_result["device_number_cell"],
                                      "writeback_verified": number_result["verified"],
                                      "number_value_recorded": False})
    return {"action_id": action_id, "strategy_id": "vinted-password-number-v2",
            "result": "vinted_password_and_number_verified",
            "document_row_updated": True, "device_number_incremented": True}


def _complete_vinted_registration(run, client: WDAClient, *, store_password: str | None,
                                  account_index: int, action_id: str,
                                  account_row: int | None = None,
                                  accept_terms_authorized: bool = False) -> dict:
    """Finish only recognizable Vinted registration pages; unknown screens stop safely."""
    suggested_username = None

    # Vinted suggests a username on the registration form. Preserve it verbatim;
    # never invent a replacement or record the suggested value.
    with run.step("Use Vinted's suggested username", target="Vinted username registration form",
                  metadata={"action_id": action_id, "suggested_value_recorded": False}) as step_id:
        source = client.source()
        _stop_at_human_verification(run, client, source, action_id=action_id)
        if (not _is_google_auth_surface(client, source) and any(term in source.lower() for term in (
                "terms of service", "terms and conditions", "服务条款", "同意服务条款"))):
            if not _accept_user_authorized_terms(run, client, action_id=action_id,
                                                 authorized=accept_terms_authorized):
                raise HumanRequired("Vinted legal terms control could not be verified",
                                    page="Vinted legal terms")
            source = client.source()
        try:
            root = ET.fromstring(source)
            username_nodes = [node for node in root.iter("XCUIElementTypeTextField")
                              if node.get("visible") not in ("false", "0")
                              and any(token in (node.get(key, "") or "").casefold()
                                      for key in ("label", "name")
                                      for token in ("username", "用户名", "昵称"))]
            if len(username_nodes) > 1:
                raise HumanRequired("Vinted exposed ambiguous username fields",
                                    page="Vinted username registration")
            if not username_nodes:
                raise WDAError("No uniquely identified username field")
            node = username_nodes[0]
            label = node.get("label") or node.get("name")
            username = client.find("xpath", f"//XCUIElementTypeTextField[@label={_xpath_literal(label)} or @name={_xpath_literal(label)}]", timeout=2)
        except HumanRequired:
            raise
        except WDAError:
            run.record_evidence(step_id, {"username_form_present": False,
                                          "page_category": "not_username_form"})
        else:
            suggested = client.attribute(username, "value").strip()
            if not suggested:
                raise HumanRequired("Vinted did not provide a suggested username",
                                    page="Vinted username registration")
            run.record_evidence(step_id, {"username_form_present": True,
                                          "suggestion_preserved": True,
                                          "suggested_value_recorded": False})
            suggested_username = suggested
            try:
                submit = find_localized(client, "continue", timeout=2)
            except WDAError:
                try:
                    submit = find_localized(client, "next", timeout=2)
                except WDAError as exc:
                    raise HumanRequired("Vinted username suggestion needs a recognizable Continue action",
                                        page="Vinted username registration") from exc
            client.click(submit)

    # Password is deliberately absent from the signup form; set it only after
    # registration is complete, from the account information screen.
    with run.step("Defer Vinted password maintenance to independent Task 4",
                  target="Vinted registration flow",
                  metadata={"action_id": action_id, "password_changed_in_task3": False,
                            "password_change_task": "vinted.password_number"}) as step_id:
        run.record_evidence(step_id, {"signup_password_entry_skipped": True,
                                      "password_maintenance_deferred": True})

    # Handle only non-committal welcome steps and notification permission.
    for _ in range(6):
        source = client.source()
        _stop_at_human_verification(run, client, source, action_id=action_id)
        lower = source.lower()
        if (not _is_google_auth_surface(client, source) and any(term in lower for term in (
                "terms of service", "terms and conditions", "agree to the terms",
                "服务条款", "同意服务条款"))):
            if not _accept_user_authorized_terms(run, client, action_id=action_id,
                                                 authorized=accept_terms_authorized):
                raise HumanRequired("Vinted legal terms control could not be verified",
                                    page="Vinted legal terms")
            continue
        if any(term in lower for term in ("home_tab", "profile_tab")):
            if not suggested_username:
                raise HumanRequired("Vinted account home appeared without a verified suggested username",
                                    page="Vinted registration identity",
                                    options=["review_tencent_docs_row_mapping"])
            resources = WorkflowResources()
            with run.step("Write the suggested username to the mapped local workbook row",
                          target=Path(resources.tencent_local_workbook_path).expanduser().name,
                          metadata={"action_id": action_id,
                                    "sheet": resources.tencent_sheet_name,
                                    "account_index": account_index,
                                    "store_name_field": resources.tencent_store_name_field,
                                    "secret_values_recorded": False}) as step_id:
                try:
                    sheet_result = update_store_record(
                        document_name=resources.tencent_doc_name,
                        account_index=account_index,
                        store_name=suggested_username,
                        account_row=account_row,
                    )
                except TencentDocsReviewRequired as exc:
                    raise HumanRequired(str(exc), page="Tencent Docs store row update",
                                        options=["review_target_workbook_or_cells"]) from exc
                run.record_evidence(step_id, sheet_result)
            return {"action_id": action_id,
                    "strategy_id": "vinted-google-oauth-register-v19",
                    "result": "vinted_registration_and_username_verified",
                    "username_source": "vinted_page_suggestion",
                    "document_row_updated": True,
                    "password_maintenance": "vinted.password_number"}


        try:
            deny = client.find_any([
                ("accessibility id", "Don't Allow"), ("accessibility id", "不允许"),
                ("xpath", "//XCUIElementTypeButton[@label=\"Don't Allow\" or @label='不允许']"),
            ], timeout=1)
        except WDAError:
            deny = None
        if deny:
            with run.step("Dismiss optional notification permission", target="iOS notification permission",
                          metadata={"action_id": action_id, "choice": "deny_optional_notifications"}):
                client.click(deny)
            continue
        try:
            next_step = find_localized(client, "continue", timeout=1)
        except WDAError:
            try:
                next_step = find_localized(client, "next", timeout=1)
            except WDAError:
                next_step = None
        if next_step and any(term in lower for term in ("welcome", "onboarding", "get started",
                                                         "personalize", "welcome_view", "新手", "欢迎")):
            with run.step("Advance the non-legal Vinted onboarding step", target="Vinted onboarding",
                          metadata={"action_id": action_id, "choice": "continue_onboarding"}):
                client.click(next_step)
            continue
        break
    raise HumanRequired("Vinted registration did not reach a verified account home",
                        page="Vinted registration result",
                        options=["review_current_registration_page"])


def _accept_user_authorized_terms(run, client: WDAClient, *, action_id: str,
                                 authorized: bool = False) -> bool:
    """Accept a Vinted legal agreement only when the current page and control are unique."""
    source = client.source()
    lower = source.casefold()
    if _is_google_auth_surface(client, source):
        return False
    legal_page = any(term in lower for term in (
        "agree to the terms", "i agree", "accept terms", "terms of service",
        "terms and conditions", "服务条款", "同意条款", "同意服务条款",
    )) and any(term in lower for term in (
        "create account", "sign up", "agree", "accept", "注册", "同意",
    ))
    if not legal_page:
        return False
    if not authorized:
        return False
    root = ET.fromstring(source)
    candidates = []
    for node in root.iter():
        if node.tag not in {"XCUIElementTypeButton", "XCUIElementTypeSwitch",
                            "XCUIElementTypeCheckbox", "XCUIElementTypeOther"}:
            continue
        if node.get("visible") in ("false", "0") or node.get("enabled") in ("false", "0"):
            continue
        label = " ".join((node.get("label", ""), node.get("name", ""))).casefold()
        if any(term in label for term in (
            "i agree", "agree to the terms", "accept terms", "同意条款", "同意服务条款",
        )):
            candidates.append(node)
    if len(candidates) != 1:
        raise HumanRequired("Vinted legal agreement did not expose one unique acceptance control",
                            page="Vinted legal terms", options=["review_legal_acceptance_control"])
    node = candidates[0]
    label = node.get("label") or node.get("name")
    if not label:
        raise HumanRequired("Vinted legal agreement control has no semantic label",
                            page="Vinted legal terms", options=["review_legal_acceptance_control"])
    literal = _xpath_literal(label)
    element = client.find("xpath", f"//{node.tag}[@label={literal} or @name={literal}]", timeout=3)
    with run.step("Accept Vinted legal terms with the user's action-time authorization",
                  target="Vinted terms acceptance control",
                  metadata={"action_id": action_id, "user_authorized": True,
                            "unique_control_count": 1, "control_label_recorded": False,
                            "legal_terms_accepted": True}):
        client.click(element)
    if node.tag != "XCUIElementTypeButton":
        try:
            proceed = find_localized(client, "continue", timeout=3)
        except WDAError:
            try:
                proceed = find_localized(client, "next", timeout=3)
            except WDAError as exc:
                raise HumanRequired("Vinted terms were accepted but no unique continuation control appeared",
                                    page="Vinted legal terms") from exc
        with run.step("Continue after accepting Vinted legal terms", target="Vinted registration",
                      metadata={"action_id": action_id, "user_authorized": True}):
            client.click(proceed)
    return True


def _run_existing_google_session(run, client: WDAClient, action_id: str) -> dict:
    with run.step("Inspect and select the existing Google account", target="Google account chooser",
                  metadata={"action_id": action_id,
                            "credential_source": "existing_signed_in_account",
                            "account_identifier_recorded": False}) as step_id:
        source = client.source()
        try:
            rows = _existing_google_account_rows(source)
        except ET.ParseError as exc:
            raise WDAError("Google account chooser was not readable") from exc
        chooser_visible = any(term in source.lower() for term in (
            "choose an account", "select an account", "选择账号", "选择账户",
        ))
        run.record_evidence(step_id, {
            "existing_account_rows": len(rows),
            "account_identifier_recorded": False,
            "account_selected": len(rows) == 1,
        })
        if len(rows) > 1:
            raise HumanRequired("Google presented multiple signed-in accounts",
                                page="Google account chooser",
                                options=["select_the_intended_account"])
        if len(rows) == 0 and chooser_visible:
            raise HumanRequired("Google account chooser did not expose a selectable signed-in account",
                                page="Google account chooser",
                                options=["select_the_intended_account"])
        if len(rows) == 1:
            element_type = rows[0]
            locator = f"//{element_type}[contains(@label, '@') or .//*[contains(@label, '@')]]"
            client.click(client.find("xpath", locator, timeout=5))
        elif "XCUIElementTypeTextField" in source:
            raise HumanRequired("Google requires account credentials instead of an existing signed-in session",
                                page="Google account sign-in",
                                options=["use_an_existing_signed_in_account"])

    with run.step("Wait for the existing Google session result", target="Google authentication",
                  metadata={"action_id": action_id,
                            "password_or_account_input_submitted": False}):
        source = _wait_for_existing_google_result(client)

    if "XCUIElementTypeSecureTextField" in source:
        raise HumanRequired("Google requires the account password again",
                            page="Google password challenge",
                            options=["account_holder_reauthentication"])
    if has_localized(source, 'try_another_way'):
        options = []
        with run.step("Inspect Google alternate verification choices",
                      target="Google identity verification options",
                      metadata={"action_id": action_id,
                                "choice": "Try another way"}) as step_id:
            client.click(find_localized(client, 'try_another_way', timeout=5))
            source = _wait_for_existing_google_result(client)
            for label, terms in {
                "recovery_email": ("recovery email", "辅助邮箱", "辅助邮箱地址"),
                "recovery_phone": ("phone", "电话号码", "短信"),
                "device_confirmation": ("iPhone", "设备", "QR", "二维码"),
            }.items():
                if any(term in source for term in terms):
                    options.append(label)
            run.record_evidence(step_id, {"available_option_categories": options,
                                          "secret_values_recorded": False})
        raise HumanRequired("Google requires account-holder verification",
                            page="Google identity verification", options=options)

    if "continue to vinted" in source.lower() or "继续前往" in source:
        with run.step("Authorize the existing Google account for Vinted",
                      target="Google OAuth consent",
                      metadata={"action_id": action_id,
                                "choice": "continue_to_vinted"}):
            try:
                continue_button = find_localized(client, "continue", timeout=5)
            except WDAError as exc:
                raise HumanRequired("Google OAuth consent needs a uniquely identified Continue button",
                                    page="Google authorization",
                                    options=["review_google_consent"]) from exc
            client.click(continue_button)
        with run.step("Wait for Vinted after Google authorization", target="Vinted login result",
                      metadata={"action_id": action_id}):
            source = _wait_for_existing_google_result(client)

    if has_localized(source, 'terms_of_service') or any(term in source for term in (
        "Terms of Service", "Terms and Conditions", "服务条款", "agree to the terms",
    )):
        raise HumanRequired("Vinted account creation requires action-time legal-term confirmation",
                            page="Vinted terms and account creation")
    if has_localized(source, 'verify_identity') or has_localized(source, 'recovery_email') or any(
            term in source.lower() for term in ("verify", "验证", "recovery", "恢复", "couldn’t sign you in",
                                                "couldn't sign you in")):
        raise HumanRequired("Google requires account-holder verification",
                            page="Google identity verification")
    lower = source.lower()
    if any(term in lower for term in ("home_tab", "profile_tab")):
        return {"action_id": action_id, "strategy_id": "vinted-google-oauth-v2",
                "result": "vinted_login_verified", "legal_terms_accepted": False,
                "google_account_source": "existing_signed_in_account"}
    if "authorization_options_view" in lower:
        raise WDAError("Google OAuth returned to Vinted without completing login")
    raise WDAError("Google authentication did not establish a verified Vinted login")


def run(run, client: WDAClient, *, account_index: int = 1, account=None,
        use_existing_google_account: bool = False, intent: str = "login",
        store_password: str | None = None,
        google_account_source: str = "temporary-file",
        resume_registration: bool = False,
        accept_terms_authorized: bool = False) -> dict:
    if intent not in {"login", "register"}:
        raise ValueError("intent must be login or register")
    if intent == "register" and use_existing_google_account:
        raise ValueError("Registration requires the explicitly selected Google account flow")
    if resume_registration and intent != "register":
        raise ValueError("Registration resume is valid only for vinted.google_register")
    if google_account_source not in {"temporary-file", "preliminary-keychain", "local-workbook", "tencent-docs"}:
        raise ValueError("Unsupported Google credential source")
    action_id = "vinted.google_register" if intent == "register" else "vinted.google_signup"
    target_account_index = account_index
    credential_source_label = ("configured_local_workbook"
        if google_account_source in {"local-workbook", "tencent-docs"} else google_account_source)
    resources = WorkflowResources()
    # A caller may supply a short-lived credential object from an approved live
    # source. It stays in process memory and is never serialized by this action.
    if account is None and not use_existing_google_account:
        with run.step("Load the authorized Google test account",
                      target=(Path(resources.tencent_local_workbook_path).expanduser().name
                              if credential_source_label == "configured_local_workbook"
                              else credential_source_label),
                      metadata={"action_id": action_id, "account_index": account_index,
                                "credential_source": credential_source_label,
                                "credential_values_recorded": False}):
            if google_account_source == "preliminary-keychain":
                account = load_preliminary_google_account()
            elif google_account_source in {"local-workbook", "tencent-docs"}:
                account = load_registration_account_from_local_workbook(account_index)
                target_account_index = (account.sheet_row - WorkflowResources().tencent_first_data_row + 1
                                        if account.sheet_row is not None else account_index)
            else:
                account = load_temporary_account(account_index)
    with run.step("Check for first-launch wireless data permission", target="Vinted startup",
                  metadata={"action_id": action_id}) as permission_step:
        source = client.source()
        if not any(term in source for term in ("I already have an account", "Log in", "Sign in", "登录")):
            sheet = _detect_install_sheet(client, allow_fallback=True,
                                          fallback_modes=('wireless_permission',))
            permission = sheet.get("state") == "wireless_permission"
            run.record_evidence(permission_step, {"wireless_permission_detected": permission,
                                                  "engine": sheet.get('engine', 'vision')})
            if permission:
                with run.step("Allow WLAN and Mobile for Vinted", target="iOS wireless data prompt",
                              metadata={"choice": "WLAN & Mobile"}):
                    client.tap_relative(float(sheet["x"]), float(sheet["y"]))
    resume_google_password = False
    if intent == "register":
        resume_google_signin = False
        if resume_registration:
            checkpoint = client.source()
            if _is_google_auth_surface(client, checkpoint):
                with run.step("Inspect the active Google authorization checkpoint",
                              target="Google authorization checkpoint",
                              metadata={"action_id": action_id,
                                        "authorized_google_account_source": credential_source_label,
                                        "page_text_recorded": False}) as step_id:
                    flags = _classify_auth_page(checkpoint)
                    visual = ""
                    vision_flags = _google_vision_page_flags(client)
                    visual = _google_ocr_page_text(client)
                    if vision_flags.get("captcha_visible"):
                        flags["page_category"] = "google_captcha"
                    elif vision_flags.get("email_entry_visible"):
                        flags["page_category"] = "google_email_entry"
                    elif vision_flags.get("password_entry_visible"):
                        flags["page_category"] = "google_password_entry"
                    elif flags["page_category"] == "other_recognized_or_unknown":
                        if any(term in visual for term in ("verify", "verification", "recovery")):
                            flags["page_category"] = "google_identity_verification"
                            flags["identity_verification_visible"] = True
                        else:
                            if vision_flags.get("generic_google_error_visible"):
                                flags["page_category"] = "google_signin_error"
                            elif any(vision_flags.get(key, False) for key in (
                                    "identity_verification_cue", "try_another_way_visible",
                                    "recovery_email_option_visible", "recovery_phone_option_visible",
                                    "device_confirmation_option_visible", "authenticator_option_visible",
                                    "account_chooser_visible", "oauth_consent_visible")):
                                flags["page_category"] = "google_identity_verification"
                                flags["identity_verification_visible"] = True
                            if vision_flags.get("try_another_way_visible"):
                                flags["try_another_way_visible"] = True
                            if vision_flags.get("recovery_email_option_visible"):
                                flags["recovery_email_option_visible"] = True
                    visual_cue = any(term in visual.casefold()
                        for term in ("verify", "verification", "recovery", "security check"))
                    run.record_evidence(step_id, {"page_category": flags["page_category"],
                        "google_auth_surface": True,
                        "visual_verification_cue_detected": visual_cue,
                        "vision_engine": vision_flags.get("engine", "not_needed"),
                        "vision_recognized_line_count": vision_flags.get("recognized_line_count", 0),
                        "vision_try_another_way_visible": vision_flags.get("try_another_way_visible", False),
                        "vision_captcha_visible": vision_flags.get("captcha_visible", False),
                        "vision_account_chooser_visible": vision_flags.get("account_chooser_visible", False),
                        "vision_email_entry_visible": vision_flags.get("email_entry_visible", False),
                        "vision_password_entry_visible": vision_flags.get("password_entry_visible", False),
                        "vision_oauth_consent_visible": vision_flags.get("oauth_consent_visible", False),
                        "vision_generic_google_error_visible": vision_flags.get(
                            "generic_google_error_visible", False),
                        "vision_something_went_wrong": vision_flags.get("google_something_went_wrong", False),
                        "vision_signin_rejected": vision_flags.get("google_signin_rejected", False),
                        "vision_browser_rejected": vision_flags.get("google_browser_rejected", False),
                        "vision_retry_later": vision_flags.get("google_retry_later", False),
                        "vision_unique_try_again_count": vision_flags.get("try_again_exact_count", 0),
                        "vision_recovery_email_option_visible": vision_flags.get(
                            "recovery_email_option_visible", False),
                        "vision_unique_recovery_email_option_count": vision_flags.get(
                            "recovery_email_option_exact_count", 0),
                        "vision_authenticator_option_visible": vision_flags.get(
                            "authenticator_option_visible", False),
                        "vision_unique_authenticator_option_count": vision_flags.get(
                            "authenticator_option_exact_count", 0),
                        "resume_at_credential_form": flags["page_category"] in {
                            "google_email_entry", "google_password_entry"},
                        "vision_device_confirmation_option_visible": vision_flags.get(
                            "device_confirmation_option_visible", False),
                        "identity_verification_visible": flags["identity_verification_visible"],
                        "page_text_recorded": False})
                if flags["page_category"] in {"google_email_entry", "google_password_entry"}:
                    resume_google_signin = True
                    resume_google_password = flags["page_category"] == "google_password_entry"
                else:
                    checkpoint = _resolve_google_verification(run, client, checkpoint, account,
                                                              action_id=action_id,
                                                              vision_flags=vision_flags)
                    if ("continue to vinted" in checkpoint.casefold() or "继续前往" in checkpoint
                            or vision_flags.get("oauth_consent_visible")):
                        with run.step("Approve Google OAuth consent for Vinted",
                                      target="Google OAuth consent",
                                      metadata={"action_id": action_id, "choice": "continue_to_vinted"}):
                            _click_next(client)
                        checkpoint = _wait_for_existing_google_result(client)
                    if _is_google_auth_surface(client, checkpoint):
                        raise HumanRequired("Google authorization remains on an unclassified authentication checkpoint",
                            page="Unclassified Google authorization checkpoint",
                            options=["review_current_google_authorization_page"])
                    terms_accepted = _accept_user_authorized_terms(run, client,
                        action_id=action_id, authorized=accept_terms_authorized)
                    with run.step("Resume Vinted registration after Google verification",
                                  target=VINTED_BUNDLE_ID,
                                  metadata={"action_id": action_id,
                                            "google_credentials_reentered": False,
                                            "legal_terms_accepted": terms_accepted}):
                        pass
                    return _complete_vinted_registration(run, client, store_password=store_password,
                        account_index=target_account_index,
                        account_row=account.sheet_row if account else None,
                        action_id=action_id,
                        accept_terms_authorized=accept_terms_authorized)
            with run.step("Inspect the current Vinted registration checkpoint",
                          target=VINTED_BUNDLE_ID,
                          metadata={"action_id": action_id,
                                    "resume_from_previous_blocked_run": True,
                                    "google_credentials_values_recorded": False}) as step_id:
                source = client.source()
                _stop_at_human_verification(run, client, source, action_id=action_id)
                flags = _classify_auth_page(source)
                run.record_evidence(step_id, flags)
                if flags["terms_page_visible"]:
                    raise HumanRequired("Vinted legal terms still require action-time confirmation",
                                        page="Vinted legal terms")
                if flags["identity_verification_visible"] or flags["try_another_way_visible"]:
                    raise HumanRequired("Google account-holder verification remains active",
                                        page="Google identity verification",
                                        options=["use_an_authorized_verification_method"])
                try:
                    client.find("xpath", "//XCUIElementTypeWebView//XCUIElementTypeTextField", timeout=1)
                    resume_google_signin = "accounts.google.com" in source.casefold()
                except WDAError:
                    pass
                if not (resume_google_signin or flags["vinted_registration_form_visible"] or
                        flags["vinted_home_visible"] or
                        any(term in source.casefold() for term in
                            ("onboarding", "get started", "welcome", "新手", "欢迎"))):
                    raise HumanRequired("The current page is not a recognized registration checkpoint",
                                        page="Vinted registration resume",
                                        options=["review_current_registration_page"])
            if not resume_google_signin:
                return _complete_vinted_registration(run, client, store_password=store_password,
                                                      account_index=target_account_index,
                                                      account_row=account.sheet_row if account else None,
                                                      action_id=action_id,
                                                      accept_terms_authorized=accept_terms_authorized)
        if not resume_google_signin:
          with run.step("Choose Vinted registration (not login)", target=VINTED_BUNDLE_ID,
                      metadata={"action_id": "vinted.google_register",
                                "choice": "register"}) as step_id:
            source = client.source()
            if has_localized(source, "sign_up"):
                client.click(find_localized(client, "sign_up", timeout=8))
                run.record_evidence(step_id, {"registration_entry": "explicit_sign_up"})
            elif "welcome_view" in source:
                matches = _registration_buttons(client, source)
                if len(matches) != 1:
                    raise HumanRequired(
                        "Vinted welcome screen did not expose one unique registration control",
                        page="Vinted registration entry",
                        options=["select_sign_up"],
                    )
                client.click(matches[0])
                run.record_evidence(step_id, {
                    "registration_entry": "unique_registration_button_on_welcome",
                    "login_selected": False,
                    "registration_control_count": 1,
                })
            else:
                raise HumanRequired(
                    "Vinted did not expose a recognizable registration entry",
                    page="Vinted registration entry",
                    options=["select_sign_up"],
                )
    else:
        with run.step("Choose existing-account Vinted login", target=VINTED_BUNDLE_ID,
                      metadata={"action_id": action_id, "choice": "login"}):
            signup = find_localized(client, 'sign_in', timeout=45)
            client.click(signup)

    google = None
    if intent == "register" and resume_registration and resume_google_signin:
        google = "already-selected-google-sign-in"
    if google is not None:
        run.step("Resume the active Google registration sign-in page", target="Google sign-in",
                 metadata={"action_id": action_id, "resume_without_reentering_registration_choice": True})
    else:
      with run.step("Inspect Google authentication choice for Vinted registration" if intent == "register"
                  else "Inspect Google authentication choice for Vinted login",
                  target="Vinted authorization options",
                  metadata={"action_id": action_id, "method": "Google OAuth",
                            "choice": "register" if intent == "register" else "existing_account_login"}) as step_id:
        try:
            google = client.find_any([
                ("accessibility id", "Continue with Google"), ("accessibility id", "使用 Google 继续"),
                ("xpath", "//XCUIElementTypeButton[contains(@label, 'Continue with Google') or contains(@label, 'Google')]")
            ], timeout=10)
        except WDAError:
            source = client.source()
            root = ET.fromstring(source)
            run.record_evidence(step_id, {
                "google_method_visible": "google" in source.lower() or "谷歌" in source,
                "registration_button_visible": has_localized(source, "sign_up"),
                "login_button_visible": has_localized(source, "sign_in"),
                "home_navigation_visible": any(term in source.lower()
                                               for term in ("home_tab", "profile_tab")),
                "button_count": sum(1 for node in root.iter("XCUIElementTypeButton")),
                "screen_text_recorded": False,
            })
    if google is None:
        raise HumanRequired(
            "Vinted did not expose a uniquely identified Google authentication option",
            page="Vinted Google registration options" if intent == "register"
            else "Vinted Google login options",
            options=["select_google_registration" if intent == "register"
                     else "select_google_login"],
        )
    if google != "already-selected-google-sign-in":
      with run.step("Select Google as the Vinted registration method" if intent == "register"
                  else "Select Google as the Vinted login method",
                  target="Vinted authorization options",
                  metadata={"action_id": action_id, "method": "Google OAuth",
                            "choice": "register" if intent == "register" else "existing_account_login"}):
        client.click(google)

    if google != "already-selected-google-sign-in":
      with run.step("Continue through the iOS Google sign-in handoff", target="iOS Google sign-in permission sheet",
                  metadata={"action_id": action_id, "choice": "Continue"}):
        try:
            handoff = client.find_any([
                ("accessibility id", "Continue"), ("accessibility id", "继续"),
                ("xpath", "//XCUIElementTypeButton[contains(@label, 'Continue') or contains(@label, '继续')]")
            ], timeout=5)
            client.click(handoff)
        except WDAError:
            # This iOS system sheet was not exposed in the app's AX tree on the iPhone 11.
            # Use its measured, screen-size-relative Continue-button position only in this
            # immediate Google handoff state; never use this fallback on account/security pages.
            try:
                client.click(find_localized(client, 'continue', timeout=3))
            except WDAError:
                if "welcome_view" not in client.source() and "authorization_options_view" not in client.source():
                    raise
                client.tap_relative(0.66, 0.576)

    if use_existing_google_account:
        return _run_existing_google_session(run, client, action_id)

    if google != "already-selected-google-sign-in":
      with run.step("Inspect the optional Google account chooser", target="Google account chooser",
                  metadata={"action_id": action_id, "account_index": account_index}) as step_id:
        try:
            another = find_localized(client, 'another_account', timeout=6)
        except WDAError:
            source = client.source()
            flags = _classify_auth_page(source)
            position = (_google_ocr_phrase_position(client, "Use another account")
                        if flags["account_chooser_visible"] else None)
            if position:
                client.tap_relative(*position)
                run.record_evidence(step_id, {'account_chooser_visible': True,
                    'other_account_option_detected': True,
                    'choice': 'use_another_account', 'locator': 'offline_ocr_exact_phrase',
                    'unique_visible_match': True, 'screen_text_recorded': False})
            elif flags["account_chooser_visible"]:
                run.record_evidence(step_id, {'account_chooser_visible': True,
                    'other_account_option_detected': False, 'screen_text_recorded': False})
                raise HumanRequired("Google account chooser did not expose a uniquely readable alternate-account control",
                    page="Google account chooser", options=["select_authorized_google_account"])
            else:
                run.record_evidence(step_id, {'account_chooser_visible': False,
                    'other_account_option_detected': False, 'screen_text_recorded': False})
        else:
            client.click(another)
            run.record_evidence(step_id, {'other_account_option_detected': True,
                                          'choice': 'use_another_account'})

    with run.step("Enter the authorized Google account identifier", target="Google email field",
                  metadata={"action_id": action_id, "account_index": account_index,
                            "credential_source": credential_source_label,
                            "value_recorded": False,
                            "resume_at_password_form": resume_google_password}) as email_step:
        try:
            email_field = None if resume_google_password else client.find_any([
                ("xpath", "//XCUIElementTypeWebView//XCUIElementTypeTextField"),
                ("xpath", "//XCUIElementTypeOther[@name='Email or phone']"),
                ("xpath", "//XCUIElementTypeTextField[contains(@label, 'mail') or contains(@label, '邮箱') or contains(@label, '电子邮件')]")
            ], timeout=10)
        except WDAError as exc:
            # Keep the live OAuth handoff available for diagnosis. A generic
            # WDA lookup failure used to unwind the session and relaunch Vinted,
            # erasing the only useful view of the Google page.
            source = client.source()
            flags = _classify_auth_page(source)
            try_another_visible = _has_try_another_way(client, source)
            with run.step("Classify Google account-entry page when no email field is exposed",
                          target="Google account sign-in", metadata={"action_id": action_id,
                          "screen_text_recorded": False, "screenshot_saved": False}) as step_id:
                try:
                    root = ET.fromstring(source)
                    visible_fields = [node for node in root.iter()
                        if node.tag in ("XCUIElementTypeTextField", "XCUIElementTypeSecureTextField")
                        and node.get("visible") not in ("false", "0")]
                    field_count = len(visible_fields)
                except ET.ParseError:
                    field_count = None
                run.record_evidence(step_id, {"page_category": flags["page_category"],
                    "identity_verification_visible": flags["identity_verification_visible"],
                    "try_another_way_visible": try_another_visible,
                    "visible_input_count": field_count, "screen_text_recorded": False})
            if try_another_visible:
                _click_google_try_another_way(run, client, action_id=action_id)
                time.sleep(2)
                checkpoint = client.source().casefold()
                available = [category for category, cues in {
                    "recovery_email": ("recovery email", "email address", "辅助邮箱"),
                    "recovery_phone": ("phone", "短信", "电话号码"),
                    "device_confirmation": ("check your phone", "google prompt", "qr code", "二维码"),
                    "passkey_or_security_key": ("passkey", "security key", "通行密钥"),
                    "authenticator": ("authenticator", "验证器"),
                    "backup_code": ("backup code", "备用验证码"),
                }.items() if any(cue in checkpoint for cue in cues)]
                raise HumanRequired("Google alternate methods were shown; account-holder verification is required",
                    page="Google identity verification",
                    options=available or ["review_available_verification_methods"]) from exc
            if flags["identity_verification_visible"]:
                raise HumanRequired("Google requires account-holder verification",
                    page="Google identity verification",
                    options=["review_available_verification_methods"]) from exc
            raise HumanRequired("Google sign-in did not expose a readable account identifier field",
                page="Google account sign-in", options=["review_current_google_sign_in_page"]) from exc
        if resume_google_password:
            run.record_evidence(email_step, {"account_identifier_reentered": False,
                                             "resume_at_password_form": True,
                                             "credential_values_recorded": False})
        else:
            raw_current_email = client.attribute(email_field, "value")
            if raw_current_email.strip().casefold() == "none":
                raw_current_email = ""
            current_email = "".join(char for char in raw_current_email
                                     if not unicodedata.category(char).startswith("C")).strip()
            normalized_current = re.sub(r"[^a-z]", "", current_email.casefold())
            known_placeholder = normalized_current in {"emailorphone", "emailaddress"}
            if current_email and not known_placeholder and current_email.lower() != account.email.strip().lower():
                raise HumanRequired("Google sign-in contains an unexpected account identifier",
                                    page="Google account sign-in",
                                    options=["review_google_account_identifier"])
            if known_placeholder or not current_email:
                client.click(email_field)
                client.send_keys(email_field, account.email)
            if client.attribute(email_field, "value").strip().lower() != account.email.strip().lower():
                raise WDAError("Google account identifier was not entered in the expected field")
            with run.step("Submit the authorized Google account identifier", target="Google sign-in next button",
                          metadata={"action_id": action_id, "value_recorded": False}):
                _click_next(client)

    with run.step("Enter the authorized Google password", target="Google password field",
                  metadata={"action_id": action_id, "account_index": account_index,
                            "credential_source": credential_source_label,
                            "value_recorded": False}):
        try:
            _verified_password_entry(run, client, account.password, action_id=action_id)
        except WDAError:
            # Google sometimes renders an identity checkpoint without exposing a
            # password field in the WebView accessibility tree. Honor the visible
            # alternate-verification route before treating a missing field as an error.
            current = client.source()
            flags = _classify_auth_page(current)
            try_another_visible = _has_try_another_way(client, current)
            with run.step("Inspect Google password entry checkpoint", target="Google sign-in page",
                          metadata={"action_id": action_id, "page_text_recorded": False,
                                    "screenshot_saved": False}) as checkpoint_step:
                run.record_evidence(checkpoint_step, {
                    "page_category": flags["page_category"],
                    "try_another_way_visible": try_another_visible,
                    "identity_verification_visible": flags["identity_verification_visible"],
                    "password_field_control_missing": True,
                    "screen_content_recorded": False,
                })
            if try_another_visible:
                _click_google_try_another_way(run, client, action_id=action_id)
                time.sleep(2)
                checkpoint = client.source().casefold()
                available = []
                for category, cues in {
                    "recovery_email": ("recovery email", "email address", "辅助邮箱"),
                    "recovery_phone": ("phone", "短信", "电话号码"),
                    "device_confirmation": ("check your phone", "google prompt", "qr code", "二维码"),
                    "passkey_or_security_key": ("passkey", "security key", "通行密钥"),
                    "authenticator": ("authenticator", "验证器"),
                    "backup_code": ("backup code", "备用验证码"),
                }.items():
                    if any(cue in checkpoint for cue in cues):
                        available.append(category)
                raise HumanRequired(
                    "Google alternate verification was selected; an authorized account-holder method is required",
                    page="Google identity verification", options=available or ["review_available_verification_methods"])
            if flags["identity_verification_visible"]:
                raise HumanRequired("Google requires account-holder verification",
                                    page="Google identity verification",
                                    options=["review_available_verification_methods"])
            raise HumanRequired("Google sign-in page did not expose a readable password control",
                                page="Google password entry",
                                options=["review_current_google_screen"])
    with run.step("Submit the authorized Google password", target="Google sign-in next button",
                  metadata={"action_id": action_id, "value_recorded": False}):
        _click_next(client)
    with run.step("Wait for a recognizable Google authentication result", target="Google authentication",
                  metadata={"action_id": action_id}) as step_id:
        source = _wait_after_password(client)
        run.record_evidence(step_id, _classify_auth_page(source))
    source = _resolve_google_verification(run, client, source, account, action_id=action_id)

    # Accept only the Vinted agreement page; generic Google footer links are excluded.
    terms_accepted = _accept_user_authorized_terms(run, client, action_id=action_id,
                                                   authorized=accept_terms_authorized)
    if terms_accepted:
        with run.step("Verify Vinted registration continued after authorized terms acceptance",
                      target="Vinted registration form", metadata={"action_id": action_id,
                      "legal_terms_accepted": True}) as step_id:
            source = client.source()
            flags = _classify_auth_page(source)
            run.record_evidence(step_id, {"page_category": flags["page_category"],
                                          "terms_page_visible": flags["terms_page_visible"],
                                          "screen_content_recorded": False})
    terms_visible = ("accounts.google.com" not in source.casefold()) and (
        has_localized(source, 'terms_of_service') or (
            any(term in source for term in ("Terms of Service", "Terms and Conditions", "服务条款"))
            and any(term in source for term in ("Create account", "创建账号", "Agree", "同意"))
        ))
    if terms_visible and not terms_accepted:
        with run.step("Pause before accepting Vinted legal terms",
                      target="Vinted terms and account creation",
                      metadata={"action_id": action_id,
                                "action_time_confirmation_required": True,
                                "terms_accepted": False}) as step_id:
            run.record_evidence(step_id, {"terms_page_visible": True,
                                          "terms_accepted": False,
                                          "screen_content_recorded": False})
            raise HumanRequired("Vinted account creation requires action-time legal-term confirmation",
                                page="Vinted terms and account creation")
    if "authorization_options_view" in source:
        raise WDAError("Google OAuth returned to Vinted without completing registration")
    lower = source.lower()
    if has_localized(source, 'wrong_password') or any(term in lower for term in ("wrong password", "密码错误", "密码有误")):
        raise WDAError("Google rejected the supplied password")
    if has_localized(source, 'verify_identity') or has_localized(source, 'recovery_email') or any(term in lower for term in ("verify", "验证", "recovery", "恢复", "couldn’t sign you in", "couldn't sign you in")):
        raise HumanRequired("Google requires account-holder verification", page="Google identity verification")
    if any(term in lower for term in ("continue to vinted", "继续前往")):
        raise HumanRequired("Google authorization needs review", page="Google authorization")
    if intent == "register":
        return _complete_vinted_registration(run, client, store_password=store_password,
                                              account_index=target_account_index,
                                              account_row=account.sheet_row if account else None,
                                              action_id=action_id,
                                              accept_terms_authorized=accept_terms_authorized)
    if not any(term in lower for term in ("home_tab", "profile_tab")):
        raise WDAError("Google authentication did not establish a verified Vinted login")
    return {"action_id": action_id, "strategy_id": "vinted-google-oauth-register-v19"
            if intent == "register" else "vinted-google-oauth-v2",
            "result": "vinted_registration_verified" if intent == "register"
            else "vinted_login_verified", "legal_terms_accepted": False}
