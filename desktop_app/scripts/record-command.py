"""Run a focused desktop check with durable Recorder steps and JSONL evidence."""
import json
import os
from pathlib import Path
import subprocess
import sys
sys.stdout.reconfigure(encoding='utf-8')
sys.stderr.reconfigure(encoding='utf-8')

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from db.client import Recorder
from test_db import ensure_db, get

ensure_db()
with Recorder(sys.argv[1], project='Vinted BitBrowser Desktop', flow_version='xinlan-code-v1', app_name='AutoVinted') as run:
    print('RUN ' + run.run_id, flush=True)
    with run.step('Execute focused check', metadata={'command': sys.argv[2:]}):
        process = subprocess.Popen(sys.argv[2:], cwd=ROOT / 'desktop_app', env={**os.environ, 'PYTHONIOENCODING':'utf-8'},
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf-8', errors='replace')
        tail = []
        for line in process.stdout:
            tail = (tail + [line.strip()])[-20:]
            if line.startswith('EVIDENCE '):
                evidence = json.loads(line[9:])
                action=evidence.pop('action')
                with run.step(action) as step_id:
                    run.record_evidence(step_id, evidence)
                if len(line)>1800:
                    summary={key:evidence[key] for key in ['id','email','status','runId','completedEmail','scenario','screenshot','reused','error'] if key in evidence}
                    print('EVIDENCE '+json.dumps({'action':action,**summary,'full_evidence_in_recorder':True},ensure_ascii=False),flush=True)
                else:print(line,end='',flush=True)
            else:print(line, end='', flush=True)
        if process.wait() != 0:
            raise RuntimeError('Focused check failed: ' + ' | '.join(tail)[-1800:])
    with run.step('Verify persisted ordered steps'):
        assert len(get('/steps?run_id=' + run.run_id)) == run.seq
