"""Run the verified iOS environment action using a desktop-owned refresh link.

The refresh URL stays in Electron. The assigned proxy travels only over the
owning process's stdin; phone exit results and cleanup are acknowledged there.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vinted_automation.runner import execute_action
from run_task_three import emit, request
from network_lifecycle import cleanup_network


if __name__ == '__main__':
    udid, cycle_id = sys.argv[1:3]
    try:
        result = execute_action(
            'environment.refresh', udid=udid, desktop_device=True,
            cycle_id=cycle_id,
            desktop_refresh=lambda family: request('refresh', {'family': family}),
            network_assignment=request('network-config', {}),
            network_reference=lambda: request('network-reference', {}),
            network_evidence=lambda proof: request('network-evidence', proof),
            on_refresh_state=lambda _state, _seconds: None,
            on_recorded=lambda run_id: emit({'type': 'started', 'phase':'task-two', 'runId': run_id}),
        )
        emit({'type': 'result', 'status': result['status'], 'runId': result.get('run_id')})
    except Exception as error:
        emit({'type': 'error', 'detail': str(error)[:400]})
        sys.exit(1)
    finally:
        cleanup_network(udid, cycle_id, request, emit)
