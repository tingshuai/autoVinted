"""Discover the connected iPhone and start a task-scoped WDA XCTest runner."""

from __future__ import annotations

import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time
from urllib.request import urlopen

from .wda import WDAError

TEAM_ID = "FG3WQSHC46"
RUNNER_BUNDLE = "com.vinted.qa.FG3WQSHC46.WebDriverAgentRunner"
DERIVED_DATA = Path.home() / "CodexData/CodexDownloads/vinted-ios/wda-diag-derived"
WDA_PROJECT = (Path.home() / "CodexData/CodexDownloads/vinted-ios/appium-home/node_modules"
               / "appium-xcuitest-driver/node_modules/appium-webdriveragent/WebDriverAgent.xcodeproj")


class WDALease:
    def __init__(self, url: str, coredevice_id: str, udid: str, os_version: str, process=None):
        self.url, self.device_id, self.udid = url, coredevice_id, udid
        self.os_version, self.process = os_version, process
        self.environment_fingerprint = f"iphone11-ios{os_version}-wda-direct"

    def close(self):
        if self.process and self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait(timeout=5)


def _devicectl_json(args: list[str]):
    with tempfile.TemporaryDirectory(prefix="vinted-wda-discovery-") as temp_dir:
        path = Path(temp_dir) / "result.json"
        result = subprocess.run(["xcrun", "devicectl", *args, "--json-output", str(path)],
                                capture_output=True, text=True, timeout=90)
        if result.returncode:
            raise WDAError(f"Device discovery failed ({result.returncode})")
        try:
            return json.loads(path.read_text())
        except (OSError, json.JSONDecodeError) as exc:
            raise WDAError("Device discovery returned invalid JSON") from exc


def discover_device() -> tuple[str, str, str]:
    data = _devicectl_json(["list", "devices"])
    candidates = []

    def visit(value):
        if isinstance(value, dict):
            encoded = json.dumps(value).lower()
            if ("iphone 11" in encoded and "connected" in encoded
                    and ("deviceProperties" in value or "hardwareProperties" in value)):
                candidates.append(value)
            for child in value.values():
                visit(child)
        elif isinstance(value, list):
            for child in value:
                visit(child)

    visit(data)
    unique = []
    for row in candidates:
        if row not in unique:
            unique.append(row)
    if not unique:
        raise WDAError("No connected iPhone 11 is available")
    row = unique[0]
    ids = []
    def find_ids(value):
        if isinstance(value, dict):
            for key, child in value.items():
                if key.lower() in {"identifier", "deviceidentifier", "coredeviceidentifier"} and isinstance(child, str):
                    ids.append((key.lower(), child))
                find_ids(child)
        elif isinstance(value, list):
            for child in value:
                find_ids(child)
    find_ids(row)
    coredevice_id = next((value for key, value in ids if "coredevice" in key), None)
    if not coredevice_id:
        coredevice_id = next((value for key, value in ids if key == "identifier"), None)
    if not coredevice_id:
        raise WDAError("Connected iPhone CoreDevice identifier was not present")

    xctrace = subprocess.run(["xcrun", "xctrace", "list", "devices"], capture_output=True,
                             text=True, timeout=60)
    if xctrace.returncode:
        raise WDAError("Xcode device inventory is unavailable")
    udid = None
    os_version = None
    for line in xctrace.stdout.splitlines():
        if "iPhone" in line and "Simulator" not in line:
            groups = re.findall(r"\(([^()]*)\)", line)
            version = next((v for v in groups if re.fullmatch(r"\d+\.\d+(?:\.\d+)?", v)), None)
            identifier = next((v for v in reversed(groups)
                               if re.fullmatch(r"[A-Fa-f0-9-]{20,}", v)), None)
            if version and identifier:
                udid, os_version = identifier, version
                break
    if not udid or not os_version:
        raise WDAError("Xcode did not report the connected iPhone 11 and its OS version")
    return coredevice_id, udid, os_version


def _tunnel_address(coredevice_id: str) -> str:
    data = _devicectl_json(["device", "info", "details", "--device", coredevice_id])

    def visit(value):
        if isinstance(value, dict):
            props = value.get("connectionProperties")
            if isinstance(props, dict) and props.get("tunnelIPAddress"):
                return str(props["tunnelIPAddress"])
            for child in value.values():
                found = visit(child)
                if found:
                    return found
        elif isinstance(value, list):
            for child in value:
                found = visit(child)
                if found:
                    return found
        return None

    address = visit(data)
    if not address:
        raise WDAError("CoreDevice did not provide a WDA tunnel address")
    return address


def _ready(url: str) -> bool:
    try:
        with urlopen(url + "/status", timeout=2) as response:
            value = json.loads(response.read()).get("value", {})
            return bool(value.get("ready"))
    except Exception:
        return False


def ensure_wda(*, run=None, wda_url: str | None = None, udid: str | None = None,
               device_id: str | None = None, timeout: int = 120) -> WDALease:
    core_id, device_udid, os_version = discover_device()
    if device_id:
        core_id = device_id
    if udid:
        device_udid = udid
    url = wda_url
    if not url:
        address = _tunnel_address(core_id)
        url = f"http://[{address.replace('%', '%25')}]:8100"
    if _ready(url):
        return WDALease(url, core_id, device_udid, os_version)
    if not WDA_PROJECT.exists():
        raise WDAError("WDA project is missing from the configured CodexDownloads tool directory")

    command = [
        "/Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild",
        "-project", str(WDA_PROJECT), "-scheme", "WebDriverAgentRunner",
        "-destination", f"id={device_udid}", f"DEVELOPMENT_TEAM={TEAM_ID}",
        "CODE_SIGN_STYLE=Automatic", f"PRODUCT_BUNDLE_IDENTIFIER={RUNNER_BUNDLE}",
        "-derivedDataPath", str(DERIVED_DATA), "CODE_SIGNING_REQUIRED=YES",
        "CODE_SIGNING_ALLOWED=YES", "CLANG_STATIC_ANALYZER_MODE=shallow",
        "test-without-building", "-quiet",
    ]
    process = subprocess.Popen(command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                               start_new_session=True)
    lease = WDALease(url, core_id, device_udid, os_version, process)
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise WDAError(f"WDA XCTest runner exited with status {process.returncode}")
        if _ready(url):
            return lease
        time.sleep(2)
    lease.close()
    raise WDAError("WDA did not become ready before timeout")
