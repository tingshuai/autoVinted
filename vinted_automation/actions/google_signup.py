"""Vinted's official Google OAuth registration path with explicit safe stops."""

from __future__ import annotations

import time
import re
import string
import xml.etree.ElementTree as ET

from ..credentials import load_temporary_account
from ..wda import WDAClient, WDAError
from ..localization import _xpath_literal, find_localized, has_localized
from ..workflow_config import WorkflowResources
from .reinstall import _detect_install_sheet
from .tencent_docs import TencentDocsReviewRequired, update_store_record

VINTED_BUNDLE_ID = "lt.manodrabuziai.fr"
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


def _classify_auth_page(source: str) -> dict:
    """Return safe page/option flags without persisting screen text or field values."""
    lower = source.casefold()
    flags = {
        "try_another_way_visible": has_localized(source, "try_another_way"),
        "identity_verification_visible": has_localized(source, "verify_identity") or any(
            term in lower for term in ("verify your identity", "verify it's you", "verify it’s you",
                                       "验证您的身份", "验证是您本人", "证明您是本人")),
        "recovery_email_option_visible": has_localized(source, "recovery_email") or "recovery email" in lower,
        "recovery_phone_option_visible": any(term in lower for term in ("phone", "电话号码", "短信")),
        "device_confirmation_option_visible": any(term in lower for term in ("qr", "二维码", "check your phone", "检查您的手机")),
        "terms_page_visible": has_localized(source, "terms_of_service") or any(
            term in lower for term in ("terms of service", "terms and conditions", "服务条款")),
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
        if source != previous and (any(has_localized(source, key) for key in
                                      ('try_another_way', 'verify_identity', 'wrong_password',
                                       'recovery_email', 'terms_of_service')) or any(term in lower for term in (
            "try another way", "试试其他方式", "verify it’s you", "verify it's you",
            "verify your identity", "验证您的身份", "couldn’t sign you in", "couldn't sign you in",
            "sign up form", "agree to the terms", "同意服务条款",
            "wrong password", "密码错误", "recovery email", "辅助邮箱",
            "check your phone", "检查您的手机", "verification code", "验证码",
            "验证是您本人", "证明您是本人", "选择验证方式", "无法登录", "无法验证", "密码有误",
            "continue to vinted", "继续前往", "home_tab", "profile_tab",
            "username", "用户名", "昵称", "get started", "welcome_view"
        ))):
            return source
        time.sleep(0.5)
    raise WDAError("Google sign-in did not reach a recognizable result before timeout")


def _verified_password_entry(run, client: WDAClient, password: str, *, recovery: bool = False,
                             action_id: str = "vinted.google_signup"):
    field = client.find("xpath", "//XCUIElementTypeSecureTextField", timeout=30)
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


def _complete_vinted_registration(run, client: WDAClient, *, store_password: str,
                                  account_index: int, action_id: str) -> dict:
    """Finish only recognizable Vinted registration pages; unknown screens stop safely."""
    if len(store_password) != 8 or any(c not in string.ascii_letters + string.digits
                                       for c in store_password):
        raise ValueError("Vinted store password must be exactly 8 alphanumeric characters")
    suggested_username = None

    # Vinted suggests a username on the registration form. Preserve it verbatim;
    # never invent a replacement or record the suggested value.
    with run.step("Use Vinted's suggested username", target="Vinted username registration form",
                  metadata={"action_id": action_id, "suggested_value_recorded": False}) as step_id:
        source = client.source()
        if any(term in source.lower() for term in ("terms of service", "terms and conditions",
                                                    "服务条款", "同意服务条款")):
            raise HumanRequired("Vinted legal terms require action-time review",
                                page="Vinted legal terms")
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

    # If Vinted requires a store password, enter the explicitly supplied value.
    # This project authorizes recording this specific password in Recorder; the
    # action deliberately keeps it out of evidence, errors, stdout and screenshots.
    with run.step("Set the Vinted store password when requested", target="Vinted registration password",
                  metadata={"action_id": action_id, "credential": "authorized_store_password",
                            "value_recorded": False}) as step_id:
        source = client.source()
        if any(term in source.lower() for term in ("terms of service", "terms and conditions",
                                                    "服务条款", "同意服务条款")):
            raise HumanRequired("Vinted legal terms require action-time review",
                                page="Vinted legal terms")
        try:
            password_field = client.find("xpath", "//XCUIElementTypeSecureTextField", timeout=2)
        except WDAError:
            run.record_evidence(step_id, {"password_field_present": False})
        else:
            client.click(password_field)
            client.send_keys(password_field, store_password)
            run.record_evidence(step_id, {"password_field_present": True,
                                          "password_value_entered": True,
                                          "password_value_recorded": False})
            try:
                submit = find_localized(client, "continue", timeout=3)
            except WDAError:
                submit = find_localized(client, "next", timeout=3)
            client.click(submit)

    # Handle only non-committal welcome steps and notification permission.
    # Legal agreement checkboxes are intentionally never auto-selected.
    for _ in range(6):
        source = client.source()
        lower = source.lower()
        if any(term in lower for term in ("terms of service", "terms and conditions",
                                          "agree to the terms", "服务条款", "同意服务条款")):
            raise HumanRequired("Vinted legal terms require action-time review",
                                page="Vinted legal terms")
        if any(term in lower for term in ("home_tab", "profile_tab")):
            if not suggested_username:
                raise HumanRequired("Vinted account home appeared without a verified suggested username",
                                    page="Vinted registration identity",
                                    options=["review_tencent_docs_row_mapping"])
            resources = WorkflowResources()
            with run.step("Update the mapped Tencent Docs store fields",
                          target=resources.tencent_doc_name,
                          metadata={"action_id": action_id,
                                    "sheet": resources.tencent_sheet_name,
                                    "account_index": account_index,
                                    "store_name_field": resources.tencent_store_name_field,
                                    "store_password_field": resources.tencent_store_password_field,
                                    "secret_values_recorded": False}) as step_id:
                try:
                    sheet_result = update_store_record(
                        document_name=resources.tencent_doc_name,
                        account_index=account_index,
                        store_name=suggested_username,
                        store_password=store_password,
                    )
                except TencentDocsReviewRequired as exc:
                    raise HumanRequired(str(exc), page="Tencent Docs store row update",
                                        options=["review_target_workbook_or_cells"]) from exc
                run.record_evidence(step_id, sheet_result)
            return {"action_id": action_id, "strategy_id": "vinted-google-oauth-register-v2",
                    "result": "vinted_registration_verified_and_document_updated",
                    "legal_terms_accepted": False,
                    "username_source": "vinted_page_suggestion",
                    "document_row_updated": True}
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
        store_password: str | None = None) -> dict:
    if intent not in {"login", "register"}:
        raise ValueError("intent must be login or register")
    if intent == "register" and use_existing_google_account:
        raise ValueError("Registration requires the explicitly selected Google account flow")
    if intent == "register" and (not isinstance(store_password, str)
                                  or len(store_password) != 8
                                  or any(c not in string.ascii_letters + string.digits
                                         for c in store_password)):
        raise ValueError("Vinted store password must be exactly 8 alphanumeric characters")
    action_id = "vinted.google_register" if intent == "register" else "vinted.google_signup"
    # A caller may supply a short-lived credential object from an approved live
    # source. It stays in process memory and is never serialized by this action.
    if account is None and not use_existing_google_account:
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
    if intent == "register":
        with run.step("Choose Vinted registration (not login)", target=VINTED_BUNDLE_ID,
                      metadata={"action_id": "vinted.google_register",
                                "choice": "register"}) as step_id:
            source = client.source()
            if has_localized(source, "sign_up"):
                client.click(find_localized(client, "sign_up", timeout=8))
                run.record_evidence(step_id, {"registration_entry": "explicit_sign_up"})
            elif "welcome_view" in source:
                run.record_evidence(step_id, {
                    "registration_entry": "welcome_google_registration",
                    "login_selected": False,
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
    with run.step("Select Google as the Vinted registration method" if intent == "register"
                  else "Select Google as the Vinted login method",
                  target="Vinted authorization options",
                  metadata={"action_id": action_id, "method": "Google OAuth",
                            "choice": "register" if intent == "register" else "existing_account_login"}):
        client.click(google)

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

    with run.step("Inspect the optional Google account chooser", target="Google account chooser",
                  metadata={"action_id": action_id, "account_index": account_index}) as step_id:
        try:
            another = find_localized(client, 'another_account', timeout=6)
        except WDAError:
            run.record_evidence(step_id, {'other_account_option_detected': False})
        else:
            client.click(another)
            run.record_evidence(step_id, {'other_account_option_detected': True,
                                          'choice': 'use_another_account'})

    with run.step("Enter the authorized temporary Google account identifier", target="Google email field",
                  metadata={"action_id": action_id, "account_index": account_index,
                            "value_recorded": False}):
        email_field = client.find_any([
            ("xpath", "//XCUIElementTypeWebView//XCUIElementTypeTextField"),
            ("xpath", "//XCUIElementTypeOther[@name='Email or phone']"),
            ("xpath", "//XCUIElementTypeTextField[contains(@label, 'mail') or contains(@label, '邮箱') or contains(@label, '电子邮件')]")
        ], timeout=10)
        client.click(email_field)
        client.send_keys(email_field, account.email)
        if client.attribute(email_field, "value").strip().lower() != account.email.strip().lower():
            raise WDAError("Google account identifier was not entered in the expected field")
    with run.step("Submit the Google account identifier", target="Google sign-in next button",
                  metadata={"action_id": action_id, "value_recorded": False}):
        _click_next(client)

    with run.step("Enter the authorized Google password", target="Google password field",
                  metadata={"action_id": action_id, "account_index": account_index,
                            "value_recorded": False}):
        _verified_password_entry(run, client, account.password, action_id=action_id)
    with run.step("Submit the authorized Google password", target="Google sign-in next button",
                  metadata={"action_id": action_id, "value_recorded": False}):
        _click_next(client)
    with run.step("Wait for a recognizable Google authentication result", target="Google authentication",
                  metadata={"action_id": action_id}) as step_id:
        source = _wait_after_password(client)
        run.record_evidence(step_id, _classify_auth_page(source))
    if has_localized(source, 'try_another_way'):
        password_recovery_attempted = False
        for attempt in range(1, 4):
            if not has_localized(source, 'try_another_way'):
                break
            with run.step("Select Google Try another way and inspect recovery option",
                          target="Google identity verification options",
                          metadata={"action_id": action_id, "choice": "Try another way",
                                    "attempt": attempt}) as step_id:
                client.click(find_localized(client, 'try_another_way', timeout=5))
            source = _wait_after_password(client, previous=source)
            run.record_evidence(step_id, _classify_auth_page(source))
            try:
                client.find("xpath", "//XCUIElementTypeSecureTextField", timeout=1)
                visible_secure = True
            except WDAError:
                visible_secure = False
                source = client.source()
            recovery_email_page = has_localized(source, 'recovery_email') or any(term in source for term in ("recovery email", "辅助邮箱", "辅助电子邮箱"))
            if (not password_recovery_attempted and visible_secure and not recovery_email_page
                    and any(term in source for term in ("last password", "最后一次", "印象中"))):
                with run.step("Submit the supplied password to Google's remembered-password check",
                              target="Google account recovery password field",
                              metadata={"action_id": action_id, "value_recorded": False}):
                    _verified_password_entry(run, client, account.password, recovery=True,
                                             action_id=action_id)
                    _click_next(client)
                password_recovery_attempted = True
                source = _wait_after_password(client, previous=source)
        # Recovery email, phone, QR/device confirmation, or an insufficient-information page
        # needs account-holder context not present in the temporary account file.
        options = []
        for label, terms in {
            "recovery_email": ("recovery email", "辅助邮箱", "辅助邮箱地址"),
            "recovery_phone": ("phone", "电话号码", "短信"),
            "device_confirmation": ("iPhone", "设备", "QR", "二维码"),
            "insufficient_information": ("could not verify", "信息不足", "无法登录"),
        }.items():
            if any(term in source for term in terms):
                options.append(label)
        raise HumanRequired("Google requires account-holder recovery information or confirmation",
                            page="Google identity verification", options=options)

    # Legal acceptance is a separate action-time gate and is never clicked here.
    if has_localized(source, 'terms_of_service') or (any(term in source for term in ("Terms of Service", "Terms and Conditions", "服务条款")) and any(
        term in source for term in ("Create account", "创建账号", "Agree", "同意")
    )):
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
                                              account_index=account_index,
                                              action_id=action_id)
    if not any(term in lower for term in ("home_tab", "profile_tab")):
        raise WDAError("Google authentication did not establish a verified Vinted login")
    return {"action_id": action_id, "strategy_id": "vinted-google-oauth-register-v1"
            if intent == "register" else "vinted-google-oauth-v2",
            "result": "vinted_registration_verified" if intent == "register"
            else "vinted_login_verified", "legal_terms_accepted": False}
