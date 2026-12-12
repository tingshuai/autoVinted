#!/usr/bin/env python3
"""Create a consistent SQLite backup and prune backups older than retention."""
from datetime import datetime, timedelta, timezone
from pathlib import Path
import os
import sqlite3

os.umask(0o077)
root = Path.home() / "CodexData/vinted-test-db"
source = Path(os.environ.get("VINTED_TEST_DB", root / "vinted-tests.sqlite3"))
backup_dir = root / "backups"
backup_dir.mkdir(parents=True, exist_ok=True)
backup_dir.chmod(0o700)
stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
destination = backup_dir / f"vinted-tests-{stamp}.sqlite3"
with sqlite3.connect(source) as src, sqlite3.connect(destination) as dst:
    src.backup(dst)
    result = dst.execute("PRAGMA integrity_check").fetchone()[0]
    if result != "ok":
        destination.unlink(missing_ok=True)
        raise RuntimeError("SQLite backup integrity check failed")
destination.chmod(0o600)
cutoff = datetime.now(timezone.utc) - timedelta(days=30)
for old in backup_dir.glob("vinted-tests-*.sqlite3"):
    if datetime.fromtimestamp(old.stat().st_mtime, timezone.utc) < cutoff:
        old.unlink()
print(f"backup_ok={destination}")
