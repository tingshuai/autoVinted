import sys
from pathlib import Path
from unittest import TestCase,main
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'ios_automation'))
from vinted_automation.actions.amg_controls import locate_one_tap
from vinted_automation.wda import WDAError

def tsv(labels):
    header='level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n'
    return header+''.join(f'5\t1\t{n}\t1\t1\t1\t{x}\t{y}\t100\t40\t96\t{text}\n' for n,(text,x,y) in enumerate(labels,1))
class AmgControls(TestCase):
    def test_saved_network_ocr_requires_exact_name_confidence_and_saved_section(self):
        from vinted_automation.actions.wifi_controls import locate_saved_network
        labels=[('WLAN',500,180),('MY NETWORKS',90,640),('known_saved',170,760),('OTHER NETWORKS',90,1120)]
        x,y=locate_saved_network(tsv(labels),'known_saved',1170,2532)
        self.assertGreater(y,640/2532);self.assertLess(y,1120/2532)
        for invalid in [labels[:-1],labels+[labels[2]],
                [labels[0],labels[1],('OTHER NETWORKS',90,700),labels[2]]]:
            with self.assertRaises(WDAError):locate_saved_network(tsv(invalid),'known_saved',1170,2532)
        with self.assertRaises(WDAError):locate_saved_network(tsv(labels),'nearby',1170,2532)
        with self.assertRaises(WDAError):locate_saved_network(tsv(labels).replace('\t96\t','\t40\t'),'known_saved',1170,2532)

    def test_legacy_wifi_fallback_uses_only_the_saved_section(self):
        from vinted_automation.actions.wlan import _saved_network_candidates
        source='<AppiumAUT><XCUIElementTypeStaticText name="MY NETWORKS" visible="true"/><XCUIElementTypeCell name="saved, Signal strength 3 of 3 bars" visible="true"><XCUIElementTypeStaticText name="saved" visible="true"/><XCUIElementTypeButton name="More Info"/></XCUIElementTypeCell><XCUIElementTypeStaticText name="OTHER NETWORKS" visible="true"/><XCUIElementTypeCell name="nearby" visible="true"><XCUIElementTypeStaticText name="nearby" visible="true"/><XCUIElementTypeButton name="More Info"/></XCUIElementTypeCell></AppiumAUT>'
        self.assertEqual(_saved_network_candidates(source),['saved'])
        self.assertEqual(_saved_network_candidates(source.replace('3 of 3','2 of 3')),['saved'])
        # A transient invisible section header must still end the saved section.
        self.assertEqual(_saved_network_candidates(source.replace('name="OTHER NETWORKS" visible="true"',
            'name="OTHER NETWORKS" visible="false"')),['saved'])
    def test_model_routes_are_exact_and_do_not_apply_legacy_adaptations_to_other_models(self):
        from vinted_automation.device_routes import resolve_device_route
        native=resolve_device_route('iPhone12,1','18.5');legacy=resolve_device_route('iPhone13,2','16.6')
        self.assertEqual(native.amg_strategy,'native-ax');self.assertEqual(legacy.amg_strategy,'springboard-ocr')
        self.assertFalse(native.store_redownload);self.assertTrue(legacy.store_redownload)
        for model,version in [('iPhone12,1','16.6'),('iPhone13,2','18.5'),('iPhone14,1','16.6')]:
            with self.assertRaises(WDAError):resolve_device_route(model,version)
    def test_only_one_reviewed_menu_and_its_live_dimensions_are_accepted(self):
        labels=[('AMG',530,180),('备份记录',50,680),('一键新机',50,920),('原始机器',50,1060)]
        target=locate_one_tap(tsv(labels),1170,2532)
        self.assertEqual(target['control'],'一键新机');self.assertAlmostEqual(target['x_ratio'],100/1170)
        for invalid in [labels[:-1],labels+[labels[2]],[labels[0],labels[2],labels[1],('原始机器',50,800)]]:
            with self.assertRaises(WDAError):locate_one_tap(tsv(invalid),1170,2532)
        with self.assertRaises(WDAError):locate_one_tap(tsv(labels).replace('\t96\t','\t40\t'),1170,2532)
if __name__=='__main__':main()
