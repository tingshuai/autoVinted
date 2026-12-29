"""Validate only the selected model's existing saved-network recovery."""
import base64
from pathlib import Path
import json
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'ios_automation'))
from db.client import Recorder
from vinted_automation.actions import wlan
from vinted_automation.wda import WDAClient
from vinted_automation.wda_bootstrap import ensure_wda,desktop_device_key
from vinted_automation.versioning import action_version
udid=sys.argv[1];lease=client=None
with Recorder('iPhone saved Wi-Fi recovery regression',project='AutoVinted-bit-ios',device_id=desktop_device_key(udid),
    flow_version=action_version('vinted.reinstall'),labels=['actual-device','diagnostic-only']) as run:
    try:
        with run.step('Connect WDA to the explicitly selected device'):
            lease=ensure_wda(udid=udid,desktop_device=True)
            client=WDAClient(lease.url,appium_mode=True,platform_version=lease.os_version,appium_wda_url=lease.appium_wda_url,product_type=lease.product_type)
            client.create_session(bundle_id=wlan.SETTINGS_BUNDLE_ID,udid=udid,preserve_app=True)
        with run.step('Open the routed WLAN page') as sid:
            wlan._open_wlan(client);run.record_evidence(sid,{'route':client.device_route.id})
        with run.step('Select only an existing saved network and confirm its native selection') as sid:
            import xml.etree.ElementTree as ET
            source=client.source()
            Path('D:/CodexData/CodexDownloads/ios-network-evidence/wifi-recovery-current.xml').write_text(source,encoding='utf8')
            root=ET.fromstring(source)
            print(json.dumps({'headers':[(n.get('name'),n.get('visible')) for n in root.iter('XCUIElementTypeStaticText') if n.get('name') in {'MY NETWORKS','OTHER NETWORKS'}],
                'candidateCount':len(wlan._saved_network_candidates(source))}),flush=True)
            connected,count=wlan.reconnect_saved_network(client)
            run.record_evidence(sid,{'connected':connected,'saved_network_selections':count,'network_name_recorded':False,'password_entered':False,'touch_proofs':getattr(client,'saved_wifi_recovery_proofs',[])})
            if not connected:raise RuntimeError('Existing saved network did not connect')
        path=Path('D:/CodexData/CodexDownloads/ios-network-evidence')/('wifi-recovery-'+run.run_id+'.png')
        path.write_bytes(base64.b64decode(client.request('GET',client._session_path('/screenshot'))['value']))
        run.finish('passed',summary='Routed saved Wi-Fi recovery passed; no installation or registration performed')
        print(json.dumps({'runId':run.run_id,'connected':True,'selections':count,'screenshot':str(path)}),flush=True)
    finally:
        if client:client.quit()
        if lease:lease.close()
