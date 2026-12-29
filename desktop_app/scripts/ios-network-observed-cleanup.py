"""Record production disconnect evidence for an explicitly owned diagnostic session."""
import argparse
import json
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'ios_automation'))
from db.client import Recorder
from vinted_automation.wda import WDAClient
from vinted_automation.wda_bootstrap import desktop_device_key
from vinted_automation.versioning import action_version
from vinted_automation.actions import shadowrocket_network as n

p=argparse.ArgumentParser();p.add_argument('--index',type=int,required=True);p.add_argument('--base-url',required=True)
p.add_argument('--session',required=True);p.add_argument('--directory',required=True);p.add_argument('--cancel-unstarted',action='store_true')
a=p.parse_args();d=Path(a.directory);job=json.loads((d/'live-jobs.json').read_text())[a.index]
c=WDAClient(a.base_url,session_id=a.session,appium_mode=True,timeout=50)
run=Recorder('iOS proxy disconnect',project='AutoVinted-bit-ios',flow_version=action_version('network.disconnect'),
             device_id=desktop_device_key(job['udid']),labels=['cycle:'+job['id']])
with run:
    c.launch(n.SHADOWROCKET)
    if a.cancel_unstarted:
        switch,_=n._switch(c)
        assert switch.get('value')=='0','Never terminate an active proxy to manufacture cleanup proof'
        with run.step('Cancel an unstarted connection on the excluded no-SIM phone',target=n.SHADOWROCKET) as sid:
            c.request('POST',c._session_path('/execute/sync'),{'script':'mobile: terminateApp','args':[{'bundleId':n.SHADOWROCKET}]})
            c.launch(n.SHADOWROCKET)
            run.record_evidence(sid,{'connection_was_not_enabled':True,'no_user_nodes_deleted':True})
    result=n.disconnect(run,c)
    run.finish('passed',summary='Actual phone proxy disconnect confirmed')
    result.update(runId=run.run_id,udid=job['udid'])
    (d/('phone-cleanup-'+str(a.index)+'.json')).write_text(json.dumps(result,indent=2))
    print(json.dumps(result),flush=True)
