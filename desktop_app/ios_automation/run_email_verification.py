"""Resume the selected confirmed iOS account without reinstalling or registering."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from run_task_three import emit, request
from vinted_automation.desktop_account import RemoteAccountBinding, active_account
from vinted_automation.runner import execute_action
from network_lifecycle import cleanup_network


if __name__ == '__main__':
    udid, cycle_id, country, account_id = sys.argv[1:5]
    binding = RemoteAccountBinding(int(account_id), country, request)
    scope = active_account.set(binding)
    try:
        # Restore/verify the original proxy, but never rotate or rebuild the phone.
        network = execute_action('network.prepare', udid=udid, desktop_device=True, cycle_id=cycle_id,
            network_assignment=request('network-config', {}),
            network_reference=lambda: request('network-reference', {}),
            on_recorded=lambda run_id: emit({'type':'started','phase':'network-prepare','runId':run_id}))
        if network['status'] != 'passed':
            emit({'type':'result','status':network['status'],'phase':'network-prepare'})
            sys.exit(0)
        emit({'type': 'stage', 'phase': 'email-verification'})
        result = execute_action('vinted.email_verify', udid=udid, desktop_device=True,
                                cycle_id=cycle_id, on_recorded=lambda run_id: emit({
                                    'type': 'started', 'phase': 'email-verification', 'runId': run_id}))
        final_phase='email-verification'
        if result.get('result') == 'account_ban_handled':
            final_phase='appeal'
            emit({'type':'stage','phase':'appeal'})
            result=execute_action('vinted.native_appeal',udid=udid,desktop_device=True,cycle_id=cycle_id,
                on_recorded=lambda run_id:emit({'type':'started','phase':'appeal','runId':run_id}))
        emit({'type': 'result', 'status': result['status'], 'phase': final_phase})
    except Exception as error:
        emit({'type': 'error', 'phase': 'email-verification', 'detail': str(error)[:400]})
        sys.exit(1)
    finally:
        active_account.reset(scope)
        cleanup_network(udid, cycle_id, request, emit)
