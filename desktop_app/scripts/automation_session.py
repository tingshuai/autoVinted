"""Keep the indicator alive across worker exits and inter-step waits."""
import ctypes
from ctypes import wintypes as w
import json
import os
from pathlib import Path
import subprocess
import sys
import time

from automation_status import AutomationStatus, AutomationStopped, read_json, write_json

BASE = Path('D:/CodexData/CodexDownloads/desktop-automation/status-session')


class Process:
    def __init__(self, pid):
        self.kernel = ctypes.WinDLL('kernel32', use_last_error=True)
        self.kernel.OpenProcess.restype = w.HANDLE
        self.kernel.WaitForSingleObject.argtypes = [w.HANDLE, w.DWORD]
        self.kernel.CloseHandle.argtypes = [w.HANDLE]
        self.handle = self.kernel.OpenProcess(0x100000, False, int(pid))

    def poll(self):
        return None if self.handle and self.kernel.WaitForSingleObject(self.handle, 0) == 258 else 0

    def __del__(self):
        if self.handle:
            self.kernel.CloseHandle(self.handle)


def owner_pid():
    class Entry(ctypes.Structure):
        _fields_ = [('size', w.DWORD), ('usage', w.DWORD), ('pid', w.DWORD),
                    ('heap', ctypes.c_size_t), ('module', w.DWORD), ('threads', w.DWORD),
                    ('parent', w.DWORD), ('priority', w.LONG), ('flags', w.DWORD),
                    ('name', w.WCHAR * 260)]
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.CreateToolhelp32Snapshot.restype = w.HANDLE
    kernel.Process32FirstW.argtypes = [w.HANDLE, ctypes.POINTER(Entry)]
    kernel.Process32NextW.argtypes = [w.HANDLE, ctypes.POINTER(Entry)]
    kernel.CloseHandle.argtypes = [w.HANDLE]
    snapshot = kernel.CreateToolhelp32Snapshot(2, 0)
    entry = Entry(size=ctypes.sizeof(Entry))
    processes = {}
    ok = kernel.Process32FirstW(snapshot, ctypes.byref(entry))
    while ok:
        processes[entry.pid] = (entry.parent, entry.name.lower())
        ok = kernel.Process32NextW(snapshot, ctypes.byref(entry))
    kernel.CloseHandle(snapshot)
    pid = os.getpid()
    seen = set()
    while pid in processes and pid not in seen:
        seen.add(pid)
        parent, name = processes[pid]
        if name == 'codex.exe':
            return pid
        pid = parent
    raise RuntimeError('无法识别本轮 Codex 任务进程，已阻止启动无人管理的提示会话')


def begin(base=BASE, owner=None):
    base = Path(base)
    base.mkdir(parents=True, exist_ok=True)
    current = read_json(base / 'session.json', {})
    if current and Process(current['keeper_pid']).poll() is None:
        if (base / 'end').exists():
            raise RuntimeError('上轮操控会话正在结束，请等待退出')
        return current
    (base / 'end').unlink(missing_ok=True)
    (base / 'session.json').unlink(missing_ok=True)
    subprocess.Popen([sys.executable, str(Path(__file__).resolve()), 'serve', str(base),
                      str(owner if owner is not None else owner_pid())],
                     creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    deadline = time.monotonic() + 12
    while time.monotonic() < deadline:
        info = read_json(base / 'session.json', {})
        if info and Process(info['keeper_pid']).poll() is None:
            return info
        time.sleep(.05)
    (base / 'end').touch()
    raise RuntimeError('本轮操控提示启动失败，已阻止操控')


class AttachedStatus(AutomationStatus):
    def __init__(self, base=BASE):
        self.base = Path(base)
        info = read_json(self.base / 'session.json', {})
        if not info or (self.base / 'end').exists():
            raise AutomationStopped('未启动整轮操控提示会话')
        self.process = Process(info['ui_pid'])
        self.keeper = Process(info['keeper_pid'])
        self.folder = Path(info['folder'])
        self.state = self.folder / 'state.json'
        self.control = self.folder / 'control.json'
        self.title = 'pywinauto 正在操控电脑'
        self.current = '等待下一步'
        self.closed = False
        self.stopped = False
        # A live worker prevents end-session from hiding the indicator early.
        (self.base / 'workers').mkdir(exist_ok=True)
        self.claim = self.base / 'workers' / str(os.getpid())
        self.claim.touch()
        try:
            self.checkpoint()
        except BaseException:
            self.claim.unlink(missing_ok=True)
            raise

    def checkpoint(self):
        if self.keeper.poll() is not None or (self.base / 'end').exists():
            raise AutomationStopped('整轮操控已结束或已请求停止')
        return super().checkpoint()

    def close(self):
        if not self.closed:
            self.closed = True
            self.claim.unlink(missing_ok=True)
        # Worker completion deliberately does not close the session indicator.


def end(base=BASE):
    base = Path(base)
    info = read_json(base / 'session.json', {})
    if not info:
        return
    (base / 'end').touch()
    keeper = Process(info['keeper_pid'])
    deadline = time.monotonic() + 15
    while keeper.poll() is None:
        if time.monotonic() > deadline:
            raise RuntimeError('仍有操控步骤未退出，提示继续显示；不能宣告鼠标已释放')
        time.sleep(.05)


def serve(base, owner):
    base = Path(base)
    parent = Process(owner)
    with AutomationStatus(directory=base / 'windows') as status:
        write_json(base / 'session.json', {'keeper_pid': os.getpid(),
                   'ui_pid': status.process.pid, 'owner_pid': owner, 'folder': str(status.folder)})
        while True:
            if parent.poll() is not None:
                (base / 'end').touch()
            alive_workers = []
            for claim in (base / 'workers').glob('*'):
                if Process(int(claim.name)).poll() is None:
                    alive_workers.append(claim)
                else:
                    claim.unlink(missing_ok=True)
            if ((base / 'end').exists() or parent.poll() is not None) and not alive_workers:
                return
            status.checkpoint()
            time.sleep(.1)


if __name__ == '__main__':
    command = sys.argv[1]
    if command == 'serve':
        serve(sys.argv[2], int(sys.argv[3]))
    elif command == 'begin':
        print(json.dumps(begin(), ensure_ascii=False))
    elif command == 'end':
        end()
