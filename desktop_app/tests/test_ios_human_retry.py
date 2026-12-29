import sys
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase,main
from unittest.mock import MagicMock,patch
from contextlib import ExitStack
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'ios_automation'))
from vinted_automation.actions import slider_challenge as slider,human_verification as human

class RetryPolicy(TestCase):
    def run_slider(self,cleared_at=None,blocked=False):
        client=MagicMock();reports=[]
        geometry=SimpleNamespace(handle=(10,20),release=(200,20),gap_ratio=None,puzzle_variance=1)
        with ExitStack() as stack:
            stack.enter_context(patch.object(slider,'_screenshot',return_value=(None,{'width':390,'height':844})))
            stack.enter_context(patch.object(slider,'locate_slider',return_value=geometry))
            stack.enter_context(patch.object(slider,'_note_slider_source',return_value={}))
            stack.enter_context(patch.object(slider.time,'sleep'))
            stack.enter_context(patch.object(slider,'_tap_reload'))
            stack.enter_context(patch.object(slider,'_session_blocked',return_value=blocked))
            visible=lambda _:not cleared_at or client.drag.call_count<cleared_at
            stack.enter_context(patch.object(slider,'slider_visible',side_effect=visible))
            stack.enter_context(patch.object(slider,'_challenge_page_visible',side_effect=visible))
            result=slider.solve_slider(client,on_attempt=reports.append)
        return client,result,reports
    def test_first_attempt_plus_five_actual_retries_and_elapsed_time(self):
        client,result,reports=self.run_slider()
        self.assertEqual(client.drag.call_count,6);self.assertEqual(result['retries'],5)
        self.assertFalse(result['cleared']);self.assertEqual(result['reason'],'slider_still_visible')
        self.assertEqual([r['attempts'] for r in reports],list(range(1,7)))
        self.assertTrue(all(r['drag_steps']==48 and r['drag_elapsed_ms']>=0 for r in reports))
    def test_success_ends_without_padding_the_attempt_count(self):
        client,result,reports=self.run_slider(cleared_at=2)
        self.assertEqual(client.drag.call_count,2);self.assertTrue(result['cleared']);self.assertEqual(len(reports),2)
    def test_explicit_session_block_stops_and_preserves_actual_count(self):
        client,result,reports=self.run_slider(blocked=True)
        self.assertEqual(client.drag.call_count,1);self.assertEqual(result['reason'],'session_blocked')
        self.assertEqual(result['retries'],0);self.assertEqual(len(reports),1)
    def test_windows_dispatch_uses_six_attempts_and_returns_failure_without_a_holder_action(self):
        with patch.object(human,'challenge_visible',return_value=True),patch.object(human,'solve_slider',return_value={'cleared':False,'attempts':6,'reason':'slider_still_visible'}) as solve:
            result=human.resolve_human_verification(MagicMock())
        self.assertEqual(solve.call_args.kwargs['attempts'],6)
        self.assertEqual(result['reason'],'slider_still_visible')

if __name__=='__main__':main()
