#!/usr/bin/env python3
"""Install/update the user LaunchAgents and service copies on this Mac."""
import os
import plistlib
import shutil
import subprocess
import time
from pathlib import Path
from urllib.request import urlopen

PROJECT = Path(__file__).resolve().parent
ROOT = Path.home() / "CodexData/vinted-test-db"
DEPLOY = ROOT / "service"
LOGS = ROOT / "logs"
AGENTS = Path.home() / "Library/LaunchAgents"
UID = os.getuid()


def install_agent(label, program, args, stdout, stderr, extra=None):
    path = AGENTS / f"{label}.plist"
    config = {
        "Label": label,
        "ProgramArguments": [program, *map(str, args)],
        "WorkingDirectory": str(DEPLOY),
        "RunAtLoad": label == "com.vinted.testdb",
        "KeepAlive": label == "com.vinted.testdb",
        "StandardOutPath": str(stdout),
        "StandardErrorPath": str(stderr),
        "EnvironmentVariables": {"VINTED_TEST_DB": str(ROOT / "vinted-tests.sqlite3")},
    }
    if extra:
        config.update(extra)
    path.write_bytes(plistlib.dumps(config))
    domain = f"gui/{UID}"
    subprocess.run(["launchctl", "bootout", f"{domain}/{label}"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    subprocess.run(["launchctl", "bootstrap", domain, str(path)], check=True)
    if label == "com.vinted.testdb":
        subprocess.run(["launchctl", "kickstart", "-k", f"{domain}/{label}"], check=True)
    return path


def main():
    DEPLOY.mkdir(parents=True, exist_ok=True)
    LOGS.mkdir(parents=True, exist_ok=True)
    AGENTS.mkdir(parents=True, exist_ok=True)
    ROOT.chmod(0o700)
    LOGS.chmod(0o700)
    (ROOT / "backups").mkdir(exist_ok=True)
    (ROOT / "backups").chmod(0o700)
    for backup_file in (ROOT / "backups").glob("*.sqlite3"):
        backup_file.chmod(0o600)
    db_file = ROOT / "vinted-tests.sqlite3"
    if db_file.exists():
        db_file.chmod(0o600)
    for log_file in LOGS.glob("*.log"):
        log_file.chmod(0o600)
    for name in ("local_service.py", "schema.sql", "backup_database.py"):
        shutil.copy2(PROJECT / name, DEPLOY / name)
    install_agent("com.vinted.testdb", "/usr/bin/python3", [DEPLOY / "local_service.py"], LOGS / "service.log", LOGS / "service-error.log")
    install_agent("com.vinted.testdb-backup", "/usr/bin/python3", [DEPLOY / "backup_database.py"], LOGS / "backup.log", LOGS / "backup-error.log", {
        "StartCalendarInterval": {"Hour": 3, "Minute": 15},
        "RunAtLoad": False,
        "KeepAlive": False,
    })
    for attempt in range(20):
        try:
            with urlopen("http://127.0.0.1:8765/health", timeout=1) as response:
                print(response.read().decode())
                return
        except Exception:
            time.sleep(0.25)
    raise SystemExit("Local database service did not become healthy")


if __name__ == "__main__":
    main()
