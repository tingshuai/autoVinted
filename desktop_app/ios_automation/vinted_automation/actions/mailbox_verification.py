"""Use an explicitly supplied mailbox code on a verified Vinted email page."""
from __future__ import annotations

import time
import random
import re
import xml.etree.ElementTree as ET
import os
import base64
import subprocess
import unicodedata
from datetime import datetime, timezone

from .errors import HumanRequired
from ..wda import WDAClient, WDAError
from .mailbox_code_provider import fetch_code
from ..session_wait import keep_session_alive
from ..diagnostics import emit


def _receipt_failure(reason, message):
    emit('mail_receipt_rejected',reason_code=reason)
    raise WDAError(message,diagnostics={'reason_code':reason})


def check_code_validity(binding, *, reserve_seconds=0):
    if binding is None or not getattr(binding,'shared_mailbox',False):return
    receipt=getattr(binding,'last_code_receipt',None) or {}
    try:
        expires=datetime.fromisoformat(receipt['expiresAt'].replace('Z','+00:00')).timestamp()
        requested=datetime.fromisoformat(receipt['requestedAfter'].replace('Z','+00:00')).timestamp()
        seconds=receipt['validForSeconds']
        if (receipt.get('validitySource')!='mail-body' or receipt.get('expiryBasis')!='request-time-conservative'
                or not isinstance(seconds,int) or isinstance(seconds,bool) or not 60<=seconds<=3600
                or abs(expires-requested-seconds)>.001):raise ValueError('Invalid validity evidence')
    except (KeyError,TypeError,ValueError,AttributeError):
        _receipt_failure('email_code_validity_unknown','The email code has no consistent explicit mail-body validity evidence')
    if time.time()+reserve_seconds>=expires:
        _receipt_failure('email_code_expired','The email code expired or has insufficient time for this single submission')
    return {'expires_at':receipt['expiresAt'],'valid_for_seconds':seconds,'expiry_basis':receipt['expiryBasis']}


def refresh_stale_desktop_code(run, client: WDAClient, *, action_id: str,
                               first_lookup_empty: bool = False) -> bool:
    from ..desktop_account import active_account
    binding = active_account.get()
    requested_at = binding.code_requested_at() if binding else None
    if not binding or not binding.mailbox:
        return False
    shared = getattr(binding, 'shared_mailbox', False)
    needs_fresh_request = shared and not getattr(binding, 'fresh_code_for_current_task', False)
    if not needs_fresh_request and not first_lookup_empty:
        # Waiting duration alone is not evidence that a platform code expired.
        return False
    request_new_vinted_email_code(run, client, action_id=action_id,
                                   first_lookup_empty=first_lookup_empty,
                                   account_email=binding.read()["email"])
    return True


def request_new_vinted_email_code(run, client: WDAClient, *, action_id: str,
                                  first_lookup_empty: bool = False,
                                  account_email: str | None = None) -> None:
    with run.step("Request a fresh Vinted email verification code",
                  target="Vinted email verification",
                  metadata={"action_id": action_id, "previous_code_expired": False,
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
            time.sleep(random.uniform(.45, 1.2))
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
        deadline = time.monotonic() + 6
        while str(client.attribute(button, 'enabled')).strip().casefold() not in {'true', '1'}:
            if time.monotonic() >= deadline:
                raise HumanRequired('The resend button is disabled; no new request was recorded or clicked',
                                    page='Vinted email resend', options=['review_the_live_page'])
            time.sleep(.5)
        time.sleep(random.uniform(.45, 1.2))
        if str(client.attribute(button, 'enabled')).strip().casefold() not in {'true', '1'}:
            raise HumanRequired('The resend button became disabled before the click; no request was recorded',
                                page='Vinted email resend', options=['review_the_live_page'])
        from ..desktop_account import active_account
        binding = active_account.get()
        if binding:
            # Persist after the click delay, immediately before the actual click.
            binding.mark_code_resent()
        client.click(button)
        # The native resend sheet dismisses itself after submission. A Back
        # here would leave verification and return to Vinted's signup entry.
        deadline = time.monotonic() + 12
        while time.monotonic() < deadline and not email_verification_visible(client):
            time.sleep(.5)
        if not email_verification_visible(client):
            raise HumanRequired("Vinted did not return to the email verification page after resend",
                                page="Vinted email resend", options=["review_the_live_page"])
        run.record_evidence(step, {"fresh_code_requested": True, "verification_page_restored": True,
                                   **({"shared_task_id": binding.prepared_task_id}
                                      if binding and getattr(binding, 'shared_mailbox', False) else {})})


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
    if binding and hasattr(binding, 'prepare_code'):
        with run.step('Prepare the selected account on shared Xinlan before requesting a code',
                      target='shared Xinlan', metadata={'action_id': action_id}) as step:
            prepared = binding.prepare_code()
            run.record_evidence(step, prepared)
    resent = False
    if not supplied_code:
        resent = refresh_stale_desktop_code(run, client, action_id=action_id)
    try:
        code = acquire_email_verification_code(
            run, account_email=account_email, supplied_code=supplied_code, action_id=action_id, client=client)
    except NoFreshMailboxCode:
        if resent or not refresh_stale_desktop_code(run, client, action_id=action_id,
                                                     first_lookup_empty=True):
            raise
        code = acquire_email_verification_code(
            run, account_email=account_email, supplied_code=None, action_id=action_id, client=client)
    submit_email_verification_code(run, client, code, action_id=action_id)


def acquire_email_verification_code(run, *, account_email: str | None,
                                    supplied_code: str | None, action_id: str,
                                    client: WDAClient | None = None) -> str:
    if supplied_code:
        return supplied_code
    from ..desktop_account import active_account
    if binding := active_account.get():
        with run.step("Verify the current account and retrieve a fresh Vinted email code",
                      target="desktop account mailbox", metadata={"action_id": action_id}) as step:
            if client is None:
                raise WDAError('The selected phone session is required before waiting for mailbox delivery')
            before = binding.read()
            requested_at = binding.code_requested_at()
            original_session = client.session_id
            original_task = getattr(binding, 'prepared_task_id', None)
            with keep_session_alive(client, run, step) as wait:
                # Refuse an already expired session before consuming mailbox work.
                wait.tick(force=True)
                code = binding.read_code(account_email)
                wait.tick(force=True)
            run.record_evidence(step, {"fresh_code_received": True, "selected_account_matched": True,
                                       **wait.evidence()})
        with run.step('Recheck the original account, phone session and fresh code before entry',
                      target='Vinted email verification', metadata={'action_id': action_id}) as step:
            try:
                _recheck_code_context(client, binding, account_email, before, requested_at,
                                      original_session, original_task, code, action_id)
                run.record_evidence(step, {'original_session_verified': True, 'original_account_verified': True,
                                           'original_network_context_verified': True,
                                           'current_page_email_verified': True, 'fresh_receipt_verified': True,
                                           'registration_repeated': False, 'session_recreated': False,
                                           **(check_code_validity(binding) or {})})
            except WDAError as error:
                run.record_evidence(step, {'driver_error': {'message': str(error),
                                                           **getattr(error, 'diagnostics', {})},
                                           'code_entered': False, 'session_recreated': False})
                raise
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


def _recheck_code_context(client, binding, account_email, before, requested_at,
                          original_session, original_task, code, action_id):
    """Read-only checks. A lost/ambiguous session stops; no automatic recreation."""
    if client.session_id != original_session:
        raise WDAError('The original phone session changed while awaiting its email code')
    current = binding.read()
    address = (account_email or '').strip().casefold()
    if not address or current.get('email', '').strip().casefold() != address or before.get('email', '').strip().casefold() != address:
        raise WDAError('The selected account changed during mailbox waiting')
    if binding.code_requested_at() != requested_at or getattr(binding, 'prepared_task_id', None) != original_task:
        raise WDAError('The original mailbox request context changed during waiting')
    if getattr(binding, 'shared_mailbox', False):
        original = before.get('session_context')
        context = current.get('session_context')
        if (not isinstance(original, dict) or context != original or
                not all(original.get(key) for key in ('jobId', 'accountId', 'country', 'udid', 'pairKey')) or
                str(original['accountId']) != str(binding.account_id) or original['country'] != binding.country or
                not client.udid or original['udid'].casefold() != client.udid.casefold()):
            raise WDAError('The original account, device and network ownership cannot be verified')
        receipt = getattr(binding, 'last_code_receipt', None)
        expected_sender = {'GB': 'no-reply@vinted.co.uk', 'IT': 'no-reply@vinted.it'}.get(binding.country)
        try:
            received = datetime.fromisoformat(receipt['receivedAt'].replace('Z', '+00:00')).timestamp()
            request = datetime.fromisoformat(receipt['requestedAfter'].replace('Z', '+00:00')).timestamp()
        except (TypeError, KeyError, ValueError, AttributeError) as error:
            raise WDAError('The fresh mailbox receipt has no usable message and request timestamps') from error
        if receipt.get('email') != address or receipt.get('recipient') != address or receipt.get('sender') != expected_sender:
            _receipt_failure('email_code_identity_mismatch','The returned code mailbox, recipient or official sender does not match')
        if not requested_at or abs(request-requested_at)>.001 or received<=request or received>time.time()+60:
            _receipt_failure('email_code_request_mismatch','The returned code timestamps do not match this fresh request')
        if not re.fullmatch(r'[0-9]{6}',code or ''):
            _receipt_failure('email_code_format_invalid','The returned email code is not a unique six-digit value')
        validity=check_code_validity(binding)
        emit('mail_receipt_verified',message_age_seconds=round(time.time()-received,3),**validity)
    info = client.device_request('GET', '/wda/activeAppInfo').get('value', {})
    expected_bundle = 'com.apple.mobilesafari' if action_id == 'vinted.safari_register' else 'lt.manodrabuziai.fr'
    if not isinstance(info, dict) or info.get('bundleId') != expected_bundle:
        raise WDAError('Vinted is not the current phone application before code entry')
    source = client.source()
    if not email_verification_visible(client, source):
        raise WDAError('The current phone page is no longer email verification; no code was entered')
    try:
        root = ET.fromstring(source)
        text = ' '.join(node.get(key, '') for node in root.iter()
                        if node.get('visible') not in {'false', '0'} for key in ('label', 'name', 'value'))
    except ET.ParseError:
        text = ''
    pattern = r'(?<![A-Za-z0-9.!#$%&\x27*+/=?^_`{|}~-])'+re.escape(address)+r'(?![A-Za-z0-9.-])'
    if not re.search(pattern, text, re.I):
        from ..offline_ocr import BINARY
        encoded = client.request('GET', client._session_path('/screenshot')).get('value', '')
        screenshot = base64.b64decode(encoded, validate=True)
        result = subprocess.run([str(BINARY), 'stdin', 'stdout', '-l', 'eng', '--psm', '11'],
                                input=screenshot, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                timeout=20, check=False)
        if result.returncode or not re.search(pattern, result.stdout.decode('utf-8', 'replace'), re.I):
            raise WDAError('The current email verification page cannot confirm the original account email')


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


def confirm_phone_gate_after_code(run, source, binding, slot, username, *, action_id):
    """Observe the real gate; the desktop verifies its same-account delivery chain."""
    if not phone_registration_gate_visible(source) or not username or binding is None:
        raise HumanRequired('The current phone gate is not tied to the selected account context',
                            page='Vinted phone registration gate', options=['review_registration_identity'])
    with run.step('Confirm Vinted phone verification gate after email code submission',
                  target='Vinted phone verification', metadata={'action_id': action_id}) as phone_step:
        run.record_evidence(phone_step, {'phone_gate_visible': True,
                                          'phone_number_entered': False,
                                          'current_device_session': True})
    proof = {'runId': run.run_id, 'phoneGateStepId': phone_step}
    with run.step('Save email completion after verifying the same-account code and phone-gate evidence',
                  target='selected desktop account', metadata={'action_id': action_id}) as step:
        if getattr(binding, 'shared_mailbox', False):
            result = binding.complete_at_phone_gate(slot, username, proof=proof)
        else:
            result = binding.complete_at_phone_gate(slot, username)
        if not result or result.get('verified') is not True:
            raise HumanRequired('The current phone gate lacks a verified matching code-submission chain',
                                page='Vinted phone registration gate', options=['review_registration_identity'])
        run.record_evidence(step, {'email_verification_advanced': True,
                                   'phone_number_required': True, 'phone_number_entered': False,
                                   'same_account_code_chain_verified': True,
                                   'shop_status': result.get('shop_status')})
    return result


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


def _code_page_state(client: WDAClient, *, code_entered=False) -> tuple[bool, bool]:
    """Return (still on email page, submit busy) without recording page values."""
    source = client.source()
    try:
        root = ET.fromstring(source)
    except ET.ParseError as error:
        raise WDAError("Email verification accessibility state is unreadable") from error
    visible = [node for node in root.iter() if node.get("visible") not in {"false", "0"}]
    labels = " ".join(node.get(key, "") for node in visible for key in ("label", "name", "value")).casefold()
    if "your session has been blocked" in labels:
        from ..desktop_account import active_account
        if binding := active_account.get():
            if getattr(binding, 'shared_mailbox', False):
                binding.request('email-blocked', {})
        raise HumanRequired("Vinted blocked this email verification session; no retry or resend was attempted",
                            page="验证邮箱失败：站点会话已阻断", options=["review_the_live_page"])
    busy = any(node.tag == "XCUIElementTypeActivityIndicator" or
               (code_entered and node.tag == "XCUIElementTypeButton" and
                (node.get("label") or node.get("name") or "").strip().casefold() in {"verify", "verify email", "验证", "验证邮箱"}
                and node.get("enabled") in {"false", "0"}) for node in visible)
    return email_verification_visible(client, source), busy


def submit_email_verification_code(run, client: WDAClient, code: str, *, action_id: str) -> None:
    try:
        return _submit_email_verification_code(run, client, code, action_id=action_id)
    except WDAError as error:
        with run.step('Preserve complete driver exception during email code entry',
                      target='original iPhone session', metadata={'action_id': action_id}) as step:
            run.record_evidence(step, {'driver_error': {'message': str(error),
                                                       **getattr(error, 'diagnostics', {})},
                                       'submission_retried': False, 'session_recreated': False})
        raise


def _submit_email_verification_code(run, client: WDAClient, code: str, *, action_id: str) -> None:
    from ..desktop_account import active_account
    binding=active_account.get()
    check_code_validity(binding,reserve_seconds=60)
    value = (code or "").strip()
    if not re.fullmatch(r"[0-9]{6}", value):
        raise HumanRequired("Mailbox verification requires a single six-digit numeric code",
                            page="Vinted email verification", options=["provide_a_fresh_mailbox_code"])
    still_email, _busy = _code_page_state(client)
    if not still_email:
        raise HumanRequired("The iPhone is not on Vinted email verification",
                            page="Vinted email verification", options=["review_the_live_email_verification_page"])
    if _busy:
        raise HumanRequired("A previous code operation is still busy; stopped before entering another code",
                            page="Vinted email verification", options=["review_the_live_page"])
    with run.step("Enter the mailbox verification code", target="Vinted email verification",
                  metadata={"action_id": action_id, "mailbox_code_recorded": False}) as step_id:
        field = _code_field(client)
        if re.fullmatch(r"[0-9]+", client.attribute(field, "value").strip()):
            raise HumanRequired("The verification field already contains digits; stopped before repeating an uncertain operation",
                                page="Vinted email verification", options=["review_the_live_page"])
        time.sleep(random.uniform(.45, 1.2))
        if not _code_page_state(client)[0]:
            raise WDAError("Email verification page changed before focusing its code field")
        client.click(field)
        time.sleep(random.uniform(.35, .85))
        readback = False
        clicked = False
        advanced = False
        for index, character in enumerate(value):
            check_code_validity(binding)
            if not _code_page_state(client)[0]:
                raise HumanRequired("Email verification page changed before all code digits were entered",
                                    page="Vinted email verification", options=["review_the_live_page"])
            client.send_keys(field, character)
            time.sleep(random.uniform(.10, .26))
            if index < len(value) - 1 and not _code_page_state(client)[0]:
                raise HumanRequired("Email verification changed during code entry; submission outcome is unconfirmed",
                                    page="Vinted email verification", options=["review_the_live_page"])
        # Some forms submit on the final digit. Observe that transition before
        # looking for a button or doing anything that could submit a second time.
        time.sleep(.8)
        still_email, busy = _code_page_state(client, code_entered=True)
        if not still_email:
            advanced = True
        else:
            try:
                readback = client.attribute(field, "value") == value
            except WDAError:
                if _code_page_state(client, code_entered=True)[0]:
                    raise
                advanced = True
            if not advanced and not readback:
                raise WDAError("Mailbox verification code read-back did not match the entered digits")
        if not advanced:
            time.sleep(random.uniform(.45, 1.1))
            still_email, busy = _code_page_state(client, code_entered=True)
            if not still_email:
                advanced = True
            elif busy:
                deadline = time.monotonic() + 15
                while time.monotonic() < deadline:
                    time.sleep(.5)
                    if not _code_page_state(client, code_entered=True)[0]:
                        advanced = True
                        break
                if not advanced:
                    raise HumanRequired("A code submission may already be in progress; stopped before another click",
                                        page="Vinted email verification", options=["review_the_live_page"])
            else:
                button_names = ("Verify", "验证", "Verify email", "验证邮箱")
                button_xpath = "//XCUIElementTypeButton[" + " or ".join(
                    f"@name='{name}' or @label='{name}'" for name in button_names) + "]"
                button = client.find("xpath", button_xpath, timeout=5)
                # Check again after finding the control; that lookup can race
                # the native form's automatic submission.
                still_email, busy = _code_page_state(client, code_entered=True)
                if not still_email:
                    advanced = True
                elif busy:
                    raise HumanRequired("A code submission started while locating its button; stopped before another click",
                                        page="Vinted email verification", options=["review_the_live_page"])
                else:
                    check_code_validity(binding)
                    client.click(button)
                    clicked = True
                    time.sleep(2.5)
                    advanced = not _code_page_state(client, code_entered=True)[0]
        if not advanced:
            raise HumanRequired("Vinted did not advance after the code operation; stopped without another submission",
                                page="Vinted email verification", options=["review_the_live_page"])
        run.record_evidence(step_id, {"mailbox_code_entered": True, "mailbox_code_recorded": False,
                                      "mailbox_code_length": len(value), "code_readback_verified": readback,
                                      "explicit_submit_clicks": int(clicked),
                                      "page_changed_without_manual_submit": not clicked,
                                      "email_verification_page_advanced": True,
                                      "email_verification_confirmed_by_settings": False})
