"""CoreDevice helpers; inventory checks always include system and user apps."""

from __future__ import annotations

import json
import subprocess
import tempfile
from pathlib import Path


class DeviceCommandError(RuntimeError):
    pass


def devicectl_json(args: list[str], *, timeout: int = 90):
    with tempfile.TemporaryDirectory(prefix="vinted-devicectl-") as temp_dir:
        output_path = Path(temp_dir) / "result.json"
        cmd = ["xcrun", "devicectl", *args, "--json-output", str(output_path)]
        result = subprocess.run(cmd, text=True, capture_output=True, timeout=timeout)
        if result.returncode:
            raise DeviceCommandError(f"devicectl operation failed ({result.returncode})")
        try:
            return json.loads(output_path.read_text())
        except (OSError, json.JSONDecodeError) as exc:
            raise DeviceCommandError("devicectl returned no readable JSON result") from exc


def _windows_app_inventory(client) -> dict:
    result = client.request("POST", client._session_path("/execute/sync"), {
        "script": "mobile: listApps", "args": [{"applicationType": ""}],
    }).get("value", {})
    if not isinstance(result, dict):
        raise DeviceCommandError("Appium did not return a full iOS app inventory")
    return result


def app_is_installed(device_id: str, bundle_id: str, *, client=None) -> bool:
    if client is not None and getattr(client, "appium_mode", False):
        apps = _windows_app_inventory(client)
        return bundle_id in apps
    result = devicectl_json([
        "device", "info", "apps", "--device", device_id,
        "--include-all-apps", "--bundle-id", bundle_id,
    ])
    # `matchingBundleIdentifier` in devicectl's response echoes the filter even
    # when no app matched. Only the returned app objects prove installation.
    apps = result.get("result", {}).get("apps", [])
    if not isinstance(apps, list):
        raise DeviceCommandError("devicectl returned an invalid app inventory")
    return any(isinstance(app, dict) and app.get("bundleIdentifier") == bundle_id
               for app in apps)


def uninstall_app(device_id: str, bundle_id: str, *, timeout: int = 180, client=None):
    if not app_is_installed(device_id, bundle_id, client=client):
        return False
    if client is not None and getattr(client, "appium_mode", False):
        result = client.request("POST", client._session_path("/execute/sync"), {
            "script": "mobile: removeApp", "args": [{"bundleId": bundle_id}],
        }).get("value")
        if result is not True or app_is_installed(device_id, bundle_id, client=client):
            raise DeviceCommandError("Appium did not verify app removal from the full inventory")
        return True
    result = subprocess.run(
        ["xcrun", "devicectl", "device", "uninstall", "app", "--device", device_id, bundle_id,
         "--timeout", str(timeout)],
        text=True, capture_output=True, timeout=timeout + 15,
    )
    if result.returncode:
        raise DeviceCommandError(f"App uninstall failed ({result.returncode})")
    if app_is_installed(device_id, bundle_id, client=client):
        raise DeviceCommandError("The app is still present in the full device inventory")
    return True
