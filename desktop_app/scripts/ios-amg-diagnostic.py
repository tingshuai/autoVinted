"""Read-only AMG launch/source diagnosis; never presses one-tap or edits backups."""
import base64
import json
from pathlib import Path
import sys
import time
import xml.etree.ElementTree as ET
from urllib.error import HTTPError
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'ios_automation'))
from db.client import Recorder,sanitize_diagnostic
from vinted_automation.wda import WDAClient
from vinted_automation.wda_bootstrap import ensure_wda,desktop_device_key
from vinted_automation.versioning import action_version
udid=sys.argv[1];lease=client=None
directory=Path('D:/CodexData/CodexDownloads/ios-network-evidence')
result={'udid':udid,'one_tap_executed':False}
with Recorder('iOS AMG accessibility diagnostic',project='AutoVinted-bit-ios',
    device_id=desktop_device_key(udid),flow_version=action_version('environment.refresh'),
    labels=['actual-device','readonly-app-launch','diagnostic-only']) as run:
    result['runId']=run.run_id
    try:
        with run.step('Open the selected device WDA session'):
            lease=ensure_wda(udid=udid,desktop_device=True,forward_amg=True)
            client=WDAClient(lease.url,appium_mode=True,platform_version=lease.os_version,appium_wda_url=lease.appium_wda_url,product_type=lease.product_type)
            client.create_session(bundle_id='com.liguangming.Shadowrocket',udid=udid,preserve_app=True)
            result['referenceWindow']=client.request('GET',client._session_path('/window/rect')).get('value')
        with run.step('Confirm AMG in the complete app inventory') as sid:
            apps=client.request('POST',client._session_path('/execute/sync'),{'script':'mobile: listApps','args':[{'applicationType':''}]}).get('value',{})
            assert 'com.superdev.AMG' in apps
            run.record_evidence(sid,{'full_inventory':True,'amg_installed':True})
        with run.step('Activate AMG without pressing one-tap'):
            client.launch('com.superdev.AMG');time.sleep(2)
        with run.step('Read AMG API identity without changing a record') as sid:
            from vinted_automation.actions.environment_refresh import _current_amg_record_name
            record=_current_amg_record_name(lease.url,api_url=lease.amg_api_url)
            result['currentRecordAvailable']=bool(record)
            run.record_evidence(sid,{'current_record_available':bool(record)})
        if '--springboard-context' in sys.argv:
            with run.step('Select the system accessibility context without changing the foreground app'):
                client.request('POST',client._session_path('/appium/settings'),{'settings':{'defaultActiveApplication':'com.apple.springboard'}})
        with run.step('Read AMG window size') as sid:
            result['amgWindow']=client.request('GET',client._session_path('/window/rect')).get('value')
            run.record_evidence(sid,result['amgWindow'])
        with run.step('Capture the actual AMG screenshot') as sid:
            path=directory/('amg-diagnostic-'+run.run_id+'.png')
            path.write_bytes(base64.b64decode(client.request('GET',client._session_path('/screenshot'))['value']))
            result['screenshot']=str(path);run.record_evidence(sid,{'path':str(path),'original':True})
        with run.step('Read AMG accessibility source') as sid:
            source=client.source();root=ET.fromstring(source)
            result['applications']=[n.get('name') for n in root.iter('XCUIElementTypeApplication') if n.get('visible')=='true']
            path=directory/('amg-diagnostic-'+run.run_id+'.xml');path.write_text(source,encoding='utf8')
            run.record_evidence(sid,{'readable':True,'applications':result['applications'],'path':str(path)})
        run.finish('passed',summary='Read-only AMG source and screenshot verified; no one-tap action')
        result['status']='passed'
    except Exception as error:
        result['status']='failed';result['error']=str(error)
        cause=error.__cause__
        if isinstance(cause,HTTPError):
            result['httpStatus']=cause.code
            try:
                value=json.loads(cause.read()).get('value',{})
                result['protocolError']=value.get('error');result['protocolMessage']=sanitize_diagnostic(value.get('message'),limit=1000)
            except Exception:pass
        with run.step('Record protocol failure details') as sid:run.record_evidence(sid,result)
        run.finish('failed',summary='Read-only AMG launch/source diagnosis failed')
    finally:
        if client:
            if '--springboard-context' in sys.argv:
                client.request('POST',client._session_path('/appium/settings'),{'settings':{'defaultActiveApplication':'auto'}})
            client.quit()
        if lease:lease.close()
        (directory/('amg-diagnostic-'+run.run_id+'.json')).write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf8')
        print(json.dumps(result,ensure_ascii=False),flush=True)
