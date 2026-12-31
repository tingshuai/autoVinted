"""Task 3.1: Vinted registration in Safari private browsing.

Same workbook, account selection, username writeback, and no shop-password
rules as Task 3. The only flow difference is completing registration in
Safari Private Mode and solving Vinted slider/audio verification per
``docs/Vinted验证.md``.
"""

from __future__ import annotations

import os
import random
import string
import time
import xml.etree.ElementTree as ET
from pathlib import Path

from db.client import Recorder

from ..wda import WDAClient, WDAError
from ..workflow_config import WorkflowResources
from . import tencent_docs
from .google_signup import (
    HumanRequired,
    _delete_task3_username_checkpoint,
    _google_mailbox,
    _load_task3_username_checkpoint,
    _save_task3_username_checkpoint,
)
from .human_verification import challenge_visible, resolve_human_verification
from .mailbox_verification import acquire_email_verification_code
from .tencent_docs import TencentDocsReviewRequired, update_store_record

SAFARI_BUNDLE_ID = "com.apple.mobilesafari"
DEFAULT_SIGNUP_URL = os.environ.get(
    "VINTED_SAFARI_SIGNUP_URL",
    "https://www.vinted.co.uk/member/signup/select_type",
)


def _visible_blob(client: WDAClient) -> str:
    root = ET.fromstring(client.source())
    parts = []
    for element in root.iter():
        if element.attrib.get("visible") == "false":
            continue
        for key in ("label", "name", "value"):
            value = element.attrib.get(key)
            if value:
                parts.append(value)
    return "\n".join(parts)


def _unique_button(client: WDAClient, *names: str, timeout: float = 4) -> str:
    xpath = " or ".join(
        f"@name='{name}' or @label='{name}'" for name in names
    )
    return client.find("xpath", f"//XCUIElementTypeButton[{xpath}]", timeout=timeout)


def _accept_cookie_banner(run: Recorder, client: WDAClient) -> None:
    """Dismiss the UK privacy preferences dialog when it uniquely offers Accept all."""
    with run.step("Accept Vinted cookie preferences when shown",
                  target="Safari WebView cookie dialog",
                  metadata={"action_id": "vinted.safari_register",
                            "page_text_recorded": False}) as step_id:
        blob = _visible_blob(client).casefold()
        if "accept all" not in blob and "your privacy preferences" not in blob:
            run.record_evidence(step_id, {"cookie_banner_visible": False})
            return
        try:
            client.click(client.find(
                "xpath",
                "//*[@name='Accept all' or @label='Accept all']",
                timeout=4,
            ))
            time.sleep(1.5)
            run.record_evidence(step_id, {"cookie_banner_visible": True,
                                          "accepted_all": True})
        except WDAError as exc:
            run.record_evidence(step_id, {"cookie_banner_visible": True,
                                          "accepted_all": False})
            raise HumanRequired(
                "Cookie preference dialog was visible but Accept all was not unique",
                page="Vinted cookie preferences",
                options=["confirm_cookie_accept_control"],
            ) from exc


def _open_signup_url(run: Recorder, client: WDAClient, url: str) -> None:
    with run.step("Open the Vinted signup URL in the private tab",
                  target="Safari address field",
                  metadata={"action_id": "vinted.safari_register",
                            "url_host_only": True}) as step_id:
        # Prefer the address / search field; stop if ambiguous.
        field = None
        for using, value in (
            ("accessibility id", "TabBarItemTitle"),
            ("accessibility id", "Address"),
            ("accessibility id", "URL"),
            ("xpath", "//XCUIElementTypeTextField[contains(@name,'Address') or contains(@name,'URL') "
                      "or contains(@label,'Address') or contains(@label,'URL') "
                      "or contains(@name,'地址') or contains(@label,'地址')]"),
            ("xpath", "//XCUIElementTypeOther[@name='TabBarItemTitle' or @label='TabBarItemTitle']"),
        ):
            try:
                field = client.find(using, value, timeout=2)
                break
            except WDAError:
                continue
        if field is None:
            run.record_evidence(step_id, {"address_field_found": False})
            raise HumanRequired(
                "Safari address field was not uniquely available",
                page="Safari private start page",
                options=["confirm_safari_address_field"],
            )
        client.click(field)
        time.sleep(0.4)
        # Re-find the editable field after focus.
        try:
            editable = client.find(
                "xpath",
                "//XCUIElementTypeTextField[contains(@name,'URL') or contains(@name,'Address')"
                " or contains(@label,'URL') or contains(@label,'Address')"
                " or contains(@name,'地址') or contains(@label,'搜索')]",
                timeout=4,
            )
        except WDAError:
            editable = field
        client.send_keys(editable, url + "\n")
        time.sleep(3.5)
        host = "vinted.co.uk" if "vinted.co.uk" in url else "vinted."
        blob = _visible_blob(client).casefold()
        run.record_evidence(step_id, {
            "address_field_found": True,
            "expected_host_fragment": host,
            "host_visible_in_ui": host in blob or "vinted" in blob,
            "url_query_recorded": False,
        })
    _accept_cookie_banner(run, client)


def _random_username() -> str:
    return "uk" + "".join(random.choices(string.ascii_lowercase + string.digits, k=8))


def _fill_email_signup(run: Recorder, client: WDAClient, *, account, username: str) -> None:
    with run.step("Fill Safari email registration fields",
                  target="Vinted Safari signup form",
                  metadata={"action_id": "vinted.safari_register",
                            "secret_values_recorded": False}) as step_id:
        blob = _visible_blob(client).casefold()
        # UK web chooser shows "Or register with" + a separate "email" control.
        email_opened = False
        for using, value in (
            ("accessibility id", "email"),
            ("xpath", "//*[@name='email' or @label='email']"),
            ("xpath", "//*[contains(@name,'Continue with email') or contains(@label,'Continue with email')"
                      " or contains(@name,'Sign up with email') or contains(@label,'Register with email')]"),
        ):
            try:
                client.click(client.find(using, value, timeout=2))
                email_opened = True
                time.sleep(1.5)
                break
            except WDAError:
                continue
        if not email_opened and "email" in blob:
            raise HumanRequired(
                "Safari signup chooser mentions email but the control was not unique",
                page="Vinted Safari signup chooser",
                options=["confirm_email_register_control"],
            )
        # UK web form exposes placeholders as the accessibility value; name/label are empty.
        filled = {"username": False, "email": False, "password": False}
        field_specs = (
            ("username", username, "//XCUIElementTypeTextField[@value='Username']"),
            ("email", account.email, "//XCUIElementTypeTextField[@value='Email']"),
            ("password", account.password,
             "//XCUIElementTypeSecureTextField[@value='Password']"
             " | //XCUIElementTypeTextField[@value='Password']"),
        )
        for key, value, xpath in field_specs:
            try:
                element = client.find("xpath", xpath, timeout=3)
            except WDAError:
                continue
            client.click(element)
            client.send_keys(element, value)
            filled[key] = True
        run.record_evidence(step_id, {
            "username_filled": filled["username"],
            "email_filled": filled["email"],
            "password_filled": filled["password"],
            "secret_values_recorded": False,
        })
        if not all(filled.values()):
            raise HumanRequired(
                "Safari signup form fields were incomplete or not uniquely labeled",
                page="Vinted Safari signup form",
                options=["confirm_safari_signup_form"],
            )
        # Newsletter optional; legal terms required (project authorization).
        root = ET.fromstring(client.source())
        for element in root.iter():
            if element.attrib.get("type") != "XCUIElementTypeSwitch":
                continue
            if element.attrib.get("visible") == "false":
                continue
            label = (element.attrib.get("label") or element.attrib.get("name") or "").casefold()
            value = element.attrib.get("value") or "0"
            if value not in {"0", "unchecked", ""}:
                continue
            want = ("terms" in label or "conditions" in label or "18" in label
                    or "newsletter" in label or "offers" in label or "email" in label)
            if not want:
                continue
            name = element.attrib.get("name") or element.attrib.get("label")
            if not name:
                continue
            try:
                client.click(client.find("accessibility id", name, timeout=1.5))
            except WDAError:
                pass
        # Continue is below the fold on iPhone 11; scroll once if needed.
        rect = client.request("GET", client._session_path("/window/rect")).get("value", {})
        width = float(rect.get("width", 414))
        height = float(rect.get("height", 896))
        submitted = False
        for _ in range(3):
            for name in ("Continue", "Sign up", "Register", "Create account", "继续", "注册"):
                try:
                    control = _unique_button(client, name, timeout=1.5)
                    from ..desktop_account import mark_registration_attempt, record_registration_submission
                    mark_registration_attempt()
                    client.click(control)
                    record_registration_submission()
                    submitted = True
                    break
                except WDAError:
                    continue
            if submitted:
                break
            client.request("POST", client._session_path("/actions"), {"actions": [{
                "type": "pointer", "id": "touch", "parameters": {"pointerType": "touch"},
                "actions": [
                    {"type": "pointerMove", "duration": 0, "x": int(width * 0.5),
                     "y": int(height * 0.72)},
                    {"type": "pointerDown", "button": 0},
                    {"type": "pause", "duration": 40},
                    {"type": "pointerMove", "duration": 400, "x": int(width * 0.5),
                     "y": int(height * 0.32)},
                    {"type": "pointerUp", "button": 0},
                ],
            }]})
            time.sleep(0.8)
        if not submitted:
            raise HumanRequired(
                "Safari signup submit control was not uniquely available",
                page="Vinted Safari signup form",
                options=["confirm_safari_signup_submit"],
            )
        time.sleep(2.5)


def _email_verification_visible(client: WDAClient, source: str | None = None) -> bool:
    blob = (source or _visible_blob(client)).casefold()
    return ("email verification" in blob
            and "verification code" in blob
            and "verify you're human" not in blob)


def _solve_or_stop(run: Recorder, client: WDAClient, *, wait_seconds: float = 0) -> None:
    """Solve a visible challenge. Optionally poll after form submit while it loads."""
    deadline = time.monotonic() + max(0.0, wait_seconds)
    while True:
        if challenge_visible(client):
            break
        if time.monotonic() >= deadline:
            return
        time.sleep(0.8)
    with run.step("Solve Vinted slider then audio verification",
                  target="Vinted human verification",
                  metadata={"action_id": "vinted.safari_register",
                            "page_text_recorded": False,
                            "challenge_answer_recorded": False}) as step_id:
        result = resolve_human_verification(client)
        run.record_evidence(step_id, {
            "cleared": bool(result.get("cleared")),
            "mode": result.get("mode"),
            "attempts": result.get("attempts"),
            "slider_attempts": result.get("slider_attempts"),
            "digits_recorded": False,
            "reason": result.get("reason"),
        })
    if not result.get("cleared"):
        if result.get("reason") == "human_action_required":
            raise HumanRequired(
                "Complete Vinted's human verification on the iPhone, then resume this registration",
                page="Vinted human verification",
                options=["complete_on_device_then_resume_registration"],
            )
        raise HumanRequired("Vinted human verification could not be confirmed",
                            page="Vinted human verification",
                            options=["review_live_verification_page"])


def _find_mailbox_code_field(client: WDAClient) -> str:
    """Return the unique code input on the email-verification page."""
    for xpath in (
        "//XCUIElementTypeTextField[@value='Please enter verification code here']",
        "//XCUIElementTypeTextField[contains(@value,'verification code')"
        " or contains(@value,'Verification code') or contains(@value,'验证码')]",
        "//XCUIElementTypeTextField[contains(@name,'code') or contains(@label,'code')"
        " or contains(@name,'Code') or contains(@label,'Code')"
        " or contains(@name,'验证码') or contains(@label,'验证码')]",
    ):
        try:
            return client.find("xpath", xpath, timeout=2)
        except WDAError:
            continue
    raise WDAError("Mailbox verification code field was not unique")


def submit_mailbox_verification_code(run: Recorder, client: WDAClient, code: str) -> None:
    """Enter a holder-provided mailbox code. Digits may be recorded under project test auth."""
    digits = "".join(char for char in (code or "") if char.isalnum())
    if len(digits) < 4:
        raise HumanRequired("Mailbox verification code is missing or too short",
                            page="Vinted Safari email verification",
                            options=["provide_mailbox_code_or_authorize_mailbox_reader"])
    if not _email_verification_visible(client):
        raise HumanRequired("Safari is not on the Vinted email verification page",
                            page="Vinted Safari email verification",
                            options=["open_email_verification_page"])
    with run.step("Enter the mailbox verification code",
                  target="Vinted Safari email verification",
                  metadata={"action_id": "vinted.safari_register",
                            "mailbox_code_recorded": True}) as step_id:
        field = _find_mailbox_code_field(client)
        client.click(field)
        client.send_keys(field, digits)
        client.click(_unique_button(client, "Verify", timeout=5))
        time.sleep(2.5)
        run.record_evidence(step_id, {
            "mailbox_code_submitted": True,
            "mailbox_code_length": len(digits),
            "still_on_email_verification": _email_verification_visible(client),
        })
    if _email_verification_visible(client):
        raise HumanRequired("Mailbox verification code was rejected or the page did not advance",
                            page="Vinted Safari email verification",
                            options=["provide_fresh_mailbox_code"])


def _stop_at_email_verification(run: Recorder, client: WDAClient, *,
                                account_email: str,
                                mailbox_code: str | None = None,
                                action_id: str = "vinted.safari_register") -> None:
    blob = _visible_blob(client)
    if not _email_verification_visible(client, blob):
        return
    mailbox_code = acquire_email_verification_code(
        run, account_email=account_email, supplied_code=mailbox_code,
        action_id=action_id, client=client)
    submit_mailbox_verification_code(run, client, mailbox_code)
    return


def run(run: Recorder, client: WDAClient, *, account_index: int = 1,
        account=None, account_row: int | None = None,
        google_account_source: str = "local-workbook",
        resume_registration: bool = False,
        accept_terms_authorized: bool = True,
        mailbox_code: str | None = None,
        **_kwargs) -> dict:
    """Independent Task 3.1 entry. Runner creates the Safari WDA session."""
    resources = WorkflowResources()
    mailbox_code = mailbox_code or os.environ.get("VINTED_MAILBOX_CODE")
    if account is None:
        selected = tencent_docs.read_registration_account(account_index)
        account = selected
        account_row = selected.get("row") if isinstance(selected, dict) else getattr(selected, "row", account_row)
    # Normalize account object/dict from the workbook reader.
    if isinstance(account, dict):
        class _Account:
            pass
        wrapper = _Account()
        wrapper.email = account["email"]
        wrapper.password = account["password"]
        wrapper.row = account.get("row", account_row)
        account = wrapper
        account_row = wrapper.row

    if _google_mailbox(account.email):
        raise HumanRequired(
            "Task 3.1 currently implements the email signup route in Safari; "
            "Google OAuth in Safari Private Mode is not wired yet",
            page="Task 3.1 provider gate",
            options=["use_non_google_mailbox_or_extend_google_safari_route"],
        )

    username = None
    if resume_registration:
        username = _load_task3_username_checkpoint(account_row=account_row,
                                                   account_email=account.email)
    if not username:
        username = _random_username()
        _save_task3_username_checkpoint(account_row=account_row,
                                        account_email=account.email,
                                        username=username)

    # Runner already opened Safari; ensure Private Mode and the signup URL.
    # Re-create is avoided; operate on the active session.
    with run.step("Confirm Safari session is active",
                  target=SAFARI_BUNDLE_ID,
                  metadata={"action_id": "vinted.safari_register"}):
        _ = client.source()

    # Resume path: already past captcha, waiting on mailbox code.
    if resume_registration and _email_verification_visible(client):
        _stop_at_email_verification(run, client, account_email=account.email,
                                    mailbox_code=mailbox_code)
        blob = _visible_blob(client).casefold()
        registered_cues = ("home", "profile", "welcome", "feed", "inbox", "wardrobe")
        if any(cue in blob for cue in registered_cues):
            with run.step("Write the Safari registration username to the local workbook",
                          target=Path(resources.tencent_local_workbook_path).expanduser().name,
                          metadata={"action_id": "vinted.safari_register",
                                    "store_name_field": resources.tencent_store_name_field,
                                    "secret_values_recorded": False}) as step_id:
                try:
                    sheet_result = update_store_record(
                        document_name=resources.tencent_doc_name,
                        account_index=account_index,
                        store_name=username,
                        account_row=account_row,
                    )
                except TencentDocsReviewRequired as exc:
                    raise HumanRequired(str(exc), page="local workbook writeback",
                                        options=["review_target_workbook_or_cells"]) from exc
                run.record_evidence(step_id, sheet_result)
            _delete_task3_username_checkpoint(account_row)
            return {
                "action_id": "vinted.safari_register",
                "strategy_id": "safari-private-register-v1",
                "result": "vinted_safari_registration_and_username_verified",
                "document_row_updated": True,
                "password_maintenance": "vinted.password_number",
            }
        raise HumanRequired(
            "Mailbox code resume did not reach a recognizable signed-in page",
            page="Vinted Safari registration result",
            options=["review_safari_page_after_verification"],
        )

    # Private Mode entry — stop for the holder if controls are ambiguous.
    # Open Private + URL without recreating the WDA session.
    with run.step("Enter Safari Private Mode from the live session",
                  target="Safari",
                  metadata={"action_id": "vinted.safari_register"}) as step_id:
        try:
            # iPhone 11 / iOS 18.5: Tabs opens overview; Private is "Private, Tab Group".
            blob = _visible_blob(client)
            if "Private, Tab Group" not in blob:
                tabs = _unique_button(client, "Tabs", "Tab Overview", "页签", "标签页", timeout=5)
                client.click(tabs)
                time.sleep(1.0)
            private = client.find("accessibility id", "Private, Tab Group", timeout=5)
            client.click(private)
            time.sleep(0.8)
            try:
                client.click(_unique_button(client, "New tab", "New Tab", "Add Tab",
                                            "新建标签页", timeout=3))
                time.sleep(0.8)
            except WDAError:
                # Already on a private start page in some layouts.
                try:
                    client.click(_unique_button(client, "Done", timeout=2))
                    time.sleep(0.6)
                except WDAError:
                    pass
            after = _visible_blob(client).casefold()
            private_ok = ("private browsing" in after) or ("address" in after)
            run.record_evidence(step_id, {"private_mode_selected": private_ok,
                                          "private_control": "Private, Tab Group",
                                          "private_browsing_copy_visible": "private browsing" in after})
            if not private_ok:
                raise WDAError("Private Mode page cues were not visible after switching")
        except WDAError as exc:
            run.record_evidence(step_id, {"private_mode_selected": False})
            raise HumanRequired(
                "Could not uniquely enter Safari Private Mode; waiting for direction",
                page="Safari Private Mode",
                options=["confirm_safari_private_entry"],
            ) from exc

    _open_signup_url(run, client, DEFAULT_SIGNUP_URL)
    _solve_or_stop(run, client, wait_seconds=2)
    _accept_cookie_banner(run, client)
    _fill_email_signup(run, client, account=account, username=username)
    # Captcha often appears a few seconds after Continue.
    _solve_or_stop(run, client, wait_seconds=18)
    _stop_at_email_verification(run, client, account_email=account.email,
                                mailbox_code=mailbox_code)

    # After captcha + mailbox verification, look for a signed-in cue.
    blob = _visible_blob(client).casefold()
    if challenge_visible(client, blob):
        _solve_or_stop(run, client, wait_seconds=2)
        blob = _visible_blob(client).casefold()
    _stop_at_email_verification(run, client, account_email=account.email,
                                mailbox_code=mailbox_code)

    registered_cues = ("home", "profile", "welcome", "feed", "inbox", "wardrobe")
    if not any(cue in blob for cue in registered_cues):
        raise HumanRequired(
            "Safari registration did not reach a recognizable signed-in page after verification",
            page="Vinted Safari registration result",
            options=["review_safari_page_after_verification"],
        )

    with run.step("Write the Safari registration username to the local workbook",
                  target=Path(resources.tencent_local_workbook_path).expanduser().name,
                  metadata={"action_id": "vinted.safari_register",
                            "store_name_field": resources.tencent_store_name_field,
                            "secret_values_recorded": False}) as step_id:
        try:
            sheet_result = update_store_record(
                document_name=resources.tencent_doc_name,
                account_index=account_index,
                store_name=username,
                account_row=account_row,
            )
        except TencentDocsReviewRequired as exc:
            raise HumanRequired(str(exc), page="local workbook writeback",
                                options=["review_target_workbook_or_cells"]) from exc
        run.record_evidence(step_id, sheet_result)
    _delete_task3_username_checkpoint(account_row)
    return {
        "action_id": "vinted.safari_register",
        "strategy_id": "safari-private-register-v1",
        "result": "vinted_safari_registration_and_username_verified",
        "document_row_updated": True,
        "password_maintenance": "vinted.password_number",
    }
