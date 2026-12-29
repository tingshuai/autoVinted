"""Interactive WDA diagnostic session for a single explicitly selected USB phone.

JSON lines: source; click (name); request (method/path/payload); screenshot
(absolute destination); close. Does not install apps or trigger registration.
"""
import base64
import json
from pathlib import Path
import sys
import xml.etree.ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'ios_automation'))
from vinted_automation.wda import WDAClient
from vinted_automation.wda_bootstrap import ensure_wda

udid = sys.argv[1]
lease = ensure_wda(udid=udid, desktop_device=True)
client = WDAClient(lease.url, appium_mode=lease.appium_mode,
                   platform_version=lease.os_version, appium_wda_url=lease.appium_wda_url)
client.create_session(bundle_id='com.liguangming.Shadowrocket', udid=udid, preserve_app=True)
print(json.dumps({'ready': True, 'udid': udid, 'url': lease.url, 'session': client.session_id}), flush=True)
try:
    for line in sys.stdin:
        try:
            data = json.loads(line)
            operation = data['op']
            if operation == 'close':
                break
            if operation == 'source':
                source = client.source()
                if data.get('path'):
                    Path(data['path']).write_text(source, encoding='utf-8')
                nodes = ET.fromstring(source).iter()
                result = [{'type': n.tag.replace('XCUIElementType', ''),
                           **{k: n.get(k) for k in ('name', 'value', 'label', 'visible', 'enabled', 'x', 'y', 'width', 'height') if n.get(k) is not None}}
                          for n in nodes if n.tag in {'XCUIElementTypeCell','XCUIElementTypeButton',
                              'XCUIElementTypeStaticText','XCUIElementTypeSwitch','XCUIElementTypeTextField',
                              'XCUIElementTypeSecureTextField','XCUIElementTypeNavigationBar','XCUIElementTypeAlert'}
                          and (data.get('all') or n.get('visible') == 'true')]
            elif operation == 'click':
                name = data['name']
                literal = '"' + name + '"' if '"' not in name else "'" + name + "'"
                xpath = data.get('xpath') or f'//*[@name={literal} and @visible="true" and @enabled="true"]'
                element = client.find('xpath', xpath, timeout=3)
                client.click(element)
                result = {'clicked': name}
            elif operation == 'request':
                path = data['path'].replace('{session}', client.session_id)
                result = client.request(data.get('method', 'GET'), path, data.get('payload'))
            elif operation == 'screenshot':
                dest = Path(data['path'])
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(base64.b64decode(client.request('GET', client._session_path('/screenshot'))['value']))
                result = {'screenshot': str(dest)}
            else:
                raise ValueError('Unknown operation')
            print(json.dumps({'result': result}, ensure_ascii=False), flush=True)
        except Exception as error:
            print(json.dumps({'error': str(error)}, ensure_ascii=False), flush=True)
finally:
    client.quit()
    lease.close()
