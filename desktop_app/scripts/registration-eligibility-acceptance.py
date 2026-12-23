import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from db.client import Recorder
from test_db import ensure_db, get

ensure_db()
with Recorder('Desktop unified registration eligibility acceptance', project='Vinted BitBrowser Desktop', flow_version='registration-eligibility-v1', app_name='AutoVinted') as run:
    print('RUN', run.run_id, flush=True)
    with run.step('Build unified front and backend policy and run regression tests'):
        subprocess.run(['npm.cmd', 'run', 'build'], cwd=ROOT / 'desktop_app', check=True, timeout=120)
        subprocess.run(['npm.cmd', 'test'], cwd=ROOT / 'desktop_app', check=True, timeout=120)
    try:
        with run.step('Verify production migration, both IPC guards and rendered eligibility including uncertain submissions'):
            subprocess.run(['node', 'scripts/registration-eligibility-ui.mjs'], cwd=ROOT / 'desktop_app', check=True, timeout=120)
    finally:
        with run.step('Restart production desktop and verify visible window and Worker'):
            env = os.environ | {'VINTED_RESTART_DEBUG_PORT': '9337'}
            subprocess.run(['node', 'scripts/restart-production.mjs'], cwd=ROOT / 'desktop_app', env=env, check=True, timeout=60)
            subprocess.run(['node', 'scripts/registration-eligibility-production.mjs'], cwd=ROOT / 'desktop_app', env=env, check=True, timeout=30)
    with run.step('Verify ordered database evidence'):
        assert len(get('/steps?run_id=' + run.run_id)) == 4
