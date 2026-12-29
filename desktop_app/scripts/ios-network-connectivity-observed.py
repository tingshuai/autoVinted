"""Test the existing node without editing it; the app may connect VPN, so clean up afterward."""
import json
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'ios_automation'))
from db.client import Recorder
from vinted_automation.actions import shadowrocket_network as network
from vinted_automation.wda import WDAClient
from vinted_automation.wda_bootstrap import desktop_device_key
from vinted_automation.versioning import action_version
base,session,udid,remarks=sys.argv[1:5]
client=WDAClient(base,session_id=session,appium_mode=True)
with Recorder('iOS proxy connectivity regression',project='AutoVinted-bit-ios',
    device_id=desktop_device_key(udid),flow_version=action_version('network.prepare'),
    labels=['actual-device','diagnostic-only']) as run:
    results=[network.connectivity_test(run,client,remarks) for _ in range(2)]
    run.finish('passed',summary='Two actual fresh tests on the existing assigned node; VPN and node configuration unchanged')
    print(json.dumps({'runId':run.run_id,'results':results}),flush=True)
