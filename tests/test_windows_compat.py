import os
import unittest
from unittest.mock import patch

from vinted_automation import clipboard
from vinted_automation.paths import codex_data_dir, codex_downloads_dir


class WindowsCompatibilityTests(unittest.TestCase):
    def test_codex_data_defaults_to_d_drive_on_windows(self):
        with patch.dict(os.environ, {}, clear=True), patch("os.name", "nt"):
            self.assertEqual(str(codex_data_dir()), r"D:\CodexData")
            self.assertEqual(str(codex_downloads_dir()), r"D:\CodexData\CodexDownloads")

    def test_clipboard_copy_uses_windows_clip_without_logging_value(self):
        with patch("vinted_automation.clipboard.os.name", "nt"), \
             patch("vinted_automation.clipboard.subprocess.run") as run:
            clipboard.copy_text("NewPass!8")
        run.assert_called_once_with(["clip.exe"], input=b"NewPass!8", check=True)

    def test_clipboard_paste_reads_raw_windows_text(self):
        class Result:
            stdout = "AD-1042\r\n".encode("utf-8")
        with patch("vinted_automation.clipboard.os.name", "nt"), \
             patch("vinted_automation.clipboard.subprocess.run", return_value=Result()) as run:
            self.assertEqual(clipboard.paste_text(), "AD-1042")
        run.assert_called_once_with(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", "Get-Clipboard -Raw"],
            capture_output=True, check=True, timeout=10,
        )


if __name__ == "__main__":
    unittest.main()
