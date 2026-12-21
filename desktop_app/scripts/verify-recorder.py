from pathlib import Path
import json
import sys
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from db.client import Recorder
from test_db import ensure_db, get
ensure_db()

with Recorder('BitBrowser Desktop Recorder audit', project='Vinted BitBrowser Desktop', flow_version='desktop-v1', app_name='BitBrowser Desktop', labels=['bitbrowser', 'acceptance', 'recorder-audit']) as run:
    with run.step('Read all recent BitBrowser Desktop acceptance runs'):
        runs = get('/runs?limit=500')
        targets = [item for item in runs if item.get('project') == 'Vinted BitBrowser Desktop' and item.get('flow_version') == 'desktop-v1' and item.get('id') != run.run_id and item.get('status') != 'running']
        if not targets: raise RuntimeError('No BitBrowser Desktop acceptance records found')
    with run.step('Verify each run and its ordered terminal step records'):
        bad = []
        for item in targets:
            if item.get('status') not in {'passed', 'failed', 'blocked', 'cancelled'}: bad.append((item['id'], 'nonterminal run')); continue
            steps = get('/steps?run_id=' + quote(item['id']))
            seqs = [step['seq'] for step in steps]
            if seqs != list(range(1, len(seqs) + 1)): bad.append((item['id'], 'step order'))
            if not steps: bad.append((item['id'], 'no steps'))
            for step in steps:
                if step.get('status') == 'failed' and (not step.get('error_type') or not step.get('error_message')):
                    bad.append((item['id'], 'failed step missing detail'))
        if bad: raise RuntimeError(f'Recorder audit failed: {bad[:8]}')
    print(json.dumps({'audited': len(targets), 'statuses': {status: sum(item['status'] == status for item in targets) for status in ('passed','failed','blocked','cancelled')}}))
audit_id = run.run_id
audited_run = get('/runs/' + audit_id)
audited_steps = get('/steps?run_id=' + quote(audit_id))
if audited_run.get('status') != 'passed' or [step['seq'] for step in audited_steps] != [1, 2]:
    raise SystemExit('Final Recorder audit run/steps were not persisted correctly')
print('PASS final-recorder-audit run=' + audit_id + ' steps=2')
