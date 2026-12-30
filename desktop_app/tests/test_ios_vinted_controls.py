"""Synthetic image checks are separate from actual device scene evidence."""
import sys
import base64
import io
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase, main
from unittest.mock import patch
from PIL import Image, ImageDraw
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'ios_automation'))
from vinted_automation.actions.vinted_controls import checkbox_point,check_registration_box
from vinted_automation.wda import WDAError
from vinted_automation.actions import vinted_controls as controls

class LegacyCheckbox(TestCase):
    def test_legacy_native_other_ban_heading_is_model_gated_and_requires_real_actions(self):
        import xml.etree.ElementTree as ET
        from vinted_automation.actions.account_review import has_visible_ban_notice
        from vinted_automation.device_routes import resolve_device_route
        root=ET.fromstring('<App><XCUIElementTypeOther name="banned_account_title" label="Your account is blocked" visible="true"/><XCUIElementTypeButton name="banned_account_logout" visible="true"/><XCUIElementTypeButton name="banned_account_action_inbox" visible="true"/></App>')
        self.assertTrue(has_visible_ban_notice(root,resolve_device_route('iPhone13,2','16.6')))
        self.assertFalse(has_visible_ban_notice(root,resolve_device_route('iPhone12,1','18.5')))
        self.assertFalse(has_visible_ban_notice(root))
        root.remove(root[-1]);self.assertFalse(has_visible_ban_notice(root,resolve_device_route('iPhone13,2','16.6')))
    def test_post_email_ban_stops_immediately_without_requesting_holder_action(self):
        from contextlib import contextmanager
        from vinted_automation.actions import google_signup
        from vinted_automation.desktop_account import active_account
        class Run:
            run_id='synthetic'
            @contextmanager
            def step(self,*args,**kwargs):yield 'ban-step'
            def record_evidence(self,*args):pass
        client=SimpleNamespace(source=lambda:'<App><XCUIElementTypeStaticText name="Your account is blocked" visible="true"/></App>')
        from vinted_automation.actions.errors import AccountBannedCompletion
        calls=[];binding=SimpleNamespace(request=lambda method,payload:(calls.append((method,payload)),{'saved':True,'shop_status':'已封禁'})[1])
        token=active_account.set(binding)
        try:
            with self.assertRaises(AccountBannedCompletion) as stopped:
                google_signup._wait_for_post_email_phone_gate(Run(),client,action_id='offline')
        finally:active_account.reset(token)
        self.assertEqual(calls,[('account-banned',{'runId':'synthetic','stepId':'ban-step'})])
        self.assertEqual(stopped.exception.account_status,'已封禁')

    def test_saved_ban_is_a_passed_flow_with_explicitly_unverified_phone_and_email_outcomes(self):
        from contextlib import contextmanager
        from vinted_automation.actions.errors import AccountBannedCompletion
        from vinted_automation import runner
        class Run:
            run_id='synthetic'
            @contextmanager
            def step(self,*args,**kwargs):yield 'synthetic-step'
            def record_evidence(self,sid,value):self.evidence=value
            def finish(self,status,**kwargs):self.finished=(status,kwargs)
        run=Run();outcome=AccountBannedCompletion({'saved':True,'shop_status':'已封禁'},{'runId':'synthetic','stepId':'ban-step'})
        with patch.object(runner,'_capture_safe_blocked_screenshot',return_value=None):
            result=runner._finish_saved_account_ban(run,None,None,outcome)
        self.assertEqual(run.finished[0],'passed');self.assertEqual(run.finished[1]['result_code'],'account_ban_handled')
        self.assertEqual(result['account_status'],'已封禁');self.assertFalse(result['phone_gate_reached'])
        self.assertFalse(result['email_verification_confirmed'])
        for reply in [{},{'saved':False,'shop_status':'已封禁'},{'saved':True,'shop_status':'待验证手机号'}]:
            with self.assertRaises(WDAError):AccountBannedCompletion(reply,{})
    frame={'x':16,'y':405,'width':358,'height':76}
    window={'width':390,'height':844}
    def image(self,extra=False):
        image=Image.new('RGB',(1170,2532),'white');draw=ImageDraw.Draw(image)
        draw.rounded_rectangle((49,1294,119,1364),radius=16,outline='#5e696b',width=3)
        # Link-like text belongs to the broad AX row but is never a target.
        draw.text((150,1300),'Terms and Conditions',fill='teal')
        if extra:draw.rounded_rectangle((49,1218,119,1288),radius=16,outline='#5e696b',width=3)
        return image
    def test_square_center_is_detected_from_pixels_instead_of_row_center(self):
        point=checkbox_point(self.image(),self.frame,self.window)
        self.assertEqual(point,{'x':28,'y':443})
        self.assertLess(point['x'],self.frame['x']+self.frame['width']/2)
    def test_missing_ambiguous_offscreen_or_mismatched_geometry_never_yields_a_touch(self):
        for image,frame,window in [(Image.new('RGB',(1170,2532),'white'),self.frame,self.window),
                (self.image(True),self.frame,self.window),
                (self.image(),{**self.frame,'x':400},self.window),
                (self.image(),self.frame,{'width':500,'height':844})]:
            with self.subTest(frame=frame,window=window),self.assertRaises(WDAError):checkbox_point(image,frame,window)
    def test_unverified_route_or_unknown_checkbox_stops_before_any_device_request(self):
        for client,name in [(SimpleNamespace(device_route=None),'register_screen_terms_and_conditions_checkbox'),
                (SimpleNamespace(device_route=SimpleNamespace(vinted_checkbox_touch='native')),'register_screen_terms_and_conditions_checkbox'),
                (SimpleNamespace(device_route=SimpleNamespace(vinted_checkbox_touch='screenshot-square')),'sign_up_button')]:
            with self.assertRaises(WDAError):check_registration_box(client,name)

    def test_checked_readback_is_required_and_navigation_never_causes_a_repeat_touch(self):
        image=self.image();buffer=io.BytesIO();image.save(buffer,format='PNG')
        png=base64.b64encode(buffer.getvalue()).decode()
        class Client:
            def __init__(self,leave=False):
                self.device_route=SimpleNamespace(vinted_checkbox_touch='screenshot-square')
                self.taps=0;self.leave=leave
            def _session_path(self,path):return '/session/synthetic'+path
            def source(self):
                if self.taps and self.leave:return '<App><XCUIElementTypeStaticText name="Terms and Conditions"/></App>'
                return '<App>'+''.join('<'+tag+' name="'+name+'" visible="true"/>' for tag,name in [
                    ('XCUIElementTypeTextField','username_input_text_field'),('XCUIElementTypeTextField','email_input_text_field'),
                    ('XCUIElementTypeSecureTextField','password_input_password_field')])+f'<XCUIElementTypeButton name="register_screen_terms_and_conditions_checkbox" value="Box {"checked" if self.taps else "unchecked"}" visible="true" x="16" y="405" width="358" height="76"/></App>'
            def request(self,method,path,payload=None):
                if path.endswith('/execute/sync'):return {'value':{'bundleId':'lt.manodrabuziai.fr'}}
                if path.endswith('/window/rect'):return {'value':{'width':390,'height':844}}
                if path.endswith('/screenshot'):return {'value':png}
                if path.endswith('/wda/tap'):self.taps+=1;return {'value':None}
                raise AssertionError(path)
        synthetic=Path('D:/CodexData/CodexDownloads/ios-network-evidence/synthetic');synthetic.mkdir(parents=True,exist_ok=True)
        with tempfile.TemporaryDirectory(dir=synthetic) as temp,patch.object(controls,'codex_data_dir',return_value=Path(temp)):
            good=Client();proof=check_registration_box(good,'register_screen_terms_and_conditions_checkbox')
            self.assertTrue(proof['checked_readback']);self.assertEqual(good.taps,1)
            self.assertTrue(check_registration_box(good,'register_screen_terms_and_conditions_checkbox')['already_checked'])
            self.assertEqual(good.taps,1)
            bad=Client(leave=True)
            with self.assertRaises(WDAError):check_registration_box(bad,'register_screen_terms_and_conditions_checkbox')
            self.assertEqual(bad.taps,1)

if __name__=='__main__':main()
