import unittest
from contextlib import nullcontext
from types import SimpleNamespace
from unittest.mock import patch

from vinted_automation.wda_bootstrap import _restart_windows_tunnel_task
from vinted_automation.wda import WDAError


class TunnelRestartTests(unittest.TestCase):
    def test_waits_for_scheduler_before_running_new_instance(self):
        with patch('vinted_automation.wda_bootstrap.socket.create_connection',
                   side_effect=[nullcontext(), OSError()]), \
             patch('vinted_automation.wda_bootstrap.subprocess.run',
                   return_value=SimpleNamespace(returncode=0)) as run:
            self.assertTrue(_restart_windows_tunnel_task())
        commands = [call.args[0] for call in run.call_args_list]
        self.assertIn('/End', commands[1])
        self.assertIn('-Command', commands[2])
        self.assertIn('Get-ScheduledTask', commands[2][-1])
        self.assertIn('/Run', commands[3])

    def test_does_not_start_while_previous_instance_is_stopping(self):
        with patch('vinted_automation.wda_bootstrap.socket.create_connection',
                   side_effect=[nullcontext(), OSError()]), \
             patch('vinted_automation.wda_bootstrap.subprocess.run',
                   side_effect=[SimpleNamespace(returncode=0), SimpleNamespace(returncode=0),
                                SimpleNamespace(returncode=1)]) as run:
            with self.assertRaisesRegex(WDAError, 'did not stop'):
                _restart_windows_tunnel_task()
        self.assertFalse(any('/Run' in call.args[0] for call in run.call_args_list))
