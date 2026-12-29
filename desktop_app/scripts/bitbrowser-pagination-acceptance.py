"""Record pagination regressions, read-only live checks and desktop restart."""
from pathlib import Path
import json
import os
import sqlite3
import subprocess
import sys
import uuid
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[2]
APP = ROOT / 'desktop_app'
sys.path.insert(0, str(ROOT))
from db.client import Recorder

out = Path('D:/CodexData/CodexDownloads/vinted-test-evidence') / ('bitbrowser-pagination-' + str(uuid.uuid4()))
out.mkdir(parents=True)
key = str(uuid.uuid4())
env = {**os.environ, 'TEMP': str(out), 'TMP': str(out), 'AUTOVINTED_RECORDER_KEY': key,
       'VINTED_TEST_DB': str(out / 'recorder.sqlite3'), 'PYTHONIOENCODING': 'utf-8'}
service = subprocess.Popen([sys.executable, '-B', str(ROOT / 'db/local_service.py')], env=env,
    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
    creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
port = json.loads(service.stdout.readline())['port']
env['VINTED_TEST_DB_URL'] = f'http://127.0.0.1:{port}'

class LocalRecorder(Recorder):
    def _request(self, method, route, payload=None):
        request = Request(self.base_url + route, method=method,
            data=None if payload is None else json.dumps(payload).encode(),
            headers={'Content-Type': 'application/json', 'X-AutoVinted-Recorder': key})
        with urlopen(request, timeout=10) as response:
            return json.loads(response.read())

stages = [
    ('build', ['npm.cmd', 'run', 'build']),
    ('unit', ['npm.cmd', 'test']),
    ('worker', ['node.exe', 'scripts/bitbrowser-pagination-smoke.mjs']),
    ('live', ['node.exe', 'scripts/bitbrowser-pagination-check.mjs', '--live']),
    ('deliver', ['npm.cmd', 'run', 'deliver:desktop']),
    ('runtime', ['node.exe', 'scripts/bitbrowser-pagination-check.mjs']),
]
results = []
try:
    with LocalRecorder('BitBrowser pagination and baseline precheck acceptance', project='Vinted BitBrowser Desktop',
        flow_version='bitbrowser-pagination-v1', base_url=env['VINTED_TEST_DB_URL'],
        labels=['pagination', 'baseline-precheck', 'no-production-registration']) as run:
        run.update_context(metadata={'root': str(ROOT), 'evidence_directory': str(out)})
        for name, command in stages:
            with run.step('Execute ' + name, metadata={'command': command}) as sid:
                log = out / (name + '.log')
                stage_env = ({**os.environ, 'TEMP': str(out), 'TMP': str(out),
                    'VINTED_RESTART_DEBUG_PORT': '9457'} if name == 'deliver' else env)
                with log.open('w', encoding='utf-8') as stream:
                    result = subprocess.run(command, cwd=APP, env=stage_env, stdout=stream,
                        stderr=subprocess.STDOUT, text=True, encoding='utf-8', errors='replace')
                entry = {'stage': name, 'exit_code': result.returncode, 'log': str(log)}
                results.append(entry)
                observations = [json.loads(line[9:]) for line in log.read_text(encoding='utf-8').splitlines() if line.startswith('EVIDENCE ')]
                run.record_evidence(sid, {**entry, 'observations': observations})
                print(json.dumps(entry), flush=True)
                if result.returncode:
                    raise RuntimeError(name + ' failed; see ' + str(log))
        with run.step('Verify loaded Worker and adapter hashes in application Recorder') as sid:
            restart = json.loads((out.parent / 'production-restart.json').read_text(encoding='utf-8'))
            database = Path(os.environ['APPDATA']) / 'autovinted/recorder/evidence.sqlite3'
            with sqlite3.connect(f'file:{database.as_posix()}?mode=ro', uri=True) as db:
                rows = db.execute("SELECT id,metadata_json FROM test_runs WHERE flow_name='Production Worker module load' ORDER BY started_at DESC LIMIT 30").fetchall()
            loaded = next(({'run_id': rid, **json.loads(raw)} for rid, raw in rows if json.loads(raw).get('pid') == restart['workerPid']), None)
            assert loaded, 'Restarted Worker load record is missing'
            for module in ['adapters.js', 'worker.js']:
                assert loaded['module_hashes'][module] == restart['hashes'][module], module + ' load mismatch'
            run.record_evidence(sid, {'worker_pid': restart['workerPid'], 'production_run_id': loaded['run_id'],
                'verified_modules': ['adapters.js', 'worker.js']})
        with run.step('Verify persisted acceptance steps'):
            assert run._request('GET', '/runs/' + run.run_id)['status'] == 'running'
            assert len(run._request('GET', '/steps?run_id=' + run.run_id)) == len(stages) + 2
        run.finish('passed', result_code='pagination_fixed_and_restarted', summary='Pagination, pre-refresh baseline checks and runtime module hashes verified.')
        receipt = {'run_id': run.run_id, 'results': results, 'evidence_directory': str(out), 'worker_load': loaded}
        (out / 'receipt.json').write_text(json.dumps(receipt, ensure_ascii=False, indent=2), encoding='utf-8')
        assert run._request('GET', '/runs/' + run.run_id)['status'] == 'passed'
        print('RECEIPT ' + str(out / 'receipt.json'), flush=True)
finally:
    service.stdin.close()
    service.wait(timeout=10)
