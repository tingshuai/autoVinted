import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from db.client import Recorder
from test_db import ensure_db, get

ensure_db()
with Recorder('Desktop single-account launch live acceptance', project='Vinted BitBrowser Desktop', flow_version='desktop-launch-v1', app_name='AutoVinted') as run:
    print('RUN', run.run_id, flush=True)
    with run.step('Close existing desktop application cleanly before instrumented launch'):
        subprocess.run(['powershell.exe', '-NoProfile', '-Command', "$p=Get-Process electron -ErrorAction SilentlyContinue | Where-Object MainWindowTitle -eq 'AutoVinted'; foreach($a in $p){[void]$a.CloseMainWindow(); if(!$a.WaitForExit(10000)){throw 'Desktop did not close'}}; exit 0"], check=True)
    try:
        with run.step('Execute explicitly selected account through production IPC', metadata={'account_id': os.environ['VINTED_LIVE_ACCOUNT_ID']}):
            subprocess.run(['node.exe', 'scripts/launch-live.mjs'], cwd=ROOT / 'desktop_app', check=True, timeout=900)
    finally:
        with run.step('Restore production desktop after instrumented test'):
            subprocess.run(['powershell.exe', '-NoProfile', '-Command', "Start-Process -FilePath './node_modules/electron/dist/electron.exe' -ArgumentList '.' -WorkingDirectory (Get-Location).Path -WindowStyle Hidden"], cwd=ROOT / 'desktop_app', check=True)
    with run.step('Verify ordered run steps persisted'):
        assert len(get('/steps?run_id=' + run.run_id)) == 4

