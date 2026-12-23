from pathlib import Path
import json
import os
import subprocess
import sys
from urllib.parse import quote
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[2]
APP = ROOT / "desktop_app"
sys.path.insert(0, str(ROOT))
from db.client import Recorder
from test_db import ensure_db, get

def stage(name, command, expected=None):
    with Recorder(f"BitBrowser Desktop acceptance: {name}", project="Vinted BitBrowser Desktop", flow_version="desktop-v1", app_name="BitBrowser Desktop", labels=["bitbrowser", "desktop", name]) as run:
        with run.step("Start isolated acceptance stage", metadata={"stage": name, "command": command}):
            pass
        with run.step("Execute stage and capture exit result", metadata={"stage": name}):
            result = subprocess.run(command, cwd=APP, text=True, capture_output=True, encoding="utf-8", errors="replace", timeout=180, env=os.environ.copy())
            if result.returncode:
                raise RuntimeError(f"{name}: exit {result.returncode}: {result.stdout[-1200:]} {result.stderr[-1200:]}")
            if expected and expected not in result.stdout:
                raise RuntimeError(f"{name}: expected marker missing")
            if name == "dependency-audit": print("DEPENDENCIES " + result.stdout.strip())
        with run.step("Verify Recorder persisted run and ordered steps"):
            actual = get(f"/runs/{run.run_id}")
            steps = get(f"/steps?run_id={quote(run.run_id)}")
            if actual.get("status") != "running" or len(steps) != 3 or [s["seq"] for s in steps] != [1, 2, 3]:
                raise RuntimeError("Recorder run/step verification failed before finalization")
        print(f"PASS {name} run={run.run_id} steps=3")

def test(pattern):
    stage(pattern, ["node.exe", "--test", f"--test-name-pattern={pattern}", "tests/*.test.mjs"])

if __name__ == "__main__":
    ensure_db()
    stage("electron-builder-latest-patch", ["npm.cmd", "install", "--save-dev", "electron-builder@26.18.1"])
    stage("production-build", ["npm.cmd", "run", "build"])
    stage("dependency-audit", ["node.exe", "scripts/audit-deps.mjs"])
    stage("production-dependency-audit", ["node.exe", "scripts/audit-deps.mjs", "--omit=dev"])
    stage("electron-ui-smoke", ["node.exe", "scripts/ui-smoke.mjs"])
    stage("appeal-ui", ["node.exe", "scripts/appeal-smoke.mjs"], "APPEAL PASS")
    stage("vite-hmr-smoke", ["node.exe", "scripts/dev-hmr-smoke.mjs"])
    test("stage 1")
    test("stage 2")
    test("stage 3 mock")
    test("stage 4 mock")
    test("stage 6 mock")
    test("stage 7 mock")
    # Real BitBrowser inspection uses its documented loopback Local API and never mutates the baseline.
    with Recorder("BitBrowser Desktop acceptance: live API baseline", project="Vinted BitBrowser Desktop", flow_version="desktop-v1", app_name="BitBrowser Desktop", labels=["bitbrowser", "desktop", "live-api"]) as run:
        with run.step("Query BitBrowser local browser list", metadata={"base": "127.0.0.1:54345", "operation": "read-only list"}):
            request = Request("http://127.0.0.1:54345/browser/list", data=b'{"page":0,"pageSize":500}', headers={"Content-Type":"application/json"}, method="POST")
            with urlopen(request, timeout=20) as response:
                result = json.loads(response.read())
            items = result.get("data", {}).get("list", result.get("data", []))
            if not isinstance(items, list): raise RuntimeError("Unexpected browser list response")
            baseline = next((item for item in items if item.get("name") == "VintedDesktop-Profile-001"), None)
            if baseline is None: raise RuntimeError("Documented VintedDesktop-Profile-001 baseline not found")
        with run.step("Read baseline detail by ID", metadata={"baseline_name": "VintedDesktop-Profile-001"}):
            request = Request("http://127.0.0.1:54345/browser/detail", data=json.dumps({"id": baseline["id"]}).encode(), headers={"Content-Type": "application/json"}, method="POST")
            with urlopen(request, timeout=20) as response: detail = json.loads(response.read())
            records = detail.get("data")
            if isinstance(records, dict): records = [records]
            if not records or str(records[0].get("id")) != str(baseline["id"]): raise RuntimeError("Baseline detail read-back mismatch")
        with run.step("Verify Recorder persisted live baseline evidence"):
            if get(f"/runs/{run.run_id}").get("status") != "running" or len(get(f"/steps?run_id={quote(run.run_id)}")) != 3: raise RuntimeError("Recorder verification failed")
        print(f"PASS live-api-baseline run={run.run_id} steps=3")
    stage("live-cdp-single-window-public-homepage", ["node.exe", "scripts/live-cdp.mjs"])
    stage("recorder-database-audit", ["python", "scripts/verify-recorder.py"])
    stage("git-diff-check", ["git", "-C", str(ROOT), "diff", "--check"])
