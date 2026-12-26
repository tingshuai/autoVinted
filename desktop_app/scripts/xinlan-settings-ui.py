"""Verify/correct only the MS helper option group, before API mailbox import."""
import argparse
import json
import platform
from pathlib import Path
import sys
import time
import traceback
import os
import threading
import re


def reveal_group_root(main, result):
    from pywinauto.controls.common_controls import TreeViewWrapper
    tree = main.child_window(auto_id='tvItems', control_type='Tree')
    tree.wait('visible', timeout=10)
    native_root = TreeViewWrapper(tree.handle).tree_root()
    if not native_root or not re.fullmatch(r'所有分组 \[\d+\]', native_root.text()):
        raise RuntimeError('无法确认心蓝来源分组树的根节点')
    root = tree.child_window(title_re=r'^所有分组 \[\d+\]$', control_type='TreeItem', visible_only=False)
    result['groupRootInitiallyVisible'] = root.exists(timeout=0) and root.is_visible()
    # An earlier group selection can leave the root scrolled off screen. UIA
    # only finds the visible root, so bring the verified native node into view.
    native_root.ensure_visible()
    root.wait('visible', timeout=8)
    return root


def ensure_group(app, main, name, result):
    from pywinauto import Desktop, Application
    import win32gui
    if not name or any(c in name for c in '|\r\n"'):
        raise RuntimeError('无效的来源分组名称')
    main.set_focus()
    main.type_keys('{ESC}')
    root = reveal_group_root(main, result)
    # Called only after the main process confirms absence using official groupList.
    root.click_input(button='right')
    time.sleep(.2)
    menus = Desktop(backend='win32').windows(process=result['pid'],
        class_name_re='WindowsForms10.Window.20808.*', visible_only=True)
    if len(menus) != 1:
        raise RuntimeError('无法唯一识别分组菜单')
    rect = menus[0].rectangle()
    # This owner-drawn menu has no accessible children. Only use its verified layout.
    if rect.width() != 213 or rect.height() != 286:
        main.type_keys('{ESC}')
        raise RuntimeError('分组菜单布局与已验证版本不符，停止导入')
    menus[0].click_input(coords=(65, 62))
    # The modal dialog is missed by UIA's process/title search immediately after creation.
    deadline = time.monotonic() + 15
    while True:
        dialogs = Desktop(backend='win32').windows(title='分组名称', process=result['pid'], visible_only=True)
        if len(dialogs) == 1:
            break
        if time.monotonic() >= deadline:
            raise RuntimeError('新建分组对话框未就绪或不唯一')
        time.sleep(.2)
    dialog = Application(backend='uia').connect(handle=dialogs[0].handle).window(handle=dialogs[0].handle)
    edit = dialog.child_window(auto_id='txtName', control_type='Edit')
    if edit.get_value():
        raise RuntimeError('分组对话框不是新建状态')
    edit.set_edit_text(name)
    if edit.get_value() != name:
        raise RuntimeError('分组名称输入回读不一致')
    handle = dialog.handle
    dialog.child_window(auto_id='btnOk', title='保存', control_type='Button').click_input()
    deadline = time.monotonic() + 10
    while win32gui.IsWindow(handle) and win32gui.IsWindowVisible(handle):
        if time.monotonic() >= deadline:
            raise RuntimeError('分组保存未完成')
        time.sleep(.2)
    result['group'] = {'name':name, 'created':True, 'dialogSaved':True}
    result['steps'].append({'action':'保存来源文件分组，等待主进程 API 核实', **result['group']})

CHECKS = {
    'chkAutoSetAux': ('需绑定辅助邮箱时自动绑定', 1),
    'chkAutoVerifyEmail': ('自动辅助邮箱验证码验证', 1),
    'chkAutoFindAuxEmail': ('自动查找辅助邮箱', 1),
    'chkSkipSetProofEmail': ('可跳过绑定辅助邮箱时跳过', 0),
    'chkAutoSetPhone': ('自动绑定手机号码', 0),
    'chkAutoVerifySMS': ('自动手机短信验证', 0),
    'chkAutoFindPhone': ('自动查找手机号码', 0),
    'chkOpenPOPIMAP': ('自动开启POP和IMAP', 0),
    'chkGetProfile': ('获取用户信息', 0),
}


def open_plugin_manager(app, main, result):
    plugin = app.window(title='插件管理')
    for attempt in range(3):
        main.set_focus()
        main.type_keys('{ESC}')
        file_menu = main.child_window(title='文件', control_type='MenuItem')
        file_menu.click_input()
        # The WinForms popup is populated asynchronously and is rebuilt on each open.
        deadline = time.monotonic() + 4
        while time.monotonic() < deadline:
            items = [item for item in file_menu.descendants(control_type='MenuItem') if item.is_visible()]
            names = [(item, item.window_text().strip().rstrip('.…')) for item in items]
            explicit = [item for item, name in names if name == '插件管理']
            # BHMailer 1.0.0.636 also exposes the legacy label for this command.
            matches = explicit or [item for item, name in names if name == '查找邮箱']
            result['pluginMenuMatches'] = {'attempt': attempt + 1, 'visible': len(items), 'matching': len(matches)}
            if len(matches) == 1:
                matches[0].click_input()
                plugin.wait('visible', timeout=10)
                return plugin
            time.sleep(.2)
    main.type_keys('{ESC}')
    raise RuntimeError('无法唯一识别插件管理入口')


def verify(client, result, group=None):
    import pywinauto
    from pywinauto import Application, Desktop
    from pywinauto.controls.win32_controls import ComboBoxWrapper
    import win32api
    import win32process
    result['versions'] = {'os': platform.platform(), 'python': platform.python_version(), 'pywinauto': pywinauto.__version__}
    deadline = time.monotonic() + 35
    while True:
        candidates = Desktop(backend='win32').windows(title='心蓝邮箱批量管理助手', class_name_re='WindowsForms.*', visible_only=False)
        if len(candidates) == 1 and candidates[0].is_enabled():
            break
        if time.monotonic() >= deadline:
            raise RuntimeError('心蓝主窗口未就绪或不唯一')
        time.sleep(.3)
    window = candidates[0]
    if not window.is_visible() or window.is_minimized():
        window.restore()
    process = win32api.OpenProcess(0x1000 | 0x10, False, window.process_id())
    try:
        actual = win32process.GetModuleFileNameEx(process, 0)
    finally:
        process.Close()
    if Path(actual).resolve() != Path(client).resolve():
        raise RuntimeError('窗口所属程序与指定心蓝客户端不一致')
    result['pid'] = window.process_id()
    app = Application(backend='uia').connect(handle=window.handle)
    main = app.window(handle=window.handle)
    # Authorization and mailbox loading can briefly re-disable the window after it appears.
    navigation_deadline = time.monotonic() + 35
    while True:
        try:
            main.wait('ready', timeout=5)
            main.set_focus()
            main.type_keys('{ESC}')
            main.child_window(title='MS邮箱辅助插件', control_type='Button').wait('ready', timeout=5).click_input()
            break
        except Exception:
            if time.monotonic() >= navigation_deadline:
                raise
            time.sleep(.5)
    result['steps'].append({'action': '打开 MS 邮箱辅助插件'})
    main.child_window(title='设置', control_type='TabItem').wait('visible', timeout=15).select()
    result['steps'].append({'action': '进入插件设置页'})
    options = main.child_window(title='选项', auto_id='groupBox2', control_type='Group')
    options.wait('visible', timeout=15)
    actual_ids = {c.element_info.automation_id for c in options.descendants(control_type='CheckBox')}
    if actual_ids != set(CHECKS) | {'chkKeepForward'}:
        raise RuntimeError('插件选项控件集合发生变化，停止导入')
    rows = []
    for key, (label, expected) in CHECKS.items():
        control = options.child_window(auto_id=key, control_type='CheckBox').wrapper_object()
        before = control.get_toggle_state()
        if before not in (0, 1):
            raise RuntimeError(label + '状态不确定')
        if before != expected:
            if not control.is_enabled():
                raise RuntimeError(label + '状态不符且控件禁用')
            control.toggle()
        after = options.child_window(auto_id=key, control_type='CheckBox').get_toggle_state()
        if after != expected:
            raise RuntimeError(label + '勾选状态回读不符')
        rows.append({'id': key, 'label': label, 'before': before, 'checked': after, 'expected': expected})
    forward = options.child_window(auto_id='cboForward', control_type='ComboBox').wrapper_object()
    native_forward = ComboBoxWrapper(forward.handle)
    if native_forward.selected_text() != '不处理':
        if not forward.is_enabled():
            raise RuntimeError('自动转发未设为不处理且控件禁用')
        native_forward.select('不处理')
    if native_forward.selected_text() != '不处理':
        raise RuntimeError('自动转发状态回读失败')
    keep = options.child_window(auto_id='chkKeepForward', control_type='CheckBox')
    if keep.is_enabled():
        raise RuntimeError('保留转发副本未处于预期禁用状态')
    # Re-read the full group after all changes, not only immediately after each toggle.
    for row in rows:
        if options.child_window(auto_id=row['id'], control_type='CheckBox').get_toggle_state() != row['expected']:
            raise RuntimeError('设置在最终复核时发生变化')
    result['steps'].append({'action':'逐项确认实际勾选状态','checked':3,'unchecked':6})
    plugin = open_plugin_manager(app, main, result)
    http_items = [c for c in plugin.descendants(control_type='TreeItem') if c.window_text().startswith('HTTP API插件')]
    if len(http_items) != 1:
        raise RuntimeError('无法唯一识别 HTTP API 插件')
    http_items[0].select()
    api_enabled = plugin.child_window(title='启用HTTP API接口', auto_id='chkEnabled', control_type='CheckBox')
    result['httpApiBefore'] = api_enabled.get_toggle_state()
    if result['httpApiBefore'] == 0:
        api_enabled.toggle()
    if api_enabled.get_toggle_state() != 1:
        raise RuntimeError('HTTP API 接口未启用')
    result['httpApiEnabled'] = True
    result['steps'].append({'action':'确认已购 HTTP API 插件启用'})
    plugin.close()
    result.update(source='live-controls', checklist=rows, forwarding='不处理',
                  keepForward={'enabled':False,'checked':keep.get_toggle_state()})
    if group:
        ensure_group(app, main, group, result)
    result['ok'] = True


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--client', required=True)
    parser.add_argument('--result', required=True)
    parser.add_argument('--group')
    args = parser.parse_args()
    report = {'ok':False, 'steps':[]}
    def expired():
        Path(args.result).write_text(json.dumps({'ok':False,'error':'心蓝设置和分组检查超过120秒，已停止检查脚本'},ensure_ascii=False),encoding='utf-8')
        os._exit(124)
    watchdog = threading.Timer(120, expired)
    watchdog.daemon = True
    watchdog.start()
    try:
        verify(args.client, report, args.group)
    except Exception as error:
        report.update(error=str(error) or type(error).__name__, traceback=traceback.format_exc())
    Path(args.result).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    watchdog.cancel()
    sys.exit(0 if report['ok'] else 1)
