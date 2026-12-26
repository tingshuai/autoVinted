"""Prepare the client for API imports and verify the resulting desktop group."""
import argparse
import ctypes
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


def find_client_window(client, result):
    from pywinauto import Desktop
    import win32api
    import win32process
    deadline = time.monotonic() + 35
    while True:
        candidates = Desktop(backend='win32').windows(title='心蓝邮箱批量管理助手', class_name_re='WindowsForms.*', visible_only=False)
        if len(candidates) == 1 and candidates[0].is_enabled():
            break
        if time.monotonic() >= deadline:
            raise RuntimeError('心蓝主窗口未就绪或不唯一')
        time.sleep(.3)
    window = candidates[0]
    process = win32api.OpenProcess(0x1000 | 0x10, False, window.process_id())
    try:
        actual = win32process.GetModuleFileNameEx(process, 0)
    finally:
        process.Close()
    if Path(actual).resolve() != Path(client).resolve():
        raise RuntimeError('窗口所属程序与指定心蓝客户端不一致')
    result['pid'] = window.process_id()
    return window


def connect_client(client, result):
    from pywinauto import Application
    window = find_client_window(client, result)
    if not window.is_visible() or window.is_minimized():
        window.restore()
    app = Application(backend='uia').connect(handle=window.handle)
    return app, app.window(handle=window.handle)


def window_layout(window):
    bounds = window.rectangle()
    return {
        'bounds': [bounds.left, bounds.top, bounds.right, bounds.bottom],
        'maximized': bool(ctypes.windll.user32.IsZoomed(window.handle)),
    }


def open_ms_helper(main, result):
    import win32gui
    import win32process
    from pywinauto.timings import TimeoutError

    name = 'MS邮箱辅助插件'
    navigation_deadline = time.monotonic() + 35
    while time.monotonic() < navigation_deadline:
        try:
            main.wait('ready', timeout=5)
        except TimeoutError:
            continue
        main.set_focus()
        main.type_keys('{ESC}')

        # The main window owns the account toolbar. The open helper tab can
        # contain another toolStrip1 with a separate 导入 button.
        toolbars = [bar for bar in main.children(control_type='ToolBar')
                    if bar.element_info.automation_id == 'toolStrip1'
                    and any(item.window_text() == '导入' for item in bar.children())]
        if len(toolbars) == 1:
            toolbar = toolbars[0]
            buttons = [item for item in toolbar.children(control_type='Button')
                       if item.window_text() == name and item.is_visible() and item.is_enabled()]
            if len(buttons) == 1:
                buttons[0].click_input()
                return 'toolbar'

            overflow = [item for item in toolbar.children(control_type='MenuItem')
                        if item.window_text() == '工具栏选项' and item.is_visible() and item.is_enabled()]
            if not buttons and len(overflow) == 1:
                overflow[0].click_input()
                opened = False
                try:
                    deadline = time.monotonic() + 2
                    while time.monotonic() < deadline:
                        # WinForms exposes overflow items as offscreen in UIA even
                        # when the popup is open. Verify the native window at the hit point.
                        items = [item for item in toolbar.descendants(control_type='Button')
                                 if item.window_text() == name and item.is_enabled()]
                        if len(items) == 1:
                            point = items[0].rectangle().mid_point()
                            hit = win32gui.WindowFromPoint((point.x, point.y))
                            if (hit and win32gui.GetClassName(hit).startswith('WindowsForms10.Window.20808.')
                                    and win32process.GetWindowThreadProcessId(hit)[1] == result['pid']):
                                items[0].click_input()
                                opened = True
                                return 'toolbar-overflow'
                        time.sleep(.1)
                finally:
                    if not opened:
                        main.type_keys('{ESC}')
        time.sleep(.3)
    raise RuntimeError('无法从心蓝账号工具栏或其折叠菜单打开 MS 邮箱辅助插件')


def verify(client, result, group=None):
    import pywinauto
    from pywinauto.controls.win32_controls import ComboBoxWrapper
    result['versions'] = {'os': platform.platform(), 'python': platform.python_version(), 'pywinauto': pywinauto.__version__}
    app, main = connect_client(client, result)
    result['windowBefore'] = window_layout(main)
    result['stage'] = '打开 MS 邮箱辅助插件'
    entry = open_ms_helper(main, result)
    result['steps'].append({'action': result['stage'], 'entry': entry})
    result['stage'] = '读取 MS 邮箱辅助插件设置'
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
    result['stage'] = '确认 HTTP API 插件'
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
        result['stage'] = '创建心蓝来源分组'
        ensure_group(app, main, group, result)
    result['windowAfter'] = window_layout(main)
    result.pop('stage')
    result['ok'] = True


def verify_group_members(client, request, result):
    from pywinauto import Desktop
    from pywinauto.controls.common_controls import ListViewWrapper, TreeViewWrapper
    from pywinauto import win32defines
    import win32api
    import win32con
    import win32gui

    name = request['group']
    members = request['members']
    if not re.fullmatch(r'\[[A-Z]{2}\] [^|\r\n]+', name) or not isinstance(members, list):
        raise RuntimeError('心蓝分组核对参数无效')
    expected = {email.strip().lower() for email in members}
    if not expected or len(expected) != len(members) or any('@' not in email for email in expected):
        raise RuntimeError('心蓝 API 成员清单无效')
    window = find_client_window(client, result)
    hwnd = window.handle
    version = win32api.GetFileVersionInfo(client, '\\')
    if (version['FileVersionMS'], version['FileVersionLS']) != (1 << 16, 636):
        raise RuntimeError('当前心蓝版本的分组刷新菜单尚未验证')
    pattern = re.compile(re.escape(name) + r' \[(\d+)\]')
    result.update(source='live-group-controls', actionMethod='win32-background', group=name, expectedCount=len(expected))

    def send(target, message, wparam=0, lparam=0):
        return win32gui.SendMessageTimeout(target, message, wparam, lparam,
            win32con.SMTO_BLOCK | win32con.SMTO_ABORTIFHUNG, 1500)[1]

    def point_parameter(x, y):
        return (x & 0xffff) | ((y & 0xffff) << 16)

    def child_controls(class_name):
        handles = []
        def append_control(child, unused):
            if class_name in win32gui.GetClassName(child):
                handles.append(child)
            return True
        win32gui.EnumChildWindows(hwnd, append_control, None)
        return handles

    def find_group():
        # UIA can omit children when WinForms is minimized. The native controls
        # remain queryable, including while the tree is being repopulated.
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            candidates = []
            for handle in child_controls('SysTreeView32'):
                tree = TreeViewWrapper(handle)
                candidates.extend((tree, item) for item in tree.roots() if pattern.fullmatch(item.text()))
            if len(candidates) == 1:
                return candidates[0]
            if len(candidates) > 1:
                break
            time.sleep(.04)
        raise RuntimeError('无法唯一识别心蓝桌面来源分组')

    def show_status_groups():
        _, item = find_group()
        labels = [re.sub(r' \(\d+\)$', '', child.text()) for child in item.children()]
        if not labels:
            return False
        if set(labels) == {'未检测', '连接失败', '登录失败', '登录成功', '发现匹配邮件'}:
            return True
        raise RuntimeError('无法确认心蓝状态分组显示选项')

    def select_group():
        tree, item = find_group()
        send(tree.handle, win32defines.TVM_SELECTITEM, win32defines.TVGN_CARET, item.elem)
        if send(tree.handle, win32defines.TVM_GETNEXTITEM, win32defines.TVGN_CARET) != item.elem:
            raise RuntimeError('心蓝桌面来源分组未选中')
        return tree, item

    def group_menus():
        return Desktop(backend='win32').windows(process=result['pid'],
            class_name_re='WindowsForms10.Window.20808.*', visible_only=True)

    def toggle_status_groups():
        if group_menus():
            raise RuntimeError('心蓝已有菜单打开，无法后台刷新分组')
        tree, item = select_group()
        item.ensure_visible()  # Only scrolls the native tree, even if its window is minimized.
        bounds = item.client_rect()
        if not bounds:
            raise RuntimeError('无法获取心蓝来源分组的实际位置')
        x, y = win32gui.ClientToScreen(tree.handle, (bounds.left + 4, (bounds.top + bounds.bottom) // 2))
        win32gui.PostMessage(tree.handle, win32con.WM_CONTEXTMENU, tree.handle, point_parameter(x, y))
        menu = None
        try:
            deadline = time.monotonic() + 3
            while time.monotonic() < deadline:
                menus = group_menus()
                if len(menus) > 1:
                    break
                if len(menus) == 1:
                    menu = menus[0]
                    rect = menu.rectangle()
                    # The owner-drawn 显示状态分组 row is verified for this version and layout.
                    if (rect.width(), rect.height()) != (213, 286):
                        break
                    win32gui.SetWindowPos(menu.handle, win32con.HWND_BOTTOM, 0, 0, 0, 0,
                        win32con.SWP_NOMOVE | win32con.SWP_NOSIZE | win32con.SWP_NOACTIVATE)
                    point = point_parameter(65, 221)
                    send(menu.handle, win32con.WM_MOUSEMOVE, 0, point)
                    send(menu.handle, win32con.WM_LBUTTONDOWN, win32con.MK_LBUTTON, point)
                    send(menu.handle, win32con.WM_LBUTTONUP, 0, point)
                    return
                time.sleep(.02)
            raise RuntimeError('无法确认心蓝分组刷新菜单')
        finally:
            if menu and win32gui.IsWindowVisible(menu.handle):
                win32gui.PostMessage(menu.handle, win32con.WM_KEYDOWN, win32con.VK_ESCAPE, 0)

    def wait_for_status(value):
        deadline = time.monotonic() + 6
        while time.monotonic() < deadline:
            if show_status_groups() == value:
                return
            time.sleep(.2)
        raise RuntimeError('心蓝状态分组显示设置回读不一致')

    _, item = find_group()
    result['beforeCount'] = int(pattern.fullmatch(item.text())[1])
    original = show_status_groups()
    try:
        toggle_status_groups()
        wait_for_status(not original)
    finally:
        if show_status_groups() != original:
            toggle_status_groups()
            wait_for_status(original)
    result['displayPreferenceRestored'] = True
    tree, item = select_group()
    group_count = int(pattern.fullmatch(item.text())[1])
    result['groupCount'] = group_count
    if group_count != len(expected):
        raise RuntimeError('心蓝分组刷新后的计数与 API 不一致')

    lists = [ListViewWrapper(handle) for handle in child_controls('SysListView32')]
    candidates = [view for view in lists if view.column_count() >= 3
                  and [view.get_column(i)['text'] for i in range(3)] == ['序号', '分组', '邮箱']]
    if len(candidates) != 1:
        raise RuntimeError('无法唯一识别心蓝桌面邮箱列表')
    accounts = candidates[0]
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        count = accounts.item_count()
        result['listCount'] = count
        if send(tree.handle, win32defines.TVM_GETNEXTITEM, win32defines.TVGN_CARET) == item.elem and count == len(expected):
            actual = {accounts.get_item(i, 2).text().strip().lower() for i in range(count)}
            if actual == expected:
                result.update(ok=True, matched=True)
                return
        time.sleep(.25)
    raise RuntimeError('心蓝桌面邮箱列表成员与 API 不一致')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--client', required=True)
    parser.add_argument('--result', required=True)
    parser.add_argument('--group')
    parser.add_argument('--verify-group-request', type=Path)
    args = parser.parse_args()
    report = {'ok':False, 'steps':[]}
    def expired():
        Path(args.result).write_text(json.dumps({'ok':False,'error':'心蓝设置和分组检查超过120秒，已停止检查脚本'},ensure_ascii=False),encoding='utf-8')
        os._exit(124)
    watchdog = threading.Timer(120, expired)
    watchdog.daemon = True
    watchdog.start()
    try:
        if args.verify_group_request:
            verify_group_members(args.client, json.loads(args.verify_group_request.read_text(encoding='utf-8')), report)
        else:
            verify(args.client, report, args.group)
    except Exception as error:
        reason = str(error) or type(error).__name__
        if report.get('stage'):
            reason = f"{report['stage']}：{reason}"
        report.update(error=reason, traceback=traceback.format_exc())
    Path(args.result).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    watchdog.cancel()
    sys.exit(0 if report['ok'] else 1)
