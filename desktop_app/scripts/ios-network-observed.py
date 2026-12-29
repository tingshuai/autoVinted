"""Exercise production network actions in an existing, explicitly owned WDA session."""
import argparse
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'ios_automation'))
from db.client import Recorder
from vinted_automation.actions import shadowrocket_network as network
from vinted_automation.versioning import action_version
from vinted_automation.wda import WDAClient
from vinted_automation.wda_bootstrap import desktop_device_key

parser = argparse.ArgumentParser()
parser.add_argument('--index', type=int, required=True)
parser.add_argument('--base-url', required=True)
parser.add_argument('--session', required=True)
parser.add_argument('--version', required=True)
parser.add_argument('--directory', required=True)
args = parser.parse_args()
directory = Path(args.directory)
assignment = json.loads((directory / 'assignments.json').read_text())[args.index]
job = json.loads((directory / 'live-jobs.json').read_text())[args.index]
reference = json.loads((directory / 'proxy-reference.json').read_text())[args.index]
client = WDAClient(args.base_url, session_id=args.session, appium_mode=True, platform_version=args.version)
run = Recorder('iOS assigned proxy preparation', project='AutoVinted-bit-ios',
    flow_version=action_version('network.prepare'), device_id=desktop_device_key(job['udid']),
    labels=['cycle:' + job['id'], 'real-device', 'network.prepare'])
result = {'runId': run.run_id, 'udid': job['udid'], 'pairKey': assignment['pairKey']}
try:
    with run:
        network.configure(run, client, assignment)
        if reference['status'] != 'fulfilled':
            raise RuntimeError('Assigned proxy reference did not pass')
        result['exit'] = network.phone_exit(run, client, assignment, 'assigned-proxy', expected=reference['value'])
        network.home(client)
        result['screenshot'] = network.capture_scene(run, client, 'assigned-proxy-preparation-passed')
        run.finish('passed', summary='Assigned proxy configured and actual phone exit verified')
        result['status'] = 'passed'
except Exception as error:
    result.update(status='failed', error=str(error))
    try:
        (directory / ('failure-source-' + str(args.index) + '.xml')).write_text(client.source(), encoding='utf-8')
        # A separate still-open Recorder is needed because the failed run is terminal.
        with Recorder('iOS network failure scene', project='AutoVinted-bit-ios',
                       device_id=desktop_device_key(job['udid']), labels=['cycle:' + job['id']]) as scene:
            result['screenshot'] = network.capture_scene(scene, client, str(error))
    except Exception as capture_error:
        result['capture_error'] = str(capture_error)
finally:
    (directory / ('phone-prepare-' + str(args.index) + '.json')).write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(result, ensure_ascii=False), flush=True)
