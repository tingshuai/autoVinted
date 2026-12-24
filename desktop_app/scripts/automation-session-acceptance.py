"""Real indicator lifecycle across workers; no mailbox or mouse operations."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from db.client import Recorder
from test_db import ensure_db, get
from automation_session import begin, end, Process

ensure_db()
base = Path(tempfile.mkdtemp(prefix='session-test-', dir='D:/CodexData/CodexDownloads/desktop-automation'))
scripts = str(Path(__file__).resolve().parent)


def child(crash=False):
    code = ('import sys,os;sys.path.insert(0,sys.argv[1]);'
            'from automation_session import AttachedStatus;'
            's=AttachedStatus(sys.argv[2]);s.step("测试步骤");'
            + ('os._exit(0)' if crash else 's.wait(.2);s.close()'))
    subprocess.run([sys.executable, '-c', code, scripts, str(base)], check=True)


with Recorder('Desktop indicator task session lifecycle', project='Vinted Desktop',
              flow_version='automation-session-v1', app_name='Automation status') as run:
    info = None
    try:
        with run.step('Worker completion and idle wait preserve the same visible indicator') as step:
            info = begin(base, owner=__import__('os').getpid())
            child()
            ui = Process(info['ui_pid'])
            time.sleep(2)
            assert ui.poll() is None, 'Indicator must remain after a worker exits and during waiting'
            child()
            assert ui.poll() is None
            assert begin(base, owner=__import__('os').getpid())['ui_pid'] == info['ui_pid']
            run.record_evidence(step, {'same_ui_pid': info['ui_pid'], 'workers_completed': 2,
                                      'idle_wait_seconds': 2, 'indicator_alive': True})
        with run.step('Unexpected worker exit does not falsely signal mouse release'):
            child(crash=True)
            time.sleep(.3)
            assert ui.poll() is None
        with run.step('Explicit task end closes indicator and rejects later worker input'):
            end(base)
            assert ui.poll() is not None
            code = ('import sys;sys.path.insert(0,sys.argv[1]);'
                    'from automation_session import AttachedStatus;AttachedStatus(sys.argv[2])')
            rejected = subprocess.run([sys.executable, '-c', code, scripts, str(base)], capture_output=True)
            assert rejected.returncode != 0
    finally:
        if info:
            end(base)
    run_id = run.run_id

evidence = {'run': get('/runs/'+run_id), 'steps': get('/steps?run_id='+run_id)}
assert evidence['run']['status'] == 'passed'
assert len(evidence['steps']) == 3 and all(s['status']=='passed' for s in evidence['steps'])
Path('D:/CodexData/CodexDownloads/desktop-automation/session-acceptance.json').write_text(
    json.dumps(evidence, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps({'run_id': run_id, 'steps': 3, 'status': 'passed'}))
