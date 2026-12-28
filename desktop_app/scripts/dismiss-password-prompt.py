"""Dismiss the native password prompt in a verified account window using UI Automation."""
import argparse
from concurrent.futures import Future, wait
from contextlib import ExitStack
import ctypes
from ctypes import wintypes
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import time

import comtypes
from pywinauto.controls.uiawrapper import UIAWrapper
from pywinauto.uia_defines import IUIA
from pywinauto.uia_element_info import UIAElementInfo
import win32gui
import win32process


PROMPTS = (("Save password?", "Never"), ("要保存密码吗？", "一律不"))


def background_desktop():
    # Invoke normally focuses the target first. All actionable elements must
    # come from the client on which automatic focus was explicitly disabled.
    api = IUIA().ui_automation_client
    client = comtypes.CoCreateInstance(api.CUIAutomation8._reg_clsid_, interface=api.IUIAutomation2)
    client.AutoSetFocus = False
    if client.AutoSetFocus:
        raise RuntimeError("Could not disable UI Automation automatic focus")
    return UIAWrapper(UIAElementInfo(client.GetRootElement()))


def native_controls(window, title, **filters):
    """Exclude matches supplied by web content in the same browser window."""
    matches = []
    for control in window.descendants(title=title, **filters):
        ancestor = control
        while ancestor is not None and ancestor != window:
            if ancestor.element_info.control_type == "Document":
                break
            ancestor = ancestor.parent()
        if ancestor == window and control.is_visible():
            matches.append(control)
    return matches


def print_surface(hwnd, pid):
    """Read the specified HWND's own pixels; never copy the desktop."""
    from PIL import Image

    if win32process.GetWindowThreadProcessId(hwnd)[1] != pid or not win32gui.IsWindowVisible(hwnd):
        raise ValueError("Native surface is no longer visible in the bound process")
    left, top, right, bottom = win32gui.GetWindowRect(hwnd)
    width, height = right - left, bottom - top
    if width <= 0 or height <= 0 or width * height > 40_000_000:
        raise ValueError("Invalid native surface dimensions")
    with ExitStack() as cleanup:
        dc = win32gui.GetWindowDC(hwnd)
        cleanup.callback(win32gui.ReleaseDC, hwnd, dc)
        memory_dc = win32gui.CreateCompatibleDC(dc)
        cleanup.callback(win32gui.DeleteDC, memory_dc)
        bitmap = win32gui.CreateCompatibleBitmap(dc, width, height)
        cleanup.callback(win32gui.DeleteObject, bitmap)
        previous = win32gui.SelectObject(memory_dc, bitmap)
        cleanup.callback(win32gui.SelectObject, memory_dc, previous)
        if not ctypes.windll.user32.PrintWindow(wintypes.HWND(hwnd), wintypes.HDC(memory_dc), 2):
            raise OSError("PrintWindow failed")
        info = win32gui.GetObject(bitmap)
        mode = {32: "BGRX", 24: "BGR"}.get(info.bmBitsPixel)
        if mode is None:
            raise ValueError("Unsupported native bitmap format")
        size = info.bmWidthBytes * height
        pixels = ctypes.create_string_buffer(size)
        if ctypes.windll.gdi32.GetBitmapBits(wintypes.HBITMAP(int(bitmap)), size, pixels) != size:
            raise OSError("Incomplete native bitmap")
        image = Image.frombytes("RGB", (width, height), pixels.raw, "raw", mode, info.bmWidthBytes, 1)
    if all(low == high for low, high in image.getextrema()):
        raise ValueError("Native capture returned a blank surface")
    return image, (left, top, right, bottom)


def begin_evidence(hwnd, popup_hwnd, pid, target):
    # PrintWindow can block inside the browser. Keep it off the action thread.
    frame = Future()

    def observe():
        try:
            if target.is_file():
                frame.set_result(None)
                return
            if win32gui.IsIconic(hwnd):
                raise ValueError("Bound window is minimized")
            # Chromium exposes the bubble as a separate HWND. Capture it as
            # well as the browser frame, in the same physical pixel coordinates.
            ctypes.windll.user32.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))
            image, rect = print_surface(hwnd, pid)
            if popup_hwnd and popup_hwnd != hwnd:
                bubble, bounds = print_surface(popup_hwnd, pid)
                from PIL import Image
                left, top = min(rect[0], bounds[0]), min(rect[1], bounds[1])
                width, height = max(rect[2], bounds[2]) - left, max(rect[3], bounds[3]) - top
                if width * height > 40_000_000:
                    raise ValueError("Invalid combined window bounds")
                canvas = Image.new("RGB", (width, height))
                canvas.paste(image, (rect[0] - left, rect[1] - top))
                canvas.paste(bubble, (bounds[0] - left, bounds[1] - top))
                image = canvas
            frame.set_result(image)
        except Exception as error:
            frame.set_exception(error)

    threading.Thread(target=observe, daemon=True).start()
    return frame


def finish_evidence(target, frame):
    try:
        if target.is_file():
            return {"screenshot": str(target), "reused": True}
        if frame is None:
            raise ValueError("No verified pre-click frame available")
        image = frame.result()
        if image is None:
            raise ValueError("Previous evidence is no longer available")
        target.parent.mkdir(parents=True, exist_ok=True)
        # Windows rename publishes a complete PNG and never overwrites a winner.
        with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as temp:
            temp_path = Path(temp.name)
        try:
            image.save(temp_path, format="PNG")
            try:
                temp_path.rename(target)
            except FileExistsError:
                return {"screenshot": str(target), "reused": True}
        finally:
            temp_path.unlink(missing_ok=True)
        return {"screenshot": str(target), "reused": False}
    except Exception as error:
        return {"screenshotUnavailable": True, "screenshotFailure": str(error)}


def dismiss(pid, seq):
    matches = [w for w in background_desktop().children(process=pid)
               if w.is_visible() and len(native_controls(w, seq, control_type="Button")) == 1]
    if len(matches) != 1:
        return {"handled": False, "reason": "Bound window not uniquely visible"}
    window = matches[0]
    prompts = []
    for title, button_name in PROMPTS:
        labels = native_controls(window, title)
        if labels:
            panels = [item for item in labels if item.element_info.control_type == "Pane"
                      and item.element_info.class_name == "Chrome_WidgetWin_1" and item.handle]
            if len(panels) > 1:
                return {"detected": True, "handled": False, "reason": "Ambiguous native password prompt"}
            prompts.append((title, button_name, panels[0] if panels else window))
    if not prompts:
        return {"handled": False, "reason": "No save-password prompt"}
    if len(prompts) != 1:
        return {"detected": True, "handled": False, "reason": "Ambiguous native password prompt"}
    title, button_name, scope = prompts[0]

    receipt = {"detected": True, "handled": False, "window_seq": seq}
    directory = os.environ.get("VINTED_SCENARIO_SCREENSHOT_DIR",
                               "D:/CodexData/CodexDownloads/vinted-test-evidence/registration-scenarios")
    target = Path(directory) / "password-save-bubble.png"
    frame = None
    try:
        frame = begin_evidence(window.handle, scope.handle, pid, target)
    except Exception as error:
        receipt.update(screenshotUnavailable=True, screenshotFailure=str(error))

    try:
        # Give the first clean frame a bounded opportunity to arrive while the
        # prompt is present. A missing/slow/failing image cannot veto Invoke.
        if frame is not None:
            wait([frame], timeout=0.35)
        buttons = native_controls(scope, button_name, control_type="Button")
        if len(buttons) != 1 or not buttons[0].is_enabled():
            receipt["reason"] = "Never button not uniquely available"
        else:
            if frame is not None and not frame.done():
                frame = None
            buttons[0].invoke()
            receipt["button"] = "Never"
            receipt["buttonLabel"] = button_name
            deadline = time.monotonic() + 1
            while native_controls(window, title):
                if time.monotonic() >= deadline:
                    receipt["reason"] = "Prompt still visible after Never"
                    break
                time.sleep(0.05)
            else:
                receipt["handled"] = True
    except Exception as error:
        receipt["reason"] = f"{type(error).__name__}: {error}"
    if "screenshotFailure" not in receipt:
        receipt.update(finish_evidence(target, frame if frame is not None and frame.done() else None))
    return receipt


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("--pid", type=int, required=True)
    parser.add_argument("--window-seq", required=True)
    args = parser.parse_args()
    if args.pid <= 0 or not args.window_seq.isdigit():
        parser.error("Invalid bound window")
    try:
        print(json.dumps(dismiss(args.pid, args.window_seq), ensure_ascii=False))
    except Exception as error:
        print(json.dumps({"handled": False, "reason": f"{type(error).__name__}: {error}"}))
        sys.exit(1)
