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
from ..localization import CATALOG, find_localized, has_localized
from ..offline_ocr import recognize_sheet
from .errors import HumanRequired

VINTED_BUNDLE_ID = "lt.manodrabuziai.fr"
APP_STORE_BUNDLE_ID = "com.apple.AppStore"
SHADOWROCKET_BUNDLE_ID = "com.liguangming.Shadowrocket"
APPLE_CREDENTIAL_SERVICE = "com.vinted.xcode.apple-account"
SHEET_RECOGNIZER = Path(__file__).resolve().parents[1] / "native" / "app_store_sheet.swift"


def _detect_install_sheet(client: WDAClient, *, allow_fallback: bool = False,
                          fallback_modes=('install', 'authorized_password', 'always_require')) -> dict:
    # Called only for a stalled App Store state. Screen bytes and recognized
    # text stay in memory; the recognizer outputs only a decision and coordinates.
    encoded = client.request("GET", client._session_path("/screenshot")).get("value", "")
    screen = base64.b64decode(encoded)
    if os.name == "nt":
        # Swift/Vision and xcrun are macOS-only. Windows uses the configured
        # local Tesseract binary and fails closed when it is unavailable.
        return recognize_sheet(screen, modes=fallback_modes if allow_fallback else ('install',))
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
        raise HumanRequired(
            "Complete App Store authentication on the iPhone, then resume the Windows task; the authorized password remains in the Mac Keychain",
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
    field = client.find("xpath", "//XCUIElementTypeSecureTextField", timeout=4)
    client.send_keys(field, password)
    # The password is held only in process memory and is never returned or logged.
    client.click(find_localized(client, 'apple_sign_in', timeout=4))


def _switch_session(run, client: WDAClient, bundle_id: str, app_label: str):
    with run.step(f"Open {app_label}", target=bundle_id,
                  metadata={"action_id": "vinted.reinstall", "app_switch": True}):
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
        return "unknown"
    return rows[0]


def _ensure_wifi_enabled(run, client: WDAClient):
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
            connected_before = False
        else:
            connected_before = wlan._network_connected(source)
        if before not in {"enabled", "off"}:
            if not already_on_wifi_page:
                raise WDAError("Wi-Fi state could not be uniquely verified from Settings")
        if before == "enabled" and connected_before:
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
            client.click(wlan._switch_element(client))
            wlan._wait_switch(client, "0")
        if wlan._switch(client) != "1":
            client.click(wlan._switch_element(client))
            wlan._wait_switch(client, "1")
        client.click(client.find('xpath', wlan.BACK_XPATH, timeout=5))
        deadline = time.monotonic() + 20
        connected_after = False
        while time.monotonic() < deadline:
            connected_after = wlan._network_connected(client.source())
            if connected_after:
                break
            time.sleep(0.5)
        run.record_evidence(step_id, {"navigation": navigation,
                                      "wifi_enabled_before": switch_before == "1",
                                      "wifi_enabled_after": _wifi_overview_state(client.source()) == "enabled",
                                      "network_connected_after": connected_after,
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


def run(run, client: WDAClient, device_id: str, *, app_wait: int = 240,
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
                  metadata={"action_id": "vinted.reinstall", "source": "official-app-store"}) as step_id:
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
            deadline = time.monotonic() + app_wait
            last_state = None
            password_submitted = False
            authentication_dismissed = False
            get_retried_after_auth = False
            install_clicked = False
            session_recovered = False
            stalled_since = time.monotonic()
            next_sheet_check = stalled_since + 5
            while True:
                if app_is_installed(device_id, VINTED_BUNDLE_ID, client=client):
                    break
                if time.monotonic() >= deadline:
                    raise WDAError("Vinted did not appear in the full app inventory before timeout")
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
                if "XCUIElementTypeSecureTextField" in source and not password_submitted:
                    with run.step("Submit authorized App Store password", target="App Store authentication",
                                  metadata={"action_id": "vinted.reinstall", "value_recorded": False}):
                        _type_store_password(client)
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
                elif password_submitted and not authentication_dismissed and "XCUIElementTypeSecureTextField" not in source:
                    authentication_dismissed = True
                    state = "app_store_authentication_dismissed"
                elif authentication_dismissed and not get_retried_after_auth:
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
                            except WDAError:
                                # Authentication can start a Store managed download
                                # without leaving a reusable Get button in the AX tree.
                                pass
                        get_retried_after_auth = True
                        run.record_evidence(retry_step, {"official_publisher_verified": True,
                                                         "download_reissued_once": download_reissued,
                                                         "waiting_for_store_managed_download": not download_reissued})
                    state = "download_reissued_after_auth" if download_reissued else "waiting_for_store_managed_download"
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
                                      metadata={"action_id": "vinted.reinstall", "value_recorded": False}):
                            if os.name == "nt":
                                # The Windows host cannot read the Mac Keychain
                                # credential. Leave the verified Apple Account
                                # prompt untouched for the holder to complete.
                                _apple_password()
                            else:
                                client.tap_relative(float(sheet["x"]), float(sheet["y"]))
                                password = _apple_password()
                                client.request("POST", client._session_path("/wda/keys"),
                                               {"value": list(password)})
                                del password
                                client.request("POST", client._session_path("/wda/keys"),
                                               {"value": ["\n"]})
                        password_submitted = True
                        authentication_dismissed = True
                        state = "password_submitted"
                    else:
                        state = "waiting_for_installation"
                else:
                    state = "waiting_for_installation"
                if state != last_state:
                    with run.step("Observe App Store installation state", target="App Store",
                                  metadata={"action_id": "vinted.reinstall", "state": state}):
                        pass
                    last_state = state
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
            client.click(wlan._switch_element(client))
            wlan._wait_switch(client, "0")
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
