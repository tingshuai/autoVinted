"""Toggle WLAN using the uniquely identified Settings switch and restore it."""
from __future__ import annotations

import re
import time
import xml.etree.ElementTree as ET

from ..wda import WDAClient, WDAError
from ..localization import labels, normalize

SETTINGS_BUNDLE_ID = 'com.apple.Preferences'
SWITCH_XPATH = ("//XCUIElementTypeSwitch[@label='WLAN' or @name='WLAN' or "
                "@label='Wi-Fi' or @name='Wi-Fi' or @label='无线局域网' or @name='无线局域网']")
ROW_XPATH = ("//XCUIElementTypeButton[@label='WLAN' or @label='Wi-Fi' or "
             "starts-with(@label,'WLAN,') or starts-with(@label,'Wi-Fi,') or "
             "starts-with(@label,'WLAN，') or starts-with(@label,'Wi-Fi，') or "
             "@label='无线局域网' or starts-with(@label,'无线局域网，')]")
BACK_XPATH = '//XCUIElementTypeNavigationBar/XCUIElementTypeButton[1]'


class WLANUnavailable(WDAError):
    pass


def _switch_element(client: WDAClient, timeout: float = 4):
    return client.find('xpath', SWITCH_XPATH, timeout=timeout)


def _switch_snapshot_once(client: WDAClient) -> tuple[str, dict[str, float]]:
    """Read the uniquely labelled WLAN switch from the current AX tree.

    Some iOS Settings transitions leave Appium element IDs stale even though
    the live accessibility tree is current. Reading value and frame together
    from one tree avoids a second request through that stale element handle.
    """
    try:
        root = ET.fromstring(client.source())
    except ET.ParseError as exc:
        raise WDAError('Invalid Settings accessibility tree') from exc
    names = {'wlan', 'wi-fi', 'wifi', '无线局域网'}
    matches = []
    for node in root.iter('XCUIElementTypeSwitch'):
        label = (node.get('label') or node.get('name') or '').strip().casefold()
        if label not in names or node.get('visible', 'true').casefold() in {'false', '0'}:
            continue
        value = node.get('value')
        try:
            frame = {key: float(node.get(key, 'nan')) for key in ('x', 'y', 'width', 'height')}
        except (TypeError, ValueError):
            continue
        if value in {'0', '1'} and all(v == v and abs(v) < 5000 for v in frame.values()):
            matches.append((value, frame))
    if len(matches) != 1:
        raise WLANUnavailable('WLAN switch value and frame were not uniquely available')
    return matches[0]


def _switch_snapshot(client: WDAClient, timeout: float = 8) -> tuple[str, dict[str, float]]:
    deadline = time.monotonic() + timeout
    while True:
        try:
            return _switch_snapshot_once(client)
        except WLANUnavailable:
            if time.monotonic() >= deadline:
                raise
            time.sleep(.5)


def _switch(client: WDAClient) -> str:
    return _switch_snapshot(client)[0]


def _tap_switch(client: WDAClient) -> None:
    """Tap the center of the one visible WLAN switch from its live AX frame."""
    _, frame = _switch_snapshot(client)
    rect = client.request('GET', client._session_path('/window/rect')).get('value', {})
    width, height = rect.get('width'), rect.get('height')
    if not isinstance(width, (int, float)) or not isinstance(height, (int, float)):
        raise WDAError('WDA did not return a screen size for WLAN switch tapping')
    x = frame['x'] + frame['width'] / 2
    y = frame['y'] + frame['height'] / 2
    client.tap_relative(x / width, y / height)


def _wait_switch(client: WDAClient, expected: str, timeout: float = 12):
    deadline = time.monotonic() + timeout
    while True:
        try:
            if _switch(client) == expected:
                return
        except WLANUnavailable as exc:
            # Settings rebuilds the accessibility tree when Wi-Fi changes.
            # Wait for the switch to reappear without issuing another tap.
            if time.monotonic() >= deadline:
                raise WDAError('WLAN switch was unavailable while verifying the new state') from exc
        if time.monotonic() >= deadline:
            raise WDAError('WLAN switch did not reach the expected state')
        time.sleep(.5)


def set_switch(client: WDAClient, expected: str) -> None:
    """Retry one missed touch only after reading the live switch state."""
    if expected not in {'0', '1'}:
        raise ValueError('Invalid WLAN switch target')
    for attempt in range(2):
        if _switch(client) == expected:
            return
        _tap_switch(client)
        try:
            _wait_switch(client, expected)
            return
        except WDAError:
            if _switch(client) == expected:
                return
            if attempt:
                raise


def _open_wlan(client: WDAClient) -> str:
    # On repeat runs Settings can already be on the Wi-Fi page. Never click
    # an accessibility match called WLAN until its element type is known.
    for attempt in range(5):
        try:
            _switch_snapshot(client, timeout=1)
            return 'already_open' if attempt == 0 else 'opened_from_settings'
        except WDAError:
            pass
        try:
            row = client.find('xpath', ROW_XPATH, timeout=2)
        except WDAError:
            back = client.find('xpath', BACK_XPATH, timeout=2)
            client.click(back)
            continue
        client.click(row)
        _switch_snapshot(client, timeout=8)
        return 'opened_from_settings'
    raise WDAError('Could not navigate safely to the WLAN page')


def _network_connected(source: str) -> bool:
    try:
        root = ET.fromstring(source)
    except ET.ParseError as exc:
        raise WDAError('Invalid Settings source') from exc
    visible = lambda n: n.get('visible', 'true').casefold() not in {'false', '0'}
    # Settings can retain hidden pages during navigation. On the WLAN page,
    # require its enabled switch and exactly one selected network cell.
    switches = [n for n in root.iter('XCUIElementTypeSwitch')
                if visible(n) and (n.get('label') or n.get('name') or '').casefold()
                in {'wlan', 'wi-fi', 'wifi', '无线局域网'}]
    if switches:
        if len(switches) != 1 or switches[0].get('value') != '1':
            return False
        selected = [n for n in root.iter('XCUIElementTypeCell') if visible(n)
                    and 'Selected' in n.get('traits', '').split(', ')
                    and any(visible(c) and c.get('name') == 'checkmark'
                            for c in n.iter('XCUIElementTypeImage'))]
        return len(selected) == 1
    rows = []
    for n in root.iter('XCUIElementTypeButton'):
        label = n.get('label', '')
        if visible(n) and re.match(r'^(?:WLAN|Wi-Fi|无线局域网)[,，:]\s*', label, re.I):
            rows.append(label)
    if len(rows) != 1:
        return False
    # Check only WLAN's own summary. Bluetooth or another disconnected row
    # must not be mistaken for WLAN; never persist the network name.
    summary = re.split(r'[,，:]', rows[0], maxsplit=1)[-1].strip()
    value = normalize(summary)
    if not value or any(term in value for term in labels('not_connected')):
        return False
    return value not in ('off', '关闭', '關閉')


def run(run, client: WDAClient, *, strategy_id: str = 'wda-settings-accessibility-v2',
        reconnect_wait: float = 15) -> dict:
    if strategy_id not in ('wda-settings-accessibility-v2', 'wda-settings-xpath-v1'):
        raise WDAError('Unknown WLAN route identifier')
    with run.step('Open iOS WLAN settings', target=SETTINGS_BUNDLE_ID,
                  metadata={'action_id': 'wlan.toggle', 'strategy_id': strategy_id}) as step_id:
        route = _open_wlan(client)
        run.record_evidence(step_id, {'navigation': route, 'switch_identified_by_label': True})

    with run.step('Ensure WLAN starts enabled', target='iOS WLAN switch',
                  metadata={'action_id': 'wlan.toggle'}) as step_id:
        if _switch(client) != '1':
            _tap_switch(client)
            _wait_switch(client, '1')
        run.record_evidence(step_id, {'switch_enabled': True})

    restore_armed = False
    try:
        with run.step('Turn WLAN off and verify switch state', target='iOS WLAN switch',
                      metadata={'action_id': 'wlan.toggle'}) as step_id:
            # Arm before clicking so an exception during the click still restores.
            restore_armed = True
            _tap_switch(client)
            _wait_switch(client, '0')
            run.record_evidence(step_id, {'switch_enabled': False})
        with run.step('Turn WLAN on and verify switch state', target='iOS WLAN switch',
                      metadata={'action_id': 'wlan.toggle'}) as step_id:
            _tap_switch(client)
            _wait_switch(client, '1')
            restore_armed = False
            run.record_evidence(step_id, {'switch_enabled': True})
    finally:
        if restore_armed:
            with run.step('Restore WLAN after interrupted toggle', target='iOS WLAN switch',
                          metadata={'action_id': 'wlan.toggle'}) as step_id:
                if _switch(client) != '1':
                    _tap_switch(client)
                    _wait_switch(client, '1')
                run.record_evidence(step_id, {'switch_enabled': True})

    with run.step('Verify WLAN network reconnects', target='iOS Settings summary',
                  metadata={'action_id': 'wlan.toggle'}) as step_id:
        client.click(client.find('xpath', BACK_XPATH, timeout=5))
        deadline = time.monotonic() + reconnect_wait
        while True:
            connected = _network_connected(client.source())
            if connected or time.monotonic() >= deadline:
                break
            time.sleep(.5)
        run.record_evidence(step_id, {'switch_enabled': True, 'network_connected': connected})
        if not connected:
            raise WDAError('WLAN is on but Settings did not confirm a connected network')
    return {'action_id': 'wlan.toggle', 'strategy_id': strategy_id,
            'switch_enabled': True, 'network_connected': True}
