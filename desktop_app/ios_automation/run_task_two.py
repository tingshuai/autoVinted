"""Run the verified iOS environment action using a desktop-owned refresh link.

The refresh URL and its credentials stay in Electron. The child receives only
the sanitized result of the existing desktop refresh implementation.
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vinted_automation.runner import execute_action


def emit(value):
    print(json.dumps(value, ensure_ascii=True), flush=True)


def desktop_refresh():
    request_id = 'environment-refresh'
    emit({'type': 'refresh', 'requestId': request_id})
    response = json.loads(sys.stdin.readline())
    if response.get('requestId') != request_id:
        raise RuntimeError('桌面刷新回执与本次任务不匹配')
    if response.get('state') == 'error':
        raise RuntimeError(str(response.get('detail') or '桌面刷新失败')[:200])
    return response


if __name__ == '__main__':
    udid = sys.argv[1]
    try:
        result = execute_action(
            'environment.refresh', udid=udid, desktop_device=True,
            desktop_refresh=desktop_refresh,
            on_refresh_state=lambda _state, _seconds: None,
            on_recorded=lambda run_id: emit({'type': 'started', 'runId': run_id}),
        )
        emit({'type': 'result', 'status': result['status'], 'runId': result.get('run_id')})
    except Exception as error:
        emit({'type': 'error', 'detail': str(error)[:400]})
        sys.exit(1)
