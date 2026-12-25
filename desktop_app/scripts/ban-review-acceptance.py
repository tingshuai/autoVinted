"""Record build, scheduler/browser regression checks, and deployment verification."""
import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from db.client import Recorder
from test_db import ensure_db, get

ensure_db()
with Recorder('Desktop scheduled ban review acceptance', flow_version='ban-review-v1', app_name='AutoVinted') as run:
    print('RUN', run.run_id, flush=True)
    with run.step('Build and run registration and timing regression tests'):
        subprocess.run(['npm.cmd', 'run', 'build'], cwd=ROOT / 'desktop_app', check=True, timeout=120)
        subprocess.run(['npm.cmd', 'test'], cwd=ROOT / 'desktop_app', check=True, timeout=120)
    with run.step('Verify MangoPay long-term schedule, network availability, retry, isolation and GET-only browser checks'):
        subprocess.run(['node', 'scripts/ban-review-smoke.mjs'], cwd=ROOT / 'desktop_app', check=True, timeout=180)
    with run.step('Restart production desktop and verify newly loaded scheduler'):
        subprocess.run(['node', 'scripts/restart-production.mjs'], cwd=ROOT / 'desktop_app', check=True, timeout=60)
        subprocess.run(['node', 'scripts/ban-review-production-check.mjs'], cwd=ROOT / 'desktop_app', check=True, timeout=45)
    with run.step('Verify ordered Recorder evidence'):
        assert len(get('/steps?run_id=' + run.run_id)) == 4
