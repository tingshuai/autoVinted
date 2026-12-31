"""Desktop account-list entry for iOS 端 Vinted 登录流程."""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from run_task_three import emit, request
from network_lifecycle import cleanup_network
from vinted_automation.runner import execute_action
from vinted_automation.desktop_account import RemoteAccountBinding, active_account

if __name__ == '__main__':
    udid, cycle_id, country, account_id = sys.argv[1:5]
    scope = None
    try:
        network = execute_action('network.prepare', udid=udid, desktop_device=True, cycle_id=cycle_id,
            network_assignment=request('network-config', {}),
            network_reference=lambda: request('network-reference', {}),
            on_recorded=lambda rid: emit({'type': 'started', 'phase': 'network-prepare', 'runId': rid}))
        if network['status'] != 'passed':
            emit({'type': 'result', 'status': network['status'], 'phase': 'network-prepare'})
            sys.exit(0)
        scope = active_account.set(RemoteAccountBinding(int(account_id), country, request))
        result = execute_action('vinted.login', udid=udid, desktop_device=True, cycle_id=cycle_id,
            on_recorded=lambda rid: emit({'type': 'started', 'phase': 'login', 'runId': rid}))
        detail = ('心蓝额度不足，请充值后继续本账号登录' if result.get('result') == 'mailbox_quota_exhausted'
                  else result.get('page'))
        emit({'type': 'result', 'phase': 'login', **result, **({'detail': detail} if detail else {})})
    except Exception as error:
        emit({'type': 'error', 'phase': 'login', 'detail': str(error)[:1000]})
        sys.exit(1)
    finally:
        if scope is not None:
            active_account.reset(scope)
        cleanup_network(udid, cycle_id, request, emit)
