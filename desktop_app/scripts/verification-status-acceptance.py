import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from db.client import Recorder
from test_db import ensure_db, get

ensure_db()
with Recorder('Desktop pending verification state live acceptance', project='Vinted BitBrowser Desktop', flow_version='verification-status-v1', app_name='AutoVinted') as run:
    print('RUN', run.run_id, flush=True)
    try:
        with run.step('Verify explicit account 47 and all pending-state badges through production IPC'):
            subprocess.run(['node', 'scripts/open-login-live.mjs'], cwd=ROOT / 'desktop_app', env=os.environ | {'VINTED_LIVE_ACCOUNT_ID': '47'}, check=True, timeout=180)
    finally:
        with run.step('Restore updated production desktop and Worker'):
            subprocess.run(['node', 'scripts/restart-production.mjs'], cwd=ROOT / 'desktop_app', check=True, timeout=60)
    with run.step('Verify persisted ordered steps'):
        assert len(get('/steps?run_id=' + run.run_id)) == 3
