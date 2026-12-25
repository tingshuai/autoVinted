"""Record the appeal pacing build and isolated browser fixture checks."""

from pathlib import Path
from urllib.parse import quote
import os
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
APP = ROOT / "desktop_app"
sys.path.insert(0, str(ROOT))
from db.client import Recorder
from test_db import ensure_db, get


def check(name, command, marker=None):
    with Recorder(f"Desktop appeal pacing: {name}", project="Vinted BitBrowser Desktop",
                  flow_version="desktop-appeal-human-input-v1", app_name="AutoVinted",
                  labels=["desktop", "appeal", "human-input", "fixture"]) as run:
        with run.step("Run isolated check", metadata={"name": name, "command": command}):
            result = subprocess.run(command, cwd=APP, env=os.environ.copy(), text=True,
                                    capture_output=True, encoding="utf-8", errors="replace", timeout=240)
            if result.returncode or marker and marker not in result.stdout:
                raise RuntimeError(f"{name}: exit={result.returncode} stdout={result.stdout[-1500:]} stderr={result.stderr[-1500:]}")
        with run.step("Verify check and Recorder steps", metadata={"name": name, "marker": marker}):
            actual = get(f"/runs/{run.run_id}")
            steps = get(f"/steps?run_id={quote(run.run_id)}")
            if actual.get("status") != "running" or [step["seq"] for step in steps] != [1, 2]:
                raise RuntimeError("Recorder run or ordered steps missing")
        print(f"PASS {name} run={run.run_id} steps=2")


if __name__ == "__main__":
    ensure_db()
    if "--flow-only" not in sys.argv:
        check("build", ["npm.cmd", "run", "build"])
        check("timing", ["node.exe", "scripts/human-input-smoke.mjs"], "PASS appeal focus, keystrokes, checkbox and button delays")
    check("appeal-flow", ["node.exe", "scripts/appeal-smoke.mjs", "--flow-only"], "APPEAL PASS")
    check("diff", ["git.exe", "-C", str(ROOT), "diff", "--check"])
