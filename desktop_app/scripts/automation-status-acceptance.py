"""Run the real status window without touching mailboxes or other apps."""
import json
from pathlib import Path
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from db.client import Recorder
from test_db import ensure_db, get
from automation_status import AutomationStatus, AutomationStopped

ensure_db()
with Recorder('Desktop floating automation status acceptance', project='Vinted Desktop',
              flow_version='automation-status-v2', app_name='Automation status') as run:
    with run.step('Verify compact top-center click-through indicator') as step:
        with AutomationStatus() as status:
            status.step('Internal step remains recorded, not displayed')
            info = json.loads((status.folder / 'ui.json').read_text(encoding='utf-8'))
            assert info['text'] == 'pywinauto 正在操控电脑'
            assert info['buttons'] == 0 and info['height'] <= 40
            assert abs(info['x'] - (info['screen_width']-info['width'])//2) <= 2
            assert info['y'] == 4
            assert info['extended_style'] & 0x08080020 == 0x08080020
            status.wait(.3)
            run.record_evidence(step, info)
        assert status.process.poll() is not None
    with run.step('Verify normal completion automatically closes the window'):
        with AutomationStatus('状态条验收：正常结束') as status:
            status.step('验证完成后自动关闭')
            status.wait(.2)
        assert status.process.poll() is not None
    with run.step('Verify exception automatically closes the window'):
        try:
            with AutomationStatus('状态条验收：异常清理') as status:
                status.step('模拟可控异常')
                raise ValueError('expected test exception')
        except ValueError:
            pass
        assert status.process.poll() is not None
    run_id = run.run_id

evidence = {'run': get('/runs/'+run_id), 'steps': get('/steps?run_id='+run_id)}
assert evidence['run']['status'] == 'passed'
assert len(evidence['steps']) == 3 and all(s['status']=='passed' for s in evidence['steps'])
path = Path('D:/CodexData/CodexDownloads/desktop-automation/status-acceptance.json')
path.write_text(json.dumps(evidence, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps({'run_id': run_id, 'status': 'passed', 'steps': 3}))
