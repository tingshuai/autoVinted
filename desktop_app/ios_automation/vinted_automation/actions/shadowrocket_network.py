"""Configure the assigned phone and prove its own proxy egress through native WDA.

No host-side IP lookup is accepted as a phone observation. Existing user nodes
are left alone; owned nodes are identified by a country/pair fingerprint label.
"""
from __future__ import annotations

import base64
from datetime import datetime, timezone
import hashlib
import io
import ipaddress
import json
import math
from pathlib import Path
import re
import time
from uuid import uuid4
import xml.etree.ElementTree as ET

from ..paths import codex_data_dir
from ..wda import WDAError
from .errors import HumanRequired

SHADOWROCKET = 'com.liguangming.Shadowrocket'
SAFARI = 'com.apple.mobilesafari'


def literal(value):
    if '"' not in value:
        return '"' + value + '"'
    if "'" not in value:
        return "'" + value + "'"
    return 'concat(' + ',"\'",'.join('"' + part + '"' for part in value.split("'")) + ')'


def root_of(client):
    try:
        return ET.fromstring(client.source())
    except ET.ParseError as exc:
        raise WDAError('Shadowrocket accessibility tree is unreadable') from exc


def visible(node):
    return node.get('visible') == 'true' and node.get('enabled') != 'false'


def unique(client, xpath, *, timeout=4):
    # Explicitly count matches first; WDA find-one alone silently accepts ambiguity.
    deadline = time.monotonic() + timeout
    while True:
        values = client.request('POST', client._session_path('/elements'),
                                {'using': 'xpath', 'value': xpath}).get('value', [])
        if len(values) == 1:
            return values[0].get('ELEMENT') or values[0].get('element-6066-11e4-a52e-4f735466cecf')
        if len(values) > 1:
            raise WDAError('Network control is ambiguous: ' + xpath[:100])
        if time.monotonic() >= deadline:
            raise WDAError('Network control was not visible: ' + xpath[:100])
        time.sleep(.2)


def named(client, name, tag='*', *, timeout=4):
    return unique(client, f'//{tag}[@name={literal(name)} and @visible="true" and @enabled="true"]', timeout=timeout)


def click_name(client, name, tag='XCUIElementTypeStaticText'):
    client.click(named(client, name, tag))


def cell_xpath(label):
    return '//XCUIElementTypeCell[.//XCUIElementTypeStaticText[@name=' + literal(label) + ']]'


def node_cell_xpath(remarks):
    # Both real phones prefix the selected node's AX name with "Use Server ".
    return ('//XCUIElementTypeCell[.//XCUIElementTypeStaticText[@name=' + literal(remarks) +
            ' or @name=' + literal('Use Server ' + remarks) + ']]')


def reveal(client, xpath):
    for attempt in range(5):
        try:
            return unique(client, xpath + '[@visible="true"]', timeout=.4)
        except WDAError:
            if attempt == 4:
                raise
            client.request('POST', client._session_path('/execute/sync'),
                           {'script': 'mobile: scroll', 'args': [{'direction': 'down'}]})


def field(client, label):
    path = cell_xpath(label) + '//*[self::XCUIElementTypeTextField or self::XCUIElementTypeSecureTextField]'
    return reveal(client, path)


def write_field(client, label, value):
    element = field(client, label)
    client.click(element)
    client.request('POST', client._session_path('/element/' + element + '/clear'), {})
    if value:
        client.send_keys(element, str(value))
    actual = client.attribute(element, 'value')
    if label != 'Password' and str(value) and actual != str(value):
        raise WDAError('Shadowrocket field readback mismatch: ' + label)
    # Both real layouts expose a keyboard accessory Done button. Tapping a
    # static form label does not resign the field and leaves lower rows hidden.
    if any(n.get('name') == 'Done' and visible(n) for n in root_of(client).iter('XCUIElementTypeButton')):
        client.click(named(client, 'Done', 'XCUIElementTypeButton'))


def _switch(client, label=None):
    root = root_of(client)
    check_alert(root)
    nodes = [n for n in root.iter('XCUIElementTypeSwitch') if label is None or n.get('name') == label]
    if label is None:
        # Only the home page has one switch. Never mistake a settings switch for VPN.
        if not any(n.get('name') == 'Global Routing' and visible(n) for n in root.iter()):
            raise WDAError('Shadowrocket home routing control is absent')
    if len(nodes) != 1 or nodes[0].get('value') not in {'0', '1'}:
        raise WDAError('Shadowrocket switch is not uniquely readable')
    return nodes[0], root


def check_alert(root):
    alerts=[n for n in root.iter('XCUIElementTypeAlert') if visible(n)]
    if not alerts:
        return
    text=' '.join(n.get('name') or n.get('value') or '' for a in alerts for n in a.iter('XCUIElementTypeStaticText'))
    if 'Shadowrocket failed to start' in text:
        raise WDAError('Shadowrocket failed to start; the app offers Cancel or Reset. No reset or reinstall was performed.')
    if re.search(r'add VPN|VPN configurations|添加.*VPN|VPN.*配置',text,re.I):
        raise HumanRequired('系统要求确认 VPN 授权，请在该手机确认后恢复任务。',
                            page='Shadowrocket VPN system authorization',options=['confirm_vpn_authorization'])
    raise WDAError('Unrecognized network alert: '+text[:240])


def _reopen_stalled_iphone11_proxy(client, root):
    """Recover the observed 18.1.1 off-switch/Connecting state without resetting data."""
    if getattr(getattr(client, 'device_route', None), 'id', None) != 'iphone11-ios18.1.1-native-v1':
        return False
    switches = list(root.iter('XCUIElementTypeSwitch'))
    if (len(switches) != 1 or switches[0].get('value') != '0' or
            not any(n.get('name') == 'Connecting...' and visible(n) for n in root.iter()) or
            not any(n.get('name') == 'Global Routing' and visible(n) for n in root.iter())):
        return False
    active = client.request('POST', client._session_path('/execute/sync'),
                            {'script': 'mobile: activeAppInfo', 'args': []}).get('value', {})
    if active.get('bundleId') != SHADOWROCKET:
        raise WDAError('Shadowrocket is not in the foreground; stalled connection was not touched')
    stopped = client.request('POST', client._session_path('/execute/sync'),
                             {'script': 'mobile: terminateApp', 'args': [{'bundleId': SHADOWROCKET}]}).get('value')
    if stopped is not True:
        raise WDAError('Shadowrocket termination was not confirmed; connection state remains unknown')
    client.request('POST', client._session_path('/execute/sync'),
                   {'script': 'mobile: activateApp', 'args': [{'bundleId': SHADOWROCKET}]})
    deadline = time.monotonic() + 12
    while time.monotonic() < deadline:
        current = root_of(client)
        check_alert(current)
        if (any(n.get('name') in {'Not Connected', '未连接'} and visible(n) for n in current.iter()) and
                len(nodes := list(current.iter('XCUIElementTypeSwitch'))) == 1 and
                nodes[0].get('value') == '0'):
            return True
        time.sleep(.4)
    raise WDAError('Shadowrocket remained Connecting after one data-preserving relaunch')


def set_switch(client, enabled, label=None, *, _recovered=False):
    node, root = _switch(client, label)
    if (node.get('value') == '1') == enabled:
        return False
    route = getattr(client, 'device_route', None)
    if label is None and getattr(route, 'shadowrocket_touch', None) == 'live-frame':
        # iPhone13,2/16.6 invalidates switch handles after AMG. Use the current
        # semantic switch frame; no saved coordinate or element UID is reused.
        if not visible(node):
            raise WDAError('Legacy Shadowrocket switch is not currently visible')
        active = client.request('POST', client._session_path('/execute/sync'),
            {'script': 'mobile: activeAppInfo', 'args': []}).get('value', {})
        if active.get('bundleId') != SHADOWROCKET:
            raise WDAError('Shadowrocket is not the foreground app; no touch sent')
        window = client.request('GET', client._session_path('/window/rect')).get('value', {})
        try:
            x, y, width, height = (float(node.get(k, 'nan')) for k in ('x', 'y', 'width', 'height'))
            screen_width, screen_height = float(window['width']), float(window['height'])
        except (ValueError, TypeError, KeyError) as error:
            raise WDAError('Legacy Shadowrocket switch geometry is unreadable') from error
        if not all(math.isfinite(v) for v in (x, y, width, height, screen_width, screen_height)) or not (
                x >= 0 and y >= 0 and width > 0 and height > 0 and
                x + width <= screen_width and y + height <= screen_height):
            raise WDAError('Legacy Shadowrocket switch lies outside the current window')
        client.request('POST', client._session_path('/wda/tap'), {'x': x + width / 2, 'y': y + height / 2})
    elif visible(node):
        target = named(client, node.get('name', ''), 'XCUIElementTypeSwitch')
        client.click(target)
    else:
        # iOS 18.5 reports the home switch invisible; its accessible, visible row
        # is the actual toggle. This uses live hierarchy, never a screen coordinate.
        parents = {child: parent for parent in root.iter() for child in parent}
        parent = parents.get(node)
        if parent is None or parent.tag != 'XCUIElementTypeCell' or not visible(parent):
            raise WDAError('Shadowrocket switch has no visible actionable parent')
        target = unique(client, '//XCUIElementTypeCell[XCUIElementTypeSwitch' +
                        ('[@name=' + literal(label) + ']' if label else '') + '][@visible="true"]')
        client.click(target)
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        current = root_of(client)
        check_alert(current)
        if (_switch(client, label)[0].get('value') == '1') == enabled:
            return False
        time.sleep(.3)
    if label is None and enabled and not _recovered and _reopen_stalled_iphone11_proxy(client, root_of(client)):
        try:
            set_switch(client, enabled, label, _recovered=True)
        except WDAError as error:
            raise WDAError('Shadowrocket switch stayed off after one data-preserving relaunch') from error
        return True
    raise WDAError('Shadowrocket switch did not reach the requested state')


def restore_assigned_connection(client, assignment):
    """Resume only the already assigned node, without rewriting any settings."""
    assignment = validate_assignment(assignment)
    remarks = node_name(assignment)
    home(client)
    selection = verify_selection(client, remarks)
    rows = [n for n in root_of(client).iter('XCUIElementTypeCell')
            if any(c.get('name') == 'Global Routing' for c in n.iter())]
    if len(rows) != 1 or not any(c.get('name') == 'Proxy' for c in rows[0].iter()):
        raise WDAError('Assigned Shadowrocket routing is no longer Proxy')
    initial = _switch(client)[0].get('value') == '1'
    set_switch(client, True)
    switch, _ = _switch(client)
    if switch.get('value') != '1' or switch.get('name') != remarks:
        raise WDAError('Restored Shadowrocket connection does not belong to the assigned node')
    return {'proxy_enabled_after_all_phases': True, 'proxy_reenabled_after_interruption': not initial,
            'pair_key': assignment['pairKey'], 'global_routing': 'Proxy',
            'touch_strategy': client.device_route.shadowrocket_touch, **selection}


def home(client):
    client.launch(SHADOWROCKET)
    deadline = time.monotonic() + 12
    navigations = 0
    while time.monotonic() < deadline:
        root = root_of(client)
        check_alert(root)
        if any(n.get('name') == 'Global Routing' and visible(n) for n in root.iter()):
            return
        tabs=[n for n in root.iter('XCUIElementTypeButton') if n.get('name')=='Home' and visible(n) and n.get('value')!='1']
        if len(tabs)==1:
            client.click(named(client,'Home','XCUIElementTypeButton'));time.sleep(.3);continue
        buttons = [n for n in root.iter('XCUIElementTypeButton') if visible(n)
                   and (n.get('name', '').startswith('Back ') or n.get('name') in {'Back', 'Cancel'})]
        if len(buttons) != 1:
            time.sleep(.25)
            continue  # Save/back transitions briefly expose neither page.
        if navigations >= 4:
            break
        client.click(named(client, buttons[0].get('name'), 'XCUIElementTypeButton'))
        navigations += 1
        time.sleep(.35)
    raise WDAError('Shadowrocket home was not reached')


def validate_assignment(value):
    if not isinstance(value, dict) or value.get('country') != 'GB':
        raise WDAError('Network assignment has no supported country')
    if not re.fullmatch(r'[a-f0-9]{64}', str(value.get('pairKey', ''))):
        raise WDAError('Network assignment has no trusted pair key')
    proxy = value.get('proxy')
    if not isinstance(proxy, dict) or not proxy.get('host') or not isinstance(proxy.get('port'), int) or not 1 <= proxy['port'] <= 65535:
        raise WDAError('Network assignment has no valid SOCKS5 endpoint')
    if any(c in str(proxy['host']) for c in '\r\n\x00'):
        raise WDAError('Invalid SOCKS5 host')
    return value


def node_name(assignment):
    return 'AutoVinted ' + assignment['country'] + ' ' + assignment['pairKey'][:12]


def _edit_owned(client, remarks, *, create):
    if create:
        client.click(named(client, 'Add', 'XCUIElementTypeButton'))
    else:
        path = node_cell_xpath(remarks) + '//XCUIElementTypeButton[@name="More Info"]'
        client.click(reveal(client, path))


def _verify_form(client, assignment):
    expected = assignment['proxy']
    for label, value in [('Address', expected['host']), ('Port', str(expected['port'])),
                         ('User', expected.get('username', '')), ('Remarks', node_name(assignment))]:
        element = field(client, label)
        actual = client.attribute(element, 'value')
        if not value and actual in {'Optional', 'Required', ''}:
            actual = ''
        if actual != value:
            raise WDAError('Saved proxy readback mismatch: ' + label)
    # Show Password is a real, observed Shadowrocket control on both test phones.
    # Compare in memory. Diagnostics may retain the authorized original screenshot.
    password = field(client, 'Password')
    if expected.get('password'):
        client.click(named(client, 'Show Password', 'XCUIElementTypeButton'))
        password = field(client, 'Password')
        if client.attribute(password, 'value') != expected['password']:
            raise WDAError('Saved proxy password readback mismatch')
    root = root_of(client)
    rows = [n for n in root.iter('XCUIElementTypeCell')
            if any(c.get('name') == 'Type' for c in n.iter('XCUIElementTypeStaticText'))]
    if len(rows) != 1 or not any(n.get('name') == 'Socks5' for n in rows[0].iter()):
        raise WDAError('Saved proxy protocol is not Socks5')
    # The field may be above the currently visible portion after form readback.
    reveal(client, cell_xpath('UDP Relay'))
    if _switch(client, 'UDP Relay')[0].get('value') != '0':
        raise WDAError('Saved UDP Relay is not disabled')


def orange_default_markers(png, window):
    """Read the real orange default-server dot absent from both phones' AX trees."""
    from PIL import Image
    image = Image.open(io.BytesIO(png)).convert('RGB')
    sx, sy = image.width / float(window['width']), image.height / float(window['height'])
    pixels = image.load()
    points = {(x,y) for y in range(image.height) for x in range(int(image.width*.18))
              if pixels[x,y][0] > 225 and 90 < pixels[x,y][1] < 190 and pixels[x,y][2] < 60}
    markers=[]
    while points:
        stack=[points.pop()]; component=[]
        while stack:
            point=stack.pop();component.append(point)
            for neighbor in [(point[0]-1,point[1]),(point[0]+1,point[1]),(point[0],point[1]-1),(point[0],point[1]+1)]:
                if neighbor in points:
                    points.remove(neighbor);stack.append(neighbor)
        left,right=min(p[0] for p in component),max(p[0] for p in component)
        top,bottom=min(p[1] for p in component),max(p[1] for p in component)
        width,height=(right-left+1)/sx,(bottom-top+1)/sy
        density=len(component)/((right-left+1)*(bottom-top+1))
        if 6<=width<=14 and 6<=height<=14 and .7<=width/height<=1.3 and .55<density<.95:
            markers.append({'x':(left+right+1)/2/sx,'y':(top+bottom+1)/2/sy,'width':width,'height':height})
    return markers


def verify_selection(client, remarks):
    deadline=time.monotonic()+8
    while time.monotonic()<deadline:
        selected=[n for n in root_of(client).iter('XCUIElementTypeCell')
                  if any(c.get('name') in {remarks,'Use Server '+remarks} for c in n.iter('XCUIElementTypeStaticText'))]
        if len(selected)==1:
            row=selected[0]
            if any(c.get('name')=='Use Server '+remarks for c in row.iter('XCUIElementTypeStaticText')):
                return {'selection_method':'native-use-server-label'}
            if 'Selected' in row.get('traits','') or row.get('value') in {'1','Selected'}:
                return {'selection_method':'native-selected-trait'}
            window=client.request('GET',client._session_path('/window/rect')).get('value',{})
            png=base64.b64decode(client.request('GET',client._session_path('/screenshot'))['value'],validate=True)
            markers=orange_default_markers(png,window)
            label=next(c for c in row.iter('XCUIElementTypeStaticText') if c.get('name') in {remarks,'Use Server '+remarks})
            matches=[m for m in markers if float(row.get('y')) < m['y'] < float(row.get('y'))+float(row.get('height'))
                     and max(0,float(row.get('x'))-12)<m['x']<float(label.get('x'))-5]
            if len(matches)==1:
                return {'selection_method':'original-screenshot-default-dot','marker':matches[0],
                        'screenshot_sha256':hashlib.sha256(png).hexdigest()}
        time.sleep(.3)
    raise WDAError('The assigned Shadowrocket node selection was not verified')


def configure(run, client, assignment):
    assignment = validate_assignment(assignment)
    remarks = node_name(assignment)
    with run.step('Configure assigned Shadowrocket SOCKS5 node', target=remarks,
                  metadata={'pair_key': assignment['pairKey'], 'country': assignment['country']}) as sid:
        home(client)
        set_switch(client, False)
        root = root_of(client)
        matches = [n for n in root.iter('XCUIElementTypeCell')
                   if any(c.get('name') in {remarks,'Use Server '+remarks} for c in n.iter('XCUIElementTypeStaticText'))]
        if len(matches) > 1:
            raise WDAError('Duplicate AutoVinted-owned nodes require review')
        _edit_owned(client, remarks, create=not matches)
        reused = False
        if matches:
            try:
                _verify_form(client, assignment)
                reused = True
            except WDAError as error:
                if 'Saved' not in str(error):
                    raise
        if not reused:
            click_name(client, 'Type')
            click_name(client, 'Socks5')
            proxy = assignment['proxy']
            for label, value in [('Address', proxy['host']), ('Port', proxy['port']),
                                 ('User', proxy.get('username', '')), ('Password', proxy.get('password', '')),
                                 ('Remarks', remarks)]:
                write_field(client, label, str(value))
            reveal(client, cell_xpath('UDP Relay'))
            set_switch(client, False, 'UDP Relay')
            client.click(named(client, 'Save', 'XCUIElementTypeButton'))
            home(client)
            _edit_owned(client, remarks, create=False)
            _verify_form(client, assignment)
        home(client)
        client.click(reveal(client, node_cell_xpath(remarks)))
        selection=verify_selection(client, remarks)
        click_name(client, 'Global Routing')
        click_name(client, 'Proxy')
        home(client)
        rows = [n for n in root_of(client).iter('XCUIElementTypeCell')
                if any(c.get('name') == 'Global Routing' for c in n.iter())]
        if len(rows) != 1 or not any(c.get('name') == 'Proxy' for c in rows[0].iter()):
            raise WDAError('Global Routing did not read back Proxy')
        reopened = set_switch(client, True)
        if _switch(client)[0].get('name') != remarks:
            raise WDAError('Connected Shadowrocket node does not match the assigned remarks')
        run.record_evidence(sid, {'pair_key': assignment['pairKey'], 'remarks': remarks,
            'protocol': 'Socks5', 'fields_readback_verified': True, 'password_readback_verified': True,
            'udp_relay': False, 'global_routing': 'Proxy', 'selected': True, 'connected_switch': True,
            'existing_user_nodes_deleted': False, 'existing_node_reused_without_rewrite': reused,
            'stalled_app_reopened_once': reopened, **selection})
    return connectivity_test(run, client, remarks)


def connectivity_test(run, client, remarks):
    with run.step('Run assigned Shadowrocket Connectivity Test', target=remarks) as sid:
        home(client)
        def observation():
            deadline=time.monotonic()+8
            while True:
                root = root_of(client)
                rows = [n for n in root.iter('XCUIElementTypeCell')
                        if not any(True for _ in n.iter('XCUIElementTypeSwitch'))
                        and any(c.get('name') in {remarks,'Use Server '+remarks} for c in n.iter('XCUIElementTypeStaticText'))]
                if len(rows)==1:break
                if time.monotonic()>=deadline:
                    capture_scene(run,client,'connectivity-row-not-unique')
                    raise WDAError('Assigned proxy test row is not unique (matches='+str(len(rows))+')')
                time.sleep(.25)
            values = [n.get('value', n.get('name', '')) for row in rows for n in row.iter('XCUIElementTypeStaticText') if visible(n)]
            return ([v for v in values if re.fullmatch(r'\d+(?:\.\d+)?\s*ms', v, re.I)],
                    [v for v in values if re.search(r'timeout|failed|error|超时|失败', v, re.I)])
        prior_delays,prior_failures=observation()
        click_name(client, 'Connectivity Test')
        deadline = time.monotonic() + 45
        fresh=not prior_delays and not prior_failures
        while time.monotonic() < deadline:
            delays,failures=observation()
            # The app retains its previous latency. Require clearing/progress or
            # a changed result after the actual test click before accepting it.
            fresh=fresh or (delays,failures)!=(prior_delays,prior_failures)
            if fresh and failures:
                raise WDAError('Assigned proxy connectivity failed: ' + '; '.join(failures)[:160])
            if fresh and len(delays) == 1:
                run.record_evidence(sid, {'connectivity_test': 'passed', 'latency': delays[0], 'remarks': remarks,'fresh_result':True})
                return {'passed': True, 'latency': delays[0]}
            time.sleep(.5)
        raise WDAError('Assigned proxy Connectivity Test returned no unique successful latency')


def phone_exit(run, client, assignment, phase, *, previous=None, expected=None, timeout=55, providers=None):
    from ..native_egress import probe
    # The family hint only selects the primary endpoint; it is never an expected result.
    hint = previous.get('family') if previous else assignment.get('egressFamily', 6)
    return probe(run, client, assignment, phase, previous=previous, family_hint=hint,
                 timeout=timeout, providers=providers)


def disconnect(run, client):
    with run.step('Disconnect assigned phone proxy before releasing network', target=SHADOWROCKET) as sid:
        home(client)
        set_switch(client, False)
        root = root_of(client)
        reopened = False
        if not any(n.get('name') in {'Not Connected', '未连接'} and visible(n) for n in root.iter()):
            reopened = _reopen_stalled_iphone11_proxy(client, root)
            if reopened:
                root = root_of(client)
        if not any(n.get('name') in {'Not Connected', '未连接'} and visible(n) for n in root.iter()):
            raise WDAError('Shadowrocket did not confirm Not Connected')
        capture_scene(run, client, 'phone-proxy-disconnected')
        result = {'disconnected': True, 'switch_enabled': False, 'stalled_app_reopened_once': reopened,
                  'checked_at': datetime.now(timezone.utc).isoformat()}
        run.record_evidence(sid, result)
        return result


def capture_scene(run, client, scenario):
    """Keep the original authorized network diagnostic once per scenario/layout."""
    root = root_of(client)
    app = next(root.iter('XCUIElementTypeApplication'), None)
    if app is not None and app.get('bundleId') not in {SHADOWROCKET, SAFARI} and app.get('name') not in {'Shadowrocket', 'Safari'}:
        return None  # This exception never authorizes Apple/system credential capture.
    geometry = client.request('GET', client._session_path('/window/rect')).get('value', {})
    key = hashlib.sha256(json.dumps([scenario, geometry], sort_keys=True).encode()).hexdigest()[:20]
    destination = codex_data_dir() / 'vinted-automation' / 'evidence' / 'network-scenes' / (key + '.png')
    destination.parent.mkdir(parents=True, exist_ok=True)
    reused=destination.exists()
    if not reused:
        data = base64.b64decode(client.request('GET', client._session_path('/screenshot'))['value'], validate=True)
        if not data.startswith(b'\x89PNG\r\n\x1a\n'):
            raise WDAError('Network screenshot was not PNG')
        destination.write_bytes(data)
    with run.step('Record original phone network scene', target=scenario) as sid:
        run.record_evidence(sid, {'path': str(destination), 'scenario': scenario, 'run_id': run.run_id,
                                 'original_screenshot': True, 'redacted': False,'reused_existing_scene':reused,
                                 'first_captured_at':datetime.fromtimestamp(destination.stat().st_mtime,timezone.utc).isoformat()})
    return str(destination)
