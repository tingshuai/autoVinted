"""Uninstall Vinted and reinstall it from its official App Store listing."""

from __future__ import annotations

import subprocess
import time
import base64
import json
import os
import re
import xml.etree.ElementTree as ET
from pathlib import Path

from ..device import app_is_installed, uninstall_app
from ..wda import WDAClient, WDAError
from . import wlan
from ..localization import CATALOG, find_localized, has_localized, labels
from ..offline_ocr import recognize_sheet
from .. import credential_store
from .errors import HumanRequired

VINTED_BUNDLE_ID = "lt.manodrabuziai.fr"
APP_STORE_BUNDLE_ID = "com.apple.AppStore"
SHADOWROCKET_BUNDLE_ID = "com.liguangming.Shadowrocket"
APPLE_CREDENTIAL_SERVICE = "com.vinted.xcode.apple-account"
SHEET_RECOGNIZER = Path(__file__).resolve().parents[1] / "native" / "app_store_sheet.swift"
OCR_STORE_AUTH_SETTLE_SECONDS = 30
APP_INSTALL_WAIT_SECONDS = 30 * 60
INSTALL_WAIT_REPORT_SECONDS = 30


def _detect_install_sheet(client: WDAClient, *, allow_fallback: bool = False,
                          fallback_modes=('install', 'authorized_password', 'always_require')) -> dict:
    # Called only for a stalled App Store state. Screen bytes and recognized
    # text stay in memory; the recognizer outputs only a decision and coordinates.
    encoded = client.request("GET", client._session_path("/screenshot")).get("value", "")
    screen = base64.b64decode(encoded)
    if os.name == "nt":
        # Swift/Vision and xcrun are macOS-only. Windows uses the configured
        # local Tesseract binary and fails closed when it is unavailable.
        return recognize_sheet(screen, modes=fallback_modes if allow_fallback else ('install',),
                               require_enabled_sign_in=True)
    result = subprocess.run(["xcrun", "swift", str(SHEET_RECOGNIZER), str(CATALOG)],
                            input=screen, capture_output=True, timeout=45)
    if result.returncode:
        raise WDAError("App Store sheet recognition failed")
    try:
        decision = json.loads(result.stdout)
        if allow_fallback and decision.get('state') == 'unknown':
            possible = (decision.get('vinted_visible') or
                        (decision.get('store_visible') and decision.get('known_account_visible')))
            if possible:
                return recognize_sheet(screen, modes=fallback_modes,
                                       account_verified_by_vision=bool(decision.get('store_visible') and
                                                                       decision.get('known_account_visible')))
        return decision
    except (ValueError, TypeError) as exc:
        raise WDAError("App Store sheet recognition returned an invalid result") from exc


def _apple_password() -> str:
    if os.name == "nt":
        # A user may provide the App Store credential for this one Windows
        # task run. Consume it from the process environment once; never save
        # it in Recorder, a file, or a command-line argument.
        supplied = os.environ.pop("VINTED_APP_STORE_PASSWORD", None)
        if supplied:
            return supplied
        try:
            return credential_store.read()
        except OSError:
            pass
        raise HumanRequired(
            "App Store authentication requires the authorized password to be stored in Windows Credential Manager",
            page="App Store authentication",
            options=["complete_apple_account_authentication_on_device_then_resume_task"],
        )
    result = subprocess.run(
        ["security", "find-generic-password", "-s", APPLE_CREDENTIAL_SERVICE, "-w"],
        text=True, capture_output=True, timeout=10,
    )
    if result.returncode:
        raise WDAError("Authorized App Store credential is unavailable from Keychain")
    return result.stdout.rstrip("\r\n")


def _type_store_password(client: WDAClient):
    password = _apple_password()
    try:
        field = client.find("xpath", "//XCUIElementTypeSecureTextField", timeout=4)
        # The App Store prompt is a system sheet. Focus it explicitly before
        # typing; Appium can otherwise acknowledge send_keys while leaving the
        # secure field empty on some iOS versions.
        client.click(field)
        time.sleep(0.25)
        client.send_keys(field, password)
        input_method = "element_send_keys"
        if not _store_password_field_filled(client, field):
            # WDA's keyboard route is a second supported path for the native
            # Apple Account sheet. Never submit until the accessibility value
            # confirms that the field is no longer empty/placeholder text.
            _send_appium_keyboard_keys(client, list(password))
            input_method = "wda_keys_fallback"
        if not _store_password_field_filled(client, field):
            raise WDAError("App Store password field remained empty after secure input")
        client.click(find_localized(client, 'apple_sign_in', timeout=4))
        return input_method
    finally:
        # The password is held only in process memory and is never returned or logged.
        del password


def _submit_ocr_store_password(client: WDAClient, sheet: dict) -> None:
    """Enter the authorized credential into the OCR-identified native sheet."""
    x, y = sheet.get("x"), sheet.get("y")
    if not isinstance(x, (int, float)) or not isinstance(y, (int, float)):
        raise WDAError("App Store authentication field was not uniquely located")
    password = _apple_password()
    try:
        for attempt in range(2):
            client.tap_relative(float(x), float(y))
            time.sleep(1)
            _send_appium_keyboard_keys(client, list(password))
            # Fresh frames account for the keyboard moving the system sheet.
            for _ in range(3):
                time.sleep(1)
                submit = _detect_install_sheet(client, allow_fallback=True,
                                               fallback_modes=('apple_sign_in',))
                if submit.get('state') == 'apple_sign_in':
                    client.tap_relative(float(submit['x']), float(submit['y']))
                    return
            if attempt == 0 and submit.get("state") == "apple_sign_in_disabled":
                fresh = _detect_install_sheet(client, allow_fallback=True,
                                              fallback_modes=('authorized_password',))
                if fresh.get("state") == "authorized_password":
                    x, y = fresh["x"], fresh["y"]
                    continue
            break
    finally:
        del password
    raise WDAError("App Store Sign In button was not uniquely located and enabled after password entry")


def _store_password_field_filled(client: WDAClient, field: str) -> bool:
    try:
        value = client.attribute(field, "value")
    except WDAError:
        return False
    normalized = " ".join(value.casefold().split()) if isinstance(value, str) else ""
    return normalized not in {"", "password", "密码", "密碼"}


def _send_appium_keyboard_keys(client: WDAClient, keys: list[str]) -> None:
    # Appium's legacy /wda/keys translation targets /element/active/value and
    # fails for Apple's native sheet when its field is not in the AX tree.
    # The XCUITest mobile: keys command sends directly to the focused app UI.
    client.request("POST", client._session_path("/execute/sync"), {
        "script": "mobile: keys", "args": [{"keys": keys}],
    })


def _switch_session(run, client: WDAClient, bundle_id: str, app_label: str):
    with run.step(f"Open {app_label}", target=bundle_id,
                  metadata={"action_id": "vinted.reinstall", "app_switch": True}):
        route=getattr(client,'device_route',None)
        if route and route.reuse_app_session and client.session_id:
            from ..diagnostics import emit
            if client.transport_uncertain:
                raise WDAError('Cannot switch apps while the original driver request is unresolved')
            if bundle_id==APP_STORE_BUNDLE_ID:
                client._foreground_app_store(bundle_id)
            else:
                client.request('POST',client._session_path('/execute/sync'),{
                    'script':'mobile: activateApp','args':[{'bundleId':bundle_id}]},
                    timeout=route.source_timeout_seconds)
            info=client.device_request('GET','/wda/activeAppInfo').get('value',{})
            if not isinstance(info,dict) or info.get('bundleId')!=bundle_id:
                raise WDAError('The requested application was not confirmed in the original device session')
            emit('application_switch_verified',bundle_id=bundle_id,session_id=client.session_id,session_reused=True)
            time.sleep(1.0)
            return
        try:
            client.quit()
        except WDAError:
            # A previous App Store/system transition may have expired the
            # session server-side; start a fresh target session below.
            client.session_id = None
        client.create_session(bundle_id=bundle_id, udid=getattr(client, "udid", None))
        time.sleep(1.0)


def _wifi_overview_state(source: str) -> str:
    """Classify the Settings Wi-Fi summary without retaining its network name."""
    try:
        root = ET.fromstring(source)
    except ET.ParseError as exc:
        raise WDAError("Settings accessibility tree was invalid") from exc
    parents = {child: node for node in root.iter() for child in list(node)}
    rows = []
    for button in root.iter("XCUIElementTypeButton"):
        if button.get("visible", "true").casefold() in {"false", "0"}:
            continue
        title = button.get("label", "") or button.get("name", "")
        if not re.match(r"^(?:wlan|wi[- ]?fi|无线局域网)(?:[,，:]|$)", title, re.I):
            continue
        cell = button
        while cell is not None and cell.tag != "XCUIElementTypeCell":
            cell = parents.get(cell)
        scope = list(cell.iter()) if cell is not None else [button]
        labels = [(node.get("label", "") or node.get("name", "")).strip().casefold()
                  for node in scope]
        summary = [text for text in labels if text and text != title.strip().casefold()]
        if any(text in {"off", "disabled", "关闭", "關閉"} for text in summary):
            rows.append("off")
        elif summary:
            # The summary may be an SSID. Classify it in memory only.
            rows.append("enabled")
        else:
            rows.append("unknown")
    if len(rows) != 1:
        cells=[n for n in root.iter('XCUIElementTypeCell') if n.get('visible')=='true'
               and (n.get('label') or n.get('name') or '').casefold() in {'wlan','wi-fi','wifi','无线局域网'}]
        if len(cells)==1 and cells[0].get('value'):
            return 'off' if cells[0].get('value','').casefold() in {'off','disabled','关闭','關閉'} else 'enabled'
        return "unknown"
    return rows[0]


def _vinted_notification_deny(source):
    root=ET.fromstring(source)
    alerts=[n for n in root.iter('XCUIElementTypeAlert') if n.get('visible')=='true']
    if len(alerts)!=1:return None
    alert=alerts[0]
    titles=[(n.get('label') or n.get('name') or '').replace('“','"').replace('”','"').strip()
            for n in alert.iter('XCUIElementTypeStaticText') if n.get('visible')=='true']
    if '"Vinted" Would Like to Send You Notifications' not in titles:return None
    buttons=[n for n in alert.iter('XCUIElementTypeButton') if n.get('visible')=='true' and n.get('enabled')!='false']
    denied=[n for n in buttons if (n.get('label') or n.get('name')) in {"Don't Allow","Don’t Allow"}]
    allowed=[n for n in buttons if (n.get('label') or n.get('name'))=='Allow']
    return denied[0].get('name') if len(denied)==len(allowed)==1 and len(buttons)==2 else None


def _dismiss_pending_vinted_notifications(run,client,*,action_id='vinted.reinstall'):
    # A completed Vinted session can leave its notification request over the
    # next Settings launch. Only this observed model route has this recovery.
    if getattr(getattr(client,'device_route',None),'id',None)!='iphone12-ios16.6-legacy-v1':return False
    source=client.source()
    name=_vinted_notification_deny(source)
    if name is not None:return _deny_vinted_notification_in_scope(run,client,name,action_id)
    if _wifi_overview_state(source) in {'off','enabled'}:return False
    previous=client.request('GET',client._session_path('/appium/settings')).get('value',{}).get('defaultActiveApplication','auto')
    client.request('POST',client._session_path('/appium/settings'),{'settings':{'defaultActiveApplication':'com.apple.springboard'}})
    try:
        name=_vinted_notification_deny(client.source())
        return _deny_vinted_notification_in_scope(run,client,name,action_id) if name is not None else False
    finally:
        client.request('POST',client._session_path('/appium/settings'),{'settings':{'defaultActiveApplication':previous}})


def _deny_vinted_notification_in_scope(run,client,name,action_id):
    from .shadowrocket_network import literal
    with run.step('Dismiss retained Vinted optional notification permission',target='Vinted notifications',
                  metadata={'action_id':action_id,'choice':'deny_optional_notifications'}) as sid:
        xpath='//XCUIElementTypeAlert//XCUIElementTypeButton[@name='+literal(name)+' and @visible="true" and @enabled="true"]'
        matches=client.request('POST',client._session_path('/elements'),{'using':'xpath','value':xpath}).get('value',[])
        if len(matches)!=1:raise WDAError('Vinted notification denial button is not unique; no touch sent')
        element=matches[0].get('ELEMENT') or matches[0].get('element-6066-11e4-a52e-4f735466cecf')
        client.click(element)
        if _vinted_notification_deny(client.source()) is not None:
            raise WDAError('Vinted notification permission did not close; no repeat touch sent')
        run.record_evidence(sid,{'vinted_notification_identified':True,'notification_permission_denied':True,
                                 'dialog_dismissed':True,'other_permissions_changed':False})
    return True


def _ensure_wifi_enabled(run, client: WDAClient):
    _dismiss_pending_vinted_notifications(run,client)
    with run.step("Ensure Wi-Fi is enabled", target="iOS Wi-Fi switch",
                  metadata={"action_id": "vinted.reinstall", "state_change_only_if_needed": True}) as step_id:
        source = client.source()
        before = _wifi_overview_state(source)
        already_on_wifi_page = False
        switch_before = None
        if before == "unknown":
            try:
                switch_before = wlan._switch(client)
                already_on_wifi_page = switch_before in {"0", "1"}
            except WDAError:
                pass
            if not already_on_wifi_page:
                raise WDAError("Wi-Fi state could not be uniquely verified from Settings")
            connected_before = wlan._network_connected(source,getattr(client,'device_route',None))
        else:
            connected_before = wlan._network_connected(source,getattr(client,'device_route',None))
        if before not in {"enabled", "off"}:
            if not already_on_wifi_page:
                raise WDAError("Wi-Fi state could not be uniquely verified from Settings")
        if connected_before and (before == "enabled" or switch_before == "1"):
            run.record_evidence(step_id, {"wifi_enabled_after": True,
                                          "network_connected_after": True,
                                          "state_change_needed": False,
                                          "network_name_recorded": False})
            return
        navigation = "already_open" if already_on_wifi_page else wlan._open_wlan(client)
        if switch_before is None:
            switch_before = wlan._switch(client)
        if switch_before == "1" and not connected_before:
            # Recycle Wi-Fi once so iOS can rejoin an already saved network.
            wlan.set_switch(client, "0")
        wlan.set_switch(client, "1")
        # Verify the selected network on this page. Back navigation may leave
        # a stale WLAN tree, which used to be mistaken for a failed reconnect.
        deadline = time.monotonic() + 20
        connected_after = False
        while time.monotonic() < deadline:
            connected_after = wlan._network_connected(client.source(),getattr(client,'device_route',None))
            if connected_after:
                break
            time.sleep(0.5)
        saved_selections=0
        if not connected_after:
            connected_after,saved_selections=wlan.reconnect_saved_network(client)
        run.record_evidence(step_id, {"navigation": navigation,
                                      "wifi_enabled_before": switch_before == "1",
                                      "wifi_enabled_after": wlan._switch(client) == "1",
                                      "network_connected_after": connected_after,
                                      "saved_network_selections":saved_selections,
                                      "saved_network_touch_proofs":getattr(client,'saved_wifi_recovery_proofs',[]),
                                      "network_name_recorded": False})
        if not connected_after:
            raise WDAError("Wi-Fi is enabled but no saved network reconnected")


def _ensure_proxy_disabled(run, client: WDAClient):
    with run.step("Ensure Shadowrocket proxy is disabled", target="Shadowrocket proxy switch",
                  metadata={"action_id": "vinted.reinstall", "state_change_only_if_needed": True}) as step_id:
        source = client.source()
        import xml.etree.ElementTree as ET
        try:
            root = ET.fromstring(source)
        except ET.ParseError as exc:
            raise WDAError("Shadowrocket accessibility tree was invalid") from exc
        switches = [node for node in root.iter("XCUIElementTypeSwitch")
                    if node.get("enabled", "false").lower() == "true"]
        if len(switches) != 1:
            raise WDAError("Shadowrocket proxy switch was not uniquely identifiable")
        switch = client.find("xpath", "//XCUIElementTypeSwitch", timeout=3)
        displayed = client.request("GET", client._session_path(f"/element/{switch}/displayed"))
        rect = client.request("GET", client._session_path(f"/element/{switch}/rect"))
        rect_value = rect.get("value", {})
        if not displayed.get("value") or not rect_value.get("width") or not rect_value.get("height"):
            raise WDAError("Shadowrocket proxy switch was not visibly actionable")
        before = client.attribute(switch, "value")
        if before not in {"0", "1"}:
            raise WDAError("Shadowrocket proxy switch returned an unrecognized state")
        if before != "0":
            client.click(switch)
            deadline = time.monotonic() + 10
            while client.attribute(switch, "value") != "0":
                if time.monotonic() >= deadline:
                    raise WDAError("Shadowrocket proxy did not turn off")
                time.sleep(0.25)
        run.record_evidence(step_id, {"unique_switch": True, "displayed": True,
                                      "proxy_enabled_before": before == "1",
                                      "proxy_enabled_after": client.attribute(switch, "value") == "1"})


def _open_official_vinted_listing(client: WDAClient, device_id: str):
    # Open the exact official product URL directly. The App Store listing ID
    # is fixed in source; no query parameters or user-provided URL are accepted.
    client.request("POST", client._session_path("/url"),
                   {"url": "itms-apps://itunes.apple.com/app/id632064380"})
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        if getattr(getattr(client,'device_route',None),'reuse_app_session',False):
            # Native predicate lookup avoids serializing App Store's entire AX tree.
            def elements(predicate):
                result=client.request('POST',client._session_path('/elements'),{
                    'using':'-ios predicate string','value':predicate}).get('value',[])
                if not isinstance(result,list):raise WDAError('App Store native lookup returned an invalid result')
                return result
            developer=elements("visible == 1 AND (label == 'Vinted Limited' OR name == 'Vinted Limited')")
            if developer:
                if app_is_installed(device_id,VINTED_BUNDLE_ID,client=client):
                    return 'installed_during_store_navigation',None
                names=[value.replace('\\','\\\\').replace("'","\\'") for value in labels('get')]
                predicates=[f"label BEGINSWITH[c] '{name}' OR name BEGINSWITH[c] '{name}'" for name in names]
                buttons=elements("type == 'XCUIElementTypeButton' AND visible == 1 AND enabled == 1 AND ("+' OR '.join(predicates)+')')
                if len(buttons)==1:
                    button=buttons[0].get('ELEMENT') or buttons[0].get('element-6066-11e4-a52e-4f735466cecf')
                    if button:
                        from ..diagnostics import emit
                        emit('store_product_verified',official_developer_matched=True,download_action_count=1,
                             selector_strategy='native_predicate',full_source_requested=False)
                        return 'download_action_ready',button
            time.sleep(1)
            continue
        source = client.source()
        if "Vinted Limited" in source:
            if app_is_installed(device_id, VINTED_BUNDLE_ID, client=client):
                return "installed_during_store_navigation", None
            try:
                button = _store_action_button(client, "get", source=source)
                return "download_action_ready", button
            except WDAError:
                # The exact product page can appear before its action control
                # finishes loading. Keep waiting for the actionable state.
                pass
        time.sleep(1)
    raise WDAError("Official Vinted App Store page and download action were not ready")


def _store_action_button(client: WDAClient, key: str, *, source: str | None = None):
    """Find one visible App Store action, allowing a descriptive suffix."""
    source = source if source is not None else client.source()
    try:
        root = ET.fromstring(source)
    except ET.ParseError as exc:
        raise WDAError("App Store accessibility tree was invalid") from exc
    # Reuse the project's reviewed localized vocabulary and match the main
    # action prefix (for example, “Get, In-App Purchases”).
    from ..localization import labels, normalize, _xpath_literal
    expected = labels(key)
    matches = []
    for node in root.iter("XCUIElementTypeButton"):
        if node.get("visible", "true").lower() in {"false", "0"}:
            continue
        if node.get("enabled", "true").lower() in {"false", "0"}:
            continue
        # iOS 16.6's real product page exposes the purchased-app cloud button
        # as this exact native offer control. The caller first verifies Vinted's
        # official product/developer page; do not broaden other Get selectors.
        if (key == "get" and getattr(getattr(client,'device_route',None),'store_redownload',False)
                and node.get("name") == "UIA.AppStore.OfferButton"
                and normalize(node.get("label", "")) == "redownload"):
            matches.append((node.tag, node.get("label")))
            continue
        for attr in ("label", "name"):
            value = normalize(node.get(attr, ""))
            if value in expected or any(value.startswith(label + ",") for label in expected):
                matches.append((node.tag, node.get(attr, "")))
                break
    if len(matches) != 1:
        raise WDAError("App Store action was not uniquely identifiable")
    kind, value = matches[0]
    literal = _xpath_literal(value)
    return client.find("xpath", f"//{kind}[@label={literal} or @name={literal}]", timeout=3)


def _should_reissue_get_after_auth(*, authentication_dismissed: bool,
                                   get_retried_after_auth: bool,
                                   final_install_auth_submitted: bool) -> bool:
    """Only a first Get-time auth may need a Get retry; final Install auth resumes in place."""
    return (authentication_dismissed and not get_retried_after_auth and
            not final_install_auth_submitted)


def run(run, client: WDAClient, device_id: str, *, app_wait: int = APP_INSTALL_WAIT_SECONDS,
        strategy_id: str | None = None) -> dict:
    strategy_id = strategy_id or (
        "appium-appstore-windows-v1" if client.appium_mode else "devicectl-appstore-v10"
    )
    client.udid = getattr(client, "udid", None)
    _switch_session(run, client, wlan.SETTINGS_BUNDLE_ID, "iOS Settings")
    _ensure_wifi_enabled(run, client)
    _switch_session(run, client, SHADOWROCKET_BUNDLE_ID, "Shadowrocket")
    _ensure_proxy_disabled(run, client)
    _switch_session(run, client, APP_STORE_BUNDLE_ID, "App Store")

    with run.step("Check Vinted in the full app inventory", target=VINTED_BUNDLE_ID,
                  metadata={"action_id": "vinted.reinstall", "inventory_scope": "include-all-apps"}) as step_id:
        installed_before = app_is_installed(device_id, VINTED_BUNDLE_ID, client=client)
        run.record_evidence(step_id, {"installed": installed_before})

    uninstall_step = ("Uninstall Vinted through Appium/XCUITest" if client.appium_mode
                      else "Uninstall Vinted with CoreDevice")
    with run.step(uninstall_step, target=VINTED_BUNDLE_ID,
                  metadata={"action_id": "vinted.reinstall", "strategy_id": strategy_id,
                            "local_app_data_deletion_expected": True,
                            "cloud_account_data_deleted": False}):
        removed = uninstall_app(device_id, VINTED_BUNDLE_ID, client=client)

    with run.step("Open the official Vinted App Store listing", target="Vinted Limited",
                  metadata={"action_id": "vinted.reinstall", "source": "official-app-store",
                            "app_store_id": "632064380"}) as listing_step:
        listing_state, get_button = _open_official_vinted_listing(client, device_id)
        run.record_evidence(listing_step, {"official_publisher_verified": True,
                                           "listing_state": listing_state,
                                           "download_action_handle_available": get_button is not None})

    with run.step("Download Vinted from its official listing", target="App Store Get button",
                  metadata={"action_id": "vinted.reinstall", "source": "official-app-store",
                            "install_wait_seconds": app_wait}) as step_id:
        action_deadline = time.monotonic() + 45
        while get_button is None and not app_is_installed(device_id, VINTED_BUNDLE_ID, client=client):
            try:
                source = client.source()
                if "Vinted Limited" in source:
                    get_button = _store_action_button(client, 'get', source=source)
            except WDAError:
                pass
            if get_button is not None or time.monotonic() >= action_deadline:
                break
            time.sleep(1)
        installed_during_store_navigation = app_is_installed(device_id, VINTED_BUNDLE_ID, client=client)
        if installed_during_store_navigation:
            run.record_evidence(step_id, {"installed_in_full_inventory": True,
                                          "official_publisher_verified": True,
                                          "download_button_needed": False,
                                          "listing_state": listing_state})
        else:
            if get_button is None:
                raise WDAError("Official Vinted App Store download action did not become available")
            client.click(get_button)
            download_started = time.monotonic()
            deadline = download_started + app_wait
            next_wait_report = download_started + INSTALL_WAIT_REPORT_SECONDS
            last_state = None
            password_submitted = False
            ocr_password_submitted = False
            ocr_password_submitted_at = 0.0
            authentication_dismissed = False
            get_retried_after_auth = False
            install_clicked = False
            auth_after_install_expected = False
            final_install_auth_submitted = False
            session_recovered = False
            stalled_since = time.monotonic()
            next_sheet_check = stalled_since + 5
            while True:
                if app_is_installed(device_id, VINTED_BUNDLE_ID, client=client):
                    break
                if time.monotonic() >= deadline:
                    run.record_evidence(step_id, {
                        "installed_in_full_inventory": False,
                        "elapsed_seconds": round(time.monotonic() - download_started),
                        "install_wait_seconds": app_wait,
                        "last_state": last_state,
                        "store_download_cancelled": False,
                    })
                    raise WDAError(
                        f"Vinted installation was not confirmed in the full app inventory after {app_wait} seconds; "
                        "the App Store download may still be in progress and was left untouched")
                try:
                    source = client.source()
                except WDAError:
                    if session_recovered:
                        raise
                    with run.step("Recover App Store automation session after system authentication",
                                  target=APP_STORE_BUNDLE_ID,
                                  metadata={"action_id": "vinted.reinstall", "retry_limit": 1}):
                        client.session_id = None
                        client.create_session(bundle_id=APP_STORE_BUNDLE_ID,
                                              udid=getattr(client, "udid", None))
                        source = client.source()
                        session_recovered = True
                lower = source.lower()
                if any(s in lower for s in ("cannot connect to app store", "无法连接到 app store", "unable to download app", "无法下载 app")):
                    raise WDAError("App Store reported a connection or download error")
                if password_submitted and has_localized(source, 'wrong_password'):
                    raise WDAError("App Store rejected the authorized Apple Account password")
                if "XCUIElementTypeSecureTextField" in source and not password_submitted:
                    with run.step("Submit authorized App Store password", target="App Store authentication",
                                  metadata={"action_id": "vinted.reinstall", "value_recorded": False}) as password_step:
                        input_method = _type_store_password(client)
                        run.record_evidence(password_step, {"password_field_nonempty_before_submit": True,
                                                            "input_method": input_method,
                                                            "credential_recorded": False})
                    password_submitted = True
                    state = "password_submitted"
                elif not install_clicked and has_localized(source, 'install', ('XCUIElementTypeButton',)):
                    with run.step("Confirm App Store installation", target="App Store install button",
                                  metadata={"action_id": "vinted.reinstall"}):
                        client.click(find_localized(client, 'install', timeout=3))
                    install_clicked = True
                    state = "install_confirmed"
                elif has_localized(source, 'always_require', ('XCUIElementTypeButton',)):
                    try:
                        button = find_localized(client, 'always_require', timeout=3)
                    except WDAError:
                        with run.step("Identify App Store password preference", target="App Store",
                                      metadata={"action_id": "vinted.reinstall",
                                                "screen_content_recorded": False}) as diagnostic:
                            sheet = _detect_install_sheet(client, allow_fallback=True)
                            run.record_evidence(diagnostic, {
                                "sheet_state": sheet.get("state", "unknown"),
                                "engine": sheet.get("engine", "vision"),
                            })
                        if sheet.get("state") != "always_require":
                            raise WDAError("App Store password preference could not be uniquely identified")
                        with run.step("Preserve App Store password protection", target="Always Require",
                                      metadata={"action_id": "vinted.reinstall",
                                                "method": "recognized button position"}):
                            client.tap_relative(float(sheet["x"]), float(sheet["y"]))
                    else:
                        with run.step("Preserve App Store password protection", target="Always Require",
                                      metadata={"action_id": "vinted.reinstall"}):
                            client.click(button)
                    authentication_dismissed = True
                    state = "password_protection_preserved"
                elif (password_submitted and not ocr_password_submitted and
                      not authentication_dismissed and "XCUIElementTypeSecureTextField" not in source):
                    authentication_dismissed = True
                    state = "app_store_authentication_dismissed"
                elif _should_reissue_get_after_auth(
                        authentication_dismissed=authentication_dismissed,
                        get_retried_after_auth=get_retried_after_auth,
                        final_install_auth_submitted=final_install_auth_submitted):
                    with run.step("Resume Vinted download after App Store authentication",
                                  target="Official Vinted App Store listing",
                                  metadata={"action_id": "vinted.reinstall", "retry_limit": 1}) as retry_step:
                        download_reissued = False
                        if not app_is_installed(device_id, VINTED_BUNDLE_ID, client=client):
                            try:
                                if "Vinted Limited" not in source:
                                    _, get_button = _open_official_vinted_listing(client, device_id)
                                else:
                                    get_button = _store_action_button(client, 'get', source=source)
                                if get_button is not None:
                                    client.click(get_button)
                                    download_reissued = True
                                    # App Store requires a fresh Install tap
                                    # after Apple Account authentication.
                                    install_clicked = False
                            except WDAError:
                                # Authentication can start a Store managed download
                                # without leaving a reusable Get button in the AX tree.
                                pass
                        get_retried_after_auth = True
                        run.record_evidence(retry_step, {"official_publisher_verified": True,
                                                         "download_reissued_once": download_reissued,
                                                         "install_confirmation_armed_again": download_reissued,
                                                         "waiting_for_store_managed_download": not download_reissued})
                    state = "download_reissued_after_auth" if download_reissued else "waiting_for_store_managed_download"
                elif ocr_password_submitted and not authentication_dismissed and time.monotonic() >= next_sheet_check:
                    with run.step("Verify App Store authentication response", target="Apple Account sheet",
                                  metadata={"action_id": "vinted.reinstall", "screen_content_recorded": False}) as auth_check:
                        sheet = _detect_install_sheet(client, allow_fallback=True)
                        run.record_evidence(auth_check, {"sheet_state": sheet.get("state", "unknown"),
                                                         "engine": sheet.get("engine", "tesseract"),
                                                         "credential_recorded": False})
                    next_sheet_check = time.monotonic() + 8
                    if sheet.get("state") == "authorized_password":
                        if time.monotonic() - ocr_password_submitted_at >= OCR_STORE_AUTH_SETTLE_SECONDS:
                            raise WDAError("App Store Apple Account sheet remained after waiting for the submitted transaction")
                        state = "waiting_for_app_store_authentication_response"
                    else:
                        if sheet.get("state") == "install" and not install_clicked:
                            with run.step("Confirm visually identified Vinted install sheet", target="App Store Install",
                                          metadata={"action_id": "vinted.reinstall", "method": "recognized button position"}):
                                client.tap_relative(float(sheet["x"]), float(sheet["y"]))
                            install_clicked = True
                        authentication_dismissed = True
                        state = "app_store_authentication_dismissed"
                elif get_retried_after_auth and not install_clicked and time.monotonic() >= next_sheet_check:
                    with run.step("Check for App Store install confirmation after authentication",
                                  target="Official Vinted Install confirmation",
                                  metadata={"action_id": "vinted.reinstall", "screen_content_recorded": False}) as install_check:
                        sheet = _detect_install_sheet(client, allow_fallback=True)
                        run.record_evidence(install_check, {"sheet_state": sheet.get("state", "unknown"),
                                                            "engine": sheet.get("engine", "tesseract")})
                    next_sheet_check = time.monotonic() + 8
                    if sheet.get("state") == "install":
                        with run.step("Confirm Vinted installation after Apple Account authentication",
                                      target="App Store Install", metadata={"action_id": "vinted.reinstall",
                                      "method": "recognized button position"}):
                            client.tap_relative(float(sheet["x"]), float(sheet["y"]))
                        install_clicked = True
                        password_submitted = False
                        ocr_password_submitted = False
                        authentication_dismissed = False
                        auth_after_install_expected = True
                        next_sheet_check = time.monotonic() + 2
                        state = "install_confirmed_after_authentication"
                    elif sheet.get("state") == "authorized_password":
                        raise WDAError("App Store requested Apple Account authentication again after submission")
                elif auth_after_install_expected and time.monotonic() >= next_sheet_check:
                    with run.step("Check Apple Account response to final Install confirmation",
                                  target="Apple Account authentication sheet",
                                  metadata={"action_id": "vinted.reinstall", "screen_content_recorded": False}) as auth_check:
                        sheet = _detect_install_sheet(client, allow_fallback=True)
                        run.record_evidence(auth_check, {"sheet_state": sheet.get("state", "unknown"),
                                                         "engine": sheet.get("engine", "tesseract"),
                                                         "credential_recorded": False})
                    next_sheet_check = time.monotonic() + 8
                    if sheet.get("state") == "authorized_password":
                        with run.step("Submit authorized Apple Account password for final Install",
                                      target="App Store authentication",
                                      metadata={"action_id": "vinted.reinstall", "value_recorded": False}) as auth_step:
                            _submit_ocr_store_password(client, sheet)
                            run.record_evidence(auth_step, {"input_method": "ocr_field_plus_wda_keys",
                                                            "credential_recorded": False,
                                                            "submit_key_sent": True})
                        password_submitted = True
                        ocr_password_submitted = True
                        ocr_password_submitted_at = time.monotonic()
                        auth_after_install_expected = False
                        final_install_auth_submitted = True
                        state = "final_install_authentication_submitted"
                elif not password_submitted and 'label="loading"' in lower and time.monotonic() >= next_sheet_check:
                    with run.step("Diagnose stalled App Store confirmation sheet", target="App Store",
                                  metadata={"action_id": "vinted.reinstall", "screen_content_recorded": False}) as diagnostic:
                        sheet = _detect_install_sheet(client, allow_fallback=True)
                        run.record_evidence(diagnostic, {"sheet_state": sheet.get("state", "unknown"),
                                                         "engine": sheet.get("engine", "vision")})
                    if sheet.get("state") == "unknown":
                        with run.step("Record unrecognized App Store screen for localization review",
                                      target="App Store", metadata={"action_id": "vinted.reinstall",
                                      "category": "unrecognized_screen", "language": "unknown",
                                      "device_region_locale": getattr(client, 'device_locale', 'unknown'),
                                      "screen_content_recorded": False}):
                            pass
                    next_sheet_check = time.monotonic() + 8
                    if sheet.get("state") == "install" and not install_clicked:
                        with run.step("Confirm visually identified Vinted install sheet", target="App Store Install",
                                      metadata={"action_id": "vinted.reinstall", "method": "recognized button position"}):
                            client.tap_relative(float(sheet["x"]), float(sheet["y"]))
                        install_clicked = True
                        state = "install_confirmed"
                    elif sheet.get("state") == "authorized_password":
                        with run.step("Submit authorized Apple Account password on identified system sheet",
                                      target="App Store authentication",
                                      metadata={"action_id": "vinted.reinstall", "value_recorded": False}) as auth_step:
                            if os.name == "nt":
                                _submit_ocr_store_password(client, sheet)
                                input_method = "ocr_field_plus_wda_keys"
                            else:
                                client.tap_relative(float(sheet["x"]), float(sheet["y"]))
                                password = _apple_password()
                                client.request("POST", client._session_path("/wda/keys"),
                                               {"value": list(password)})
                                del password
                                client.request("POST", client._session_path("/wda/keys"),
                                               {"value": ["\n"]})
                                input_method = "vision_field_plus_wda_keys"
                            run.record_evidence(auth_step, {"input_method": input_method,
                                                            "credential_recorded": False,
                                                            "submit_key_sent": True})
                        password_submitted = True
                        ocr_password_submitted = os.name == "nt"
                        ocr_password_submitted_at = time.monotonic()
                        authentication_dismissed = not ocr_password_submitted
                        state = "password_submitted"
                    else:
                        state = "waiting_for_installation"
                else:
                    state = "waiting_for_installation"
                if state != last_state or time.monotonic() >= next_wait_report:
                    with run.step("Observe App Store installation state", target="App Store",
                                  metadata={"action_id": "vinted.reinstall", "state": state}) as wait_step:
                        run.record_evidence(wait_step, {
                            "installed_in_full_inventory": False,
                            "elapsed_seconds": round(time.monotonic() - download_started),
                            "remaining_seconds": max(0, round(deadline - time.monotonic())),
                            "install_wait_seconds": app_wait,
                        })
                    last_state = state
                    next_wait_report = time.monotonic() + INSTALL_WAIT_REPORT_SECONDS
                time.sleep(1.5)
        run.record_evidence(step_id, {"installed_in_full_inventory": True})

    _switch_session(run, client, wlan.SETTINGS_BUNDLE_ID,
                    "iOS Settings after Vinted download")
    with run.step("Open WLAN settings after Vinted download", target="iOS WLAN settings",
                  metadata={"action_id": "vinted.reinstall", "phase": "post_install_wifi_off"}) as settings_step:
        navigation = wlan._open_wlan(client)
        state_before = wlan._switch(client)
        run.record_evidence(settings_step, {"navigation": navigation,
                                            "wifi_enabled_before_shutdown": state_before == "1"})

    with run.step("Turn Wi-Fi off after Vinted download", target="iOS WLAN switch",
                  metadata={"action_id": "vinted.reinstall", "state_change_only_if_needed": True,
                            "phase": "post_install_wifi_off"}) as wifi_step:
        state_before = wlan._switch(client)
        if state_before != "0":
            wlan.set_switch(client, "0")
        state_after = wlan._switch(client)
        run.record_evidence(wifi_step, {"wifi_enabled_before": state_before == "1",
                                        "wifi_enabled_after": state_after == "1",
                                        "wifi_disabled_verified": state_after == "0"})
        if state_after != "0":
            raise WDAError("Wi-Fi switch did not remain off after Vinted download")

    with run.step("Verify Vinted remains installed with Wi-Fi off", target=VINTED_BUNDLE_ID,
                  metadata={"action_id": "vinted.reinstall", "inventory_scope": "include-all-apps",
                            "wifi_expected_off": True}) as final_step:
        installed_after_wifi_off = app_is_installed(device_id, VINTED_BUNDLE_ID, client=client)
        run.record_evidence(final_step, {"installed_in_full_inventory": installed_after_wifi_off,
                                         "wifi_disabled": True})
        if not installed_after_wifi_off:
            raise WDAError("Vinted was not present in the full app inventory after Wi-Fi shutdown")

    return {"action_id": "vinted.reinstall", "installed_before": installed_before,
            "uninstalled": removed, "installed_after": True,
            "wifi_enabled": False, "shadowrocket_proxy_enabled": False,
            "strategy_id": strategy_id}
