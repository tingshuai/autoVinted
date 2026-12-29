"""Inspect native checkbox geometry; never types credentials or submits registration."""
import base64
import json
from pathlib import Path
import sys
import xml.etree.ElementTree as ET
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'ios_automation'))
from db.client import Recorder
from vinted_automation.wda import WDAClient
from vinted_automation.wda_bootstrap import ensure_wda, desktop_device_key
from vinted_automation.actions.shadowrocket_network import named
from vinted_automation.actions import google_signup
import time

udid = sys.argv[1]
lease = client = None
directory = Path('D:/CodexData/CodexDownloads/ios-network-evidence')
with Recorder('iOS native registration checkbox diagnostic', project='AutoVinted-bit-ios',
              device_id=desktop_device_key(udid), labels=['actual-device','no-registration-submit']) as run:
    try:
        with run.step('Open the selected Vinted app without reinstalling'):
            lease = ensure_wda(udid=udid, desktop_device=True)
            client = WDAClient(lease.url, appium_mode=lease.appium_mode, platform_version=lease.os_version,
                               appium_wda_url=lease.appium_wda_url, product_type=lease.product_type)
            client.create_session(bundle_id='lt.manodrabuziai.fr', udid=udid, preserve_app=True)
            client.launch('lt.manodrabuziai.fr')
        print(json.dumps({'ready':True,'runId':run.run_id}),flush=True)
        for line in sys.stdin:
            command = json.loads(line)
            if command['op'] == 'close': break
            with run.step('Observe checkbox diagnostic ' + command['op']) as sid:
                proof = None
                if command['op'] == 'click-back':
                    # Back navigation only, selected from the actually observed controls.
                    if command.get('name') not in {'back','Back','Navigate back','Go back'}:
                        raise ValueError('Only a reviewed back navigation label is allowed')
                    client.click(named(client,command['name'],'XCUIElementTypeButton'))
                elif command['op'] == 'open-email-form':
                    buttons = google_signup._registration_buttons(client)
                    if len(buttons) != 1:
                        raise ValueError('No unique welcome registration entry')
                    client.click(buttons[0])
                    time.sleep(.5)
                    google_signup._choose_email_registration_method(client)
                    time.sleep(.5)
                elif command['op'] == 'check-box':
                    from vinted_automation.actions.vinted_controls import check_registration_box
                    proof=check_registration_box(client,command['name'])
                    run.record_evidence(sid,proof)
                    print(json.dumps({'checkboxProof':proof}),flush=True)
                elif command['op'] != 'source':
                    raise ValueError('Unsupported diagnostic action')
                source = client.source()
                root = ET.fromstring(source)
                nodes = [dict(type=n.tag, **{k:n.get(k) for k in ('name','label','value','visible','enabled','x','y','width','height') if n.get(k) is not None})
                         for n in root.iter() if n.tag in {'XCUIElementTypeButton','XCUIElementTypeImage','XCUIElementTypeCheckBox'}
                         or n.get('name','').endswith('_checkbox')]
                from vinted_automation.actions.account_review import has_visible_ban_notice
                run.record_evidence(sid,{'controls':nodes,'credentials_typed':False,'registration_submitted':False,
                    'account_ban_visible':has_visible_ban_notice(root,client.device_route),
                    **({'checkbox_proof':proof} if proof is not None else {})})
                # Omit input values from the persisted hierarchy, including a retained field.
                for n in root.iter():
                    if n.tag in {'XCUIElementTypeTextField','XCUIElementTypeSecureTextField','XCUIElementTypeTextView'}:
                        n.set('value','[omitted]')
                path = directory / ('vinted-form-' + run.run_id + '-' + sid + '.xml')
                path.write_text(ET.tostring(root,encoding='unicode'),encoding='utf8')
                print(json.dumps({'controls':nodes,'hierarchy':str(path)},ensure_ascii=False),flush=True)
        run.finish('passed',summary='Form controls observed; no credentials typed and no registration submitted')
    finally:
        if client: client.quit()
        if lease: lease.close()
