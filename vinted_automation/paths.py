"""Cross-platform locations for private CodexData artifacts."""
from __future__ import annotations

import os
from pathlib import Path


def codex_data_dir() -> Path:
    configured = os.environ.get("CODEX_DATA_DIR")
    if configured:
        return Path(configured)
    if os.name == "nt":
        return Path(os.environ.get("VINTED_CODEX_DATA_DIR", r"D:\CodexData"))
    return Path.home() / "CodexData"


def codex_downloads_dir() -> Path:
    return codex_data_dir() / "CodexDownloads"
