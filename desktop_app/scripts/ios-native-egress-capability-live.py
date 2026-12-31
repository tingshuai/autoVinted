"""Read-only phone WDA extension capability, no proxy/refresh/AMG or account actions."""
import argparse
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'ios_automation'))
from db.client import Recorder
from vinted_automation.native_egress import require_extension
from vinted_automation.wda import WDAClient
from vinted_automation.wda_bootstrap import ensure_wda, desktop_device_key
from vinted_automation.runner import record_device_context

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--udid', required=True)
args = parser.parse_args()
lease = None
with Recorder('iOS native HTTPS signed WDA capability', device_id=desktop_device_key(args.udid),
              flow_version='autovinted-native-https-v1', labels=['no-business-account', 'capability-only']) as run:
    result = {'runId': run.run_id, 'udid': args.udid, 'refreshCount': 0, 'amgCount': 0,
              'networkCycleStarted': False, 'businessAccountUsed': False}
    try:
        with run.step('Read signed WDA native HTTPS capability on the selected USB phone') as step:
            lease = ensure_wda(udid=args.udid, desktop_device=True)
            record_device_context(run, lease, desktop_device=True)
            client = WDAClient(lease.url, appium_mode=lease.appium_mode, platform_version=lease.os_version,
                               appium_wda_url=lease.appium_wda_url, product_type=lease.product_type)
            result.update(productType=lease.product_type, systemVersion=lease.os_version)
            try:
                result.update(available=True, capability=require_extension(client))
            except Exception as error:
                result.update(available=False, reason=str(error), driverDiagnostics=getattr(error, 'diagnostics', {}))
                run.record_evidence(step, result)
                raise
            run.record_evidence(step, result)
    finally:
        if lease: lease.close()
        output = Path('D:/CodexData/CodexDownloads/ios-network-evidence/native-https-specialty') / ('native-capability-'+run.run_id+'.json')
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps({'runId': run.run_id, 'available': result.get('available'), 'output': str(output)}), flush=True)
