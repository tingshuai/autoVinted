"""Record isolated timeout-remediation checks without starting production tasks."""
from pathlib import Path
import argparse
import hashlib
import json
import os
import subprocess
import sys
import uuid
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[2]
APP = ROOT / 'desktop_app'
sys.path.insert(0, str(ROOT))
from db.client import Recorder

parser = argparse.ArgumentParser()
parser.add_argument('--only', help='Comma-separated stage names')
args = parser.parse_args()
out = Path('D:/CodexData/CodexDownloads/vinted-test-evidence') / ('page-wait-remediation-' + str(uuid.uuid4()))
out.mkdir(parents=True)
key = str(uuid.uuid4())
env = {**os.environ, 'TEMP': str(out), 'TMP': str(out), 'AUTOVINTED_RECORDER_KEY': key,
       'VINTED_TEST_DB': str(out / 'recorder.sqlite3'), 'PYTHONIOENCODING': 'utf-8',
       'VINTED_FIXTURE_TRACE': '1',
       'VINTED_SCENARIO_SCREENSHOT_DIR': str(out / 'simulated-scenarios'),
       'VINTED_REGISTRATION_SCENARIO': os.environ.get('VINTED_REGISTRATION_SCENARIO', 'ban,phone,home-email,skeleton-home-email,late-consent,mid-input-consent,styled-checkbox,navigation-pending-load')}
service = subprocess.Popen([sys.executable, '-B', str(ROOT / 'db/local_service.py')], env=env,
    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
    creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
port = json.loads(service.stdout.readline())['port']

class LocalRecorder(Recorder):
    def _request(self, method, route, payload=None):
        data = None if payload is None else json.dumps(payload).encode()
        request = Request(self.base_url + route, data=data, method=method,
            headers={'Content-Type': 'application/json', 'X-AutoVinted-Recorder': key})
        with urlopen(request, timeout=10) as response:
            return json.loads(response.read())

stages = [
    ('build', ['npm.cmd', 'run', 'build'], 120),
    ('unit', ['node.exe', '--test', 'tests/*.test.mjs'], 120),
    ('entry', ['node.exe', 'scripts/registration-entry-smoke.mjs'], 90),
    ('navigation', ['node.exe', 'scripts/registration-navigation-smoke.mjs'], 120),
    ('navigation-live', ['node.exe', 'scripts/registration-navigation-live.mjs', '--row=190'], 300),
    ('entry-live', ['node.exe', 'scripts/registration-entry-smoke.mjs', '--live'], 90),
    ('long-load', ['node.exe', 'scripts/page-wait-remediation-smoke.mjs'], 120),
    ('long-load-receipt', ['node.exe', 'scripts/page-wait-remediation-smoke.mjs', '--case=7'], 60),
    ('email', ['node.exe', 'scripts/email-verification-smoke.mjs'], 150),
    ('login', ['node.exe', 'scripts/open-login-smoke.mjs'], 150),
    ('appeal', ['node.exe', 'scripts/appeal-smoke.mjs', '--flow-only'], 600),
    ('registration', ['node.exe', 'scripts/registration-v4-smoke.mjs'], 900),
    ('deliver', ['npm.cmd', 'run', 'deliver:desktop'], 150),
    ('runtime', ['node.exe', 'scripts/page-wait-production-check.mjs'], 30),
]
selected = set(args.only.split(',')) if args.only else None
fixture_only = not (selected and selected.intersection({'entry-live', 'navigation-live'}))
results = []
try:
    with LocalRecorder('Desktop page wait remediation acceptance', project='Vinted BitBrowser Desktop',
        flow_version='page-wait-remediation-v1', base_url=f'http://127.0.0.1:{port}',
        labels=['isolated-fixtures' if fixture_only else 'live-entry-only', 'no-production-registration']) as run:
        run.update_context(metadata={'root': str(ROOT), 'evidence_directory': str(out), 'fixture_only': fixture_only})
        for name, command, timeout in stages:
            if selected is None and name in {'entry-live', 'navigation-live', 'long-load-receipt', 'deliver', 'runtime'}:
                continue
            if selected is not None and name not in selected:
                continue
            with run.step('Execute ' + name, metadata={'command': command, 'watchdog_seconds': timeout}) as sid:
                log = out / (name + '.log')
                # The actual application must use its own Recorder and normal
                # business configuration, never this runner's fixture environment.
                stage_env = ({**os.environ, 'TEMP': str(out), 'TMP': str(out),
                    'VINTED_RESTART_DEBUG_PORT': '9457'} if name == 'deliver' else env)
                with log.open('w', encoding='utf-8') as stream:
                    with subprocess.Popen(command, cwd=APP, env=stage_env, stdout=stream, stderr=subprocess.STDOUT,
                        text=True, encoding='utf-8', errors='replace') as result:
                        try:
                            result.wait(timeout=timeout)
                        except subprocess.TimeoutExpired:
                            # Only this runner's own process tree, while its root
                            # PID is still alive; never an existing desktop app.
                            subprocess.run(['taskkill.exe', '/PID', str(result.pid), '/T', '/F'],
                                stdout=stream, stderr=subprocess.STDOUT, check=False)
                            raise
                entry = {'stage': name, 'exit_code': result.returncode, 'log': str(log)}
                results.append(entry)
                observations = []
                for line in log.read_text(encoding='utf-8').splitlines():
                    candidate = line.removeprefix('EVIDENCE ')
                    if candidate.startswith('{'):
                        try:
                            observations.append(json.loads(candidate))
                        except ValueError:
                            pass
                run.record_evidence(sid, {**entry, 'observations': observations})
                print(json.dumps(entry), flush=True)
                if result.returncode:
                    raise RuntimeError(name + ' failed; see ' + str(log))
        hashes = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in (APP / 'dist-electron').glob('*.js')}
        with run.step('Verify persisted run and checks'):
            assert run._request('GET', '/runs/' + run.run_id)['status'] == 'running'
            assert len(run._request('GET', '/steps?run_id=' + run.run_id)) == len(results) + 1
        run.finish('passed', result_code='remediation_checks_passed', summary='Selected isolated regression checks completed.')
        receipt = {'run_id': run.run_id, 'results': results, 'module_hashes': hashes, 'evidence_directory': str(out)}
        (out / 'receipt.json').write_text(json.dumps(receipt, ensure_ascii=False, indent=2), encoding='utf-8')
        assert run._request('GET', '/runs/' + run.run_id)['status'] == 'passed'
        print('RECEIPT ' + str(out / 'receipt.json'), flush=True)
finally:
    service.stdin.close()
    try:
        service.wait(timeout=5)
    except subprocess.TimeoutExpired:
        service.terminate()
        service.wait(timeout=5)
