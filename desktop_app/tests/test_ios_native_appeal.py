import sys
from pathlib import Path
import unittest
from xml.etree import ElementTree as ET
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'ios_automation'))
from vinted_automation.runner import ACTION_CONFIG,execute_action
from vinted_automation.versioning import ACTION_FILES,action_version
from vinted_automation.actions.native_appeal_support import acknowledged,text_digest
from vinted_automation.actions.ios_ban_branch import loading_screen_only
from vinted_automation.actions.native_appeal import receipt_matches,keyboard_gesture
from vinted_automation.wda import WDAError

class NativeAppealTests(unittest.TestCase):
    def test_only_vinted_splash_waits_and_never_a_loaded_error_or_other_app(self):
        tree=lambda inner:ET.fromstring('<AppiumAUT><XCUIElementTypeApplication name="Vinted" visible="true">'+inner+'</XCUIElementTypeApplication></AppiumAUT>')
        self.assertTrue(loading_screen_only(tree('<XCUIElementTypeActivityIndicator visible="true"/>')))
        self.assertFalse(loading_screen_only(tree('<XCUIElementTypeButton name="Go to Inbox" visible="true"/>')))
        self.assertFalse(loading_screen_only(tree('<XCUIElementTypeStaticText label="Network error" visible="true"/>')))
        self.assertFalse(loading_screen_only(ET.fromstring('<XCUIElementTypeApplication name="Other"/>')))
    def test_registered_actions_have_reproducible_source_versions(self):
        self.assertFalse(set(ACTION_CONFIG)-set(ACTION_FILES))
        self.assertRegex(action_version('vinted.native_appeal'),r'^[a-f0-9]{16}$')

    def test_appeal_cannot_choose_an_implicit_phone_or_account(self):
        with self.assertRaises(ValueError):execute_action('vinted.native_appeal')
        with self.assertRaises(ValueError):execute_action('vinted.native_appeal',desktop_device=True,udid='a'*40)

    def test_receipt_text_requires_an_explicit_appeal_or_complete_known_automatic_acknowledgement(self):
        self.assertTrue(acknowledged('Our team has received your appeal.'))
        self.assertTrue(acknowledged("We've received your appeal."))
        self.assertTrue(acknowledged('This is an automated response. Our team is working on your request. Please allow up to 5 days for us to reply. You don’t need to create another ticket for this issue. Team Vinted'))
        for text in ['Appeal submitted','Your account is blocked','Team Vinted','We will review this',
            'This is an automated response. Our team is working on your request. Please allow up to 5 days for us to reply.']:
            self.assertFalse(acknowledged(text))

    def test_outgoing_body_digest_normalizes_layout_but_not_other_requests(self):
        self.assertEqual(text_digest('Please review\n this account.'),text_digest('Please review this account.'))
        self.assertNotEqual(text_digest('Please review this account.'),text_digest('Please review another account.'))

    def test_receipt_requires_same_shop_notice_complete_body_and_explicit_official_ack(self):
        root=ET.Element('AppiumAUT')
        ET.SubElement(root,'XCUIElementTypeStaticText',name='Vinted',visible='true')
        ET.SubElement(root,'XCUIElementTypeButton',name='conversation_avatar',visible='true')
        notice='sample_shop, We’ve permanently banned your account. Vinted Moderation Team'
        ET.SubElement(root,'XCUIElementTypeOther',name='portal_conversation_bubble_message',label=notice)
        body='Please review the original decision for sample_shop.'
        outgoing=ET.SubElement(root,'XCUIElementTypeOther',name='portal_conversation_bubble_message',label=body)
        ack='Message from Vinted, Hello sample_shop, Our team has received your appeal. Vinted Moderation Team'
        sender=ET.SubElement(root,'XCUIElementTypeOther',name=ack,label=ack)
        context={'shopName':'sample_shop'};attempt={'noticeDigest':text_digest(notice),'body':body}
        self.assertTrue(receipt_matches(root,context,attempt))
        outgoing.set('label',body+' different');self.assertFalse(receipt_matches(root,context,attempt))
        outgoing.set('label',body);sender.set('name','Message from another sender')
        self.assertFalse(receipt_matches(root,context,attempt))
        sender.set('name',ack);self.assertFalse(receipt_matches(root,{'shopName':'other_shop'},attempt))
        attempt['noticeDigest']=text_digest('another decision');self.assertFalse(receipt_matches(root,context,attempt))

    def test_keyboard_gesture_uses_observed_empty_margin_and_rejects_controls(self):
        root=ET.fromstring('''<AppiumAUT><XCUIElementTypeWindow visible="true" x="0" y="0" width="390" height="844"/>
          <XCUIElementTypeTextView name="notice_appeal_form_input_field_text_area" visible="true" x="16" y="133" width="358" height="110"/>
          <XCUIElementTypeButton name="upload_photo" visible="true" x="121" y="310" width="148" height="36"/>
          <XCUIElementTypeKeyboard visible="true" y="553"/></AppiumAUT>''')
        self.assertEqual(keyboard_gesture(root),(383,360,383,520))
        ET.SubElement(root,'XCUIElementTypeButton',visible='true',x='380',y='400',width='10',height='20')
        with self.assertRaises(WDAError):keyboard_gesture(root)

if __name__=='__main__':unittest.main()
