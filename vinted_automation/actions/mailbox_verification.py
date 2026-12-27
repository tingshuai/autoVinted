"""Use an explicitly supplied mailbox code on a verified Vinted email page."""
from __future__ import annotations

import time
import xml.etree.ElementTree as ET
import os

from .errors import HumanRequired
from ..wda import WDAClient, WDAError
from .mailbox_code_provider import fetch_code


def acquire_email_verification_code(run, *, account_email: str | None,
                                    supplied_code: str | None, action_id: str) -> str:
    if supplied_code:
        return supplied_code
    from ..desktop_account import active_account
    if binding := active_account.get():
        with run.step("Verify the current account and retrieve a fresh Vinted email code",
                      target="desktop account mailbox", metadata={"action_id": action_id}) as step:
            code = binding.read_code(account_email)
            run.record_evidence(step, {"fresh_code_received": True, "selected_account_matched": True})
            return code
    if all(os.environ.get(key) for key in (
            "VINTED_BHMAILER_BASE_URL", "VINTED_BHMAILER_UID", "VINTED_BHMAILER_SIGN")):
        with run.step("Retrieve a fresh Vinted email code from the configured mailbox API",
                      target="selected workbook mailbox",
                      metadata={"action_id": action_id, "provider": "BHMailer",
                                "mailbox_code_recorded": False}) as step_id:
            code = fetch_code(account_email or "")
            run.record_evidence(step_id, {"fresh_code_received": True,
                                          "mailbox_code_recorded": False,
                                          "selected_account_matched": bool(account_email)})
            return code
    raise HumanRequired(
        "Vinted sent a mailbox code; provide it manually or configure the authorized BHMailer HTTP API",
        page="Vinted email verification",
        options=["provide_mailbox_code_and_resume_registration",
                 "configure_authorized_bhmailer_api"])


def email_verification_visible(client: WDAClient, source: str | None = None) -> bool:
    try:
        root = ET.fromstring(source if source is not None else client.source())
    except ET.ParseError:
        return False
    parts = []
    for node in root.iter():
        if node.get("visible") in {"false", "0"}:
            continue
        parts.extend(node.get(key, "") for key in ("label", "name", "value"))
    text = " ".join(parts).casefold()
    return ("email verification" in text and "verification code" in text
            and "verify you're human" not in text
            and "verify you are human" not in text)


def _code_field(client: WDAClient) -> str:
    selectors = (
        "//XCUIElementTypeTextField[@value='Please enter verification code here']",
        "//XCUIElementTypeTextField[contains(@value,'verification code') or contains(@value,'Verification code') or contains(@value,'验证码')]",
        "//XCUIElementTypeTextField[contains(@name,'code') or contains(@label,'code') or contains(@name,'Code') or contains(@label,'Code') or contains(@name,'验证码') or contains(@label,'验证码')]",
    )
    found = []
    for xpath in selectors:
        try:
            element = client.find("xpath", xpath, timeout=1)
            if element not in found:
                found.append(element)
        except WDAError:
            continue
    if len(found) != 1:
        raise WDAError("Mailbox verification code field was not uniquely identified")
    return found[0]


def submit_email_verification_code(run, client: WDAClient, code: str, *, action_id: str) -> None:
    value = "".join(char for char in (code or "") if char.isalnum())
    if not 4 <= len(value) <= 16:
        raise HumanRequired("Mailbox verification code is missing or has an invalid length",
                            page="Vinted email verification",
                            options=["provide_a_fresh_mailbox_code"])
    if not email_verification_visible(client):
        raise HumanRequired("The iPhone is not on Vinted email verification",
                            page="Vinted email verification",
                            options=["review_the_live_email_verification_page"])
    with run.step("Enter the mailbox verification code", target="Vinted email verification",
                  metadata={"action_id": action_id, "mailbox_code_recorded": True}) as step_id:
        field = _code_field(client)
        client.click(field)
        client.send_keys(field, value)
        button_names = ("Verify", "验证", "Verify email", "验证邮箱")
        button_xpath = "//XCUIElementTypeButton[" + " or ".join(
            f"@name='{name}' or @label='{name}'" for name in button_names
        ) + "]"
        client.click(client.find("xpath", button_xpath, timeout=5))
        time.sleep(2.5)
        if email_verification_visible(client):
            raise HumanRequired("Vinted did not advance after the mailbox code was submitted",
                                page="Vinted email verification",
                                options=["provide_a_fresh_mailbox_code"])
        run.record_evidence(step_id, {"mailbox_code_submitted": True,
                                      "mailbox_code_length": len(value),
                                      "email_verification_page_advanced": True})
