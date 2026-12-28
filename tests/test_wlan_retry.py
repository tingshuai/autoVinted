import unittest
from unittest.mock import MagicMock, patch

from vinted_automation.actions import wlan
from vinted_automation.wda import WDAError


class WLANRetryTests(unittest.TestCase):
    def test_missed_touch_retries_only_while_switch_remains_on(self):
        client = MagicMock()
        with patch.object(wlan, '_switch', side_effect=['1', '1', '1']) as read, \
             patch.object(wlan, '_tap_switch') as tap, \
             patch.object(wlan, '_wait_switch', side_effect=[WDAError('missed touch'), None]) as wait:
            wlan.set_switch(client, '0')
        self.assertEqual(read.call_count, 3)
        self.assertEqual(tap.call_count, 2)
        self.assertEqual(wait.call_count, 2)

    def test_delayed_state_change_does_not_touch_again(self):
        client = MagicMock()
        with patch.object(wlan, '_switch', side_effect=['1', '0']), \
             patch.object(wlan, '_tap_switch') as tap, \
             patch.object(wlan, '_wait_switch', side_effect=WDAError('delayed read')):
            wlan.set_switch(client, '0')
        tap.assert_called_once_with(client)


if __name__ == '__main__':
    unittest.main()
