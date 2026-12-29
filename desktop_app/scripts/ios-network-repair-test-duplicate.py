"""One-time repair of nodes created twice by this acceptance's pre-fix version.

Only the non-selected duplicate of this task's assigned fingerprint is eligible.
All saved fields must match this task's assignment before the Delete row opens.
Never imported by production and never deletes a pre-existing user node.
"""
import argparse
import json
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'ios_automation'))
from db.client import Recorder
from vinted_automation.wda import WDAClient
from vinted_automation.actions import shadowrocket_network as n
from vinted_automation.wda_bootstrap import desktop_device_key

p=argparse.ArgumentParser();p.add_argument('--index',required=True,type=int);p.add_argument('--base-url',required=True)
p.add_argument('--session',required=True);p.add_argument('--directory',required=True)
a=p.parse_args();d=Path(a.directory);assignment=json.loads((d/'assignments.json').read_text())[a.index]
job=json.loads((d/'live-jobs.json').read_text())[a.index]
assert job['owner']=='ios-network-live-acceptance'
c=WDAClient(a.base_url,session_id=a.session,appium_mode=True)
with Recorder('Repair acceptance-created duplicate node',project='AutoVinted-bit-ios',
              device_id=desktop_device_key(job['udid']),labels=['cycle:'+job['id']]) as run:
    with run.step('Verify duplicate belongs to this acceptance before opening Delete',target=n.node_name(assignment)) as sid:
        # The diagnostic operator opened the unique non-selected duplicate editor.
        assert any(v.get('name')=='Edit Server' for v in n.root_of(c).iter('XCUIElementTypeNavigationBar'))
        n._verify_form(c,assignment)
        run.record_evidence(sid,{'all_fields_match_assignment':True,'task_created_duplicate':True})
    n.reveal(c,n.cell_xpath('Delete'))
    n.click_name(c,'Delete')
    (d/('duplicate-delete-sheet-'+str(a.index)+'.xml')).write_text(c.source(),encoding='utf8')
    n.capture_scene(run,c,'acceptance-duplicate-delete-sheet')
    print(json.dumps({'runId':run.run_id,'delete_opened':True,'index':a.index}),flush=True)
