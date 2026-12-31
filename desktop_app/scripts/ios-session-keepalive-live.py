"""Authorized no-account Appium wait validation. Never opens Vinted or reads mail."""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import sys
import time
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'ios_automation'))
from db.client import Recorder
from vinted_automation.wda import WDAClient, WDAError
from vinted_automation.wda_bootstrap import ensure_wda, desktop_device_key
from vinted_automation.session_wait import keep_session_alive, wait_seconds
from vinted_automation.runner import record_device_context


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--udid', required=True)
    parser.add_argument('--seconds', type=float, default=960)
    parser.add_argument('--output', type=Path,
                        default=Path('D:/CodexData/CodexDownloads/ios-network-evidence'))
    args = parser.parse_args()
    if args.seconds <= 900:
        parser.error('--seconds must exceed 900; short waits cannot pass this verification')
    args.output.mkdir(parents=True, exist_ok=True)
    cycle = str(uuid4())
    result = {'cycle': cycle, 'udid': args.udid, 'startedAt': datetime.now(timezone.utc).isoformat(),
              'requestedWaitSeconds': args.seconds, 'businessAccountUsed': False,
              'mailRequested': False, 'refreshRequested': False, 'amgRequested': False}
    lease = client = None
    with Recorder('iOS no-account Appium keepalive verification',
                  device_id=desktop_device_key(args.udid), app_name='com.apple.Preferences',
                  flow_version='mailbox-keepalive-v1', labels=['cycle:'+cycle, 'no-business-account']) as run:
        result['runId'] = run.run_id
        print(json.dumps({'started': True, 'runId': run.run_id, 'udid': args.udid}), flush=True)
        try:
            with run.step('Acquire the selected phone for no-account session verification') as step:
                lease = ensure_wda(udid=args.udid, desktop_device=True)
                record_device_context(run, lease, desktop_device=True)
                if not lease.appium_mode:
                    raise WDAError('This verification requires an actual Appium session, not a direct WDA substitute')
                client = WDAClient(lease.url, appium_mode=True, platform_version=lease.os_version,
                                   appium_wda_url=lease.appium_wda_url, product_type=lease.product_type)
                client.create_session(bundle_id='com.apple.Preferences', udid=args.udid, preserve_app=True)
                result['sessionId'] = client.session_id
                run.record_evidence(step, {'session_id': client.session_id, 'bundle_id': 'com.apple.Preferences',
                                           'new_command_timeout_seconds': 1800})
            with run.step('Wait more than fifteen minutes with session-scoped read-only heartbeats') as step:
                started = time.monotonic()
                with keep_session_alive(client, run, step) as wait:
                    wait.tick(force=True)
                    wait_seconds(args.seconds)
                    wait.tick(force=True)
                result['actualWaitSeconds'] = time.monotonic()-started
                result['keepalive'] = wait.evidence()['keepalive']
                run.record_evidence(step, {**wait.evidence(), 'actual_wait_seconds': result['actualWaitSeconds'],
                                           'wait_exceeded_900_seconds': result['actualWaitSeconds'] > 900})
                if result['actualWaitSeconds'] <= 900:
                    raise WDAError('Actual wait did not exceed fifteen minutes')
            with run.step('Deliberately invalidate this independent session to exercise exception preservation',
                          metadata={'fault_injected': True, 'real_network_fault': False}) as step:
                client.request('DELETE', client._session_path())
                try:
                    client.keepalive()
                except WDAError as error:
                    result['expectedInvalidSessionError'] = {'message': str(error), **error.diagnostics}
                    if error.diagnostics.get('protocol_error') not in {'invalid session id', 'no such driver'}:
                        raise WDAError('Driver did not return a classifiable session exception', diagnostics=error.diagnostics)
                    run.record_evidence(step, {'fault_injected': True, 'real_network_fault': False,
                                               'driver_error': result['expectedInvalidSessionError'],
                                               'session_recreated': False, 'code_entered': False})
                else:
                    raise WDAError('A deleted Appium session unexpectedly accepted its heartbeat')
                finally:
                    client.session_id = None
            with run.step('Cancel wait handling without leaving a heartbeat timer or command thread') as step:
                # No background device-command worker exists. Closing the scoped
                # context removes the hook, and quit marks future waits cancelled.
                client.quit()
                run.record_evidence(step, {'cancelled': client._wait_cancelled.is_set(),
                                           'background_device_command_threads': 0})
            result['passed'] = True
        except Exception as error:
            result['passed'] = False
            result['error'] = {'message': str(error), **getattr(error, 'diagnostics', {})}
            raise
        finally:
            if client:
                try:
                    client.quit()
                except WDAError as error:
                    result['closeError'] = {'message': str(error), **error.diagnostics}
            if lease:
                lease.close()
            result['endedAt'] = datetime.now(timezone.utc).isoformat()
            output = args.output / ('session-keepalive-'+cycle+'.json')
            output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
            print(json.dumps({'completed': True, 'passed': result.get('passed'),
                              'runId': run.run_id, 'output': str(output)}), flush=True)


if __name__ == '__main__':
    main()
