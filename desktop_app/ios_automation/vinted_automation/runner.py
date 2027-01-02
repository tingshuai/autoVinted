"""Recorder-backed entry points for independent, versioned device actions."""

from __future__ import annotations

from db.client import Recorder
import base64
import os
import re
from pathlib import Path
import xml.etree.ElementTree as ET

from .actions import account_review, appeal_receipt, email_verification_resume, environment_refresh, google_signup, reinstall, safari_register, shadowrocket_network, wlan
from .actions import native_appeal
from .actions import vinted_login
from .actions import ios_ban_branch
from .actions.errors import HumanRequired, AccountBannedCompletion
from .desktop_account import active_account
from .desktop_mail import MailboxQuotaExhausted
from .ios_version_guard import assert_ios_version_unchanged
from .ios_flow import IOS_FLOW_ACTIONS, IOS_FLOW_NAME
from .paths import blocked_evidence_path
from .wda import WDAClient, WDAError
from .driver_diagnostics import driver_evidence
from . import diagnostics
from .wda_bootstrap import desktop_device_key
from .workflow_config import WorkflowResources
from .versioning import action_version

ACTION_CONFIG = {
    'vinted.login': ('iOS 端 Vinted 登录流程', google_signup.VINTED_BUNDLE_ID,
                     vinted_login.run, 'ios-vinted-existing-login-v1', 'vinted.login'),
    "vinted.native_appeal": ("Vinted iOS post-email-ban official appeal", google_signup.VINTED_BUNDLE_ID,
                              native_appeal.run, "vinted-ios-native-appeal-v1", "vinted.native_appeal"),
    "network.prepare": ("iOS assigned proxy preparation", shadowrocket_network.SHADOWROCKET,
                         shadowrocket_network.configure, "shadowrocket-socks5-v1", "network.prepare"),
    "network.disconnect": ("iOS proxy disconnect", shadowrocket_network.SHADOWROCKET,
                            shadowrocket_network.disconnect, "shadowrocket-disconnect-v1", "network.disconnect"),
    "wlan.toggle": ("WLAN off/on", wlan.SETTINGS_BUNDLE_ID, wlan.run,
                    "wda-settings-accessibility-v2", "wlan.toggle"),
    "environment.refresh": ("Environment refresh", "environment.refresh", environment_refresh.run,
                             "wda-chrome-amg-v1", "environment.refresh"),
    "vinted.reinstall": ("Vinted uninstall/reinstall", reinstall.APP_STORE_BUNDLE_ID, reinstall.run,
                         "devicectl-appstore-v10", "vinted.reinstall"),
    "vinted.google_signup": ("Vinted Google login", google_signup.VINTED_BUNDLE_ID, google_signup.run,
                              "vinted-google-oauth-v2", "vinted.google_signup"),
    "vinted.google_register": ("Vinted Google registration", google_signup.VINTED_BUNDLE_ID,
                                google_signup.run, "vinted-provider-aware-register-v36",
                                "vinted.google_register"),
    "vinted.safari_register": ("Vinted Safari private registration",
                               safari_register.SAFARI_BUNDLE_ID, safari_register.run,
                               "safari-private-register-v1", "vinted.safari_register"),
    "vinted.password_number": ("Vinted password and AD/phone number maintenance",
                               google_signup.VINTED_BUNDLE_ID, google_signup.run,
                               "vinted-password-number-v6", "vinted.password_number"),
    "vinted.account_review": ("Vinted mobile account review", google_signup.VINTED_BUNDLE_ID,
                              account_review.run, "vinted-mobile-profile-v1", "vinted.account_review"),
    "vinted.email_verify": ("Vinted confirmed account email verification", google_signup.VINTED_BUNDLE_ID,
                           email_verification_resume.run, "vinted-shared-email-recovery-v1", "vinted.email_verify"),
    "vinted.appeal_receipt": ("Vinted official appeal receipt review", appeal_receipt.SAFARI,
                               appeal_receipt.run, "vinted-safari-appeal-receipt-v2", "vinted.appeal_receipt"),
    "vinted.appeal_open": ("Open Vinted's official appeal page", appeal_receipt.SAFARI,
                            appeal_receipt.open_appeal, "vinted-safari-appeal-entry-v2", "vinted.appeal_open"),
}


def record_device_context(run, lease, *, desktop_device: bool):
    driver = "Appium XCUITest" if lease.appium_mode else "WDA direct"
    if desktop_device:
        device_id = desktop_device_key(lease.udid)
        model = lease.product_type or "iPhone"
        fingerprint = f"{device_id}-ios{lease.os_version}-{driver}"
    else:
        device_id = f"iphone11-ios{lease.os_version}"
        model = "iPhone 11"
        fingerprint = lease.environment_fingerprint
    metadata={
        "environment_fingerprint": fingerprint, "device_model": model,
        "ios_version": lease.os_version, "driver": driver,
        "driver_log_path":diagnostics.log_path(),
    }
    if desktop_device:
        from .device_routes import resolve_device_route
        route=resolve_device_route(lease.product_type,lease.os_version)
        metadata.update(device_route=route.id,device_route_transport=route.transport,
            amg_strategy=route.amg_strategy,wlan_row_strategy=route.wlan_row,
            shadowrocket_touch_strategy=route.shadowrocket_touch,vinted_checkbox_touch_strategy=route.vinted_checkbox_touch)
    run.update_context(device_id=device_id,metadata=metadata)


def _verify_ios_version(run, lease):
    with run.step("Verify iOS system version remained unchanged",
                  target="connected iPhone iOS version",
                  metadata={"ios_update_operations": 0}) as step_id:
        current_version = assert_ios_version_unchanged(lease.udid, lease.os_version)
        run.record_evidence(step_id, {
            "ios_version_before": lease.os_version,
            "ios_version_after": current_version,
            "unchanged": True,
        })


def _capture_safe_blocked_screenshot(client: WDAClient | None, run, run_id: str, *,
                                     require_ban_notice=False) -> str | None:
    """Save the original diagnostic image outside the repository."""
    if (client is None or not client.session_id or getattr(client,'transport_uncertain',False)
            or getattr(client,'source_unavailable',False)):
        return None
    step_name = ("Capture an original screenshot of the account ban notice" if require_ban_notice
                 else "Capture an original screenshot of the blocked page")
    with run.step(step_name,
                  target="iPhone diagnostic screenshot",
                  metadata={"page_text_recorded": False, "screenshot_added_to_database": False,
                            "screenshot_redacted": False}) as step_id:
        source = client.source()
        try:
            root = ET.fromstring(source)
        except ET.ParseError:
            run.record_evidence(step_id, {"screenshot_saved": False,
                                          "reason": "accessibility_tree_unreadable"})
            return None
        if require_ban_notice and not account_review.has_visible_ban_notice(root,getattr(client,'device_route',None)):
            run.record_evidence(step_id, {"screenshot_saved": False, "reason": "ban_notice_no_longer_visible"})
            return None
        if any(node.get("visible") not in {"false", "0"} and node.tag in {
                "XCUIElementTypeSecureTextField", "XCUIElementTypeTextField", "XCUIElementTypeTextView"}
               for node in root.iter()):
            run.record_evidence(step_id, {"screenshot_saved": False,
                                          "reason": "sensitive_input_field_visible"})
            return None
        encoded = client.request("GET", client._session_path("/screenshot")).get("value", "")
        image = base64.b64decode(encoded, validate=True)
        if not image.startswith(b"\x89PNG\r\n\x1a\n"):
            raise ValueError("The original iPhone screenshot was not a PNG")
        destination = blocked_evidence_path(run_id)
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(image)
        destination.chmod(0o600)
        run.record_evidence(step_id, {"screenshot_saved": True,
                                      "screenshot_saved_outside_project": True,
                                      "screenshot_redacted": False})
        return str(destination)


def _finish_saved_account_ban(run,client,lease,outcome):
    if lease:
        _verify_ios_version(run,lease)
    screenshot_path=None
    try:
        screenshot_path=_capture_safe_blocked_screenshot(client,run,run.run_id,require_ban_notice=True)
    except Exception:
        pass
    with run.step('Complete the flow with its saved account-ban business outcome',target='selected account') as sid:
        run.record_evidence(sid,{'flow_completed':True,'business_outcome_saved':True,
            'account_status':outcome.account_status,'registration_confirmed_preserved':True,
            'email_verification_confirmed':False,'phone_gate_reached':False,'ban_proof':outcome.proof,
            'screenshot_saved':bool(screenshot_path)})
    run.finish('passed',result_code='account_ban_handled',
        summary='Verified account ban saved; flow completed and stopped without claiming email/phone completion.')
    return {'status':'passed','run_id':run.run_id,'result':'account_ban_handled',
        'account_status':outcome.account_status,'phone_gate_reached':False,
        'email_verification_confirmed':False,'screenshot_path':screenshot_path}


def execute_action(action_id: str, *, wda_url: str | None = None, udid: str | None = None,
                   device_id: str | None = None, cycle_id: str | None = None,
                   allow_destructive: bool = False, account_index: int = 1,
                   strategy_id: str | None = None, account=None,
                   use_existing_google_account: bool = False,
                   browser_mode: str | None = None,
                   store_password: str | None = None,
                   google_account_source: str = "temporary-file",
                   resume_registration: bool = False,
                   accept_terms_authorized: bool = False,
                   account_row: int | None = None,
                   mailbox_code: str | None = None, on_recorded=None,
                   refresh_selector: str | None = None, desktop_device: bool = False,
                   on_refresh_state=None, review_shop_name: str | None = None,
                   review_email: str | None = None, on_review_result=None, review_requires_verified_email=False,
                   appeal_subject=None, on_appeal_result=None, desktop_refresh=None,
                   stop_at_email_verification=False, network_assignment=None,
                   network_reference=None, network_evidence=None):
    if resume_registration and action_id not in {"vinted.google_register", "vinted.safari_register"}:
        raise ValueError("Registration resume is valid only for registration tasks")
    if action_id in {"vinted.google_register", "vinted.safari_register"} and use_existing_google_account:
        raise ValueError("Registration cannot use the login-only existing-account shortcut")
    if action_id == "vinted.password_number" and (
            account_row is None or account_row < WorkflowResources().tencent_first_data_row):
        raise ValueError("vinted.password_number requires a valid explicit --account-row")
    if action_id == "vinted.account_review" and (
            not desktop_device or not review_shop_name or not review_email or on_review_result is None):
        raise ValueError("The mobile account review requires a selected desktop account and iPhone")
    if action_id in {"vinted.email_verify", "vinted.login"} and (not desktop_device or not udid):
        raise ValueError("Email verification recovery requires an explicitly selected desktop account and iPhone")
    if action_id in {"vinted.appeal_open", "vinted.appeal_receipt"} and (
            not desktop_device or not appeal_subject or on_appeal_result is None):
        raise ValueError("The official appeal task requires a selected case and iPhone")
    if action_id == 'vinted.native_appeal' and (not desktop_device or not udid or active_account.get() is None):
        raise ValueError('The iOS appeal requires the current selected account and original device')
    title, bundle_id, action_fn, default_strategy, label = ACTION_CONFIG[action_id]
    if browser_mode is None:
        browser_mode = "windows-uia" if os.name == "nt" else "apple-script"
    if strategy_id is None:
        strategy_id = default_strategy
        if os.name == "nt" and action_id == "vinted.reinstall":
            strategy_id = "appium-appstore-windows-v1"
    script_hash = action_version(action_id)
    recorded_device = (desktop_device_key(udid) if udid else None) if desktop_device else "iphone11"
    run = Recorder(title, device_id=recorded_device, app_name=bundle_id, flow_version=script_hash,
                   labels=[f"action:{label}", f"strategy:{strategy_id}",
                           ("driver:appium-xcuitest-windows" if os.name == "nt"
                            else "driver:wda-direct")] +
                          ([f"flow:{IOS_FLOW_NAME}"] if desktop_device and action_id in IOS_FLOW_ACTIONS else []) +
                          ([f"cycle:{cycle_id}"] if cycle_id else []))
    client = None
    lease = None
    preserve = False
    device_locale = 'unknown'
    binding=active_account.get()
    log_path=diagnostics.configure(run_id=run.run_id,cycle_id=cycle_id,action_id=action_id,
                                  udid=udid,code_version=script_hash,
                                  account_id=getattr(binding,'account_id',None),country=getattr(binding,'country',None))
    with run as action_run:
        try:
            action_run.update_context(metadata={'driver_log_path':log_path,'driver_log_initialization_failed':log_path is None})
            if on_recorded is not None:
                on_recorded(action_run.run_id)
            if log_path is None:
                raise WDAError('Driver diagnostic log could not be initialized; no device command was sent',
                               diagnostics={'reason_code':'driver_log_initialization_failed'})
            with action_run.step("Discover iPhone and ensure WDA is ready",
                                 target="selected iPhone" if desktop_device else "connected iPhone 11",
                                 metadata={"action_id": label, "strategy_id": strategy_id,
                                           "device_identifiers_redacted": True}):
                from .wda_bootstrap import ensure_wda
                lease = ensure_wda(wda_url=wda_url, udid=udid, device_id=device_id,
                                   forward_amg=action_id in {"environment.refresh", "vinted.password_number"},
                                   desktop_device=desktop_device)
                record_device_context(action_run, lease, desktop_device=desktop_device)
                diagnostics.update_context(product_type=lease.product_type,ios_version=lease.os_version)
                with action_run.step("Record read-only iOS system version baseline",
                                     target="connected iPhone iOS version",
                                     metadata={"ios_update_operations": 0}) as step_id:
                    action_run.record_evidence(step_id, {
                        "ios_version_before": lease.os_version,
                        "version_read_only": True,
                        "ios_update_operations": 0,
                    })
                client = WDAClient(lease.url, appium_mode=lease.appium_mode,
                                   platform_version=lease.os_version,
                                   appium_wda_url=lease.appium_wda_url,product_type=lease.product_type)
                client.udid = lease.udid

            if action_id in {'network.prepare', 'network.disconnect'}:
                client.create_session(bundle_id=shadowrocket_network.SHADOWROCKET, udid=lease.udid, preserve_app=True)
                if action_id == 'network.prepare':
                    reinstall._dismiss_pending_vinted_notifications(action_run, client, action_id='network.prepare')
                    result = shadowrocket_network.configure(action_run, client, network_assignment)
                    exit_result = shadowrocket_network.phone_exit(action_run, client, network_assignment,
                        'assigned-proxy')
                    shadowrocket_network.home(client)
                    result = {**result, 'exit': exit_result}
                else:
                    result = shadowrocket_network.disconnect(action_run, client)
                _verify_ios_version(action_run, lease)
                action_run.finish('passed', result_code='network_verified', summary=action_id + ' verified on assigned phone')
                return {'status': 'passed', 'run_id': action_run.run_id, **result}

            if action_id == "environment.refresh":
                browser = None
                if desktop_refresh is not None:
                    browser = environment_refresh.DesktopRefresh(desktop_refresh, on_refresh_state)
                elif browser_mode == "cua":
                    browser = environment_refresh.CUARefreshAck()
                elif browser_mode == "windows-uia":
                    browser = environment_refresh.WindowsChromeRefresh(selector=refresh_selector,
                                                                      observe=on_refresh_state)
                result = action_fn(action_run, wda_url=lease.url, udid=lease.udid,
                                   device_id=lease.device_id, browser=browser,
                                   client_factory=lambda _: client,
                                   amg_api_url=lease.amg_api_url, network_assignment=network_assignment,
                                   network_reference=network_reference, network_evidence=network_evidence)
                _verify_ios_version(action_run, lease)
                action_run.finish("passed", result_code="action_passed",
                                  summary="Proxy enabled, authorized refresh verified, and AMG one-tap action checked.")
                return {"status": "passed", "run_id": action_run.run_id, **result}

            with action_run.step("Create target iOS automation session", target=bundle_id,
                                 metadata={"action_id": label, "strategy_id": strategy_id}) as session_step_id:
                client.status()
                try:
                    client.create_session(bundle_id=bundle_id, udid=lease.udid,
                                      preserve_app=bool(resume_registration or
                                                        action_id in {
                                                            "vinted.google_register",
                                                            "vinted.safari_register",
                                                            "vinted.password_number",
                                                            "vinted.account_review",
                                                            "vinted.email_verify",
                                                            "vinted.login",
                                                            "vinted.appeal_receipt",
                                                            "vinted.appeal_open",
                                                            "vinted.native_appeal",
                                                        }))
                except WDAError as session_error:
                    # This also works before any Appium session exists. Keep the
                    # original launch response even if later cleanup commands fail.
                    try:
                        action_run.record_evidence(session_step_id, driver_evidence(client, session_error))
                    except Exception as evidence_error:
                        session_error.add_note('Driver evidence could not be saved: ' + type(evidence_error).__name__)
                    raise
                else:
                    action_run.record_evidence(session_step_id, driver_evidence(client))
                client.udid = lease.udid
            with action_run.step("Record device region locale for localization diagnostics",
                                 target="WDA device info", metadata={"action_id": label}) as step_id:
                try:
                    info = client.request('GET', '/wda/device/info').get('value', {})
                    candidate = info.get('currentLocale', '') if isinstance(info, dict) else ''
                    if isinstance(candidate, str) and re.fullmatch(r'[A-Za-z0-9_-]{2,35}', candidate):
                        device_locale = candidate
                except WDAError:
                    pass
                client.device_locale = device_locale
                action_run.record_evidence(step_id, {'device_region_locale': device_locale,
                                                     'ui_language_inferred': False})
            if action_id == "wlan.toggle":
                result = action_fn(action_run, client, strategy_id=strategy_id)
            elif action_id == "vinted.reinstall":
                result = action_fn(action_run, client, device_id or lease.device_id,
                                   strategy_id=strategy_id)
            elif action_id == "vinted.password_number":
                result = google_signup.set_vinted_password_for_task4(
                    action_run, client, account_index=account_index, account_row=account_row,
                    action_id=label, resources=WorkflowResources(), amg_api_url=lease.amg_api_url)
            elif action_id == "vinted.account_review":
                result = action_fn(action_run, client, bundle_id=bundle_id,
                                   store_name=review_shop_name, email=review_email,
                                   require_verified_email=review_requires_verified_email)
            elif action_id == "vinted.email_verify":
                result = action_fn(action_run, client)
            elif action_id == "vinted.login":
                result = action_fn(action_run, client)
            elif action_id == "vinted.native_appeal":
                result = action_fn(action_run, client)
            elif action_id == "vinted.appeal_receipt":
                result = action_fn(action_run, client, conversation=appeal_subject["conversation"],
                                   digest=appeal_subject["body_digest"], shop_name=appeal_subject["shop_name"])
            elif action_id == "vinted.appeal_open":
                result = action_fn(action_run, client, conversation=appeal_subject["conversation"],
                                   shop_name=appeal_subject["shop_name"])
            elif action_id == "vinted.safari_register":
                if resume_registration and account_row is None:
                    raise ValueError("Resuming Task 3.1 requires the explicit --account-row")
                result = action_fn(action_run, client, account_index=account_index, account=account,
                                   google_account_source=google_account_source or "local-workbook",
                                   resume_registration=resume_registration,
                                   account_row=account_row,
                                   accept_terms_authorized=True,
                                   mailbox_code=mailbox_code)
            else:
                if action_id == "vinted.google_register" and resume_registration and account_row is None:
                    raise ValueError("Resuming Task 3 requires the explicit --account-row")
                options = {"stop_at_email_verification": True} if stop_at_email_verification else {}
                result = action_fn(action_run, client, account_index=account_index, account=account,
                                   use_existing_google_account=use_existing_google_account,
                                   intent="register" if action_id == "vinted.google_register" else "login",
                                   store_password=store_password,
                                   google_account_source=google_account_source,
                                   resume_registration=resume_registration,
                                   account_row=account_row,
                                   accept_terms_authorized=(accept_terms_authorized or
                                       action_id == "vinted.google_register"),
                                   mailbox_code=mailbox_code, **options)
            if action_id == "vinted.account_review" and result["account_status"] == "已封禁":
                try:
                    _capture_safe_blocked_screenshot(client, action_run, action_run.run_id, require_ban_notice=True)
                except (OSError, ValueError, WDAError):
                    pass
            _verify_ios_version(action_run, lease)
            if action_id == "vinted.account_review":
                with action_run.step("Save the verified mobile account review to the desktop business database"):
                    on_review_result(result, action_run.run_id)
            if action_id in {"vinted.appeal_open", "vinted.appeal_receipt"}:
                with action_run.step("Save the verified official appeal result to the selected account") as step:
                    notice_at = result.get("official_notice_at")
                    saved = on_appeal_result(action_run.run_id, notice_at)
                    if notice_at:
                        action_run.record_evidence(step, {"official_notice_time_saved": saved})
            action_run.finish("passed", result_code="action_passed",
                              summary=f"{title} completed and its postcondition was checked.")
            return {"status": "passed", **result}
        except google_signup.EmailVerificationCheckpoint:
            preserve = True
            _verify_ios_version(action_run, lease)
            screenshot_path = _capture_safe_blocked_screenshot(client, action_run, action_run.run_id)
            if not screenshot_path:
                raise WDAError("Could not obtain evidence of the Vinted email verification page")
            action_run.finish("passed", result_code="email_verification_checkpoint",
                              summary="Reached Vinted email verification. The acceptance run stopped before reading or submitting a code.")
            return {"status": "passed", "run_id": action_run.run_id,
                    "page": "已到达 Vinted 邮箱验证页（初步验收）", "screenshot_path": screenshot_path}
        except AccountBannedCompletion as exc:
            preserve = True
            return _finish_saved_account_ban(action_run,client,lease,exc)
        except MailboxQuotaExhausted as exc:
            if action_id == 'vinted.login':
                action_run.finish('blocked', result_code='mailbox_quota_exhausted', summary=str(exc))
                return {'status':'blocked','run_id':action_run.run_id,'result':'mailbox_quota_exhausted'}
            preserve=True
            saved_ban=ios_ban_branch.save_visible_ban(action_run,client,action_id) if desktop_device and action_id != 'vinted.login' else None
            if saved_ban is not None:return _finish_saved_account_ban(action_run,client,lease,saved_ban)
            binding=active_account.get()
            if binding is None:raise
            with action_run.step('End iOS email processing for exhausted Xinlan quota',target='current selected account') as sid:
                action_run.record_evidence(sid,{'quota_exhausted':True,'quota_scope':exc.scope,
                    'new_code_requested':False,'email_completion_confirmed':False})
            saved=binding.request('mailbox-quota-complete',{'runId':action_run.run_id,'stepId':sid})
            if saved.get('saved') is not True:raise WDAError('Quota waiting outcome was not saved')
            action_run.finish('passed',result_code='mailbox_quota_exhausted',
                summary='Confirmed Xinlan quota exhaustion; original registration/state preserved, no resend; normal cleanup follows.')
            return {'status':'passed','run_id':action_run.run_id,'result':'mailbox_quota_exhausted',
                'email_verification_confirmed':False,'shop_status':saved.get('shop_status')}
        except HumanRequired as exc:
            preserve = True
            saved_ban=ios_ban_branch.save_visible_ban(action_run,client,action_id) if desktop_device and action_id != 'vinted.login' else None
            if saved_ban is not None:return _finish_saved_account_ban(action_run,client,lease,saved_ban)
            if lease:
                _verify_ios_version(action_run, lease)
            screenshot_path = None
            try:
                screenshot_path = _capture_safe_blocked_screenshot(client, action_run,
                                                                   action_run.run_id)
            except Exception:
                # Keep the safe stop outcome even if evidence capture itself is unavailable.
                screenshot_path = None
            action_run.finish("blocked", result_code="holder_action_required",
                              summary=f"{exc.page}; available action-holder categories: {', '.join(exc.options) or 'confirmation'}. No secret values recorded.")
            return {"status": "blocked", "run_id": action_run.run_id,
                    "page": exc.page, "options": exc.options,
                    "screenshot_path": screenshot_path}
        except WDAError as exc:
            failure_evidence = driver_evidence(client, exc)
            saved_ban=ios_ban_branch.save_visible_ban(action_run,client,action_id) if desktop_device and action_id != 'vinted.login' else None
            if saved_ban is not None:
                preserve=True
                return _finish_saved_account_ban(action_run,client,lease,saved_ban)
            if lease:
                _verify_ios_version(action_run, lease)
            try:
                if action_id in {'environment.refresh', 'network.prepare', 'network.disconnect'}:
                    shadowrocket_network.capture_scene(action_run, client, str(exc))
                else:
                    _capture_safe_blocked_screenshot(client, action_run, action_run.run_id)
            except Exception:
                pass
            # Do not collect page source: authentication screens can contain secrets.
            # An unknown UI failure can have causes other than an unsupported language.
            with action_run.step("Record the exact automation failure and UI classification",
                                 target=label, metadata={"action_id": label,
                                 "category": "device_app_startup_failed" if client and not client.session_id and
                                     client.app_store_startup is not None else "ui_unrecognized_or_unavailable",
                                 "language": "unknown", "device_region_locale": device_locale,
                                 "screen_content_recorded": False,
                                 "exception_type": type(exc).__name__}) as step_id:
                action_run.record_evidence(step_id, {
                    "exception_type": type(exc).__name__,
                    "screen_content_recorded": False,
                })
                language = {'language': 'unknown'}
                if (client and client.session_id and not getattr(client,'transport_uncertain',False)
                        and not getattr(client,'source_unavailable',False)):
                    try:
                        from .localization import infer_ui_language
                        language = infer_ui_language(client.source())
                    except WDAError:
                        pass
                action_run.record_evidence(step_id, {'ui_language_guess': language,
                                                    'screen_content_recorded': False,
                                                    **failure_evidence})
                raise exc
        except Exception as exc:
            saved_ban=ios_ban_branch.save_visible_ban(action_run,client,action_id) if desktop_device and action_id != 'vinted.login' else None
            if saved_ban is not None:
                preserve=True
                return _finish_saved_account_ban(action_run,client,lease,saved_ban)
            if lease:
                _verify_ios_version(action_run, lease)
            try:
                _capture_safe_blocked_screenshot(client, action_run, action_run.run_id)
            except Exception:
                pass
            with action_run.step("Record unexpected automation failure", target=label):
                raise exc
        finally:
            diagnostics.emit('driver_flow_closing',preserve_session=preserve,
                             transport_uncertain=bool(client and client.transport_uncertain))
            if client and not preserve:
                try:
                    client.quit()
                except WDAError:
                    # App Store can replace its accessibility session during
                    # an OS-managed authentication/download transition.
                    pass
            if lease and (desktop_device or not preserve):
                try:lease.close()
                finally:diagnostics.close()
            elif lease is None:diagnostics.close()
