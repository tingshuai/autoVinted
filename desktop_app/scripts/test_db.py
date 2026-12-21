import atexit
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from urllib.request import urlopen

DB_URL = os.environ.get('VINTED_TEST_DB_URL', 'http://127.0.0.1:8765').rstrip('/')
_service = None

def get(path):
    with urlopen(DB_URL + path, timeout=10) as response:
        return json.loads(response.read())

def ensure_db():
    global _service
    try:
        get('/health')
        return
    except Exception:
        if DB_URL != 'http://127.0.0.1:8765':
            raise RuntimeError('Configured Recorder service is unavailable')
    root = Path(__file__).resolve().parents[2]
    env = os.environ.copy()
    env.setdefault('VINTED_TEST_DB', r'D:\CodexData\CodexDownloads\vinted-test-db\vinted-tests.sqlite3')
    _service = subprocess.Popen([sys.executable, str(root / 'db' / 'local_service.py')], cwd=root, env=env,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    for _ in range(80):
        if _service.poll() is not None:
            raise RuntimeError('Local Recorder service exited during startup')
        try:
            get('/health')
            atexit.register(stop_db)
            return
        except Exception:
            time.sleep(0.25)
    stop_db()
    raise RuntimeError('Local Recorder service did not become healthy')

def stop_db():
    global _service
    if _service is not None and _service.poll() is None:
        _service.terminate()
        try: _service.wait(timeout=5)
        except subprocess.TimeoutExpired: _service.kill()
    _service = None
