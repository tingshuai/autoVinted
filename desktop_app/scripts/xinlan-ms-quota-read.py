"""Read an already-open BHMailer MS-helper panel without changing its UI.

Only the two selected MS numeric Edit controls and the separately identified
HTTP API UID Edit are read. The UID is returned only as its SHA-256 digest.
WinForms owner-drawn checkboxes may not expose a reliable checked state to a
non-elevated process; that state remains null instead of being guessed.
"""
from dataclasses import dataclass
from datetime import datetime, timezone
import argparse
import hashlib
import json
import re
import unicodedata

SOURCE = 'live-ms-plugin-controls'
PREFIXES = {
    'static': 'WindowsForms10.STATIC',
    'edit': 'WindowsForms10.EDIT',
    'button': 'WindowsForms10.BUTTON',
}


class Unavailable(Exception):
    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason


@dataclass(frozen=True)
class Control:
    handle: int
    parent: int
    kind: str
    rect: tuple
    label: str = ''


def normalized_label(value):
    return ''.join(unicodedata.normalize('NFKC', value).split()).rstrip(':').casefold()


def one(items, reason):
    if len(items) != 1:
        raise Unavailable(reason)
    return items[0]


def nearest_edit(label, controls):
    left, top, right, bottom = label.rect
    if right <= left or bottom <= top:
        raise Unavailable('label_geometry_unavailable')
    middle = (top + bottom) / 2
    choices = []
    for control in controls:
        if control.kind != 'edit' or control.parent != label.parent:
            continue
        x0, y0, x1, y1 = control.rect
        if x1 <= x0 or y1 <= y0 or x0 < right - 2:
            continue
        if min(bottom, y1) <= max(top, y0) or not y0 - 2 <= middle <= y1 + 2:
            continue
        choices.append((max(0, x0 - right), control))
    if not choices:
        raise Unavailable('paired_edit_unavailable')
    distance = min(item[0] for item in choices)
    return one([control for gap, control in choices if gap == distance], 'paired_edit_ambiguous')


def timed_edit_text(handle, send_message=None):
    """Read actual Edit content; GetWindowText can return a stale caption.

    WM_GETTEXT is marshalled by Windows for another process. A timeout or an
    incomplete response stays unavailable and never falls back to a caption.
    """
    import ctypes
    if send_message is None:
        send_message = ctypes.WinDLL('user32', use_last_error=True).SendMessageTimeoutW
        send_message.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_size_t, ctypes.c_ssize_t,
                                 ctypes.c_uint, ctypes.c_uint, ctypes.POINTER(ctypes.c_size_t)]
        send_message.restype = ctypes.c_ssize_t
    capacity = 256
    buffer = ctypes.create_unicode_buffer(capacity)
    copied = ctypes.c_size_t()
    # SMTO_BLOCK | SMTO_ABORTIFHUNG | SMTO_ERRORONEXIT. This is only a read.
    sent = send_message(handle, 0x000D, capacity, ctypes.addressof(buffer), 0x0001 | 0x0002 | 0x0020,
                        1500, ctypes.byref(copied))
    if not sent:
        raise Unavailable('edit_text_timeout_or_unavailable')
    if copied.value >= capacity - 1:
        raise Unavailable('edit_text_truncated')
    value = buffer.value
    if copied.value != len(value):
        raise Unavailable('edit_text_response_inconsistent')
    return value


def inspect_layout(controls, read_edit, read_checkbox):
    """Pure layout selection; callbacks read only explicitly selected handles."""
    markers = [c for c in controls if c.kind == 'static'
               and '本插件用于ms账号' in normalized_label(c.label)]
    parents = {c.parent for c in markers}
    if len(parents) != 1:
        raise Unavailable('ms_panel_not_unique')
    ms_parent = next(iter(parents))
    if not ms_parent:
        raise Unavailable('ms_panel_unavailable')
    panel = [c for c in controls if c.parent == ms_parent]

    def label(name):
        return one([c for c in panel if c.kind == 'static' and normalized_label(c.label) == name],
                   'quota_label_missing_or_ambiguous')

    total_edit = nearest_edit(label('总次数'), panel)
    remaining_edit = nearest_edit(label('剩余次数'), panel)
    if total_edit.handle == remaining_edit.handle:
        raise Unavailable('quota_controls_not_distinct')
    checkbox = one([c for c in panel if c.kind == 'button' and normalized_label(c.label) == '启用'],
                   'enable_control_not_unique')

    # The separate HTTP API identity must have both expected labels in one
    # parent. Never scan Edit values to find something that looks like a UID.
    http_markers = [c for c in controls if c.kind == 'static'
                    and '本插件实现第三方程序通过http接口获取本程序的邮箱和邮件' in normalized_label(c.label)]
    http_parents = {c.parent for c in http_markers}
    if len(http_parents) != 1 or ms_parent in http_parents:
        raise Unavailable('http_api_container_unverified')
    http_parent = next(iter(http_parents))
    uid_labels = [c for c in controls if c.kind == 'static' and c.parent == http_parent
                  and normalized_label(c.label) == '授权id']
    uid_label = one(uid_labels, 'uid_identity_not_unique')
    api_key_labels = [c for c in controls if c.kind == 'static' and c.parent == uid_label.parent
                      and normalized_label(c.label) == 'apikey']
    one(api_key_labels, 'http_api_container_unverified')
    uid_edit = nearest_edit(uid_label, controls)

    values = []
    for control in (total_edit, remaining_edit):
        value = read_edit(control).strip()
        if not re.fullmatch(r'[0-9]{1,12}', value):
            raise Unavailable('quota_numbers_unreadable')
        values.append(int(value))
    total, remaining = values
    if total <= 0 or remaining < 0 or remaining > total:
        raise Unavailable('quota_numbers_inconsistent')
    # Re-read only these two numeric controls to reject a changing snapshot.
    if [read_edit(c).strip() for c in (total_edit, remaining_edit)] != [str(total), str(remaining)]:
        raise Unavailable('quota_snapshot_changed')
    enabled = read_checkbox(checkbox)
    if enabled is not True and enabled is not False and enabled is not None:
        raise Unavailable('enable_state_invalid')
    uid = read_edit(uid_edit).strip()
    if not re.fullmatch(r'[0-9]{1,32}', uid):
        raise Unavailable('uid_identity_unreadable')
    uid_hash = hashlib.sha256(uid.encode('utf8')).hexdigest()
    del uid
    result = {'status': 'available', 'total': total, 'remaining': remaining,
              'enabled': enabled, 'uidHash': uid_hash}
    if enabled is None:
        result['enabledStateReason'] = 'owner_drawn_checkbox_state_unavailable'
    return result


def read_live(pid=None):
    import win32con
    import win32gui
    import win32process

    windows = []

    def top(handle, _):
        owner = win32process.GetWindowThreadProcessId(handle)[1]
        if (pid is None or owner == pid) and win32gui.GetWindowText(handle) == '插件管理' \
                and win32gui.GetClassName(handle).startswith('WindowsForms10.Window'):
            windows.append((handle, owner))

    win32gui.EnumWindows(top, None)
    plugin, owner = one(windows, 'plugin_manager_not_unique')
    if not win32gui.IsWindowVisible(plugin):
        raise Unavailable('plugin_manager_not_open')
    controls = []
    classes = {}

    def child(handle, _):
        class_name = win32gui.GetClassName(handle)
        kind = next((name for name, prefix in PREFIXES.items() if class_name.startswith(prefix)), None)
        if kind is None or win32process.GetWindowThreadProcessId(handle)[1] != owner:
            return
        parent = win32gui.GetParent(handle)
        if not parent or win32process.GetWindowThreadProcessId(parent)[1] != owner:
            return
        # Edit text may hold credentials. Its value is deliberately not read
        # during enumeration, nor included in metadata or error messages.
        label = win32gui.GetWindowText(handle) if kind in {'static', 'button'} else ''
        control = Control(handle, parent, kind, win32gui.GetWindowRect(handle), label)
        controls.append(control)
        classes[handle] = class_name

    win32gui.EnumChildWindows(plugin, child, None)

    def verify(control):
        if (not win32gui.IsWindow(plugin) or win32gui.GetWindowText(plugin) != '插件管理'
                or win32process.GetWindowThreadProcessId(plugin)[1] != owner
                or not win32gui.IsWindow(control.handle)
                or win32process.GetWindowThreadProcessId(control.handle)[1] != owner
                or win32gui.GetParent(control.handle) != control.parent
                or win32gui.GetClassName(control.handle) != classes[control.handle]
                or not win32gui.IsChild(plugin, control.handle)):
            raise Unavailable('control_owner_changed')

    def read_edit(control):
        verify(control)
        return timed_edit_text(control.handle)

    def read_checkbox(control):
        verify(control)
        if normalized_label(win32gui.GetWindowText(control.handle)) != '启用':
            raise Unavailable('enable_control_changed')
        style = win32gui.GetWindowLong(control.handle, win32con.GWL_STYLE) & 15
        state = win32gui.SendMessage(control.handle, win32con.BM_GETCHECK, 0, 0)
        if state == win32con.BST_CHECKED:
            return True
        if state == win32con.BST_UNCHECKED and style in {2, 3, 5, 6}:
            return False
        # Owner-drawn WinForms buttons can return zero without exposing their
        # managed Checked property. No click, focus or elevation is attempted.
        return None

    result = inspect_layout(controls, read_edit, read_checkbox)
    result['pid'] = owner
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--pid', type=int)
    args = parser.parse_args()
    result = {'source': SOURCE, 'status': 'unavailable', 'total': None, 'remaining': None,
              'enabled': None, 'uidHash': None, 'pid': args.pid, 'changedControls': 0}
    try:
        if args.pid is not None and args.pid <= 0:
            raise Unavailable('process_identifier_invalid')
        result.update(read_live(args.pid))
    except Unavailable as exc:
        result['reason'] = exc.reason
    except Exception:
        result['reason'] = 'live_controls_unavailable'
    result['observedAtUtc'] = datetime.now(timezone.utc).isoformat(timespec='seconds')
    print(json.dumps(result, ensure_ascii=True, separators=(',', ':')))


if __name__ == '__main__':
    main()
