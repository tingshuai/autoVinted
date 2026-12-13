"""Vinted's official Google OAuth registration path with explicit safe stops."""

from __future__ import annotations

import time
import xml.etree.ElementTree as ET

from ..credentials import load_temporary_account
from ..wda import WDAClient, WDAError
from ..localization import find_localized, has_localized
from .reinstall import _detect_install_sheet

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
            "continue to vinted", "继续前往", "home_tab", "profile_tab"
        ))):
            return source
        time.sleep(0.5)
    raise WDAError("Google sign-in did not reach a recognizable result before timeout")


def _verified_password_entry(run, client: WDAClient, password: str, *, recovery: bool = False):
    field = client.find("xpath", "//XCUIElementTypeSecureTextField", timeout=30)
    client.click(field)
    client.send_keys(field, password)
    with run.step("Verify password entry without saving its content", target="Google show-password control",
                  metadata={"action_id": "vinted.google_signup", "verification": "in-memory comparison"}):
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


def run(run, client: WDAClient, *, account_index: int = 1, account=None) -> dict:
    # A caller may supply a short-lived credential object from an approved live
    # source. It stays in process memory and is never serialized by this action.
    if account is None:
        account = load_temporary_account(account_index)
    with run.step("Check for first-launch wireless data permission", target="Vinted startup",
                  metadata={"action_id": "vinted.google_signup"}) as permission_step:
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
    with run.step("Choose existing-account Vinted login", target=VINTED_BUNDLE_ID,
                  metadata={"action_id": "vinted.google_signup", "choice": "login"}):
        signup = find_localized(client, 'sign_in', timeout=45)
        client.click(signup)

    with run.step("Choose Google as the Vinted signup method", target="Vinted authorization options",
                  metadata={"action_id": "vinted.google_signup", "method": "Google OAuth"}):
        google = client.find_any([
            ("accessibility id", "Continue with Google"), ("accessibility id", "使用 Google 继续"),
            ("xpath", "//XCUIElementTypeButton[contains(@label, 'Continue with Google') or contains(@label, 'Google')]")
        ], timeout=10)
        client.click(google)

    with run.step("Continue through the iOS Google sign-in handoff", target="iOS Google sign-in permission sheet",
                  metadata={"action_id": "vinted.google_signup", "choice": "Continue"}):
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

    with run.step("Inspect the optional Google account chooser", target="Google account chooser",
                  metadata={"action_id": "vinted.google_signup", "account_index": account_index}) as step_id:
        try:
            another = find_localized(client, 'another_account', timeout=6)
        except WDAError:
            run.record_evidence(step_id, {'other_account_option_detected': False})
        else:
            client.click(another)
            run.record_evidence(step_id, {'other_account_option_detected': True,
                                          'choice': 'use_another_account'})

    with run.step("Enter the authorized temporary Google account identifier", target="Google email field",
                  metadata={"action_id": "vinted.google_signup", "account_index": account_index,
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
                  metadata={"action_id": "vinted.google_signup", "value_recorded": False}):
        _click_next(client)

    with run.step("Enter the authorized Google password", target="Google password field",
                  metadata={"action_id": "vinted.google_signup", "account_index": account_index,
                            "value_recorded": False}):
        _verified_password_entry(run, client, account.password)
    with run.step("Submit the authorized Google password", target="Google sign-in next button",
                  metadata={"action_id": "vinted.google_signup", "value_recorded": False}):
        _click_next(client)
    with run.step("Wait for a recognizable Google authentication result", target="Google authentication",
                  metadata={"action_id": "vinted.google_signup"}):
        source = _wait_after_password(client)
    if has_localized(source, 'try_another_way'):
        password_recovery_attempted = False
        for attempt in range(1, 4):
            if not has_localized(source, 'try_another_way'):
                break
            with run.step("Select Google Try another way and inspect recovery option",
                          target="Google identity verification options",
                          metadata={"action_id": "vinted.google_signup", "choice": "Try another way",
                                    "attempt": attempt}):
                client.click(find_localized(client, 'try_another_way', timeout=5))
            source = _wait_after_password(client, previous=source)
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
                              metadata={"action_id": "vinted.google_signup", "value_recorded": False}):
                    _verified_password_entry(run, client, account.password, recovery=True)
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
    if not any(term in lower for term in ("home_tab", "profile_tab")):
        raise WDAError("Google authentication did not establish a verified Vinted login")
    return {"action_id": "vinted.google_signup", "strategy_id": "vinted-google-oauth-v2",
            "result": "vinted_login_verified", "legal_terms_accepted": False}
