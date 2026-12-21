"""Small local clipboard bridge for account workflow values."""
from __future__ import annotations

import os
import subprocess


def copy_text(value: str) -> None:
    if os.name == "nt":
        # Task 4 copies only an eight-character password or device number.
        subprocess.run(["clip.exe"], input=value.encode("ascii"), check=True)
    else:
        subprocess.run(["pbcopy"], input=value.encode("utf-8"), check=True)


def paste_text() -> str:
    if os.name == "nt":
        result = subprocess.run(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", "Get-Clipboard -Raw"],
            capture_output=True, check=True, timeout=10,
        )
        return result.stdout.decode("utf-8-sig").rstrip("\r\n")
    result = subprocess.run(["pbpaste"], capture_output=True, check=True, timeout=10)
    return result.stdout.decode("utf-8").rstrip("\r\n")
