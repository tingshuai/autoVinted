"""Exercise the real install loop with a virtual clock and delayed inventory."""
from contextlib import ExitStack, contextmanager
import unittest
from unittest.mock import Mock, patch

from vinted_automation.actions import reinstall
from vinted_automation.wda import WDAError


class Recording:
    def __init__(self):
        self.steps = []
        self.evidence = {}

    @contextmanager
    def step(self, action, **kwargs):
        self.steps.append(action)
        yield len(self.steps)

    def record_evidence(self, step, evidence):
        self.evidence.setdefault(step, {}).update(evidence)


class ReinstallWaitTests(unittest.TestCase):
    def exercise(self, *, installed_at, source='<App/>', budget=None):
        clock = [0.0]
        record = Recording()
        client = Mock(appium_mode=True)
        client.source.return_value = source
        inventory = Mock(side_effect=lambda *a, **kw: clock[0] >= installed_at)
        with ExitStack() as stack:
            stack.enter_context(patch.object(reinstall.time, 'monotonic', side_effect=lambda: clock[0]))
            stack.enter_context(patch.object(reinstall.time, 'sleep', side_effect=lambda seconds: clock.__setitem__(0, clock[0] + seconds)))
            for name in ('_switch_session', '_ensure_wifi_enabled', '_ensure_proxy_disabled'):
                stack.enter_context(patch.object(reinstall, name))
            stack.enter_context(patch.object(reinstall, 'uninstall_app', return_value=True))
            stack.enter_context(patch.object(reinstall, 'app_is_installed', inventory))
            stack.enter_context(patch.object(reinstall, '_open_official_vinted_listing', return_value=('download_action_ready', 'get')))
            stack.enter_context(patch.object(reinstall.wlan, '_open_wlan', return_value='already_open'))
            stack.enter_context(patch.object(reinstall.wlan, '_switch', return_value='0'))
            try:
                result = reinstall.run(record, client, 'device', **({} if budget is None else {'app_wait': budget}))
                error = None
            except WDAError as exc:
                result, error = None, exc
        return record, client, clock[0], result, error

    def test_slow_download_passes_old_four_minute_limit_then_turns_wifi_off(self):
        record, client, elapsed, result, error = self.exercise(installed_at=420)
        self.assertIsNone(error)
        self.assertTrue(result['installed_after'])
        self.assertFalse(result['wifi_enabled'])
        self.assertGreaterEqual(elapsed, 420)
        client.click.assert_called_once_with('get')
        self.assertIn('Verify Vinted remains installed with Wi-Fi off', record.steps)
        reports = [v for v in record.evidence.values() if 'remaining_seconds' in v]
        self.assertTrue(any(v['elapsed_seconds'] > 240 for v in reports))

    def test_never_installed_stops_at_bound_without_wifi_shutdown_or_redownload(self):
        record, client, elapsed, result, error = self.exercise(installed_at=float('inf'), budget=90)
        self.assertIsNone(result)
        self.assertIn('after 90 seconds', str(error))
        self.assertIn('may still be in progress', str(error))
        self.assertLess(elapsed, 92)
        client.click.assert_called_once_with('get')
        self.assertNotIn('Turn Wi-Fi off after Vinted download', record.steps)
        self.assertTrue(any(v.get('installed_in_full_inventory') is False and
                            v.get('store_download_cancelled') is False for v in record.evidence.values()))

    def test_store_error_still_fails_immediately(self):
        record, _, elapsed, result, error = self.exercise(
            installed_at=float('inf'), source='<App label="Unable to download app"/>')
        self.assertIsNone(result)
        self.assertIn('connection or download error', str(error))
        self.assertLess(elapsed, 5)
        self.assertNotIn('Turn Wi-Fi off after Vinted download', record.steps)

    def test_inventory_at_deadline_wins_over_timeout(self):
        _, _, elapsed, result, error = self.exercise(installed_at=90, budget=90)
        self.assertIsNone(error)
        self.assertTrue(result['installed_after'])
        self.assertEqual(elapsed, 90)


if __name__ == '__main__':
    unittest.main()
