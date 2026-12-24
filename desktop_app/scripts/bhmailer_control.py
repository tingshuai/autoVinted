import sys, json, ctypes, time, traceback, platform, os
from pathlib import Path
BASE = Path('D:/CodexData/CodexDownloads/desktop-automation')
os.environ['TEMP'] = os.environ['TMP'] = str(BASE / 'tmp')
(BASE / 'tmp').mkdir(exist_ok=True)
sys.path.insert(0, 'D:/work/workspace/VintedDesktop')
sys.path.insert(0, 'D:/work/workspace/VintedDesktop/desktop_app/scripts')
from db.client import Recorder as BaseRecorder
from automation_status import AutomationStopped
from automation_session import AttachedStatus as AutomationStatus
from contextlib import contextmanager
status = AutomationStatus()

class Recorder(BaseRecorder):

    @contextmanager
    def step(self, action, **kwargs):
        with super().step(action, **kwargs) as step_id:
            status.step(action)
            yield step_id
            status.checkpoint()

    def __exit__(self, exc_type, exc, tb):
        if isinstance(exc, AutomationStopped):
            self.finish('cancelled', result_code='user_stopped', summary=str(exc))
        return super().__exit__(exc_type, exc, tb)
from test_db import get
MODE = sys.argv[1] if len(sys.argv) > 1 else 'inspect'
PID = int(sys.argv[2])
result = {'mode': MODE, 'pid': PID, 'status': 'running', 'python': sys.version, 'os': platform.platform()}

def rect(w):
    r = w.rectangle()
    return [r.left, r.top, r.right, r.bottom]

def save():
    (BASE / (MODE + '-result.json')).write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
save()
try:
    from pywinauto import Desktop, Application
    from pywinauto import __version__
    result['tool_version'] = __version__
    with Recorder('pywinauto elevated BHMailer ' + MODE, project='Vinted Desktop', flow_version='pywinauto-v1', app_name='BHMailer', app_version='1.0.0.636') as run:
        result['run_id'] = run.run_id
        with run.step('Verify elevated script and target identity') as step:
            result['runner_is_admin'] = bool(ctypes.windll.shell32.IsUserAnAdmin())
            if not result['runner_is_admin']:
                raise RuntimeError('Automation runner is not elevated')
            import win32api, win32security, win32con
            ph = win32api.OpenProcess(4096, False, PID)
            target_token = win32security.OpenProcessToken(ph, win32con.TOKEN_QUERY)
            result['target_elevated'] = bool(win32security.GetTokenInformation(target_token, win32security.TokenElevation))

            def il(token):
                info = win32security.GetTokenInformation(token, win32security.TokenIntegrityLevel)
                sid = info[0] if isinstance(info, tuple) else info
                return sid.GetSubAuthority(sid.GetSubAuthorityCount() - 1)
            result['target_integrity_rid'] = il(target_token)
            own_token = win32security.OpenProcessToken(win32api.GetCurrentProcess(), win32con.TOKEN_QUERY)
            result['runner_integrity_rid'] = il(own_token)
            win32 = Application(backend='win32').connect(process=PID, timeout=8)
            tops = win32.windows(visible_only=True)
            result['top_windows'] = [{'handle': w.handle, 'title': w.window_text(), 'class': w.class_name(), 'rect': rect(w)} for w in tops]
            if not any(('心蓝邮箱批量管理助手' in w.window_text() for w in tops)):
                raise RuntimeError('Requested process does not expose the expected BHMailer window')
            run.record_evidence(step, {'runner_is_admin': True, 'pid': PID, 'windows': result['top_windows']})
        if MODE == 'inspect':
            with run.step('Inspect actual Win32 and UIA controls without changing business data') as step:
                result['controls'] = {}
                for backend in ['win32', 'uia']:
                    app = Application(backend=backend).connect(process=PID, timeout=8)
                    rows = []
                    for top in app.windows(visible_only=True):
                        for w in [top] + top.descendants():
                            try:
                                name = w.window_text()
                                info = w.element_info
                                if '@' in name:
                                    continue
                                if name or getattr(info, 'control_type', '') in ['MenuItem', 'Menu', 'MenuBar', 'ToolBar', 'Button']:
                                    rows.append({'handle': w.handle, 'name': name[:180], 'class': w.class_name(), 'type': getattr(info, 'control_type', ''), 'rect': rect(w), 'visible': w.is_visible(), 'enabled': w.is_enabled(), 'automation_id': getattr(info, 'automation_id', '')})
                            except Exception:
                                pass
                            if len(rows) >= 450:
                                break
                    result['controls'][backend] = rows
                run.record_evidence(step, {'win32_controls': len(result['controls']['win32']), 'uia_controls': len(result['controls']['uia']), 'report': str(BASE / 'inspect-result.json')})
        if MODE == 'menu':
            from pywinauto.keyboard import send_keys
            natives = [w for w in win32.windows(visible_only=True) if w.window_text().startswith('心蓝邮箱批量管理助手(')]
            if len(natives) != 1:
                raise RuntimeError('Native main application window is not unique')
            native = natives[0]
            if native.is_minimized():
                status.perform(native.restore)
            status.perform(native.set_focus)
            app = Application(backend='uia').connect(process=PID, timeout=8)
            main = app.window(handle=native.handle).wrapper_object()
            main.capture_as_image().save(BASE / 'before-menu.png')
            result['menu_rounds'] = []
            for iteration in range(1, 4):
                with run.step('Open File menu and verify two actual submenu entries, round ' + str(iteration)) as step:
                    status.perform(send_keys, '{ESC}')
                    status.wait(0.15)
                    files = [w for w in main.descendants(control_type='MenuItem') if w.window_text() == '文件' and w.is_visible()]
                    if len(files) != 1:
                        raise RuntimeError('File menu is not unique')
                    status.perform(files[0].click_input)
                    deadline = time.monotonic() + 6
                    plugin_items = []
                    names = []
                    while time.monotonic() < deadline:
                        items = []
                        for top in Desktop(backend='uia').windows(process=PID, visible_only=True):
                            items += [top] + top.descendants(control_type='MenuItem')
                        names = list(dict.fromkeys((w.window_text() for w in items if w.is_visible())))
                        plugin_items = [w for w in items if w.is_visible() and w.window_text() == '退出登录'] if '退出登录' in names and '查看日志文件' in names else []
                        if plugin_items:
                            break
                        status.wait(0.2)
                    result['last_menu_items'] = names
                    if not plugin_items:
                        raise RuntimeError('Input returned but File menu did not expose both observed submenu entries')
                    evidence = {'round': iteration, 'file_menu_verified': True, 'verified_items': ['退出登录', '查看日志文件'], 'items': names, 'method': 'pywinauto UIA click_input from elevated runner'}
                    result['menu_rounds'].append(evidence)
                    run.record_evidence(step, evidence)
            with run.step('Capture target application screenshot with opened menu') as step:
                screenshot = BASE / 'bhmailer-file-menu.png'
                main.capture_as_image().save(screenshot)
                result['screenshot'] = str(screenshot)
                run.record_evidence(step, {'path': str(screenshot), 'target_window': main.handle, 'menu_open_verified': True})
        if MODE == 'mailcontext':
            from pywinauto.keyboard import send_keys
            natives = [w for w in win32.windows(visible_only=True) if w.window_text().startswith('心蓝邮箱批量管理助手(')]
            if len(natives) != 1:
                raise RuntimeError('Main window is not unique')
            native = natives[0]
            if native.is_minimized():
                status.perform(native.restore)
            status.perform(native.set_focus)
            app = Application(backend='uia').connect(process=PID, timeout=8)
            main = app.window(handle=native.handle).wrapper_object()
            with run.step('Select only the first existing mailbox and inspect available receive action') as step:
                status.perform(send_keys, '{ESC}')
                rows = [w for w in main.descendants(control_type='ListItem') if w.window_text() == '1' and w.is_visible()]
                if len(rows) != 1:
                    raise RuntimeError('First mailbox row is not unique')
                status.perform(rows[0].click_input)
                result['selected_row_texts'] = [w.window_text() for w in [rows[0]] + rows[0].descendants()]
                status.perform(rows[0].click_input, button='right')
                status.wait(0.3)
                controls = []
                for top in Desktop(backend='uia').windows(process=PID, visible_only=True):
                    for w in [top] + top.descendants():
                        try:
                            if w.is_visible() and w.window_text():
                                controls.append({'name': w.window_text()[:240], 'type': w.element_info.control_type, 'rect': rect(w), 'handle': w.handle, 'automation_id': w.element_info.automation_id})
                        except Exception:
                            pass
                result['visible_controls'] = controls
                screenshot = BASE / 'mail-context.png'
                main.capture_as_image().save(screenshot)
                result['screenshot'] = str(screenshot)
                run.record_evidence(step, {'selected_row': result['selected_row_texts'], 'screenshot': str(screenshot), 'mail_received': False})
        if MODE == 'receiveone':
            from pywinauto.keyboard import send_keys
            natives = [w for w in win32.windows(visible_only=True) if w.window_text().startswith('心蓝邮箱批量管理助手(')]
            if len(natives) != 1:
                raise RuntimeError('Main window is not unique')
            native = natives[0]
            if native.is_minimized():
                status.perform(native.restore)
            status.perform(native.set_focus)
            app = Application(backend='uia').connect(process=PID, timeout=8)
            main = app.window(handle=native.handle).wrapper_object()
            log = win32.window(handle=native.handle).child_window(auto_id='txtLogs').wrapper_object()
            before = log.window_text()
            with run.step('Select exactly one existing test mailbox and invoke observed F5 receive-selected shortcut') as step:
                status.perform(send_keys, '{ESC}')
                rows = [w for w in main.descendants(control_type='ListItem') if w.window_text() == '1' and w.is_visible()]
                if len(rows) != 1:
                    raise RuntimeError('First mailbox row not unique')
                status.perform(rows[0].click_input)
                texts = [w.window_text() for w in [rows[0]] + rows[0].descendants()]
                emails = [t for t in texts if '@' in t]
                if len(emails) != 1 or emails[0] != 'kaysan3318081996@outlook.com':
                    raise RuntimeError('Test mailbox identity mismatch')
                result['test_mailbox'] = emails[0]
                result['single_row_selected'] = True
                status.perform(send_keys, '{F5}')
                run.record_evidence(step, {'mailbox': emails[0], 'row': '1', 'action': 'receive selected mailbox only (F5)', 'other_mailboxes_requested': False})
            with run.step('Observe real receive logs and any required authentication page') as step:
                deadline = time.monotonic() + 40
                while time.monotonic() < deadline:
                    logs = log.window_text()
                    new = logs[len(before):] if logs.startswith(before) else logs
                    result['new_logs'] = new
                    result['windows_after'] = [{'title': w.window_text(), 'handle': w.handle, 'rect': rect(w)} for w in win32.windows(visible_only=True)]
                    if any((x in new for x in ['登录失败', '连接失败', '异常', '接收完成', '收取完成', '没有新邮件', '登录成功', '免费'])):
                        break
                    status.wait(1)
                result['new_logs'] = new
                result['visible_state'] = []
                for top in Desktop(backend='uia').windows(process=PID, visible_only=True):
                    for w in [top] + top.descendants():
                        try:
                            if w.is_visible() and w.window_text():
                                result['visible_state'].append({'name': w.window_text()[:500], 'type': w.element_info.control_type, 'rect': rect(w), 'handle': w.handle, 'automation_id': w.element_info.automation_id})
                        except Exception:
                            pass
                screenshot = BASE / 'receive-one-result.png'
                main.capture_as_image().save(screenshot)
                result['screenshot'] = str(screenshot)
                run.record_evidence(step, {'mailbox': result['test_mailbox'], 'new_logs': new, 'windows': result['windows_after'], 'screenshot': str(screenshot)})
        if MODE == 'isolateone':
            from pywinauto.keyboard import send_keys
            import win32clipboard, shutil, subprocess
            root = Path('D:/CodexData/CodexDownloads/xinlan-single-mail-live')
            if root.exists():
                raise RuntimeError('Isolated test directory already exists; refusing to overwrite')
            app = Application(backend='uia').connect(process=PID, timeout=8)
            with run.step('Dismiss only the observed free-one-mailbox capacity notice') as step:
                for top in app.windows(visible_only=True):
                    labels = [w.window_text() for w in top.descendants(control_type='Text')]
                    if any(('免费试用用户只能管理 1 个邮箱' in x for x in labels)):
                        buttons = [w for w in top.descendants(control_type='Button') if w.window_text() == '确定']
                        if len(buttons) != 1:
                            raise RuntimeError('Capacity notice confirmation is not unique')
                        status.perform(buttons[0].click_input)
                        run.record_evidence(step, {'notice': 'Free trial allows one mailbox; original account data kept'})
            natives = [w for w in win32.windows(visible_only=True) if w.window_text().startswith('心蓝邮箱批量管理助手(')]
            if len(natives) != 1:
                raise RuntimeError('Original main window not unique')
            native = natives[0]
            if native.is_minimized():
                status.perform(native.restore)
            status.perform(native.set_focus)
            main = app.window(handle=native.handle).wrapper_object()
            with run.step('Export only first selected mailbox using its observed Copy Mailbox Configuration menu action') as step:
                status.perform(send_keys, '{ESC}')
                rows = [w for w in main.descendants(control_type='ListItem') if w.window_text() == '1' and w.is_visible()]
                if len(rows) != 1:
                    raise RuntimeError('First mailbox row not unique')
                status.perform(rows[0].click_input)
                texts = [w.window_text() for w in rows[0].descendants()]
                if 'kaysan3318081996@outlook.com' not in texts:
                    raise RuntimeError('Selected mailbox mismatch')
                status.perform(rows[0].click_input, button='right')
                status.wait(0.2)
                popups = [w for w in win32.windows(visible_only=True) if 'WindowsForms10.Window.20808.' in w.class_name() and 250 < w.rectangle().width() < 290 and (w.rectangle().height() > 500)]
                if len(popups) != 1:
                    raise RuntimeError('Observed account context menu popup not unique')
                popup = popups[0]
                main.capture_as_image().save(BASE / 'export-context.png')
                status.perform(popup.click_input, coords=(100, 331))
                status.wait(0.2)
                win32clipboard.OpenClipboard()
                try:
                    exported = win32clipboard.GetClipboardData(win32clipboard.CF_UNICODETEXT)
                finally:
                    win32clipboard.CloseClipboard()
                if 'kaysan3318081996@outlook.com' not in exported:
                    raise RuntimeError('Copy result did not identify the selected mailbox; no data written')
                root.mkdir()
                (root / 'private').mkdir()
                account_file = root / 'private' / 'single-mailbox-config.txt'
                account_file.write_text(exported, encoding='utf-8')
                who = win32api.GetUserName()
                acl = subprocess.run(['icacls', str(root / 'private'), '/inheritance:r', '/grant:r', who + ':(OI)(CI)F', 'SYSTEM:(OI)(CI)F'], capture_output=True)
                if acl.returncode:
                    raise RuntimeError('Cannot protect local test configuration directory')
                win32clipboard.OpenClipboard()
                try:
                    win32clipboard.EmptyClipboard()
                finally:
                    win32clipboard.CloseClipboard()
                run.record_evidence(step, {'mailbox': 'kaysan3318081996@outlook.com', 'exported_record_count': 1, 'data_bytes': len(exported.encode()), 'private_file': str(account_file), 'credentials_printed': False})
            with run.step('Prepare isolated client with existing authorization settings and no account database') as step:
                source = Path('D:/Program Files (x86)/BHData/BHMailer')
                shutil.copy2(source / 'BHMailer.exe', root / 'BHMailer.exe')
                (root / 'Data').mkdir()
                for filename in ['BHMailer.xml', 'Layouts.xml', 'MsProxies.xml', 'Proxies.xml']:
                    shutil.copy2(source / 'Data' / filename, root / 'Data' / filename)
                if (root / 'Data' / 'AccountsEx.dat').exists():
                    raise RuntimeError('Unexpected account database in isolated client')
                result['isolated_root'] = str(root)
                result['private_account_file'] = str(account_file)
                run.record_evidence(step, {'directory': str(root), 'original_accounts_modified': False, 'account_database_copied': False, 'mail_data_copied': False})
            with run.step('Close original test client and start isolated client without changing original account records') as step:
                win32.kill(soft=False)
                newapp = Application(backend='win32').start('"' + str(root / 'BHMailer.exe') + '"', work_dir=str(root), wait_for_idle=False)
                result['isolated_pid'] = newapp.process
                status.wait(8)
                result['new_windows'] = [{'title': w.window_text(), 'handle': w.handle, 'rect': rect(w)} for w in newapp.windows(visible_only=True)]
                run.record_evidence(step, {'original_pid': PID, 'isolated_pid': newapp.process, 'windows': result['new_windows'], 'original_account_database_retained': True})
        result['status'] = 'passed'
        save()
    result['recorder_run'] = get('/runs/' + run.run_id)
    result['recorder_steps'] = get('/steps?run_id=' + run.run_id)
    save()
except AutomationStopped as e:
    result['status'] = 'cancelled'
    result['error'] = str(e)
    save()
    sys.exit(2)
except Exception as e:
    try:
        if 'main' in globals():
            main.capture_as_image().save(BASE / 'failure-screen.png')
            result['failure_screenshot'] = str(BASE / 'failure-screen.png')
    except Exception:
        pass
    result['status'] = 'failed'
    result['error'] = str(e)
    result['traceback'] = traceback.format_exc()
    save()
    sys.exit(1)
finally:
    status.close()
