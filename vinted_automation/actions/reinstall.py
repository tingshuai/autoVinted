"""Uninstall Vinted and reinstall it from its official App Store listing."""

from __future__ import annotations

import subprocess
import time
import base64
import json
from pathlib import Path

from ..device import app_is_installed, uninstall_app
from ..wda import WDAClient, WDAError
from ..localization import CATALOG, find_localized, has_localized
from ..offline_ocr import recognize_sheet

VINTED_BUNDLE_ID = "lt.manodrabuziai.fr"
APP_STORE_BUNDLE_ID = "com.apple.AppStore"
APPLE_CREDENTIAL_SERVICE = "com.vinted.xcode.apple-account"
SHEET_RECOGNIZER = Path(__file__).resolve().parents[1] / "native" / "app_store_sheet.swift"


def _detect_install_sheet(client: WDAClient, *, allow_fallback: bool = False,
                          fallback_modes=('install', 'authorized_password')) -> dict:
    # Called only for a stalled App Store state. Screen bytes and recognized
    # text stay in memory; the recognizer outputs only a decision and coordinates.
    encoded = client.request("GET", client._session_path("/screenshot")).get("value", "")
    screen = base64.b64decode(encoded)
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


def run(run, client: WDAClient, device_id: str, *, app_wait: int = 240) -> dict:
    with run.step("Check Vinted in the full app inventory", target=VINTED_BUNDLE_ID,
                  metadata={"action_id": "vinted.reinstall", "inventory_scope": "include-all-apps"}) as step_id:
        installed_before = app_is_installed(device_id, VINTED_BUNDLE_ID)
        run.record_evidence(step_id, {"installed": installed_before})

    with run.step("Uninstall Vinted with CoreDevice", target=VINTED_BUNDLE_ID,
                  metadata={"action_id": "vinted.reinstall", "strategy_id": "devicectl-appstore-v2",
                            "local_app_data_deletion_expected": True,
                            "cloud_account_data_deleted": False}):
        removed = uninstall_app(device_id, VINTED_BUNDLE_ID)

    with run.step("Open the official Vinted App Store listing", target="Vinted Limited",
                  metadata={"action_id": "vinted.reinstall", "source": "official-app-store",
                            "app_store_id": "632064380"}):
        try:
            search = client.find_any([
                ("accessibility id", "AppStore.tabBar.search"), ("accessibility id", "Search"),
                ("accessibility id", "搜索")
            ], timeout=8)
        except WDAError:
            search = find_localized(client, 'search', timeout=7,
                                    element_types=('XCUIElementTypeButton', 'XCUIElementTypeTab'))
        client.click(search)
        field = client.find("xpath", "//XCUIElementTypeSearchField", timeout=10)
        client.click(field)
        try:
            client.click(client.find_any([
                ("accessibility id", "Clear text"), ("accessibility id", "清除文本")
            ], timeout=2))
        except WDAError:
            pass
        client.send_keys(field, "Vinted")
        suggestion = client.find("xpath", "//XCUIElementTypeCell[contains(translate(@label, 'VINTED', 'vinted'), 'vinted')]", timeout=10)
        client.click(suggestion)
        result = client.find("xpath", "//XCUIElementTypeButton[contains(translate(@label, 'VINTED', 'vinted'), 'vinted')]", timeout=30)
        client.click(result)
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            source = client.source()
            if "Vinted Limited" in source:
                break
            time.sleep(1)
        else:
            raise WDAError("Official Vinted App Store publisher could not be verified")

    with run.step("Download Vinted from its official listing", target="App Store Get button",
                  metadata={"action_id": "vinted.reinstall", "source": "official-app-store"}) as step_id:
        get_button = find_localized(client, 'get', timeout=12)
        client.click(get_button)
        deadline = time.monotonic() + app_wait
        last_state = None
        password_submitted = False
        install_clicked = False
        stalled_since = time.monotonic()
        next_sheet_check = stalled_since + 5
        while True:
            if app_is_installed(device_id, VINTED_BUNDLE_ID):
                break
            if time.monotonic() >= deadline:
                raise WDAError("Vinted did not appear in the full app inventory before timeout")
            source = client.source()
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
                with run.step("Preserve App Store password protection", target="Always Require",
                              metadata={"action_id": "vinted.reinstall"}):
                    client.click(find_localized(client, 'always_require', timeout=3))
                state = "password_protection_preserved"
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
                        client.tap_relative(float(sheet["x"]), float(sheet["y"]))
                        password = _apple_password()
                        client.request("POST", client._session_path("/wda/keys"), {"value": list(password)})
                        del password
                        client.request("POST", client._session_path("/wda/keys"), {"value": ["\n"]})
                    password_submitted = True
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

    return {"action_id": "vinted.reinstall", "installed_before": installed_before,
            "uninstalled": removed, "installed_after": True,
            "strategy_id": "devicectl-appstore-v2"}
