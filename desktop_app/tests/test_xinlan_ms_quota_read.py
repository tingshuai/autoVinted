"""Isolated layouts; never reads a real credential or changes a control."""
import hashlib
import ctypes
import importlib.util
from pathlib import Path
import sys
import unittest

path = Path(__file__).resolve().parents[1] / 'scripts' / 'xinlan-ms-quota-read.py'
spec = importlib.util.spec_from_file_location('xinlan_ms_quota_read', path)
reader = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = reader
spec.loader.exec_module(reader)
Control = reader.Control


def fixture():
    controls = [
        Control(1, 100, 'static', (10, 80, 90, 92), '*本插件用于MS账号的以下操作'),
        Control(2, 100, 'static', (10, 20, 55, 32), '总次数：'),
        Control(3, 100, 'edit', (70, 17, 150, 37)),
        Control(4, 100, 'static', (170, 20, 225, 32), '剩余次数：'),
        Control(5, 100, 'edit', (235, 17, 310, 37)),
        Control(6, 100, 'button', (70, 50, 120, 68), '启用'),
        Control(7, 100, 'edit', (70, -10, 310, 8)),  # Unrelated expiry field.
        Control(10, 200, 'static', (10, 20, 55, 32), '总次数：'),
        Control(11, 200, 'edit', (60, 17, 150, 37)),  # Hidden HTTP quota.
        Control(12, 200, 'static', (170, 20, 225, 32), '剩余次数：'),
        Control(13, 200, 'edit', (230, 17, 310, 37)),
        Control(14, 200, 'static', (10, 90, 55, 102), '授权ID：'),
        Control(15, 200, 'edit', (70, 87, 190, 107)),
        Control(16, 200, 'static', (10, 120, 55, 132), 'API Key：'),
        Control(17, 200, 'edit', (70, 117, 310, 137)),  # Must never be read.
        Control(18, 200, 'static', (10, 160, 310, 190), '*本插件实现第三方程序通过HTTP接口获取本程序的邮箱和邮件。'),
        Control(20, 300, 'static', (10, 90, 55, 102), '授权 ID：'),  # Other hidden plugin.
        Control(21, 300, 'edit', (60, 87, 190, 107)),
        Control(22, 300, 'static', (10, 120, 55, 132), 'API Key'),
        Control(23, 300, 'static', (10, 160, 310, 190), '推荐留空不指定，使用本程序的API插件'),
    ]
    values = {3: '30', 5: '0', 7: 'irrelevant expiry', 11: '300', 13: '158',
              15: '123456789', 17: 'must-not-be-read-api-key'}
    reads = []

    def read(control):
        reads.append(control.handle)
        if control.handle in {7, 11, 13, 17, 21}:
            raise AssertionError('A hidden or credential Edit was scanned')
        return values[control.handle]

    return controls, values, reads, read


class QuotaLayoutTests(unittest.TestCase):
    def test_actual_wm_gettext_content_is_used_instead_of_a_cached_caption(self):
        calls = []
        def send(handle, message, capacity, buffer_address, flags, timeout, copied):
            calls.append((handle, message, flags, timeout))
            actual = '0'
            output = ctypes.cast(buffer_address, ctypes.POINTER(ctypes.c_wchar))
            for index, char in enumerate(actual + '\0'):
                output[index] = char
            ctypes.cast(copied, ctypes.POINTER(ctypes.c_size_t))[0] = len(actual)
            return 1
        self.assertEqual(reader.timed_edit_text(40042672, send), '0')
        self.assertEqual(calls, [(40042672, 0x000D, 0x0023, 1500)])

    def test_a_timed_out_or_incomplete_edit_read_cannot_become_a_zero_value(self):
        with self.assertRaises(reader.Unavailable):
            reader.timed_edit_text(1, lambda *args: 0)
        def incomplete(*args):
            ctypes.cast(args[-1], ctypes.POINTER(ctypes.c_size_t))[0] = 1
            return 1
        with self.assertRaises(reader.Unavailable):
            reader.timed_edit_text(1, incomplete)

    def test_ms_parent_isolated_from_hidden_http_counters_and_uid_is_hashed_only(self):
        controls, _, reads, read = fixture()
        result = reader.inspect_layout(controls, read, lambda control: None)
        self.assertEqual((result['total'], result['remaining']), (30, 0))
        self.assertIsNone(result['enabled'])
        self.assertEqual(result['uidHash'], hashlib.sha256(b'123456789').hexdigest())
        self.assertEqual(reads, [3, 5, 3, 5, 15])
        self.assertNotIn('123456789', str(result)); self.assertNotIn('api-key', str(result))

    def test_missing_ms_counter_cannot_be_replaced_by_same_named_hidden_panel(self):
        controls, _, reads, read = fixture()
        controls = [c for c in controls if c.handle != 4]
        with self.assertRaises(reader.Unavailable):
            reader.inspect_layout(controls, read, lambda control: True)
        self.assertEqual(reads, [])

    def test_multiple_ms_parents_or_equal_distance_edits_are_ambiguous(self):
        for extra in [Control(30, 300, 'static', (0, 0, 20, 20), '本插件用于MS账号'),
                      Control(31, 100, 'edit', (70, 17, 150, 37))]:
            controls, _, reads, read = fixture(); controls.append(extra)
            with self.assertRaises(reader.Unavailable):
                reader.inspect_layout(controls, read, lambda control: True)
            self.assertEqual(reads, [])

    def test_uid_requires_its_exact_label_and_its_own_api_container(self):
        for change in ['wrong-label', 'missing-api-label', 'second-uid-label']:
            controls, _, reads, read = fixture()
            if change == 'wrong-label':
                controls = [Control(c.handle,c.parent,c.kind,c.rect,'用户ID：') if c.handle == 14 else c for c in controls]
            elif change == 'missing-api-label':
                controls = [c for c in controls if c.handle != 16]
            else:
                controls.append(Control(33, 200, 'static', (10, 90, 55, 102), '授权ID：'))
            with self.assertRaises(reader.Unavailable):
                reader.inspect_layout(controls, read, lambda control: True)
            self.assertEqual(reads, [])

    def test_unreadable_or_changing_numbers_do_not_become_zero(self):
        for value in ['', 'unavailable', '-1', '31']:
            controls, values, _, read = fixture(); values[5] = value
            with self.assertRaises(reader.Unavailable):
                reader.inspect_layout(controls, read, lambda control: True)
        controls, values, _, read = fixture()
        calls = [0]
        def changing(control):
            calls[0] += 1
            return '1' if control.handle == 5 and calls[0] > 2 else read(control)
        with self.assertRaises(reader.Unavailable):
            reader.inspect_layout(controls, changing, lambda control: True)

    def test_non_digit_uid_is_unavailable_and_enable_read_preserves_true_false_unknown(self):
        for state in [True, False, None]:
            controls, _, _, read = fixture()
            self.assertIs(reader.inspect_layout(controls, read, lambda control: state)['enabled'], state)
        controls, values, _, read = fixture(); values[15] = 'not-an-authorized-uid'
        with self.assertRaises(reader.Unavailable):
            reader.inspect_layout(controls, read, lambda control: True)


if __name__ == '__main__':
    unittest.main()
