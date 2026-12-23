import os
from pathlib import Path
import subprocess
import sys
ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from db.client import Recorder
from test_db import ensure_db, get
ensure_db()
with Recorder('Desktop wallet collection all confirmed states and account 47 backfill', flow_version='wallet-enrichment-v1', app_name='AutoVinted') as run:
    print('RUN', run.run_id, flush=True)
    try:
        for name, command in [
            ('Build updated production code', ['npm.cmd','run','build']),
            ('Run regression tests including wallet state, failure and ban branches', ['npm.cmd','test']),
            ('Verify registration browser fixtures', ['node','scripts/registration-v4-smoke.mjs']),
            ('Backfill account 47 through real Open IPC and verify database and UI', ['node','scripts/open-login-live.mjs']),
        ]:
            with run.step(name):
                subprocess.run(command,cwd=ROOT/'desktop_app',env=os.environ|{'VINTED_LIVE_ACCOUNT_ID':'47','npm_config_cache':r'D:\CodexData\CodexDownloads\npm-cache'},check=True,timeout=240)
    finally:
        with run.step('Restart production desktop with updated Worker'):
            subprocess.run(['node','scripts/restart-production.mjs'],cwd=ROOT/'desktop_app',check=True,timeout=60)
    with run.step('Verify persisted acceptance steps'):
        assert len(get('/steps?run_id='+run.run_id)) == 6
