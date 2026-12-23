import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from db.client import Recorder
from test_db import ensure_db, get

ensure_db()
with Recorder('Desktop open window login acceptance', project='Vinted BitBrowser Desktop', flow_version='open-login-v1', app_name='AutoVinted') as run:
    print('RUN', run.run_id, flush=True)
    commands = [
        ('Compile production application', ['npm.cmd', 'run', 'build']),
        ('Run deterministic regression tests', ['npm.cmd', 'test']),
        ('Verify login and protected session branches', ['node', 'scripts/open-login-smoke.mjs']),
        ('Verify registration outcomes against protected session evidence', ['node', 'scripts/registration-v4-smoke.mjs']),
        ('Verify selected live account through Open IPC', ['node', 'scripts/open-login-live.mjs']),
        ('Restart and verify production desktop', ['node', 'scripts/restart-production.mjs']),
    ]
    if os.environ.get('VINTED_LOGIN_FOCUSED'):
        commands = commands[2:]
    for name, command in commands:
        with run.step(name):
            subprocess.run(command, cwd=ROOT / 'desktop_app', env=os.environ | {'npm_config_cache': r'D:\CodexData\CodexDownloads\npm-cache'}, check=True, timeout=240)
    with run.step('Verify ordered acceptance steps persisted'):
        assert len(get('/steps?run_id=' + run.run_id)) == len(commands) + 1
