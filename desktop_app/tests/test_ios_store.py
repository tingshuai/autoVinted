"""Exact App Store controls observed on the supported iOS versions."""
from pathlib import Path
import sys
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'ios_automation'))
from vinted_automation.actions.reinstall import _store_action_button
from vinted_automation.wda import WDAError

class StoreControls(unittest.TestCase):
    def test_get_and_the_observed_legacy_cloud_download_are_unambiguous(self):
        class Client:
            from vinted_automation.device_routes import resolve_device_route
            device_route=resolve_device_route('iPhone13,2','16.6')
            def find(self,using,value,timeout):return value
        for label in ['GET','Get, In-App Purchases','redownload']:
            page='<AppiumAUT><XCUIElementTypeButton name="UIA.AppStore.OfferButton" label="'+label+'" visible="true" enabled="true"/></AppiumAUT>'
            self.assertIn(label,_store_action_button(Client(),'get',source=page))
            with self.assertRaises(WDAError):_store_action_button(Client(),'get',source=page.replace('visible="true"','visible="false"'))
            with self.assertRaises(WDAError):_store_action_button(Client(),'get',source=page.replace('enabled="true"','enabled="false"'))
            with self.assertRaises(WDAError):_store_action_button(Client(),'get',source=page.replace('</AppiumAUT>',page[11:]))

if __name__=='__main__':unittest.main()
