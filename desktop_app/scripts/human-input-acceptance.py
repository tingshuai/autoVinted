"""Record desktop registration interaction checks and restart the live application."""
import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from db.client import Recorder
from test_db import ensure_db, get

ensure_db()
environment = os.environ | {'npm_config_cache': r'D:\CodexData\CodexDownloads\npm-cache'}
with Recorder('Desktop registration human interaction acceptance', project='Vinted BitBrowser Desktop',
              flow_version='human-interaction-v2', app_name='AutoVinted') as run:
    print('RUN', run.run_id, flush=True)
    for name, command, timeout in [
        ('Build desktop code', ['npm.cmd', 'run', 'build'], 180),
        ('Check focus, typing, field switching and button clicks in browser fixture', ['node', 'scripts/human-input-smoke.mjs'], 60),
        ('Run desktop regression tests', ['npm.cmd', 'test'], 180),
        ('Run registration browser scenarios including interrupted input consent', ['node', 'scripts/registration-v4-smoke.mjs'], 300),
        ('Restart production desktop with new input helper', ['node', 'scripts/restart-production.mjs'], 60),
    ]:
        with run.step(name):
            subprocess.run(command, cwd=ROOT / 'desktop_app', env=environment, check=True, timeout=timeout)
    with run.step('Verify compiled helper and persisted test steps'):
        compiled = (ROOT / 'desktop_app/dist-electron/human-input.js').read_text(encoding='utf-8')
        registration = (ROOT / 'desktop_app/dist-electron/registration.js').read_text(encoding='utf-8')
        verification = (ROOT / 'desktop_app/dist-electron/email-verification.js').read_text(encoding='utf-8')
        assert 'pressSequentially' in compiled and 'clickRegistrationControl' in compiled
        assert "./human-input.js" in registration and "./human-input.js" in verification
        assert len(get('/steps?run_id=' + run.run_id)) == 6
