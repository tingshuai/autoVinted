"""Use an explicitly supplied mailbox code on a verified Vinted email page."""
from __future__ import annotations

import time
import xml.etree.ElementTree as ET
import os
import base64
import subprocess
import unicodedata

from .errors import HumanRequired
from ..wda import WDAClient, WDAError
from .mailbox_code_provider import fetch_code


def refresh_stale_desktop_code(run, client: WDAClient, *, action_id: str,
                               first_lookup_empty: bool = False) -> bool:
    from ..desktop_account import active_account
    binding = active_account.get()
    requested_at = binding.code_requested_at() if binding else None
    if (not binding or not binding.mailbox or not requested_at
            or (not first_lookup_empty and time.time() - requested_at <= 600)):
        return False
    request_new_vinted_email_code(run, client, action_id=action_id,
                                   first_lookup_empty=first_lookup_empty,
                                   account_email=binding.read()["email"])
    binding.mark_code_resent()
    return True


def request_new_vinted_email_code(run, client: WDAClient, *, action_id: str,
                                  first_lookup_empty: bool = False,
                                  account_email: str | None = None) -> None:
    with run.step("Request a fresh Vinted email verification code",
                  target="Vinted email verification",
                  metadata={"action_id": action_id, "previous_code_expired": not first_lookup_empty,
                            "first_lookup_empty": first_lookup_empty}) as step:
        resend = ("//XCUIElementTypeButton[@label='Resend verification code' "
                  "or @name='Resend verification code']")
        try:
            button = client.find("xpath", resend, timeout=1)
        except WDAError:
            if not email_verification_visible(client):
                raise HumanRequired("The iPhone is not on Vinted email verification",
                                    page="Vinted email verification",
                                    options=["review_the_live_email_verification_page"])
            selector = ("//*[self::XCUIElementTypeButton or self::XCUIElementTypeStaticText]"
                        "[@label=\"Didn't receive our email?\" or @name=\"Didn't receive our email?\"]")
            client.click(client.find("xpath", selector, timeout=5))
            button = client.find("xpath", resend, timeout=5)
        if account_email:
            source = client.source()
            if account_email.casefold() not in source.casefold():
                from ..offline_ocr import BINARY
                encoded = client.request("GET", client._session_path("/screenshot")).get("value", "")
                screenshot = base64.b64decode(encoded, validate=True)
                result = subprocess.run([str(BINARY), "stdin", "stdout", "-l", "eng", "--psm", "11"],
                                        input=screenshot, stdout=subprocess.PIPE,
                                        stderr=subprocess.DEVNULL, timeout=20, check=False)
                if result.returncode or account_email.casefold() not in result.stdout.decode(
                        "utf-8", errors="replace").casefold():
                    raise HumanRequired("The resend page does not show the selected account email",
                                        page="Vinted email resend",
                                        options=["review_selected_account"])
        client.click(button)
        # The native resend sheet dismisses itself after submission. A Back
        # here would leave verification and return to Vinted's signup entry.
        deadline = time.monotonic() + 12
        while time.monotonic() < deadline and not email_verification_visible(client):
            time.sleep(.5)
        if not email_verification_visible(client):
            raise HumanRequired("Vinted did not return to the email verification page after resend",
                                page="Vinted email resend", options=["review_the_live_page"])
        run.record_evidence(step, {"fresh_code_requested": True, "verification_page_restored": True})


def verify_with_mailbox_code(run, client: WDAClient, *, account_email: str | None,
                             supplied_code: str | None, action_id: str) -> None:
    from ..desktop_mail import NoFreshMailboxCode
    from ..desktop_account import active_account
    binding = active_account.get()
    if binding and hasattr(binding, 'accepted_email_checkpoint'):
        with run.step('Confirm accepted iOS registration in shared account',
                      target='desktop account', metadata={'action_id': action_id}) as step:
            binding.accepted_email_checkpoint(account_email or '')
            run.record_evidence(step, {'registration_confirmed': True,
                                       'username_checkpoint_matched': True,
                                       'email_verification_visible': True,
                                       'username_value_recorded': False})
    resent = False
    if not supplied_code:
        resent = refresh_stale_desktop_code(run, client, action_id=action_id)
    try:
        code = acquire_email_verification_code(
            run, account_email=account_email, supplied_code=supplied_code, action_id=action_id)
    except NoFreshMailboxCode:
        if resent or not refresh_stale_desktop_code(run, client, action_id=action_id,
                                                     first_lookup_empty=True):
            raise
        code = acquire_email_verification_code(
            run, account_email=account_email, supplied_code=None, action_id=action_id)
    submit_email_verification_code(run, client, code, action_id=action_id)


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
        root = ET.Element("App")
    parts = []
    for node in root.iter():
        if node.get("visible") in {"false", "0"}:
            continue
        parts.extend(node.get(key, "") for key in ("label", "name", "value"))
    text = " ".join(parts).casefold()
    def matches(value: str) -> bool:
        return (("email verification" in value or "verify your email" in value)
                and "verification code" in value
                and "verify you're human" not in value
                and "verify you are human" not in value)

    ax_visible = matches(text)
    if os.name != "nt":
        return ax_visible
    # Vinted's embedded verification page can be visible while its AX tree
    # exposes no text. Read only the two page cues from an in-memory screenshot.
    from ..offline_ocr import BINARY
    if not BINARY.is_file():
        return ax_visible
    try:
        encoded = client.request("GET", client._session_path("/screenshot")).get("value", "")
        screenshot = base64.b64decode(encoded, validate=True)
        result = subprocess.run([str(BINARY), "stdin", "stdout", "-l", "eng", "--psm", "11"],
                                input=screenshot, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, timeout=20, check=False)
    except (AttributeError, OSError, TypeError, ValueError, subprocess.SubprocessError, WDAError):
        return ax_visible
    if result.returncode:
        return ax_visible
    return matches(result.stdout.decode("utf-8", errors="replace").casefold())


def phone_registration_gate_visible(source: str) -> bool:
    """Recognize the iOS phone gate by its visible heading and action.

    Keep locale vocabulary here so a new Vinted language can be added without
    changing registration state handling. An unknown page stays unclassified.
    """
    try:
        root = ET.fromstring(source)
    except ET.ParseError:
        return False

    def normalize(value: str) -> str:
        return "".join(character for character in unicodedata.normalize("NFKD", value.casefold())
                       if not unicodedata.combining(character))

    headings, actions = [], []
    phone_prompt_view = False
    for node in root.iter():
        if node.get("visible") in {"false", "0"}:
            continue
        label = normalize(node.get("label") or node.get("name") or "")
        if node.tag in {"XCUIElementTypeNavigationBar", "NavigationBar"} and (
                node.get("name") == "VintedVerificationImplementation.PhoneVerificationPromptView"):
            phone_prompt_view = True
        if node.tag in {"XCUIElementTypeStaticText", "StaticText", "XCUIElementTypeOther", "Other"}:
            headings.append(label)
        elif node.tag in {"XCUIElementTypeButton", "Button"}:
            actions.append(label)
    # Vinted exposes a language-independent native view identity on the live
    # phone gate. Require an actionable button so an incomplete transition does
    # not mark the account verified.
    if phone_prompt_view and len([action for action in actions if action]) >= 2:
        return True
    # Each tuple holds the heading's phone term, its security/account cue, and
    # the button's phone term and add/verify verb for one supported language.
    locales = (
        ("phone number", ("secure your account",), "phone number", ("add", "verify")),
        ("numero di telefono", ("account", "sicurezza"), "numero di telefono", ("aggiungi", "verifica")),
        ("numero de telephone", ("compte", "secur"), "numero de telephone", ("ajouter", "verifier")),
        ("telefonnummer", ("konto", "sicher"), "telefonnummer", ("hinzufugen", "bestatigen")),
        ("numero de telefono", ("cuenta", "segur"), "numero de telefono", ("anadir", "agregar", "verificar")),
        ("手机号", ("账户", "账号", "安全"), "手机号", ("添加", "验证", "绑定")),
    )
    return any(any(phone in heading and any(cue in heading for cue in cues)
                   for heading in headings)
               and any(button_phone in action and any(verb in action for verb in verbs)
                       for action in actions)
               for phone, cues, button_phone, verbs in locales)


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
