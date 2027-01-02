"""Vinted's official Google OAuth registration path with explicit safe stops."""

from __future__ import annotations

import time
import re
import string
import secrets
import random
import unicodedata
import base64
import csv
import io
import json
import hashlib
import os
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
import subprocess
import xml.etree.ElementTree as ET

from ..credentials import (load_preliminary_google_account, load_registration_account_from_local_workbook,
                           load_registration_account_from_local_workbook_row,
                           load_temporary_account)
from ..wda import WDAClient, WDAError
from ..localization import _xpath_literal, find_localized, has_localized
from ..workflow_config import WorkflowResources
from ..paths import codex_data_dir
from ..desktop_account import active_account, mark_registration_attempt, record_registration_submission
from ..desktop_store import DesktopReviewRequired
from ..clipboard import copy_text, paste_text
from .reinstall import _detect_install_sheet, _dismiss_pending_vinted_notifications
from .errors import HumanRequired, AccountBannedCompletion
from .existing_account import existing_email_notice, handle_if_existing
from .mailbox_verification import (email_verification_visible, phone_registration_gate_visible,
                                   verify_with_mailbox_code, confirm_phone_gate_after_code)
from .tencent_docs import (TencentDocsReviewRequired, increment_trailing_number,
                           update_store_record, _read_xlsx_sheet)

VINTED_BUNDLE_ID = "lt.manodrabuziai.fr"
GOOGLE_AUTH_OCR = Path(__file__).resolve().parents[1] / "native" / "google_auth_ocr.swift"
TRY_ANOTHER_WAY = [
    ("accessibility id", "Try another way"),
    ("accessibility id", "试试其他方式"),
    ("xpath", "//XCUIElementTypeButton[contains(@label, 'Try another way') or contains(@label, '试试其他方式')]")
]


def _task3_checkpoint_path(account_row: int) -> Path:
    from ..desktop_account import active_account
    if binding := active_account.get():
        return binding.checkpoint_path(account_row)
    root = Path(os.environ.get(
        "VINTED_TASK3_CHECKPOINT_DIR",
        str(codex_data_dir() / "vinted-automation" / "task3-checkpoints"),
    )).expanduser()
    return root / f"suggested-username-row-{account_row}.json"


def _save_task3_username_checkpoint(*, account_row: int | None, account_email: str | None,
                                    username: str) -> None:
    """Persist only the copied suggestion and its row/account binding for safe resume."""
    if account_row is None or account_row < 3 or not account_email:
        raise WDAError("Task 3 cannot bind the suggested username to a verified workbook row")
    username = username.strip()
    if not username or len(username) > 100 or any(ord(char) < 32 for char in username):
        raise WDAError("Task 3 copied username is not valid for a local checkpoint")
    path = _task3_checkpoint_path(account_row)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(path.parent, 0o700)
    if os.name == "nt":
        # chmod on Windows only toggles read-only. Restrict the checkpoint
        # directory's NTFS ACL before creating any account-bound file.
        identity = subprocess.run(["whoami", "/user", "/fo", "csv", "/nh"],
                                  capture_output=True, text=True, check=True, timeout=10)
        sid = next(csv.reader(io.StringIO(identity.stdout)))[1]
        if not re.fullmatch(r"S-1-(?:\d+-)+\d+", sid):
            raise WDAError("Cannot identify the Windows checkpoint owner")
        subprocess.run(["icacls", str(path.parent), "/inheritance:r", "/grant:r",
                        f"*{sid}:(OI)(CI)F", "*S-1-5-18:(OI)(CI)F"],
                       capture_output=True, check=True, timeout=10)
    payload = {
        "version": 1,
        "row": account_row,
        "account_sha256": hashlib.sha256(account_email.strip().casefold().encode()).hexdigest(),
        "username": username,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    fd, temporary = tempfile.mkstemp(prefix=".task3-username-", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            # Windows does not expose fchmod; chmod by path also works on POSIX.
            os.chmod(temporary, 0o600)
            json.dump(payload, stream, ensure_ascii=False)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        os.chmod(path, 0o600)
    finally:
        try:
            os.unlink(temporary)
        except FileNotFoundError:
            pass


def _load_task3_username_checkpoint(*, account_row: int | None,
                                    account_email: str | None) -> str | None:
    if account_row is None or not account_email:
        return None
    path = _task3_checkpoint_path(account_row)
    try:
        if os.name != "nt" and path.stat().st_mode & 0o777 != 0o600:
            return None
        payload = json.loads(path.read_text(encoding="utf-8"))
        created = datetime.fromisoformat(payload["created_at"])
        if created.tzinfo is None:
            return None
        age = datetime.now(timezone.utc) - created
        if age < timedelta(minutes=-2) or age > timedelta(hours=24):
            return None
        expected = hashlib.sha256(account_email.strip().casefold().encode()).hexdigest()
        username = payload.get("username")
        if (payload.get("version") != 1 or payload.get("row") != account_row
                or payload.get("account_sha256") != expected
                or not isinstance(username, str) or not username.strip()
                or len(username) > 100 or any(ord(char) < 32 for char in username)):
            return None
        return username.strip()
    except (OSError, ValueError, KeyError, TypeError):
        return None


def _delete_task3_username_checkpoint(account_row: int | None) -> None:
    if account_row is None:
        return
    try:
        _task3_checkpoint_path(account_row).unlink()
    except FileNotFoundError:
        pass


def _click_next(client: WDAClient):
    client.click(find_localized(client, 'next', timeout=8))


def _continue_google_oauth_consent(run, client: WDAClient, *, action_id: str) -> str:
    """Verify the Google OAuth consent page, reveal its CTA, and continue once."""
    source = client.source()
    flags = _google_vision_page_flags(client)
    if not flags.get("oauth_consent_visible"):
        raise HumanRequired("Google OAuth consent page could not be verified",
                            page="Google authorization",
                            options=["review_google_consent"])

    def continue_control():
        try:
            return find_localized(client, "continue", timeout=2), "accessibility"
        except WDAError:
            position = _google_ocr_phrase_position(client, "Continue")
            if position:
                return position, "offline_ocr_exact_phrase"
            return None, None

    control, locator = continue_control()
    if control is None:
        with run.step("Scroll the verified Google consent page to reveal Continue",
                      target="Google OAuth consent page",
                      metadata={"action_id": action_id, "page_category": "oauth_consent",
                                "scroll_count": 1, "authorization_submitted": False}):
            rect = client.request("GET", client._session_path("/window/rect")).get("value", {})
            width, height = rect.get("width"), rect.get("height")
            if not isinstance(width, (int, float)) or not isinstance(height, (int, float)):
                raise WDAError("WDA did not return screen dimensions for Google consent scroll")
            client.request("POST", client._session_path("/actions"), {"actions": [{
                "type": "pointer", "id": "touch", "parameters": {"pointerType": "touch"},
                "actions": [{"type": "pointerMove", "duration": 0,
                             "x": round(width * 0.5), "y": round(height * 0.78)},
                            {"type": "pointerDown", "button": 0},
                            {"type": "pause", "duration": 150},
                            {"type": "pointerMove", "duration": 650,
                             "x": round(width * 0.5), "y": round(height * 0.30)},
                            {"type": "pointerUp", "button": 0}]}]})
        control, locator = continue_control()

    with run.step("Continue through the verified Google OAuth consent",
                  target="Google OAuth consent Continue control",
                  metadata={"action_id": action_id, "page_category": "oauth_consent",
                            "locator": locator, "unique_control": True}) as step_id:
        if locator == "accessibility":
            client.click(control)
        elif locator == "offline_ocr_exact_phrase":
            client.tap_relative(*control)
        else:
            raise HumanRequired("Google OAuth consent did not expose one unique Continue control",
                                page="Google authorization", options=["review_google_consent"])
        run.record_evidence(step_id, {"consent_page_verified": True,
                                      "continue_control_unique": True,
                                      "locator": locator,
                                      "page_text_recorded": False})
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        result = client.source()
        try:
            root = ET.fromstring(result)
        except ET.ParseError:
            time.sleep(0.5)
            continue
        username_fields = [node for node in root.iter("XCUIElementTypeTextField")
                           if node.get("visible") not in ("false", "0")
                           and any(term in " ".join((node.get("label", ""), node.get("name", ""))).casefold()
                                   for term in ("username", "用户名", "昵称"))]
        if username_fields:
            run.record_evidence(step_id, {"consent_page_verified": True,
                                          "continue_control_unique": True,
                                          "locator": locator,
                                          "vinted_registration_form_visible": True,
                                          "page_text_recorded": False})
            return result
        time.sleep(0.5)
    raise WDAError("Google OAuth consent did not reach the Vinted registration form")


def _is_vinted_username_form(source: str) -> bool:
    try:
        root = ET.fromstring(source)
    except ET.ParseError:
        return False
    return any(node.get("visible") not in ("false", "0")
               and node.get("enabled") not in ("false", "0")
               and any(term in " ".join((node.get("label", ""), node.get("name", ""))).casefold()
                       for term in ("username", "用户名", "昵称"))
               for node in root.iter("XCUIElementTypeTextField"))


def _finish_vinted_username_form(run, client: WDAClient, source: str, *, action_id: str) -> str:
    """Select Vinted's suggested username, accept both visible options, and continue."""
    try:
        root = ET.fromstring(source)
    except ET.ParseError as exc:
        raise WDAError("Vinted username form was not readable") from exc
    parents = {child: parent for parent in root.iter() for child in parent}
    fields = [node for node in root.iter("XCUIElementTypeTextField")
              if node.get("visible") not in ("false", "0")
              and node.get("enabled") not in ("false", "0")
              and any(term in " ".join((node.get("label", ""), node.get("name", ""))).casefold()
                      for term in ("username", "用户名", "昵称"))]
    if len(fields) != 1:
        raise HumanRequired("Vinted username form did not expose one unique username field",
                            page="Vinted username registration")
    field_node = fields[0]
    field_label = field_node.get("label") or field_node.get("name")
    if not field_label:
        raise HumanRequired("Vinted username field had no semantic label",
                            page="Vinted username registration")
    field = client.find("xpath", f"//XCUIElementTypeTextField[@label={_xpath_literal(field_label)} or @name={_xpath_literal(field_label)}]", timeout=3)

    suggestion_headers = [node for node in root.iter()
        if node.get("visible") not in ("false", "0")
        and "suggested for you" in " ".join((node.get("label", ""), node.get("name", ""))).casefold()]
    suggestion_buttons = []
    for header in suggestion_headers:
        ancestor = parents.get(header)
        while ancestor is not None and ancestor.tag != "XCUIElementTypeCell":
            ancestor = parents.get(ancestor)
        if ancestor is None:
            continue
        suggestion_buttons.extend(node for node in ancestor.iter("XCUIElementTypeButton")
            if node.get("visible") not in ("false", "0")
            and node.get("enabled") not in ("false", "0"))
    unique_buttons = list(dict.fromkeys(suggestion_buttons))
    if len(unique_buttons) != 1:
        raise HumanRequired("Vinted did not expose one unique suggested-username control",
                            page="Vinted username registration",
                            options=["review_suggested_username_control"])
    suggestion_node = unique_buttons[0]
    suggestion_label = suggestion_node.get("label") or suggestion_node.get("name")
    if not suggestion_label:
        raise HumanRequired("Vinted suggested-username control had no semantic label",
                            page="Vinted username registration")
    with run.step("Select Vinted's suggested username and copy it from the populated field",
                  target="Vinted suggested-username control",
                  metadata={"action_id": action_id, "suggestion_value_recorded": False,
                            "unique_suggestion_control_count": 1}) as step_id:
        suggestion = client.find("xpath", f"//XCUIElementTypeButton[@label={_xpath_literal(suggestion_label)} or @name={_xpath_literal(suggestion_label)}]", timeout=3)
        client.click(suggestion)
        suggested_username = client.attribute(field, "value").strip()
        if not suggested_username or suggested_username.casefold() in {"username", "用户名", "昵称"}:
            raise HumanRequired("Selecting Vinted's suggested name did not populate the username field",
                                page="Vinted username registration")
        run.record_evidence(step_id, {"suggestion_selected": True,
                                      "suggestion_copied_from_field": True,
                                      "suggestion_value_recorded": False})

    # The live page exposes the two checkbox rows as uniquely labeled Other
    # nodes, while XCUITest omits checkbox controls from its element types.
    # Their fresh accessibility frames identify the checkbox at the leading
    # edge of each row; tapping these points toggles the two visible options.
    root = ET.fromstring(client.source())
    row_specs = (
        ("marketing_opt_in", lambda text: "personalised offers" in text and "latest updates" in text),
        ("legal_terms", lambda text: "registering" in text and
         ("terms & conditions" in text or "terms and conditions" in text)),
    )
    rect = client.request("GET", client._session_path("/window/rect")).get("value", {})
    screen_width, screen_height = rect.get("width"), rect.get("height")
    if not isinstance(screen_width, (int, float)) or not isinstance(screen_height, (int, float)):
        raise WDAError("WDA did not return screen dimensions for Vinted signup options")
    for option_name, matches in row_specs:
        candidates = [node for node in root.iter("XCUIElementTypeOther")
            if node.get("visible") not in ("false", "0")
            and node.get("enabled") not in ("false", "0")
            and matches(" ".join((node.get("label", ""), node.get("name", ""))).casefold())]
        if len(candidates) != 1:
            raise HumanRequired(f"Vinted {option_name} checkbox row was not unique",
                                page="Vinted signup options",
                                options=["review_signup_checkbox_controls"])
        node = candidates[0]
        option_value = (node.get("value") or "").casefold()
        if any(token in option_value for token in ("not selected", "unchecked", "false", "off")):
            option_selected = False
        elif any(token in option_value for token in ("selected", "checked", "true", "on")):
            option_selected = True
        else:
            raise HumanRequired(f"Vinted {option_name} checkbox state was not exposed",
                                page="Vinted signup options",
                                options=["review_signup_checkbox_state"])
        try:
            x, y, width, height = [float(node.get(key, "0"))
                                   for key in ("x", "y", "width", "height")]
        except ValueError as exc:
            raise WDAError("Vinted signup option did not expose usable screen bounds") from exc
        if x < 0 or y < 0 or width < 200 or height < 50 or x + width > screen_width + 2 or y + height > screen_height + 2:
            raise HumanRequired(f"Vinted {option_name} checkbox row geometry was not verified",
                                page="Vinted signup options",
                                options=["review_signup_checkbox_controls"])
        label = node.get("label") or node.get("name")
        with run.step("Ensure the visible Vinted signup option is selected",
                      target=f"Vinted {option_name} checkbox",
                      metadata={"action_id": action_id, "option": option_name,
                                "unique_row_count": 1, "bounds_from_accessibility": True,
                                "already_selected": option_selected}) as step_id:
            if not option_selected:
                client.tap_relative((x + 12) / screen_width,
                                    (y + height / 2) / screen_height)
            refreshed = ET.fromstring(client.source())
            refreshed_rows = [candidate for candidate in refreshed.iter("XCUIElementTypeOther")
                if candidate.get("visible") not in ("false", "0")
                and matches(" ".join((candidate.get("label", ""), candidate.get("name", ""))).casefold())]
            if len(refreshed_rows) != 1:
                raise HumanRequired(f"Vinted {option_name} checkbox row disappeared after selection",
                                    page="Vinted signup options")
            refreshed_value = (refreshed_rows[0].get("value") or "").casefold()
            now_selected = (not any(token in refreshed_value for token in (
                "not selected", "unchecked", "false", "off"))
                and any(token in refreshed_value for token in ("selected", "checked", "true", "on")))
            if not now_selected:
                raise HumanRequired(f"Vinted {option_name} checkbox did not remain selected",
                                    page="Vinted signup options")
            run.record_evidence(step_id, {"option_selected": True,
                                          "option_name_recorded": False,
                                          "row_bounds_verified": bool(label),
                                          "already_selected": option_selected})
        root = refreshed

    with run.step("Continue Vinted signup after selecting the suggested name and both options",
                  target="Vinted signup form Continue",
                  metadata={"action_id": action_id, "suggestion_value_recorded": False,
                            "all_visible_options_selected": True}) as step_id:
        try:
            continue_button = find_localized(client, "continue", timeout=3,
                                             element_types=("XCUIElementTypeButton",))
            mark_registration_attempt()
            client.click(continue_button)
            locator = "accessibility"
        except WDAError:
            position = _google_ocr_phrase_position(client, "Continue")
            if not position:
                raise HumanRequired("Vinted signup did not expose a unique Continue control",
                                    page="Vinted username registration")
            mark_registration_attempt()
            client.tap_relative(*position)
            locator = "offline_ocr_exact_phrase"
        record_registration_submission()
        run.record_evidence(step_id, {"continue_clicked": True, "locator": locator,
                                      "suggestion_value_recorded": False})
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        result = client.source()
        if not _is_vinted_username_form(result):
            return suggested_username
        time.sleep(0.5)
    raise HumanRequired("Vinted did not advance after Continue on the signup form",
                        page="Vinted username registration",
                        options=["review_signup_form_result"])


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
            if is_google_page:
                # Google sometimes leaves the previous accessibility tree in
                # place while its WebView is navigating. Require OCR to see a
                # live page before acting on those cues; blank/loading frames
                # must not be parsed as a new verification choice.
                live_text = _google_ocr_page_text(client)
                live_cues = (
                    "try another way", "verify it’s you", "verify it's you",
                    "verify your identity", "recovery email", "verification code",
                    "check your phone", "couldn't sign you in", "couldn’t sign you in",
                    "sign in with google", "continue to vinted",
                )
                if not live_text or not any(cue in live_text for cue in live_cues):
                    time.sleep(0.75)
                    continue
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
    """Classify Google page cues with native Vision or Windows local OCR."""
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
             "notification_permission_visible": False,
             "notification_allow_exact_count": 0, "notification_allow_position": None,
             "try_again_exact_count": 0, "try_again_position": None,
             "authenticator_option_exact_count": 0, "authenticator_option_position": None}
    try:
        encoded = client.request("GET", client._session_path("/screenshot")).get("value", "")
        image = base64.b64decode(encoded, validate=True)
        if os.name == "nt":
            from ..offline_ocr import BINARY
            if not BINARY.is_file():
                return {**empty, "engine": "tesseract_unavailable"}
            result = subprocess.run([str(BINARY), "stdin", "stdout", "-l", "eng", "--psm", "11"],
                                    input=image, stdout=subprocess.PIPE,
                                    stderr=subprocess.DEVNULL, timeout=30, check=False)
            if result.returncode:
                return {**empty, "engine": "tesseract_unavailable"}
            return _classify_google_tesseract_text(
                result.stdout.decode("utf-8", errors="replace"), empty)
        result = subprocess.run(["xcrun", "swift", str(GOOGLE_AUTH_OCR)], input=image,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                timeout=30, check=False)
        if result.returncode != 0:
            return {**empty, "engine": "vision_unavailable"}
        parsed = json.loads(result.stdout.decode("utf-8"))
        return {key: parsed.get(key, default) for key, default in empty.items()}
    except (OSError, ValueError, subprocess.SubprocessError, WDAError, json.JSONDecodeError):
        return {**empty, "engine": "vision_unavailable"}


def _classify_google_tesseract_text(raw_text: str, empty: dict | None = None) -> dict:
    """Return conservative text-only cues; Windows never guesses tap coordinates."""
    if empty is None:
        empty = {"engine": "tesseract_text_only", "recognized_line_count": 0,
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
    text = raw_text.casefold()
    has = lambda *terms: any(term in text for term in terms)
    return {**empty, "engine": "tesseract_text_only",
            "recognized_line_count": sum(bool(line.strip()) for line in text.splitlines()),
            "identity_verification_cue": has("verify it's you", "verify it’s you", "identity"),
            "try_another_way_visible": has("try another way"),
            "captcha_visible": has("captcha", "verify you're human", "verify you are human",
                                    "i'm not a robot", "i am not a robot"),
            "account_chooser_visible": has("choose an account", "select an account"),
            "email_entry_visible": has("email or phone", "enter your email"),
            "password_entry_visible": has("enter your password", "show password"),
            "oauth_consent_visible": has("vinted", "google") and has("allow", "continue"),
            "generic_google_error_visible": has("something went wrong", "try again later"),
            "google_something_went_wrong": has("something went wrong"),
            "google_signin_rejected": has("couldn't sign you in", "could not sign you in"),
            "google_browser_rejected": has("browser or app may not be secure"),
            "google_retry_later": has("try again later", "too many failed attempts"),
            "recovery_email_option_visible": has("recovery email", "get a verification code at"),
            "recovery_phone_option_visible": has("recovery phone", "text message"),
            "device_confirmation_option_visible": has("check your phone", "tap yes on your phone"),
            "authenticator_option_visible": has("authenticator app", "google authenticator"),
            "try_again_exact_count": text.count("try again"),
            "recovery_email_option_exact_count": text.count("recovery email"),
            "authenticator_option_exact_count": text.count("authenticator app")}


def _human_verification_visible(client: WDAClient, source: str) -> bool:
    """Detect a visible human-verification checkpoint without inspecting its answer."""
    visible = _visible_accessibility_text(source)
    cues = ("verify you're human", "verify you are human", "captcha", "i'm not a robot",
            "i am not a robot", "please type the numbers you hear",
            "slide right", "secure your access", "retry the verification",
            "reload the verification")
    if any(cue in visible for cue in cues):
        return True
    return bool(_google_vision_page_flags(client).get("captcha_visible"))


def _stop_at_human_verification(run, client: WDAClient, source: str, *, action_id: str) -> bool:
    """Resolve the visible challenge before checking for email verification."""
    from .human_verification import challenge_visible, resolve_human_verification
    if not challenge_visible(client, source):
        return False
    attempt_log=[]
    with run.step("Resolve Vinted human verification", target="Vinted human verification",
                  metadata={"action_id": action_id, "page_text_recorded": False,
                            "challenge_answer_recorded": False}) as step_id:
        def record_attempt(value):
            attempt_log.append(value)
            run.record_evidence(step_id,{'attempt_log':list(attempt_log),'retry_limit':5,
                'attempts':value.get('attempts',0),'retries':value.get('retries',0)})
        try:result = resolve_human_verification(client,on_attempt=record_attempt)
        except WDAError:
            result={'cleared':False,'mode':'slider','attempts':len(attempt_log),'reason':'verification_control_unavailable'}
        run.record_evidence(step_id, {
            "page_category": "vinted_human_verification",
            "cleared": bool(result.get("cleared")),
            "mode": result.get("mode"),
            "attempts": result.get("attempts"),
            "retries":max(0,int(result.get('attempts',0))-1),"retry_limit":5,
            "attempt_log":attempt_log,
            "slider_attempts": result.get("slider_attempts"),
            "digits_recorded": False,
            "reason": result.get("reason"),
        })
    if result.get("cleared"):
        return True
    if result.get("reason") == "slider_not_visible" and not challenge_visible(client):
        return True
    binding=active_account.get()
    if binding is not None and hasattr(binding,'request'):
        with run.step('Save human verification failure and append the account remark') as sid:
            saved=binding.request('challenge-failed',{'runId':run.run_id,'stepId':step_id})
            run.record_evidence(sid,{'saved':bool(saved.get('saved')),'shop_status':saved.get('shop_status')})
    raise WDAError('Vinted 人机验证未通过；已结束该账号。实际尝试 '+str(result.get('attempts',0))+
                   ' 次，重试 '+str(max(0,int(result.get('attempts',0))-1))+' 次；原因 '+str(result.get('reason')))


def _wait_for_post_slider_email_page(run, client: WDAClient, *, action_id: str) -> str:
    """Allow the native email screen to render after the slider WebView closes."""
    with run.step("Wait for Vinted's email page after the slider",
                  target="Vinted post-challenge transition",
                  metadata={"action_id": action_id}) as step:
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            source = client.source()
            if email_verification_visible(client, source):
                run.record_evidence(step, {"email_verification_visible": True,
                                           "challenge_transition_confirmed": True})
                return source
            if phone_registration_gate_visible(source):
                run.record_evidence(step, {"phone_gate_visible": True,
                                           "challenge_transition_confirmed": True})
                return source
            time.sleep(.75)
        raise HumanRequired("Vinted did not expose the email page after the slider cleared",
                            page="Vinted post-challenge transition",
                            options=["review_current_registration_page"])


def _wait_for_post_email_phone_gate(run, client: WDAClient, *, action_id: str) -> str:
    """Wait for the native phone screen after the code form closes."""
    with run.step("Wait for Vinted's phone page after email verification",
                  target="Vinted post-email transition",
                  metadata={"action_id": action_id}) as step:
        deadline = time.monotonic() + 30
        ban_evidence={'observation_status':'not_observed'}
        while time.monotonic() < deadline:
            source = client.source()
            from .account_review import ban_notice_evidence
            from ..diagnostics import emit
            ban_evidence=ban_notice_evidence(ET.fromstring(source))
            emit('post_email_classification',**ban_evidence)
            if ban_evidence['account_ban_visible']:
                with run.step('Record explicit Vinted account ban during verification',
                              target='current account post-email page') as notice_step:
                    run.record_evidence(notice_step, {**ban_evidence,
                        'post_email_transition':True,'notice':'Your account is blocked'})
                binding=active_account.get()
                if binding is not None and hasattr(binding,'request'):
                    proof={'runId':run.run_id,'stepId':notice_step}
                    saved=binding.request('account-banned', proof)
                    raise AccountBannedCompletion(saved or {},proof)
                raise WDAError('Vinted explicitly blocked this account after the email code submission; no further action sent')
            if phone_registration_gate_visible(source):
                run.record_evidence(step, {"phone_gate_visible": True,
                                           "email_verification_transition_confirmed": True})
                return source
            if _dismiss_pending_vinted_notifications(run,client,action_id=action_id):
                continue
            time.sleep(.75)
        run.record_evidence(step,{'post_email_wait_seconds':30,'last_ban_observation':ban_evidence,
                                 'phone_gate_visible':False})
        raise HumanRequired("Vinted did not expose the phone page after email verification",
                            page="Vinted post-email transition",
                            options=["review_current_registration_page"])


def _is_google_auth_surface(client: WDAClient, source: str) -> bool:
    lower = source.casefold()
    if "accounts.google.com" in lower or "safariwebview" in lower:
        return True
    # Google OAuth approval webviews can expose only their title and shared
    # profile details through XCTest (no accounts.google.com node). Use the
    # live screenshot classifier to identify that page before stale hidden
    # verification nodes are considered.
    visual = _google_ocr_page_text(client)
    if any(term in visual for term in ("sign in with google", "you’ll share this info",
                                        "you'll share this info", "name and profile picture")):
        return True
    if any(term in lower for term in ("terms of service", "terms and conditions", "agree to the terms")):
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
    try:
        return client.find("xpath", f"//{tag}[@label={literal} or @name={literal}]", timeout=2)
    except WDAError:
        # Google can replace the WebView between source() and element lookup.
        # Treat that stale node as a transient miss; callers will classify the
        # fresh page or stop without clicking an unverified coordinate.
        return None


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
        expected = account.recovery_email.casefold().strip()
        field_value_matches = current.casefold() == expected
        field_value_state = "empty" if not current else "matches_selected_row" if field_value_matches else "nonmatching_accessibility_value"
        # On the verified recovery-email form, iOS WebView exposes the prompt
        # text as the field's accessibility value. Replace that value in the
        # uniquely identified recovery field with the selected row's address.
        # A matching value is left in place; any other value is cleared before
        # entry so stale or placeholder text cannot block the authorized route.
        if not field_value_matches:
            if current:
                client.request("POST", client._session_path(f"/element/{field}/clear"), {})
            client.click(field)
            client.send_keys(field, account.recovery_email)
        if client.attribute(field, "value").strip().casefold() != account.recovery_email.casefold():
            raise WDAError("Google recovery email was not entered in the expected field")
        run.record_evidence(step_id, {"selected_row_value_used": True,
                                      "field_value_state_before_entry": field_value_state,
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
    # OAuth approval screens can leave stale verification labels in the
    # accessibility tree. A live screenshot classification takes precedence
    # before any challenge cue or recovery option is considered.
    live_vision_flags = vision_flags if vision_flags is not None else (
        _google_vision_page_flags(client) if google_context else {})
    if google_context and live_vision_flags.get("oauth_consent_visible"):
        return _continue_google_oauth_consent(run, client, action_id=action_id)
    # Accessibility/OCR can recognize the challenge headline but miss its
    # available methods. Always inspect the live screen for method choices.
    vision_flags = live_vision_flags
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
    # The recovery-email choice is the preferred first route when Google shows
    # it alongside other methods. In particular, do not choose a generic
    # "verification code" row: that may send a code to an inaccessible mailbox.
    recovery_email_choice_visible = (
        vision_flags.get("recovery_email_option_exact_count") == 1
        or "confirm your recovery email" in visual_text
        or "confirm your recovery email" in visible_lower
        or "确认辅助邮箱" in visible_lower
        or (vision_flags.get("email_entry_visible")
            and vision_flags.get("recovery_email_option_visible"))
    )
    if google_context and not tried_alternate and not recovery_email_choice_visible and (
            "try another way" in visual_text or vision_flags.get("try_another_way_visible")
            or _has_try_another_way(client, source)):
        _click_google_try_another_way(run, client, action_id=action_id)
        time.sleep(2)
        return _resolve_google_verification(run, client, client.source(), account,
                                            action_id=action_id, tried_alternate=True)
    if not challenge:
        if google_context and vision_flags.get("oauth_consent_visible"):
            return _continue_google_oauth_consent(run, client, action_id=action_id)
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
        # Google may return directly to the OAuth approval screen after the
        # recovery check. Classify that screen before considering another
        # recovery submission; otherwise stale accessibility nodes can cause
        # the same address to be submitted repeatedly.
        visual_after_recovery = _google_vision_page_flags(client)
        if visual_after_recovery.get("oauth_consent_visible"):
            return _continue_google_oauth_consent(run, client, action_id=action_id)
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

    # Match the authenticator/2FA method itself. A generic "verification code"
    # label can refer to Google's email-code route and must not be selected as 2FA.
    auth_cues = ("authenticator", "2-step verification", "two-step verification",
                 "2fa", "验证器", "两步验证", "双重验证")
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


def _google_mailbox(email: str) -> bool:
    """Use Google OAuth only for Google's consumer mailbox domains."""
    domain = email.rsplit("@", 1)[-1].strip().casefold() if "@" in email else ""
    return domain in {"gmail.com", "googlemail.com"}


def _vinted_email_signup_form(source: str) -> bool:
    if "accounts.google.com" in source.casefold():
        return False
    try:
        root = ET.fromstring(source)
    except ET.ParseError:
        return False
    names = {node.get("name", "") for node in root.iter()
             if node.tag in ("XCUIElementTypeTextField", "XCUIElementTypeSecureTextField")
             and node.get("visible") not in ("false", "0")}
    return {"username_input_text_field", "email_input_text_field",
            "password_input_password_field"}.issubset(names)


def _find_vinted_form_control(client: WDAClient, name: str,
                              control_type: str | tuple[str, ...],
                              *, timeout: float = 5,
                              return_type: bool = False) -> str | tuple[str, str]:
    """Reacquire a visible Vinted form control from the current accessibility tree.

    The native form can rebuild its accessibility elements while typing or when
    checkboxes change. Resolving a fresh XPath from the current tree avoids
    relying on a stale WDA element ID or an accessibility-id lookup that may lag
    behind the rendered screen.
    """
    deadline = time.monotonic() + timeout
    last_error: Exception | None = None
    control_types = (control_type,) if isinstance(control_type, str) else control_type
    while time.monotonic() < deadline:
        try:
            root = ET.fromstring(client.source())
            matches = [node for node in root.iter()
                       if node.tag in control_types
                       and node.get("name") == name
                       and node.get("visible") not in ("false", "0")
                       and node.get("enabled") not in ("false", "0")]
            if len(matches) == 1:
                selector = (f"//{matches[0].tag}[@name={_xpath_literal(name)} "
                            "and @visible!='false' and @enabled!='false']")
                element_id = client.find("xpath", selector,
                                         timeout=min(1.5, max(.1, deadline-time.monotonic())))
                return (element_id, matches[0].tag) if return_type else element_id
            if len(matches) > 1:
                raise WDAError(f"Vinted form control is ambiguous: {name}")
        except WDAError as exc:
            last_error = exc
        except ET.ParseError as exc:
            last_error = WDAError("Vinted form accessibility tree was unreadable")
        time.sleep(.2)
    raise WDAError(f"Could not reacquire Vinted form control ({name})") from last_error


def _choose_email_registration_method(client: WDAClient) -> None:
    source = client.source()
    try:
        root = ET.fromstring(source)
    except ET.ParseError as exc:
        raise WDAError("Vinted registration methods were not readable") from exc
    choices = []
    for node in root.iter("XCUIElementTypeButton"):
        if node.get("visible") in ("false", "0") or node.get("enabled") in ("false", "0"):
            continue
        label = (node.get("label") or node.get("name") or "").strip()
        if label.casefold() in {"continue with email", "use email", "continue with e-mail"}:
            choices.append(label)
    if len(choices) != 1:
        raise HumanRequired("Vinted did not expose one unique email registration method",
                            page="Vinted registration methods",
                            options=["select_continue_with_email"])
    label = choices[0]
    literal = _xpath_literal(label)
    client.click(client.find("xpath",
                             f"//XCUIElementTypeButton[@label={literal} or @name={literal}]",
                             timeout=5))


def _password_visibility_control(client: WDAClient) -> str:
    try:
        root = ET.fromstring(client.source())
    except ET.ParseError as exc:
        raise WDAError("Vinted password visibility control was not readable") from exc
    matches = []
    for node in root.iter("XCUIElementTypeButton"):
        if node.get("visible") in ("false", "0") or node.get("enabled") in ("false", "0"):
            continue
        label = (node.get("label") or node.get("name") or "").strip()
        if "password" in label.casefold() and any(term in label.casefold()
                                                   for term in ("show", "hide", "visibility")):
            matches.append(label)
    if len(matches) != 1:
        raise WDAError("Vinted did not expose one unique password visibility control")
    label = matches[0]
    selector = ("//XCUIElementTypeButton[@label=" + _xpath_literal(label)
                + " or @name=" + _xpath_literal(label) + "]")
    return client.find("xpath", selector, timeout=3)


def _submit_vinted_email_registration(run, client: WDAClient, account: TestAccount,
                                      *, action_id: str) -> str:
    """Fill the explicit email route and preserve the user-selected random username."""
    deadline = time.monotonic() + 30
    source = client.source()
    while not _vinted_email_signup_form(source) and time.monotonic() < deadline:
        time.sleep(.5)
        source = client.source()
    if not _vinted_email_signup_form(source):
        raise HumanRequired("Vinted email registration form did not appear",
                            page="Vinted email registration",
                            options=["review_current_registration_page"])
    binding = active_account.get()
    # Never substitute the mailbox password for a store password. A route
    # without an account-bound secure candidate store must stop before input.
    if binding is None or not hasattr(binding, 'registration_password'):
        raise HumanRequired('This registration entry cannot safely save an independent store password',
                            page='Vinted email registration', options=['use_bound_desktop_account'])
    registration_password = binding.registration_password()
    def enter_text(field, value):
        time.sleep(random.uniform(.45, 1.1))
        client.click(field)
        time.sleep(random.uniform(.35, .85))
        try:
            client.request('POST', client._session_path(f'/element/{field}/clear'), {})
        except WDAError:
            pass
        for character in value:
            client.send_keys(field, character)
            time.sleep(random.uniform(.10, .26))
    username = _load_task3_username_checkpoint(
        account_row=account.sheet_row, account_email=account.email)
    if username:
        username_source = "saved_email_signup_checkpoint"
    else:
        username = "v" + "".join(secrets.choice(string.ascii_lowercase + string.digits)
                                 for _ in range(11))
        username_source = "randomly_generated"
    with run.step("Fill Vinted email registration credentials and random username",
                  target="Vinted email registration form",
                  metadata={"action_id": action_id, "mailbox_type": "non_google",
                            "username_generated": True, "username_value_recorded": False,
                            "username_source": username_source,
                            "email_value_recorded": False, "password_value_recorded": False}) as step_id:
        # The user explicitly asked to check every visible checkbox. Only actual
        # checkbox controls are handled; for this native form Vinted marks those
        # controls with a stable *_checkbox accessibility name.
        source = client.source()
        root = ET.fromstring(source)
        checkboxes = [node for node in root.iter()
                      if node.get("visible") not in ("false", "0")
                      and node.get("enabled") not in ("false", "0")
                      and (node.tag == "XCUIElementTypeCheckBox"
                           or node.get("name", "").casefold().endswith("_checkbox"))]
        checked = 0
        checkbox_proofs = []
        for index, node in enumerate(checkboxes, 1):
            state = (node.get("value") or "").strip().casefold()
            if state in {"1", "true", "yes", "checked"}:
                continue
            if "checked" in state and "unchecked" not in state:
                continue
            label = (node.get("label") or node.get("name") or "").strip()
            name = node.get("name", "").strip()
            time.sleep(random.uniform(.45, 1.1))
            if getattr(getattr(client,'device_route',None),'vinted_checkbox_touch',None) == 'screenshot-square':
                from .vinted_controls import check_registration_box
                checkbox_proofs.append(check_registration_box(client,name))
                run.record_evidence(step_id,{'checkbox_touch_proofs':checkbox_proofs})
            elif name:
                client.click(_find_vinted_form_control(client, name, node.tag, timeout=4))
            elif label:
                selector = f"//XCUIElementTypeCheckBox[@label={_xpath_literal(label)} or @name={_xpath_literal(label)}]"
                client.click(client.find("xpath", selector, timeout=4))
            else:
                raise HumanRequired("A visible registration checkbox had no semantic identifier",
                                    page="Vinted email registration",
                                    options=["check_all_registration_boxes"])
            checked += 1
        verified_source = client.source()
        verified_root = ET.fromstring(verified_source)
        verified_boxes = [node for node in verified_root.iter()
                          if node.get("visible") not in ("false", "0")
                          and (node.tag == "XCUIElementTypeCheckBox"
                               or node.get("name", "").casefold().endswith("_checkbox"))]
        if any("unchecked" in (node.get("value") or "").casefold()
               or (node.get("value") or "").strip().casefold() in {"0", "false"}
               for node in verified_boxes):
            raise WDAError("Not all visible Vinted registration checkboxes were checked")
        # Checkbox changes can rebuild the form and invalidate WDA element IDs;
        # reacquire each control immediately before typing and verification.
        username_field = _find_vinted_form_control(client, "username_input_text_field",
                                                    "XCUIElementTypeTextField")
        enter_text(username_field, username)
        email_field = _find_vinted_form_control(client, "email_input_text_field",
                                                 "XCUIElementTypeTextField")
        enter_text(email_field, account.email)
        password_field, password_type = _find_vinted_form_control(
            client, "password_input_password_field",
            ("XCUIElementTypeSecureTextField", "XCUIElementTypeTextField"),
            return_type=True)
        # A previous interrupted attempt may have left this field revealed.
        # Hide it first so clearing and retyping always use the current secure
        # control, regardless of the form's retained visibility state.
        if password_type == "XCUIElementTypeTextField":
            time.sleep(random.uniform(.45, 1.1))
            client.click(_password_visibility_control(client))
            password_field = _find_vinted_form_control(
                client, "password_input_password_field", "XCUIElementTypeSecureTextField")
        password_field = _find_vinted_form_control(client, "password_input_password_field",
                                                   "XCUIElementTypeSecureTextField")
        enter_text(password_field, registration_password)
        username_field = _find_vinted_form_control(client, "username_input_text_field",
                                                   "XCUIElementTypeTextField")
        email_field = _find_vinted_form_control(client, "email_input_text_field",
                                                "XCUIElementTypeTextField")
        password_field = _find_vinted_form_control(client, "password_input_password_field",
                                                   "XCUIElementTypeSecureTextField")
        if client.attribute(username_field, "value").strip() != username:
            raise WDAError("Random Vinted username was not entered as expected")
        if client.attribute(email_field, "value").strip().casefold() != account.email.casefold():
            raise WDAError("Vinted registration email was not entered as expected")
        # The secure input reports bullets until the eye control is used. Verify
        # the credential in memory after revealing it, then immediately hide it.
        password_field = _find_vinted_form_control(client, "password_input_password_field",
                                                   "XCUIElementTypeSecureTextField")
        password_value = client.attribute(password_field, "value")
        revealed_for_verification = password_value != registration_password
        if revealed_for_verification:
            time.sleep(random.uniform(.45, 1.1))
            client.click(_password_visibility_control(client))
            # iOS changes the revealed secure field's element class to TextField.
            password_field = _find_vinted_form_control(
                client, "password_input_password_field",
                ("XCUIElementTypeSecureTextField", "XCUIElementTypeTextField"))
            password_value = client.attribute(password_field, "value")
        if password_value != registration_password:
            raise WDAError("Vinted registration password read-back did not match this attempt")
        if revealed_for_verification:
            try:
                time.sleep(random.uniform(.45, 1.1))
                client.click(_password_visibility_control(client))
            except WDAError:
                pass
        run.record_evidence(step_id, {"username_generated_and_entered": True,
                                      "email_verified_in_field": True,
                                      "password_entered_and_verified": True,
                                      "visible_checkbox_count": len(verified_boxes),
                                      "unchecked_checkbox_count_checked": checked,
                                      "all_visible_checkboxes_checked": True,
                                      "checkbox_touch_proofs": checkbox_proofs})
    if account.sheet_row is None:
        raise WDAError("Task 3 email registration cannot bind its username to a workbook row")
    with run.step("Save row-bound Vinted username checkpoint",
                  target="local registration checkpoint",
                  metadata={"action_id": action_id, "account_row": account.sheet_row}):
        _save_task3_username_checkpoint(account_row=account.sheet_row,
                                        account_email=account.email, username=username)
    if hasattr(binding, 'prepare_code'):
        with run.step('Prepare shared mailbox before registration submission',
                      target='shared Xinlan', metadata={'action_id':action_id}) as step_id:
            prepared=binding.prepare_code()
            run.record_evidence(step_id, {'mailbox_ready':bool(prepared and prepared.get('taskId'))})
    with run.step("Submit Vinted email registration", target="Vinted Continue button",
                  metadata={"action_id": action_id, "route": "email_password",
                            "google_oauth_selected": False, "username_value_recorded": False}):
        continue_button = client.find("xpath",
            "//XCUIElementTypeButton[@label='Continue' or @name='Continue']", timeout=5)
        time.sleep(random.uniform(.45, 1.1))
        # Mailbox preparation and persistence can take time. Re-read this
        # same form after that round trip, before the one actual submission.
        username_field = _find_vinted_form_control(client, "username_input_text_field", "XCUIElementTypeTextField")
        email_field = _find_vinted_form_control(client, "email_input_text_field", "XCUIElementTypeTextField")
        password_field = _find_vinted_form_control(client, "password_input_password_field", "XCUIElementTypeSecureTextField")
        if client.attribute(username_field, "value").strip() != username or \
                client.attribute(email_field, "value").strip().casefold() != account.email.casefold():
            raise WDAError("Vinted registration identity changed before submission")
        password_value = client.attribute(password_field, "value")
        if password_value != registration_password:
            time.sleep(random.uniform(.45, 1.1))
            client.click(_password_visibility_control(client))
            try:
                revealed = _find_vinted_form_control(client, "password_input_password_field",
                    ("XCUIElementTypeSecureTextField", "XCUIElementTypeTextField"))
                if client.attribute(revealed, "value") != registration_password:
                    raise WDAError("Vinted registration password changed before submission")
            finally:
                time.sleep(random.uniform(.45, 1.1))
                client.click(_password_visibility_control(client))
        current = ET.fromstring(client.source())
        boxes = [node for node in current.iter() if node.get("visible") not in ("false", "0")
                 and (node.tag == "XCUIElementTypeCheckBox" or node.get("name", "").casefold().endswith("_checkbox"))]
        if any("unchecked" in (node.get("value") or "").casefold()
               or (node.get("value") or "").strip().casefold() in {"0", "false"} for node in boxes):
            raise WDAError("A Vinted registration checkbox changed before submission")
        continue_button = client.find("xpath",
            "//XCUIElementTypeButton[@label='Continue' or @name='Continue']", timeout=5)
        time.sleep(random.uniform(.45, 1.1))
        mark_registration_attempt()
        client.click(continue_button)
        record_registration_submission()
    return username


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
                                  resources: WorkflowResources, amg_api_url: str | None = None) -> dict:
    """Run the measured Task 4 Settings > Security > Password sequence."""
    if account_row < resources.tencent_first_data_row:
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
                label = (node.get("label") or "").strip()
                name = (node.get("name") or "").strip()
                if (any(label.casefold() == value.casefold()
                        or name.casefold() == value.casefold() for value in labels)
                        or (node.tag == "XCUIElementTypeButton" and any(
                            label.casefold().startswith(value.casefold() + ",")
                            for value in labels))):
                    found.append((node.tag, label or name))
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

    def click_named(labels, target, scroll=False, timeout=None):
        wait_seconds = timeout if timeout is not None else (8 if scroll else 3)
        control = visible_button(labels, target, timeout=wait_seconds, scroll=scroll)
        client.click(control)

    with run.step("Verify selected Task 4 account and increment source",
                  target=f"local workbook row {account_row}",
                  metadata={"action_id": action_id, "password_value_recorded": False,
                            "number_value_recorded": False}):
        from ..desktop_account import active_account
        binding = active_account.get()
        rows = (binding.password_rows(resources) if binding
                else _read_xlsx_sheet(workbook_path, resources.tencent_sheet_name))
        row_values = rows.get(account_row, {})
        store_name = row_values.get(resources.tencent_store_name_column, "").strip()
        old_store_password = row_values.get(password_column, "").strip()
        if not store_name:
            raise HumanRequired("Task 4 row must already contain the registered shop name",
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

    with run.step("Open Vinted Profile and verify the selected account", target="Vinted Profile tab",
                  metadata={"action_id": action_id, "account_identifier_recorded": False}) as step_id:
        click_named(("Profile", "个人主页", "个人资料"), "Vinted Profile tab", timeout=60)
        from ..offline_ocr import BINARY
        from .account_review import profile_username_from_image, username_key
        if not BINARY.is_file():
            raise HumanRequired("Local OCR is unavailable to verify the selected Vinted profile",
                                page="Task 4 account identity", options=["restore_offline_ocr"])
        expected_identity = username_key(store_name)
        matched = False
        for _ in range(12):
            try:
                matched = profile_username_from_image(client, BINARY, expected_identity)
            except (OSError, subprocess.TimeoutExpired) as exc:
                raise HumanRequired("Local OCR could not verify the selected Vinted profile",
                                    page="Task 4 account identity",
                                    options=["review_profile_screen"]) from exc
            if matched:
                break
            time.sleep(0.5)
        if not matched:
            raise HumanRequired("The active Vinted profile did not uniquely match the selected workbook row",
                                page="Task 4 account identity", options=["review_selected_account"])
        run.record_evidence(step_id, {"profile_username_matches_selected_row": True,
                                      "ocr_engine": "offline_tesseract",
                                      "recognized_text_recorded": False,
                                      "screenshot_saved": False})
    with run.step("Open Vinted Security password settings", target="Vinted Settings > Security > Password",
                  metadata={"action_id": action_id, "profile_identity_verified": True}):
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
        copy_text(store_password)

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
    with run.step("Copy verified AD number for AMG backup name", target="local clipboard",
                  metadata={"action_id": action_id, "number_value_recorded": False}) as step_id:
        copy_text(next_number)
        clipboard = paste_text()
        if clipboard != next_number:
            raise HumanRequired("Copied AD number did not match the verified workbook value",
                                page="Task 4 number copy", options=["review_clipboard_copy"])
        run.record_evidence(step_id, {"clipboard_matches_workbook": True,
                                      "number_value_recorded": False})

    with run.step("Open AMG and rename the selected backup to the verified AD number",
                  target="AMG currently selected backup",
                  metadata={"action_id": action_id, "target_name_recorded": False,
                            "source_row": account_row}) as step_id:
        from . import amg_backup_rename
        client.launch(resources.amg_bundle_id)
        rename_result = amg_backup_rename.rename_current_backup(
            run, client, client.base_url, resources, row=account_row,
            target_name=next_number, task4_run_id=run.run_id, amg_api_url=amg_api_url)
        run.record_evidence(step_id, {"backup_renamed": True,
                                      "target_name_matches_incremented_number": True,
                                      "target_name_recorded": False})
    return {"action_id": action_id, "strategy_id": "vinted-password-number-v6",
            "result": "vinted_password_and_number_verified",
            "document_row_updated": True, "device_number_incremented": True,
            "backup_renamed": True}


def _wait_for_slider_or_registration_progress(run, client: WDAClient, *, action_id: str, account_email: str | None = None) -> bool:
    """The slider and the signed-in home can appear after the submit animation."""
    deadline = time.monotonic() + 18
    while time.monotonic() < deadline:
        time.sleep(1.0)
        source = client.source()
        if account_email and existing_email_notice(source, account_email):
            return True
        _stop_at_human_verification(run, client, source, action_id=action_id)
        lower = source.lower()
        if any(term in lower for term in ("home_tab", "profile_tab", "terms of service",
                                          "terms and conditions", "服务条款", "同意服务条款")):
            return True
        if any(term in lower for term in ("don't allow", "不允许", "welcome", "onboarding",
                                          "get started", "新手", "欢迎")):
            return True
    return False


class EmailVerificationCheckpoint(Exception):
    """The requested desktop acceptance stopped at Vinted's verification page."""


def _complete_at_phone_registration_gate(run, source, action_id, *, account_row,
                                         account_email, registered_username=None):
    if not phone_registration_gate_visible(source):
        return None
    username = registered_username or _load_task3_username_checkpoint(
        account_row=account_row, account_email=account_email)
    binding = active_account.get()
    if not username or binding is None:
        raise HumanRequired("Vinted phone gate needs the selected account's saved username",
                            page="Vinted phone registration gate",
                            options=["review_registration_identity"])
    try:
        result = confirm_phone_gate_after_code(run, source, binding, account_row, username,
                                               action_id=action_id)
    except DesktopReviewRequired as exc:
        raise HumanRequired(str(exc), page="Vinted phone registration gate",
                            options=["review_registration_identity"]) from exc
    with run.step("Remove the completed Task 3 username checkpoint",
                  target="local Task 3 checkpoint",
                  metadata={"action_id": action_id, "account_row": account_row}):
        _delete_task3_username_checkpoint(account_row)
    return {"action_id": action_id, "strategy_id": "vinted-registration-provider-aware-v32",
            "result": "email_verified_phone_pending", "document_row_updated": True,
            "shop_status": "待验证手机号", "password_maintenance": "vinted.password_number"}


def _stop_at_email_checkpoint(run, client, action_id):
    if getattr(client, "stop_at_email_verification", False) is True:
        mark_registration_attempt()
        with run.step("Confirm the Vinted email verification acceptance checkpoint",
                      target="Vinted email verification", metadata={"action_id": action_id}) as step:
            run.record_evidence(step, {"email_verification_visible": True, "code_requested_by_test": False,
                                       "code_submitted": False, "registration_confirmed": False})
        raise EmailVerificationCheckpoint()


def _complete_vinted_registration(run, client: WDAClient, *, store_password: str | None,
                                  account_index: int, action_id: str,
                                  account_row: int | None = None,
                                  account_email: str | None = None,
                                  registered_username: str | None = None,
                                  accept_terms_authorized: bool = False,
                                  mailbox_code: str | None = None) -> dict:
    """Finish only recognizable Vinted registration pages; unknown screens stop safely."""
    suggested_username = registered_username
    source = client.source()
    if account_email:
        existing = handle_if_existing(run, client, source, account_email, active_account.get(), action_id=action_id)
        if existing:
            return existing
    phone_result = _complete_at_phone_registration_gate(
        run, source, action_id, account_row=account_row, account_email=account_email,
        registered_username=registered_username)
    if phone_result:
        return phone_result
    if email_verification_visible(client, source):
        _stop_at_email_checkpoint(run, client, action_id)

    # Vinted suggests a username on the registration form. Preserve it verbatim;
    # never invent a replacement or record the suggested value.
    with run.step("Use Vinted's suggested username", target="Vinted username registration form",
                  metadata={"action_id": action_id, "suggested_value_recorded": False}) as step_id:
        if email_verification_visible(client, source):
            verify_with_mailbox_code(run, client, account_email=account_email,
                                     supplied_code=mailbox_code, action_id=action_id)
            source = _wait_for_post_email_phone_gate(run, client, action_id=action_id)
        cleared_challenge = _stop_at_human_verification(run, client, source, action_id=action_id)
        if cleared_challenge and account_email and not _google_mailbox(account_email):
            source = _wait_for_post_slider_email_page(run, client, action_id=action_id)
        integrated_signup = _is_vinted_username_form(source)
        if (not integrated_signup and not _is_google_auth_surface(client, source)
                and any(term in source.lower() for term in (
                "terms of service", "terms and conditions", "服务条款", "同意服务条款"))):
            if not _accept_user_authorized_terms(run, client, action_id=action_id,
                                                 authorized=accept_terms_authorized):
                raise HumanRequired("Vinted legal terms control could not be verified",
                                    page="Vinted legal terms")
            source = client.source()
        if registered_username:
            run.record_evidence(step_id, {"username_form_present": True,
                                          "username_randomly_entered_before_submit": True,
                                          "resume_checkpoint_saved": True,
                                          "suggestion_value_recorded": False})
        elif _is_vinted_username_form(source):
            suggested_username = _finish_vinted_username_form(run, client, source,
                                                               action_id=action_id)
            _save_task3_username_checkpoint(account_row=account_row,
                                            account_email=account_email,
                                            username=suggested_username)
            run.record_evidence(step_id, {"username_form_present": True,
                                          "suggestion_preserved": True,
                                          "resume_checkpoint_saved": True,
                                          "suggestion_value_recorded": False})
        else:
            run.record_evidence(step_id, {"username_form_present": False,
                                          "page_category": "not_username_form"})

    phone_result = _complete_at_phone_registration_gate(
        run, source, action_id, account_row=account_row, account_email=account_email,
        registered_username=suggested_username)
    if phone_result:
        return phone_result

    # Google OAuth has no Vinted password at signup; the email/password route
    # already created it as part of the registration form. Task 3 never changes
    # a password after account creation.
    with run.step("Defer Vinted password maintenance to independent Task 4",
                  target="Vinted registration flow",
                  metadata={"action_id": action_id, "password_changed_in_task3": False,
                            "password_entered_during_email_signup": bool(registered_username),
                            "password_change_task": "vinted.password_number"}) as step_id:
        run.record_evidence(step_id, {"signup_password_entry_skipped": True,
                                      "email_signup_password_was_part_of_registration": bool(registered_username),
                                      "password_maintenance_deferred": True})

    # Handle only non-committal welcome steps and notification permission.
    for _ in range(6):
        source = client.source()
        if account_email:
            existing = handle_if_existing(run, client, source, account_email, active_account.get(), action_id=action_id)
            if existing:
                return existing
        phone_result = _complete_at_phone_registration_gate(
            run, source, action_id, account_row=account_row, account_email=account_email,
            registered_username=suggested_username)
        if phone_result:
            return phone_result
        if email_verification_visible(client, source):
            _stop_at_email_checkpoint(run, client, action_id)
            verify_with_mailbox_code(run, client, account_email=account_email,
                                     supplied_code=mailbox_code, action_id=action_id)
            source = _wait_for_post_email_phone_gate(run, client, action_id=action_id)
            phone_result = _complete_at_phone_registration_gate(
                run, source, action_id, account_row=account_row, account_email=account_email,
                registered_username=suggested_username)
            if phone_result:
                return phone_result
        cleared_challenge = _stop_at_human_verification(run, client, source, action_id=action_id)
        if cleared_challenge and account_email and not _google_mailbox(account_email):
            _wait_for_post_slider_email_page(run, client, action_id=action_id)
            continue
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
            if getattr(client, "stop_at_email_verification", False):
                mark_registration_attempt()
                raise HumanRequired("Vinted reached the home page before the required email verification checkpoint",
                                    page="Vinted 主页已出现，未观察到邮箱验证页",
                                    options=["review_current_registration_result"])
            if not suggested_username:
                with run.step("Restore the copied username for a resumed Vinted home",
                              target="local Task 3 checkpoint",
                              metadata={"action_id": action_id, "username_value_recorded": False,
                                        "account_row": account_row}) as step_id:
                    suggested_username = _load_task3_username_checkpoint(
                        account_row=account_row, account_email=account_email)
                    run.record_evidence(step_id, {"checkpoint_matched_account_and_row":
                                                  bool(suggested_username),
                                                  "username_value_recorded": False})
                if not suggested_username:
                    raise HumanRequired("Vinted account home appeared without a matching saved suggested username",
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
            with run.step("Remove the completed Task 3 username checkpoint",
                          target="local Task 3 checkpoint",
                          metadata={"action_id": action_id, "account_row": account_row}):
                _delete_task3_username_checkpoint(account_row)
            return {"action_id": action_id,
                    "strategy_id": "vinted-registration-provider-aware-v32",
                    "result": "vinted_registration_and_username_verified",
                    "username_source": ("randomly_entered" if registered_username
                                         else "vinted_page_suggestion"),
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
        if _wait_for_slider_or_registration_progress(run, client, action_id=action_id, account_email=account_email):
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
        account_row: int | None = None,
        accept_terms_authorized: bool = False,
        mailbox_code: str | None = None,
        stop_at_email_verification: bool = False) -> dict:
    if intent not in {"login", "register"}:
        raise ValueError("intent must be login or register")
    if stop_at_email_verification:
        client.stop_at_email_verification = True
    if intent == "register" and use_existing_google_account:
        raise ValueError("Registration requires the explicitly selected Google account flow")
    if resume_registration and intent != "register":
        raise ValueError("Registration resume is valid only for vinted.google_register")
    if resume_registration and google_account_source in {"local-workbook", "tencent-docs"} and account_row is None:
        raise ValueError("Resuming Task 3 from the local workbook requires explicit --account-row")
    if google_account_source == "desktop" and account is None:
        raise ValueError("Desktop registration requires a bound account")
    if google_account_source not in {"temporary-file", "preliminary-keychain", "local-workbook", "tencent-docs", "desktop"}:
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
                if resume_registration and account_row is not None:
                    account = load_registration_account_from_local_workbook_row(account_row)
                    target_account_index = account_index
                else:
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
        resume_email_signup = False
        if resume_registration:
            checkpoint = client.source()
            if account and not _google_mailbox(account.email) and _vinted_email_signup_form(checkpoint):
                resume_email_signup = True
                with run.step("Resume the active Vinted email registration form",
                              target="Vinted email registration",
                              metadata={"action_id": action_id,
                                        "resume_without_switching_to_google": True,
                                        "password_values_recorded": False}):
                    pass
            elif _is_google_auth_surface(client, checkpoint):
                with run.step("Inspect the active Google authorization checkpoint",
                              target="Google authorization checkpoint",
                              metadata={"action_id": action_id,
                                        "authorized_google_account_source": credential_source_label,
                                        "page_text_recorded": False}) as step_id:
                    flags = _classify_auth_page(checkpoint)
                    visual = ""
                    vision_flags = _google_vision_page_flags(client)
                    visual = _google_ocr_page_text(client)
                    recovery_email_form = bool(
                        vision_flags.get("email_entry_visible")
                        and vision_flags.get("recovery_email_option_visible")
                    )
                    if vision_flags.get("captcha_visible"):
                        flags["page_category"] = "google_captcha"
                    elif vision_flags.get("oauth_consent_visible"):
                        flags["page_category"] = "google_oauth_consent"
                        flags["identity_verification_visible"] = False
                    elif recovery_email_form:
                        # Google's recovery-address form is an email field too.
                        # Give its explicit recovery cue precedence over the
                        # generic email-entry classification so resume uses
                        # the selected workbook row's authorized auxiliary
                        # address instead of treating it as account sign-in.
                        flags["page_category"] = "google_recovery_email"
                        flags["recovery_email_option_visible"] = True
                        flags["identity_verification_visible"] = True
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
                        "recovery_email_form_visible": recovery_email_form,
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
                        checkpoint = _continue_google_oauth_consent(run, client,
                                                                    action_id=action_id)
                    if _is_google_auth_surface(client, checkpoint):
                        raise HumanRequired("Google authorization remains on an unclassified authentication checkpoint",
                            page="Unclassified Google authorization checkpoint",
                            options=["review_current_google_authorization_page"])
                    terms_accepted = (False if _is_vinted_username_form(checkpoint) else
                        _accept_user_authorized_terms(run, client, action_id=action_id,
                                                      authorized=accept_terms_authorized))
                    with run.step("Resume Vinted registration after Google verification",
                                  target=VINTED_BUNDLE_ID,
                                  metadata={"action_id": action_id,
                                            "google_credentials_reentered": False,
                                            "legal_terms_accepted": terms_accepted}):
                        pass
                    return _complete_vinted_registration(run, client, store_password=store_password,
                        account_index=target_account_index,
                        account_row=account.sheet_row if account else None,
                        account_email=account.email if account else None,
                        action_id=action_id,
                        accept_terms_authorized=accept_terms_authorized,
                        mailbox_code=mailbox_code)
            with run.step("Inspect the current Vinted registration checkpoint",
                          target=VINTED_BUNDLE_ID,
                          metadata={"action_id": action_id,
                                    "resume_from_previous_blocked_run": True,
                                    "google_credentials_values_recorded": False}) as step_id:
                source = client.source()
                phone_gate = phone_registration_gate_visible(source)
                email_checkpoint = bool(account and not _google_mailbox(account.email)
                                        and email_verification_visible(client, source))
                _stop_at_human_verification(run, client, source, action_id=action_id)
                flags = _classify_auth_page(source)
                run.record_evidence(step_id, {**flags, "email_verification_visible": email_checkpoint,
                                              "phone_registration_gate_visible": phone_gate})
                signup_form_visible = _is_vinted_username_form(source)
                if flags["terms_page_visible"] and not signup_form_visible:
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
                if not (phone_gate or email_checkpoint or resume_google_signin or signup_form_visible or
                        flags["vinted_registration_form_visible"] or
                        flags["vinted_home_visible"] or
                        any(term in source.casefold() for term in
                            ("onboarding", "get started", "welcome", "新手", "欢迎"))):
                    raise HumanRequired("The current page is not a recognized registration checkpoint",
                                        page="Vinted registration resume",
                                        options=["review_current_registration_page"])
            if not resume_google_signin and not resume_email_signup:
                return _complete_vinted_registration(run, client, store_password=store_password,
                                                      account_index=target_account_index,
                                                      account_row=account.sheet_row if account else None,
                                                      account_email=account.email if account else None,
                                                      action_id=action_id,
                                                      accept_terms_authorized=accept_terms_authorized,
                                                      mailbox_code=mailbox_code)
        if not resume_google_signin and not resume_email_signup:
          with run.step("Choose Vinted registration (not login)", target=VINTED_BUNDLE_ID,
                      metadata={"action_id": "vinted.google_register",
                                "choice": "register"}) as step_id:
            # A fresh WDA session can attach while Vinted is still rendering its
            # cold-start splash. Poll the semantic tree instead of treating the
            # first transient tree as a missing registration control.
            deadline = time.monotonic() + 60
            source = ""
            entry = None
            registration_count = 0
            readiness_wait = 0.0
            while time.monotonic() < deadline:
                source = client.source()
                if intent == "register" and account and not _google_mailbox(account.email) \
                        and _vinted_email_signup_form(source):
                    entry = "existing_email_signup_form"
                    readiness_wait = 60 - max(0, deadline-time.monotonic())
                    break
                if has_localized(source, "sign_up"):
                    entry = "localized_sign_up"
                    readiness_wait = 60 - max(0, deadline-time.monotonic())
                    break
                if "welcome_view" in source:
                    try:
                        matches = _registration_buttons(client, source)
                        registration_count = len(matches)
                        if registration_count == 1:
                            entry = "welcome_registration_button"
                            readiness_wait = 60 - max(0, deadline-time.monotonic())
                            break
                    except HumanRequired:
                        registration_count = 2  # ambiguous; keep observing, never guess
                time.sleep(0.75)
            if entry == "localized_sign_up":
                client.click(find_localized(client, "sign_up", timeout=8))
                run.record_evidence(step_id, {"registration_entry": "explicit_sign_up"})
            elif entry == "welcome_registration_button":
                client.click(matches[0])
                run.record_evidence(step_id, {
                    "registration_entry": "unique_registration_button_on_welcome",
                    "login_selected": False,
                    "registration_control_count": 1,
                    "readiness_wait_seconds": round(readiness_wait, 1),
                })
            elif entry == "existing_email_signup_form":
                run.record_evidence(step_id, {
                    "registration_entry": "email_form_already_open",
                    "google_oauth_selected": False,
                    "readiness_wait_seconds": round(readiness_wait, 1),
                })
            else:
                run.record_evidence(step_id, {
                    "registration_entry_found": False,
                    "welcome_view_seen": "welcome_view" in source,
                    "registration_control_count": registration_count,
                    "readiness_wait_seconds": 60,
                    "login_selected": False,
                })
                raise HumanRequired(
                    "Vinted did not expose a recognizable registration entry after waiting for launch",
                    page="Vinted registration entry",
                    options=["select_sign_up"],
                )
    else:
        with run.step("Choose existing-account Vinted login", target=VINTED_BUNDLE_ID,
                      metadata={"action_id": action_id, "choice": "login"}):
            signup = find_localized(client, 'sign_in', timeout=45)
            client.click(signup)

    if intent == "register" and account and not _google_mailbox(account.email):
        source = client.source()
        if email_verification_visible(client, source):
            _stop_at_email_checkpoint(run, client, action_id)
            verify_with_mailbox_code(run, client, account_email=account.email,
                                     supplied_code=mailbox_code, action_id=action_id)
            phone_source = _wait_for_post_email_phone_gate(run, client, action_id=action_id)
            username = _load_task3_username_checkpoint(
                account_row=account.sheet_row, account_email=account.email)
            if not username:
                raise HumanRequired("The saved Vinted username does not match the selected workbook account",
                                    page="Vinted registration resume",
                                    options=["review_selected_workbook_row"])
            phone_result = _complete_at_phone_registration_gate(
                run, phone_source, action_id, account_row=account.sheet_row,
                account_email=account.email, registered_username=username)
            if phone_result:
                return phone_result
            return _complete_vinted_registration(
                run, client, store_password=store_password,
                account_index=target_account_index, account_row=account.sheet_row,
                account_email=account.email, registered_username=username,
                action_id=action_id, accept_terms_authorized=accept_terms_authorized,
                mailbox_code=mailbox_code)
        with run.step("Choose Vinted email and password registration method",
                      target="Vinted registration methods",
                      metadata={"action_id": action_id, "mailbox_type": "non_google",
                                "google_oauth_selected": False}) as step_id:
            source = client.source()
            if not _vinted_email_signup_form(source):
                _choose_email_registration_method(client)
            run.record_evidence(step_id, {"email_registration_selected": True,
                                          "google_registration_not_selected": True})
        username = _submit_vinted_email_registration(run, client, account,
                                                     action_id=action_id)
        return _complete_vinted_registration(
            run, client, store_password=store_password,
            account_index=target_account_index, account_row=account.sheet_row,
            account_email=account.email, registered_username=username,
            action_id=action_id,
            accept_terms_authorized=accept_terms_authorized,
            mailbox_code=mailbox_code)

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
    if intent == "register" and email_verification_visible(client, source):
        _stop_at_email_checkpoint(run, client, action_id)
    if has_localized(source, 'verify_identity') or has_localized(source, 'recovery_email') or any(term in lower for term in ("verify", "验证", "recovery", "恢复", "couldn’t sign you in", "couldn't sign you in")):
        raise HumanRequired("Google requires account-holder verification", page="Google identity verification")
    if any(term in lower for term in ("continue to vinted", "继续前往")):
        raise HumanRequired("Google authorization needs review", page="Google authorization")
    if intent == "register":
        return _complete_vinted_registration(run, client, store_password=store_password,
                                              account_index=target_account_index,
                                              account_row=account.sheet_row if account else None,
                                              account_email=account.email if account else None,
                                              action_id=action_id,
                                              accept_terms_authorized=accept_terms_authorized,
                                              mailbox_code=mailbox_code)
    if not any(term in lower for term in ("home_tab", "profile_tab")):
        raise WDAError("Google authentication did not establish a verified Vinted login")
    return {"action_id": action_id, "strategy_id": "vinted-google-oauth-register-v31"
            if intent == "register" else "vinted-google-oauth-v2",
            "result": "vinted_registration_verified" if intent == "register"
            else "vinted_login_verified", "legal_terms_accepted": False}
