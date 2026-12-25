"""Record native UI observations/actions supplied as JSONL by the controlling tool."""
import json
import sys
import time
from pathlib import Path
ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT))
from db.client import Recorder
from test_db import ensure_db,get
sys.stdout.reconfigure(encoding='utf-8')
events=Path(sys.argv[1]);events.parent.mkdir(parents=True,exist_ok=True)
events.touch(exist_ok=False)
ensure_db()
with Recorder('Xinlan pre-import native settings verification',project='Vinted BitBrowser Desktop',flow_version='xinlan-preflight-v1',app_name='BHMailer') as run:
 print('RUN '+run.run_id,flush=True)
 with events.open(encoding='utf-8') as stream:
  deadline=time.monotonic()+1200
  while time.monotonic()<deadline:
   line=stream.readline()
   if not line:time.sleep(.25);continue
   event=json.loads(line)
   if event.pop('finish',False):break
   with run.step(event.pop('action')) as step_id:
    run.record_evidence(step_id,event)
    if event.get('error'):raise RuntimeError(event['error'])
  else:raise TimeoutError('UI recording session exceeded 20 minutes')
 with run.step('Verify recorded UI steps'):assert len(get('/steps?run_id='+run.run_id))==run.seq
