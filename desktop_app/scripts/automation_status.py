"""Small non-interactive indicator for short lived desktop automation workers."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time


class AutomationStopped(Exception):
    pass


def write_json(path, value):
    temp = path.with_suffix('.tmp')
    temp.write_text(json.dumps(value, ensure_ascii=False), encoding='utf-8')
    os.replace(temp, path)


def read_json(path, default):
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return default


class AutomationStatus:
    def __init__(self, title='正在操控心蓝', directory=None):
        base = Path(directory or 'D:/CodexData/CodexDownloads/desktop-automation/status')
        base.mkdir(parents=True, exist_ok=True)
        self.folder = Path(tempfile.mkdtemp(prefix='run-', dir=base))
        self.state = self.folder / 'state.json'
        self.control = self.folder / 'control.json'
        self.title = title
        self.current = '准备操作'
        self.closed = False
        self.stopped = False
        write_json(self.state, {'title': title, 'step': self.current})
        self.process = subprocess.Popen(
            [sys.executable, str(Path(__file__).resolve()), str(self.folder), str(os.getpid())],
            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        deadline = time.monotonic() + 10
        while not (self.folder / 'ready').exists():
            if self.process.poll() is not None or time.monotonic() > deadline:
                self.close()
                raise RuntimeError('悬浮状态条启动失败，已阻止自动操作')
            time.sleep(.05)

    def step(self, text):
        self.current = text
        write_json(self.state, {'title': self.title, 'step': text})
        self.checkpoint()

    def checkpoint(self):
        while True:
            command = read_json(self.control, {}).get('action', 'run')
            if self.stopped or command == 'stop':
                self.stopped = True
                raise AutomationStopped('用户停止了桌面操作')
            if self.process.poll() is not None:
                raise AutomationStopped('状态条已关闭，已停止桌面操作')
            if command != 'pause':
                return
            time.sleep(.05)

    def wait(self, seconds):
        remaining = seconds
        while remaining > 0:
            self.checkpoint()
            interval = min(.05, remaining)
            time.sleep(interval)
            remaining -= interval
        self.checkpoint()

    def perform(self, operation, *args, **kwargs):
        self.checkpoint()
        return operation(*args, **kwargs)

    def close(self):
        if self.closed:
            return
        self.closed = True
        write_json(self.state, {'done': True})
        try:
            self.process.wait(timeout=3)
        except subprocess.TimeoutExpired:
            self.process.terminate()
            self.process.wait(timeout=3)

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()


def show(folder, parent_pid):
    import ctypes
    import tkinter as tk
    folder = Path(folder)
    root = tk.Tk()
    root.withdraw()
    root.overrideredirect(True)
    root.title('pywinauto 操控提示')
    root.configure(bg='#182535')
    label = tk.Label(root, text='pywinauto 正在操控电脑',
                     font=('Microsoft YaHei UI', 10), fg='white', bg='#182535')
    label.pack(padx=12, pady=4)
    root.update_idletasks()
    width, height = root.winfo_reqwidth(), root.winfo_reqheight()
    root.geometry(f'{width}x{height}+{max(0, (root.winfo_screenwidth()-width)//2)}+4')
    user = ctypes.windll.user32
    user.GetParent.argtypes = [ctypes.c_void_p]
    user.GetParent.restype = ctypes.c_void_p
    hwnd = user.GetParent(ctypes.c_void_p(root.winfo_id())) or root.winfo_id()
    get_style = user.GetWindowLongW
    get_style.argtypes = [ctypes.c_void_p, ctypes.c_int]
    get_style.restype = ctypes.c_long
    set_style = user.SetWindowLongW
    set_style.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_long]
    set_style.restype = ctypes.c_long
    # Layered + transparent passes mouse input through; no-activate preserves focus.
    flags = 0x80000 | 0x20 | 0x08000000 | 0x80
    set_style(ctypes.c_void_p(hwnd), -20, get_style(ctypes.c_void_p(hwnd), -20) | flags)
    user.SetLayeredWindowAttributes.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_ubyte, ctypes.c_ulong]
    user.SetLayeredWindowAttributes(ctypes.c_void_p(hwnd), 0, 240, 2)
    root.deiconify()
    user.SetWindowPos.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_uint]
    user.SetWindowPos(ctypes.c_void_p(hwnd), ctypes.c_void_p(-1), 0, 0, 0, 0, 0x1 | 0x2 | 0x10 | 0x40)
    root.update_idletasks()
    write_json(folder / 'ui.json', {'text': label.cget('text'), 'width': width,
               'height': height, 'x': root.winfo_x(), 'y': root.winfo_y(),
               'screen_width': root.winfo_screenwidth(), 'buttons': 0,
               'extended_style': get_style(ctypes.c_void_p(hwnd), -20), 'hwnd': hwnd})
    kernel = ctypes.windll.kernel32
    kernel.OpenProcess.restype = ctypes.c_void_p
    parent = kernel.OpenProcess(0x100000, False, parent_pid)
    if not parent:
        root.destroy()
        return

    def refresh():
        state = read_json(folder / 'state.json', {})
        if state.get('done') or kernel.WaitForSingleObject(ctypes.c_void_p(parent), 0) == 0:
            root.destroy()
            return
        root.after(75, refresh)

    root.update()
    (folder / 'ready').touch()
    root.after(75, refresh)
    try:
        root.mainloop()
    finally:
        kernel.CloseHandle(ctypes.c_void_p(parent))


if __name__ == '__main__':
    show(sys.argv[1], int(sys.argv[2]))
