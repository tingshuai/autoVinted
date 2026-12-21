import unittest
from unittest.mock import patch

from vinted_automation.ios_version_guard import assert_ios_version_unchanged


class IOSVersionGuardTests(unittest.TestCase):
    def test_accepts_unchanged_version(self):
        with patch("vinted_automation.ios_version_guard.read_ios_version", return_value="18.5"):
            self.assertEqual(assert_ios_version_unchanged("device", "18.5"), "18.5")

    def test_rejects_changed_version(self):
        with patch("vinted_automation.ios_version_guard.read_ios_version", return_value="18.6"):
            with self.assertRaisesRegex(RuntimeError, "version changed"):
                assert_ios_version_unchanged("device", "18.5")

    def test_does_not_mask_device_read_failure(self):
        with patch("vinted_automation.ios_version_guard.read_ios_version",
                   side_effect=RuntimeError("USB read failed")):
            with self.assertRaisesRegex(RuntimeError, "USB read failed"):
                assert_ios_version_unchanged("device", "18.5")


if __name__ == "__main__":
    unittest.main()
