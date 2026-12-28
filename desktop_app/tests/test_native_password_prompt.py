"""Run with the packaged Windows Python to exercise the native prompt helper."""
from concurrent.futures import Future
import importlib.util
from pathlib import Path
import os
import tempfile
import time
import unittest
from unittest.mock import Mock, patch
import win32con
import win32gui


script = Path(__file__).resolve().parents[1] / "scripts" / "dismiss-password-prompt.py"
spec = importlib.util.spec_from_file_location("native_prompt", script)
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)


class PasswordPromptTest(unittest.TestCase):
    def setUp(self):
        self.window = Mock()
        self.button = Mock()
        self.visible = True
        self.button.invoke.side_effect = lambda: setattr(self, "visible", False)
        self.directory = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.dict(os.environ, VINTED_SCENARIO_SCREENSHOT_DIR=self.directory))
        desktop = self.enterContext(patch.object(helper, "background_desktop"))
        desktop.return_value.children.return_value = [self.window]
        self.frame = Future()
        self.enterContext(patch.object(helper, "begin_evidence", return_value=self.frame))
        self.matches = {"17": [Mock()], "Never": [self.button]}
        self.enterContext(patch.object(helper, "native_controls", side_effect=self.controls))

    def controls(self, window, title, **filters):
        self.assertIs(window, self.window)
        if title == "Save password?":
            return [Mock()] if self.visible else []
        return self.matches.get(title, [])

    def test_unfinished_capture_never_blocks_invoke(self):
        result = helper.dismiss(200, "17")
        self.button.invoke.assert_called_once()
        self.assertTrue(result["handled"])
        self.assertTrue(result["screenshotUnavailable"])

    def test_failed_image_write_keeps_click_result(self):
        image = Mock()
        image.save.side_effect = OSError("disk full")
        self.frame.set_result(image)
        result = helper.dismiss(200, "17")
        self.assertTrue(result["handled"])
        self.assertEqual(result["screenshotFailure"], "disk full")
        self.assertEqual(list(Path(self.directory).iterdir()), [])

    def test_wrong_window_or_ambiguous_never_is_skipped(self):
        self.assertFalse(helper.dismiss(200, "18")["handled"])
        self.matches["Never"].append(Mock())
        self.assertFalse(helper.dismiss(200, "17")["handled"])
        self.button.invoke.assert_not_called()

    def test_chinese_never_is_invoked_only_inside_the_bound_native_bubble(self):
        pane = Mock(handle=42)
        pane.element_info.control_type = "Pane"
        pane.element_info.class_name = "Chrome_WidgetWin_1"
        no_thanks = Mock()
        self.frame.set_exception(OSError("capture failed"))

        def scoped(window, title, **filters):
            if window is self.window:
                if title == "17":
                    return [Mock()]
                if title == "要保存密码吗？" and self.visible:
                    return [pane]
            if window is pane:
                return {"一律不": [self.button], "不用了": [no_thanks]}.get(title, [])
            return []

        with patch.object(helper, "native_controls", side_effect=scoped):
            result = helper.dismiss(200, "17")
        self.assertTrue(result["handled"])
        self.assertEqual(result["buttonLabel"], "一律不")
        self.assertEqual(result["screenshotFailure"], "capture failed")
        self.button.invoke.assert_called_once()
        no_thanks.invoke.assert_not_called()


class WindowCaptureTest(unittest.TestCase):
    def test_background_surface_can_be_saved_and_opened(self):
        from PIL import Image
        hwnd = win32gui.CreateWindowEx(
            win32con.WS_EX_NOACTIVATE | win32con.WS_EX_TOOLWINDOW, "STATIC", "Capture test",
            win32con.WS_POPUP | win32con.WS_BORDER, 0, 0, 180, 60, 0, 0, 0, None)
        self.addCleanup(win32gui.DestroyWindow, hwnd)
        win32gui.SetWindowPos(hwnd, win32con.HWND_BOTTOM, 0, 0, 180, 60,
                              win32con.SWP_SHOWWINDOW | win32con.SWP_NOACTIVATE)
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "prompt.png"
            frame = helper.begin_evidence(hwnd, hwnd, os.getpid(), target)
            deadline = time.monotonic() + 3
            while not frame.done() and time.monotonic() < deadline:
                win32gui.PumpWaitingMessages()
                time.sleep(0.01)
            frame.result(timeout=0)
            receipt = helper.finish_evidence(target, frame)
            with Image.open(receipt["screenshot"]) as opened:
                opened.load()
                self.assertGreater(opened.width, opened.height)
                self.assertTrue(any(low < high for low, high in opened.getextrema()))
        self.assertNotEqual(hwnd, win32gui.GetForegroundWindow())


if __name__ == "__main__":
    unittest.main()
