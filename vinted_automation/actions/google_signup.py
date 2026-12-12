"""Vinted's official Google OAuth registration path with explicit safe stops."""

from __future__ import annotations

import time

from ..credentials import load_temporary_account
from ..wda import WDAClient, WDAError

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
    client.click(client.find_any([
        ("accessibility id", "Next"), ("accessibility id", "下一步"),
        ("xpath", "//XCUIElementTypeButton[contains(@label, 'Next') or contains(@label, '下一步')]")
    ], timeout=8))


def _verified_password_entry(run, client: WDAClient, password: str, *, recovery: bool = False):
    field = client.find("xpath", "//XCUIElementTypeSecureTextField", timeout=8)
    client.send_keys(field, password)
    with run.step("Verify password entry without saving its content", target="Google show-password control",
                  metadata={"action_id": "vinted.google_signup", "verification": "in-memory comparison"}):
        show = client.find_any([
            ("accessibility id", "Show password"), ("accessibility id", "显示密码"),
            ("xpath", "//XCUIElementTypeButton[contains(@label, 'Show password') or contains(@label, '显示密码')]")
        ], timeout=5)
        client.click(show)
        visible_field = client.find("xpath", "//XCUIElementTypeTextField", timeout=5)
        actual = client.attribute(visible_field, "value")
        if actual != password:
            raise WDAError("Typed password did not match the authorized local credential")
        client.click(show)


def run(run, client: WDAClient, *, account_index: int = 1) -> dict:
    account = load_temporary_account(account_index)
    with run.step("Choose Vinted signup rather than existing-account login", target=VINTED_BUNDLE_ID,
                  metadata={"action_id": "vinted.google_signup", "choice": "sign up"}):
        signup = client.find_any([
            ("accessibility id", "Sign up for Vinted"), ("accessibility id", "注册 Vinted"),
            ("xpath", "//XCUIElementTypeButton[contains(@label, 'Sign up for Vinted')]")
        ], timeout=12)
        client.click(signup)

    with run.step("Choose Google as the Vinted signup method", target="Vinted authorization options",
                  metadata={"action_id": "vinted.google_signup", "method": "Google OAuth"}):
        google = client.find_any([
            ("accessibility id", "Continue with Google"), ("accessibility id", "使用 Google 继续"),
            ("xpath", "//XCUIElementTypeButton[contains(@label, 'Continue with Google') or contains(@label, 'Google')]")
        ], timeout=10)
        client.click(google)
        time.sleep(1)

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
            if "welcome_view" not in client.source() and "authorization_options_view" not in client.source():
                raise
            client.tap_relative(0.66, 0.576)
            time.sleep(3)

    try:
        another = client.find_any([
            ("accessibility id", "Use another account"), ("accessibility id", "使用其他账号"),
            ("xpath", "//XCUIElementTypeButton[contains(@label, 'Use another account') or contains(@label, '使用其他账号')]")
        ], timeout=6)
        with run.step("Choose the explicitly supplied Google account", target="Google account chooser",
                      metadata={"action_id": "vinted.google_signup", "account_index": account_index}):
            client.click(another)
    except WDAError:
        pass

    with run.step("Enter the authorized temporary Google account identifier", target="Google email field",
                  metadata={"action_id": "vinted.google_signup", "account_index": account_index,
                            "value_recorded": False}):
        email_field = client.find_any([
            ("xpath", "//XCUIElementTypeTextField"),
            ("xpath", "//XCUIElementTypeOther[@name='Email or phone']")
        ], timeout=10)
        client.send_keys(email_field, account.email)
    with run.step("Submit the Google account identifier", target="Google sign-in next button",
                  metadata={"action_id": "vinted.google_signup", "value_recorded": False}):
        _click_next(client)
    time.sleep(2)

    with run.step("Enter the authorized Google password", target="Google password field",
                  metadata={"action_id": "vinted.google_signup", "account_index": account_index,
                            "value_recorded": False}):
        _verified_password_entry(run, client, account.password)
    with run.step("Submit the authorized Google password", target="Google sign-in next button",
                  metadata={"action_id": "vinted.google_signup", "value_recorded": False}):
        _click_next(client)
    time.sleep(3)

    source = client.source()
    if any(term in source for term in ("Try another way", "试试其他方式")):
        password_recovery_attempted = False
        for attempt in range(1, 4):
            if not any(term in source for term in ("Try another way", "试试其他方式")):
                break
            with run.step("Select Google Try another way and inspect recovery option",
                          target="Google identity verification options",
                          metadata={"action_id": "vinted.google_signup", "choice": "Try another way",
                                    "attempt": attempt}):
                client.click(client.find_any(TRY_ANOTHER_WAY, timeout=5))
            time.sleep(2)
            source = client.source()
            if (not password_recovery_attempted
                    and any(term in source for term in ("last password", "最后一次", "印象中"))):
                with run.step("Submit the supplied password to Google's remembered-password check",
                              target="Google account recovery password field",
                              metadata={"action_id": "vinted.google_signup", "value_recorded": False}):
                    _verified_password_entry(run, client, account.password, recovery=True)
                    _click_next(client)
                password_recovery_attempted = True
                time.sleep(3)
                source = client.source()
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
    if any(term in source for term in ("Terms of Service", "服务条款")) and any(
        term in source for term in ("Create account", "创建账号", "Agree", "同意")
    ):
        raise HumanRequired("Vinted account creation requires action-time legal-term confirmation",
                            page="Vinted terms and account creation")
    if "authorization_options_view" in source:
        raise WDAError("Google OAuth returned to Vinted without completing registration")
    return {"action_id": "vinted.google_signup", "strategy_id": "vinted-google-oauth-v1",
            "result": "oauth_returned", "legal_terms_accepted": False}
