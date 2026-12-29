"""Observe legacy Settings AX before/after explicit activation; no Wi-Fi toggle."""
import base64
import json
from pathlib import Path
import sys
import xml.etree.ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'ios_automation'))
from db.client import Recorder
from vinted_automation.wda import WDAClient
from vinted_automation.wda_bootstrap import ensure_wda, desktop_device_key
from vinted_automation.actions import wlan

udid = sys.argv[1]
lease = client = None
directory = Path('D:/CodexData/CodexDownloads/ios-network-evidence')
result = {'udid': udid, 'wifi_toggles': 0, 'network_selections': 0}
with Recorder('iOS Settings activation and visibility diagnostic', project='AutoVinted-bit-ios',
              device_id=desktop_device_key(udid), labels=['actual-device', 'diagnostic-only']) as run:
    result['runId'] = run.run_id
    try:
        with run.step('Create Settings session without terminating the app'):
            lease = ensure_wda(udid=udid, desktop_device=True)
            client = WDAClient(lease.url, appium_mode=lease.appium_mode, platform_version=lease.os_version,
                               appium_wda_url=lease.appium_wda_url, product_type=lease.product_type)
            client.create_session(bundle_id=wlan.SETTINGS_BUNDLE_ID, udid=udid, preserve_app=True)
        for phase in ('before-activation', 'after-activation'):
            with run.step('Read Settings native visibility ' + phase) as sid:
                if phase == 'after-activation':
                    client.launch(wlan.SETTINGS_BUNDLE_ID)
                    wlan._open_wlan(client)
                active = client.request('POST', client._session_path('/execute/sync'),
                    {'script': 'mobile: activeAppInfo', 'args': []}).get('value', {})
                source = client.source()
                root = ET.fromstring(source)
                info = {'foreground_bundle': active.get('bundleId'),
                    'saved_candidate_count': len(wlan._saved_network_candidates(source)),
                    'headers': [(n.get('name'), n.get('visible')) for n in root.iter('XCUIElementTypeStaticText')
                                if n.get('name') in {'MY NETWORKS', 'OTHER NETWORKS'}],
                    'network_connected': wlan._network_connected(source, client.device_route)}
                # Keep original Settings network scenes only; never capture a credential prompt.
                if info['foreground_bundle'] == wlan.SETTINGS_BUNDLE_ID and info['headers'] and not any(
                        n.get('visible') == 'true' for tag in ('XCUIElementTypeSecureTextField', 'XCUIElementTypeTextField')
                        for n in root.iter(tag)):
                    path = directory / ('settings-visibility-' + run.run_id + '-' + phase)
                    path.with_suffix('.xml').write_text(source, encoding='utf8')
                    path.with_suffix('.png').write_bytes(base64.b64decode(
                        client.request('GET', client._session_path('/screenshot'))['value']))
                    info['screenshot'] = str(path.with_suffix('.png'))
                result[phase] = info
                run.record_evidence(sid, info)
        run.finish('passed', summary='Visibility observed without Wi-Fi toggles, network selection or registration')
    finally:
        if client:
            client.quit()
        if lease:
            lease.close()
        (directory / ('settings-visibility-' + run.run_id + '.json')).write_text(
            json.dumps(result, ensure_ascii=False, indent=2), encoding='utf8')
        print(json.dumps(result, ensure_ascii=False), flush=True)
