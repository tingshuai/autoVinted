"""Read-only guard that proves a task did not change the iOS system version."""

from __future__ import annotations

import os
from pathlib import Path
import subprocess
import sys


def _windows_ios_version(udid: str) -> str:
    appium_home = Path(os.environ.get(
        "APPIUM_HOME", r"D:\CodexData\CodexDownloads\vinted-windows\appium-home"
    ))
    module = (appium_home / "node_modules" / "appium-xcuitest-driver" / "node_modules"
              / "appium-ios-device" / "build" / "lib" / "utilities.js")
    if not module.is_file():
        raise RuntimeError("Windows iOS version reader is unavailable in the configured Appium home")
    script = (
        "const u=require(process.argv[1]);"
        "u.getOSVersion(process.argv[2]).then(v=>process.stdout.write(String(v)))"
        ".catch(e=>{process.stderr.write(e.name);process.exitCode=1});"
    )
    result = subprocess.run(
        ["node", "-e", script, str(module), udid],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=20,
        check=False,
    )
    version = result.stdout.strip()
    if result.returncode or not version:
        raise RuntimeError("Could not read the iOS version through the paired USB connection")
    return version


def read_ios_version(udid: str) -> str:
    """Read the version through the platform's paired-device inventory only."""
    if sys.platform == "win32":
        return _windows_ios_version(udid)
    from .wda_bootstrap import discover_device

    _, discovered_udid, version = discover_device()
    if discovered_udid.lower() != udid.lower():
        raise RuntimeError("Connected iPhone identity changed during the task")
    return version


def assert_ios_version_unchanged(udid: str, expected: str) -> str:
    current = read_ios_version(udid)
    if current != expected:
        raise RuntimeError("iOS system version changed during the task; no further device actions are allowed")
    return current
