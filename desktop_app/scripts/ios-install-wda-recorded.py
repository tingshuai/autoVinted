"""Install only the authorized native-HTTPS WDA runtime on an explicitly selected phone."""
import argparse
from contextlib import ExitStack
import hashlib
import json
import msvcrt
from pathlib import Path
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'ios_automation'))
from db.client import Recorder
from vinted_automation.paths import codex_data_dir
from vinted_automation.wda_bootstrap import (_lock_shared_windows, _windows_device_inventory,
    _windows_legacy_xctest_tool, desktop_device_key)
from vinted_automation.device_routes import resolve_device_route

PHONES = {'00008030-00192D4402D9802E': ('iPhone12,1', '18.5'),
          '00008101-000A4D4C116A001E': ('iPhone13,2', '16.6')}
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--udid', required=True, choices=list(PHONES))
parser.add_argument('--ipa', required=True, type=Path)
args = parser.parse_args()
directory = Path('D:/CodexData/CodexDownloads/ios-network-evidence/native-https-specialty')
directory.mkdir(parents=True, exist_ok=True)
receipt = {'udid': args.udid, 'ipa': str(args.ipa), 'businessAccountUsed': False,
           'VintedInstalledOrRemoved': False, 'refreshCount': 0, 'amgCount': 0}
with Recorder('iOS native HTTPS WDA runtime install', device_id=desktop_device_key(args.udid),
              app_name='WebDriverAgent', flow_version='autovinted-native-https-v1',
              labels=['wda-install-only', 'no-business-account']) as run:
    receipt['runId'] = run.run_id
    try:
        with ExitStack() as stack:
            with run.step('Reserve the explicit phone and identify its supported model and iOS') as step:
                locks = codex_data_dir() / 'vinted-automation'
                locks.mkdir(parents=True, exist_ok=True)
                global_lock = stack.enter_context((locks/'windows-wda.lock').open('a+b'))
                global_lock.seek(0); _lock_shared_windows(global_lock)
                key = hashlib.sha256(args.udid.casefold().encode()).hexdigest()
                device_lock = stack.enter_context((locks/f'windows-wda-{key}.lock').open('a+b'))
                device_lock.seek(0); msvcrt.locking(device_lock.fileno(), msvcrt.LK_NBLCK, 1)
                matches = [row for row in _windows_device_inventory()
                           if row.get('udid', '').casefold() == args.udid.casefold()]
                if len(matches) != 1:
                    raise RuntimeError('The explicitly selected phone is not uniquely present over USB')
                phone = matches[0]
                if (phone.get('productType'), phone.get('osVersion')) != PHONES[args.udid]:
                    raise RuntimeError('The selected phone model or iOS does not match this task')
                route = resolve_device_route(phone['productType'], phone['osVersion'])
                receipt.update(productType=phone['productType'], systemVersion=phone['osVersion'], route=route.id)
                run.record_evidence(step, receipt)
            with run.step('Install the new signed WDA runtime without business application actions') as step:
                command = [str(_windows_legacy_xctest_tool()), '--udid='+args.udid,
                           'install', '--path='+str(args.ipa.resolve())]
                receipt['command'] = command
                try:
                    process = subprocess.run(command, capture_output=True, text=True, encoding='utf-8',
                                             errors='replace', timeout=180, creationflags=subprocess.CREATE_NO_WINDOW)
                except subprocess.TimeoutExpired:
                    receipt.update(installOutcome='unknown', reason='Installer did not return within 180 seconds; not repeated')
                    run.record_evidence(step, receipt)
                    raise
                receipt.update(exitCode=process.returncode, stdout=process.stdout, stderr=process.stderr,
                               installOutcome='command_completed' if process.returncode == 0 else 'failed')
                run.record_evidence(step, receipt)
                if process.returncode:
                    raise RuntimeError('WDA installer returned a failure; see original installer output')
                receipt['commandCompleted'] = True
    except Exception as error:
        receipt.update(errorType=type(error).__name__, error=str(error))
        raise
    finally:
        output = directory/('wda-install-'+run.run_id+'.json')
        output.write_text(json.dumps(receipt, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps({'runId': run.run_id, 'udid': args.udid,
                          'commandCompleted': receipt.get('commandCompleted', False), 'output': str(output)}), flush=True)
