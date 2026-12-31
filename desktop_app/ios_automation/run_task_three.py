"""One iOS registration cycle: fresh reinstall, environment, then registration.

Each action has its own Recorder run and shares this cycle ID and selected
device. Business reads and writes are exclusively served by the bit process.
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vinted_automation.desktop_account import RemoteAccountBinding, active_account
from vinted_automation.runner import execute_action
from network_lifecycle import cleanup_network
from vinted_automation.session_wait import read_rpc_line


def emit(value):
    print(json.dumps(value, ensure_ascii=True), flush=True)


sequence = 0


def request(method, payload):
    global sequence
    sequence += 1
    request_id = str(sequence)
    emit({'type': 'rpc', 'requestId': request_id, 'method': method, 'payload': payload})
    response = json.loads(read_rpc_line(sys.stdin))
    if response.get('requestId') != request_id:
        raise RuntimeError('桌面进程回执与本次 iOS 操作不匹配')
    if response.get('error'):
        if response.get('errorCode') == 'XINLAN_QUOTA_EXHAUSTED':
            from vinted_automation.desktop_mail import MailboxQuotaExhausted
            raise MailboxQuotaExhausted(str(response['error'])[:200],response.get('quotaScope','unknown'))
        if response.get('errorCode') == 'no_fresh_code':
            from vinted_automation.desktop_mail import NoFreshMailboxCode
            raise NoFreshMailboxCode(str(response['error'])[:200],
                                     page='Vinted email verification',
                                     options=['request_fresh_code'])
        raise RuntimeError(str(response['error'])[:300])
    return response.get('result')


def execute(phase, action, udid, cycle_id, **options):
    emit({'type': 'stage', 'phase': phase})
    result = execute_action(action, udid=udid, desktop_device=True, cycle_id=cycle_id,
                            on_recorded=lambda run_id: emit({
                                'type': 'started', 'phase': phase, 'runId': run_id}), **options)
    emit({'type': 'action-result', 'phase': phase, 'status': result['status']})
    return result


if __name__ == '__main__':
    udid, cycle_id, country, account_id = sys.argv[1:5]
    account_id = int(account_id)
    try:
        first = execute('task-one', 'vinted.reinstall', udid, cycle_id)
        if first['status'] != 'passed':
            emit({'type': 'result', 'status': first['status'], 'phase': 'task-one'})
            sys.exit(0)
        second = execute('task-two', 'environment.refresh', udid, cycle_id,
                         desktop_refresh=lambda: request('refresh', {}),
                         network_assignment=request('network-config', {}),
                         network_reference=lambda: request('network-reference', {}),
                         network_evidence=lambda proof: request('network-evidence', proof),
                         on_refresh_state=lambda _state, _seconds: None)
        if second['status'] != 'passed':
            emit({'type': 'result', 'status': second['status'], 'phase': 'task-two'})
            sys.exit(0)
        binding = RemoteAccountBinding(account_id, country, request)
        account = binding.registration_credential()
        if not account.password:
            raise RuntimeError('所选账号缺少邮箱密码，不能启动任务三')
        saved = binding.read()
        resume = bool(saved.get('registration_ui_submitted_at') or saved.get('registration_attempt'))
        scope = active_account.set(binding)
        try:
            third = execute('task-three', 'vinted.google_register', udid, cycle_id,
                            account=account, google_account_source='desktop',
                            account_row=binding.slot, resume_registration=resume)
            final_phase = 'task-three'
            if third.get('result') == 'account_ban_handled':
                final_phase = 'appeal'
                third = execute('appeal', 'vinted.native_appeal', udid, cycle_id)
        finally:
            active_account.reset(scope)
        emit({'type': 'result', 'status': third['status'], 'phase': final_phase})
    except Exception as error:
        emit({'type': 'error', 'detail': str(error)[:400]})
        sys.exit(1)
    finally:
        cleanup_network(udid, cycle_id, request, emit)
