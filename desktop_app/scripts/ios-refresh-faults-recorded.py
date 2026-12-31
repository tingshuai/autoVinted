"""Record localhost-only refresh transport simulations. No business or supplier access."""
import json
from pathlib import Path
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'ios_automation'))
from db.client import Recorder

directory = Path('D:/CodexData/CodexDownloads/ios-network-evidence/native-https-specialty')
directory.mkdir(parents=True, exist_ok=True)
with Recorder('iOS refresh transport simulated faults', flow_version='single-refresh-attempt-v1',
              labels=['simulated', 'no-business-account', 'no-supplier-call']) as run:
    output = directory / ('refresh-faults-'+run.run_id+'.json')
    with run.step('Simulate success, ECONNRESET, explicit rejection and unknown response',
                  target='localhost HTTP server', metadata={'simulated': True}) as step:
        result = subprocess.run(['node', 'scripts/ios-refresh-faults.mjs', str(output)],
            cwd=Path(__file__).resolve().parents[1], text=True, capture_output=True, timeout=90)
        if result.returncode:
            run.record_evidence(step, {'simulated': True, 'stdout': result.stdout, 'stderr': result.stderr})
            raise RuntimeError('Local refresh simulation did not complete: '+result.stderr)
        evidence = json.loads(output.read_text())
        run.record_evidence(step, evidence)
        print(json.dumps({'runId': run.run_id, 'passed': evidence['passed'], 'output': str(output)}))
