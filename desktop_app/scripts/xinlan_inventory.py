"""Organize existing BHMailer mailboxes and read back their group membership."""
from contextlib import closing
from multiprocessing import connection
from pathlib import Path
from uuid import uuid4
import json
import os
import re
import subprocess
import sys
import time
import traceback

sys.path.insert(0, str(Path(__file__).resolve().parent))
from automation_session import AttachedStatus, BASE, Process, begin, end, read_json, write_json

ROOT = Path("D:/CodexData/CodexDownloads/desktop-automation")
PIPE = r"\\.\pipe\AutoVintedXinlanInventory-"


def payload(value):
    return json.dumps(value, ensure_ascii=False).encode("utf-8")


def menu_action(pid, marker, label, status, *, hover=False):
    import ctypes
    from comtypes.client import GetModule
    from pywinauto import mouse
    import win32gui
    import win32process

    accessible = GetModule("oleacc.dll").IAccessible
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        found = []
        def inspect(hwnd, _):
            if (not win32gui.IsWindowVisible(hwnd) or win32process.GetWindowThreadProcessId(hwnd)[1] != pid
                    or ".20808." not in win32gui.GetClassName(hwnd)):
                return
            obj = ctypes.POINTER(accessible)()
            ctypes.oledll.oleacc.AccessibleObjectFromWindow(hwnd, -4, ctypes.byref(accessible._iid_), ctypes.byref(obj))
            items = [(i, obj.accName(i)) for i in range(1, obj.accChildCount + 1)]
            if any(name == marker for _, name in items):
                found.extend((hwnd, obj, i) for i, name in items if name == label)
        win32gui.EnumWindows(inspect, None)
        if len(found) == 1:
            hwnd, obj, i = found[0]
            if marker == "设置为未分组" and obj.accState(i) & 0x10:
                from pywinauto.keyboard import send_keys
                status.perform(send_keys,"{ESC}{ESC}")
                return
            if obj.accState(i) & 1:
                raise ValueError("目标菜单不可用")
            x,y,w,h = obj.accLocation(i)
            point = (x+w//2, y+h//2)
            if w <= 0 or h <= 0 or win32gui.WindowFromPoint(point) != hwnd:
                raise ValueError("心蓝菜单被遮挡")
            status.perform(mouse.move if hover else mouse.click, coords=point)
            return
        status.wait(.15)
    raise ValueError("心蓝菜单中无法唯一定位目标")


def read_group(filename, expected, status, configured_path):
    from pywinauto import Application, Desktop
    from pywinauto.application import process_module
    from pywinauto.keyboard import send_keys

    if not filename or Path(filename).name != filename or filename in {
        "所有分组", "未分组", "回收站", "辅助邮箱", "新建分组...", "设置为未分组"
    }:
        raise ValueError("来源文件名不能作为心蓝分组")
    candidates = Desktop(backend="win32").windows(title="心蓝邮箱批量管理助手", visible_only=False)
    if len(candidates) != 1:
        raise ValueError("心蓝主窗口不可用或存在多个实例")
    process = candidates[0].process_id()
    if Path(process_module(process)).name.lower() != "bhmailer.exe":
        raise ValueError("心蓝进程身份无法核实")
    if configured_path and Path(process_module(process)).resolve() != Path(configured_path).resolve():
        raise ValueError("正在运行的心蓝与所选客户端不同")
    native = Application(backend="win32").connect(process=process)
    ui = Application(backend="uia").connect(process=process)
    main = ui.window(handle=candidates[0].handle)
    if not main.is_enabled():
        raise ValueError("心蓝有待处理的对话框")
    if main.is_minimized():
        status.perform(main.restore)
    status.perform(main.set_focus)
    trees = [t for t in main.descendants(control_type="Tree")
             if any(n.window_text().startswith("所有分组 [") for n in t.children())]
    if len(trees) != 1:
        raise ValueError("无法核对心蓝分组列表")
    tree = native.window(handle=trees[0].handle).wrapper_object()
    listing = native.window(handle=main.child_window(auto_id="lvAccounts").handle).wrapper_object()
    column = [c["text"] for c in listing.columns()].index("邮箱")

    def group(name):
        matches = [n for n in tree.roots() if n.text()==name or re.fullmatch(re.escape(name)+r" \[\d+\]", n.text())]
        if len(matches) > 1:
            raise ValueError("存在重名分组")
        return matches[0] if matches else None

    def members(node):
        status.perform(node.select)
        last = None
        deadline = time.monotonic()+15
        while time.monotonic()<deadline:
            match = re.search(r" \[(\d+)\]$",node.text())
            if node.is_selected() and (not match or listing.item_count()==int(match.group(1))):
                rows = tuple(listing.get_item(i,column).text().strip().casefold() for i in range(listing.item_count()))
                if last==rows and node.is_selected() and len(set(rows))==len(rows):
                    return rows
                last=rows
            status.wait(.25)
        raise ValueError("分组成员未稳定，无法核实")

    all_accounts = group("所有分组")
    previous = next((n for n in tree.roots() if n.is_selected()),None)
    try:
        if not group(filename):
            status.perform(all_accounts.click_input,button="right",where="text")
            menu_action(process,"折叠所有","添加分组",status)
            form = native.window(title="分组名称")
            form.wait("visible",timeout=8)
            dialog = ui.window(handle=form.handle)
            field = dialog.child_window(auto_id="txtName")
            try:
                if dialog.child_window(auto_id="txtParent").get_value() or field.get_value():
                    raise ValueError("新分组表单不为空")
                status.perform(field.set_edit_text,filename)
                if field.get_value()!=filename:
                    raise ValueError("分组名称输入未核实")
                status.perform(dialog.child_window(auto_id="btnOk",title="保存").invoke)
                form.wait_not("visible",timeout=8)
            finally:
                if form.exists(timeout=.1) and form.is_visible():
                    status.perform(dialog.child_window(auto_id="btnCancel").invoke)
        target = group(filename)
        if not target:
            raise ValueError("创建后未读到目标分组")
        present = set(members(target))
        missing = expected - present
        if missing:
            rows = members(all_accounts)
            for index,email in enumerate(rows):
                if email not in missing:
                    continue
                if not all_accounts.is_selected() or listing.get_item(index,column).text().strip().casefold()!=email:
                    raise ValueError("邮箱列表已改变")
                row=listing.get_item(index)
                status.perform(row.click_input)
                status.perform(row.click_input,button="right")
                if listing.get_selected_count()!=1 or not row.is_selected():
                    raise ValueError("所选邮箱不唯一")
                menu_action(process,"复制邮箱地址","分组",status,hover=True)
                menu_action(process,"设置为未分组",filename,status)
        return {"members": sorted(expected & set(members(target))), "client": process_module(process)}
    finally:
        # Close only a context menu belonging to this client.
        import win32gui
        import win32process
        h=win32gui.GetForegroundWindow()
        if h and win32process.GetWindowThreadProcessId(h)[1]==process and ".20808." in win32gui.GetClassName(h):
            status.perform(send_keys,"{ESC}{ESC}")
        if previous and main.is_enabled() and not previous.is_selected():
            status.perform(previous.select)


def inspect_process(tag, shared):
    if not re.fullmatch("[0-9a-f]{32}", tag):
        return 2
    with connection.Client(PIPE + tag, family="AF_PIPE") as stream:
        try:
            req = json.loads(stream.recv_bytes())
            with closing(AttachedStatus(base=BASE if shared else ROOT / "inventory-sessions" / tag)) as status:
                result = read_group(req["filename"], {e.casefold() for e in req["emails"]}, status, req.get("client"))
            reply = result
        except Exception as exc:
            reply = {"error": str(exc) if isinstance(exc, ValueError) else "心蓝分组读取失败 (%s, %s)" % (type(exc).__name__, [fr.lineno for fr in traceback.extract_tb(exc.__traceback__) if fr.filename==__file__])}
        stream.send_bytes(payload(reply))
    return 0


def is_worker_process(client_pid, launcher_pid):
    # Windows venv python.exe delegates to the base interpreter in a child process.
    if client_pid == launcher_pid:
        return True
    import ctypes
    from ctypes import wintypes as w
    class Entry(ctypes.Structure):
        _fields_ = [("size", w.DWORD), ("usage", w.DWORD), ("pid", w.DWORD),
                    ("heap", ctypes.c_size_t), ("module", w.DWORD), ("threads", w.DWORD),
                    ("parent", w.DWORD), ("priority", w.LONG), ("flags", w.DWORD),
                    ("name", w.WCHAR*260)]
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateToolhelp32Snapshot.restype = w.HANDLE
    kernel.Process32FirstW.argtypes = kernel.Process32NextW.argtypes = [w.HANDLE, ctypes.POINTER(Entry)]
    kernel.CloseHandle.argtypes = [w.HANDLE]
    snapshot = kernel.CreateToolhelp32Snapshot(2, 0)
    entry = Entry(size=ctypes.sizeof(Entry))
    try:
        ok = kernel.Process32FirstW(snapshot, ctypes.byref(entry))
        while ok:
            if entry.pid == client_pid:
                return entry.parent == launcher_pid and entry.name.lower() == "python.exe"
            ok = kernel.Process32NextW(snapshot, ctypes.byref(entry))
        return False
    finally:
        kernel.CloseHandle(snapshot)


def inspect_with_consent(req):
    import csv
    import win32api
    import win32event
    from win32com.shell import shell, shellcon
    from pywinauto import findwindows

    tag = uuid4().hex
    session = ROOT / "inventory-sessions" / tag
    current = read_json(BASE / "session.json", {})
    shared = bool(current and not (BASE / "end").exists() and Process(current['keeper_pid']).poll() is None)
    if shared:
        session = BASE
    else:
        begin(session, owner=os.getpid())
    try:
        with closing(AttachedStatus(base=session)) as status:
            if not findwindows.find_windows(title="心蓝邮箱批量管理助手", visible_only=False):
                last = read_json(ROOT / "last-xinlan-client.json", {}).get("client")
                executable = Path(os.environ.get("AUTOVINTED_XINLAN_EXE") or last or
                                  "D:/Program Files (x86)/BHData/BHMailer/BHMailer.exe")
                if not executable.is_file() or executable.name.lower() != "bhmailer.exe":
                    raise ValueError("找不到心蓝客户端")
                processes = subprocess.run(["tasklist.exe", "/FI", "IMAGENAME eq BHMailer.exe", "/FO","CSV","/NH"],
                    capture_output=True, timeout=10, creationflags=subprocess.CREATE_NO_WINDOW, check=True)
                if not any(row and row[0].casefold()=="bhmailer.exe" for row in csv.reader(processes.stdout.decode("mbcs").splitlines())):
                    status.perform(os.startfile, str(executable), cwd=str(executable.parent))
                deadline = time.monotonic() + 25
                while not findwindows.find_windows(title="心蓝邮箱批量管理助手", visible_only=False):
                    if time.monotonic() >= deadline:
                        raise ValueError("心蓝已启动，尚未显示主窗口")
                    status.wait(.3)
            # The client runs elevated on this workstation. The child can only read
            # this named pipe and report membership. It accepts only group names and addresses.
            with connection.Listener(PIPE + tag, family="AF_PIPE") as listener:
                proc = shell.ShellExecuteEx(fMask=shellcon.SEE_MASK_NOCLOSEPROCESS,
                    lpVerb="runas", lpFile=sys.executable, nShow=0,
                    lpParameters=subprocess.list2cmdline(["-I", str(Path(__file__).resolve()), "--inspect", tag, "shared" if shared else "private"]))
                try:
                    import concurrent.futures
                    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as executor:
                        ready = executor.submit(listener.accept)
                        try:
                            stream = ready.result(timeout=20)
                        except concurrent.futures.TimeoutError:
                            with connection.Client(PIPE + tag, family="AF_PIPE"):
                                pass
                            ready.result(timeout=2).close()
                            raise ValueError("心蓝核验进程未就绪")
                    with stream:
                        import ctypes
                        import win32process
                        client_pid = ctypes.c_ulong()
                        ok = ctypes.windll.kernel32.GetNamedPipeClientProcessId(
                            ctypes.c_void_p(stream.fileno()), ctypes.byref(client_pid))
                        if not ok or not is_worker_process(client_pid.value, win32process.GetProcessId(proc["hProcess"])):
                            raise ValueError("心蓝核验进程不匹配")
                        req["client"] = os.environ.get("AUTOVINTED_XINLAN_EXE")
                        stream.send_bytes(payload(req))
                        if not stream.poll(75 + 15 * len(req["emails"])):
                            raise ValueError("读取心蓝分组超时")
                        result = json.loads(stream.recv_bytes())
                        client = result.pop("client", None)
                        if client and not os.environ.get("AUTOVINTED_XINLAN_EXE") and Path(client).name.casefold()=="bhmailer.exe":
                            write_json(ROOT / "last-xinlan-client.json", {"client":client})
                        return result
                finally:
                    win32event.WaitForSingleObject(proc["hProcess"], 3000)
                    win32api.CloseHandle(proc["hProcess"])
    finally:
        if not shared:
            end(session)


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "--inspect" and sys.argv[3] in {"shared","private"}:
        sys.exit(inspect_process(sys.argv[2],sys.argv[3]=="shared"))
    try:
        result = inspect_with_consent(json.loads(sys.stdin.buffer.read()))
    except Exception as exc:
        result = {"error": str(exc) if isinstance(exc, ValueError) else "未能打开或核对心蓝 (%s, %s)" % (type(exc).__name__, [fr.lineno for fr in traceback.extract_tb(exc.__traceback__) if fr.filename==__file__])}
    sys.stdout.buffer.write(payload(result))
