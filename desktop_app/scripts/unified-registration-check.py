"""Record each deterministic or UI verification and persist its actual output."""
from pathlib import Path
import json
import os
import subprocess
import sys
import atexit
import secrets
from urllib.request import build_opener, install_opener, urlopen

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from db.client import Recorder

if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    command = sys.argv[1:]
    directory = Path('D:/CodexData/CodexDownloads/vinted-test-evidence/unified-registration')
    directory.mkdir(parents=True, exist_ok=True)
    # Own a private Recorder process and database; parallel checks cannot stop
    # each other's evidence service when one finishes first.
    key = secrets.token_hex(32)
    evidence_db = directory / (secrets.token_hex(8) + '.sqlite3')
    service_env = {**os.environ, 'AUTOVINTED_RECORDER_KEY': key, 'VINTED_TEST_DB': str(evidence_db)}
    service = subprocess.Popen([sys.executable, str(ROOT / 'db/local_service.py')], env=service_env,
                               stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                               text=True, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    def stop_service():
        service.stdin.close()
        try: service.wait(timeout=5)
        except subprocess.TimeoutExpired: service.kill()
    atexit.register(stop_service)
    port = json.loads(service.stdout.readline())['port']
    base_url = 'http://127.0.0.1:' + str(port)
    opener = build_opener()
    opener.addheaders = [('X-AutoVinted-Recorder', key)]
    install_opener(opener)
    def get(path):
        with urlopen(base_url + path, timeout=10) as response:
            return json.loads(response.read())
    with Recorder('Unified registration verification', project='Vinted BitBrowser Desktop',
                  base_url=base_url, flow_version='unified-registration-v1', labels=['fixture', 'unified-registration']) as run:
        output_path = directory / (run.run_id + '.log')
        with run.step('Execute verification command', metadata={'command': command, 'output': str(output_path)}):
            env = os.environ.copy()
            env['npm_config_cache'] = 'D:/CodexData/CodexDownloads/npm-cache'
            result = subprocess.run(command, cwd=ROOT / 'desktop_app', env=env,
                                    capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=600)
            output_path.write_text(result.stdout + '\n' + result.stderr, encoding='utf-8')
            print(result.stdout[-9000:])
            print(result.stderr[-2500:])
            if result.returncode:
                raise RuntimeError(f'verification exited {result.returncode}; {output_path}')
        evidence_lines = [line for line in result.stdout.splitlines() if line.startswith('EVIDENCE ')]
        for line in evidence_lines:
            evidence = json.loads(line[len('EVIDENCE '):])
            with run.step(evidence.pop('action'), metadata=evidence):
                pass
        with run.step('Read back persisted Recorder evidence'):
            assert get('/runs/' + run.run_id)['status'] == 'running'
            assert len(get('/steps?run_id=' + run.run_id)) == 2 + len(evidence_lines)
        run.finish('passed', result_code='verified', summary=str(output_path))
        assert get('/runs/' + run.run_id)['status'] == 'passed'
        print(json.dumps({'recorder': run.run_id, 'output': str(output_path), 'status': 'passed', 'evidence_db': str(evidence_db)}))
