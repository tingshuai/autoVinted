"""Shared cleanup for full starts, network tests and interrupted-job recovery."""
import time

from vinted_automation.runner import execute_action


def cleanup_network(udid, cycle_id, request, emit):
    try:
        deadline = request('network-cleanup-wait', {}).get('retainUntil', 0) / 1000
        emit({'type': 'stage', 'phase': 'network-cleanup'})
        while time.time() < deadline:
            time.sleep(min(1, deadline - time.time()))
        result = execute_action('network.disconnect', udid=udid, desktop_device=True, cycle_id=cycle_id,
            on_recorded=lambda run_id: emit({'type': 'started', 'phase': 'network-cleanup', 'runId': run_id}))
        if result['status'] != 'passed':
            raise RuntimeError('手机代理断开没有通过，网络配置继续占用')
        request('network-disconnected', {'runId': result['run_id']})
        emit({'type': 'cleanup-result', 'status': 'passed', 'runId': result['run_id']})
        return True
    except Exception as error:
        emit({'type': 'cleanup-error', 'detail': str(error)[:400]})
        return False
