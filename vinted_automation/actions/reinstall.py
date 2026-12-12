"""Uninstall Vinted and reinstall it from its official App Store listing."""

from __future__ import annotations

import subprocess
import time

from ..device import app_is_installed, uninstall_app
from ..wda import WDAClient, WDAError

VINTED_BUNDLE_ID = "lt.manodrabuziai.fr"
APP_STORE_BUNDLE_ID = "com.apple.AppStore"
APPLE_CREDENTIAL_SERVICE = "com.vinted.xcode.apple-account"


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
    client.click(client.find_any([
        ("accessibility id", "Sign In"), ("accessibility id", "登录"),
        ("xpath", "//XCUIElementTypeButton[contains(@label, 'Sign In') or contains(@label, '登录')]")
    ], timeout=4))


def run(run, client: WDAClient, device_id: str, *, allow_uninstall: bool = False,
        app_wait: int = 240) -> dict:
    if not allow_uninstall:
        raise WDAError("Pass allow_uninstall=True to confirm this destructive app-data reset")
    with run.step("Check Vinted in the full app inventory", target=VINTED_BUNDLE_ID,
                  metadata={"action_id": "vinted.reinstall", "inventory_scope": "include-all-apps"}):
        installed_before = app_is_installed(device_id, VINTED_BUNDLE_ID)

    with run.step("Uninstall Vinted with CoreDevice", target=VINTED_BUNDLE_ID,
                  metadata={"action_id": "vinted.reinstall", "strategy_id": "devicectl-appstore-v1"}):
        removed = uninstall_app(device_id, VINTED_BUNDLE_ID)

    with run.step("Open the App Store and search for Vinted", target=APP_STORE_BUNDLE_ID,
                  metadata={"action_id": "vinted.reinstall", "source": "official-app-store"}):
        client.click(client.find_any([
            ("accessibility id", "Search"), ("accessibility id", "搜索"),
            ("accessibility id", "查找")
        ], timeout=20))
        search = client.find_any([
            ("class name", "XCUIElementTypeSearchField"),
            ("xpath", "//XCUIElementTypeSearchField")
        ], timeout=10)
        client.send_keys(search, "Vinted")
        time.sleep(3)

    with run.step("Open the official Vinted App Store listing", target="Vinted Limited",
                  metadata={"action_id": "vinted.reinstall", "publisher_check": "Vinted Limited"}):
        source = client.source()
        if "Vinted Limited" not in source:
            raise WDAError("Official App Store publisher was not visible in search results")
        result = client.find("xpath", "//XCUIElementTypeCell[contains(@label, 'Vinted')]")
        client.click(result)
        time.sleep(2)
        if "Vinted Limited" not in client.source():
            raise WDAError("App Store listing publisher could not be verified")

    with run.step("Download Vinted from its official listing", target="App Store Get button",
                  metadata={"action_id": "vinted.reinstall", "source": "official-app-store"}) as step_id:
        get_button = client.find_any([
            ("accessibility id", "Get"), ("accessibility id", "获取"), ("accessibility id", "GET"),
            ("xpath", "//XCUIElementTypeButton[contains(@label, 'Get') or contains(@label, '获取')]")
        ], timeout=12)
        client.click(get_button)
        time.sleep(2)
        try:
            _type_store_password(client)
        except WDAError:
            pass
        deadline = time.monotonic() + app_wait
        while time.monotonic() < deadline and not app_is_installed(device_id, VINTED_BUNDLE_ID):
            time.sleep(5)
        if not app_is_installed(device_id, VINTED_BUNDLE_ID):
            raise WDAError("Vinted did not appear in the full app inventory before timeout")
        run.record_evidence(step_id, {"installed_in_full_inventory": True})

    return {"action_id": "vinted.reinstall", "installed_before": installed_before,
            "uninstalled": removed, "installed_after": True,
            "strategy_id": "devicectl-appstore-v1"}
