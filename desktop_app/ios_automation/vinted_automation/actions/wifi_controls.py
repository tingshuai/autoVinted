"""Screenshot-confirmed saved-network touches for iPhone13,2 / iOS 16.6."""
import base64
import csv
import hashlib
import io
import json
import os
import subprocess
import xml.etree.ElementTree as ET
from PIL import Image
from ..offline_ocr import BINARY
from ..paths import codex_data_dir
from ..wda import WDAError


def locate_saved_network(tsv, name, width, height):
    lines = {}
    for word in csv.DictReader(io.StringIO(tsv), delimiter='\t'):
        if word.get('text', '').strip():
            key = tuple(word.get(k) for k in ('page_num', 'block_num', 'par_num', 'line_num'))
            lines.setdefault(key, []).append(word)
    found = {}
    for words in lines.values():
        text = ' '.join(w['text'].strip() for w in words)
        if text not in {'WLAN', 'MY NETWORKS', 'OTHER NETWORKS', name}:
            continue
        if min(float(w['conf']) for w in words) < 90:
            continue
        left = min(int(w['left']) for w in words)
        top = min(int(w['top']) for w in words)
        right = max(int(w['left']) + int(w['width']) for w in words)
        bottom = max(int(w['top']) + int(w['height']) for w in words)
        found.setdefault(text, []).append(((left + right) / 2 / width, (top + bottom) / 2 / height))
    if any(len(found.get(label, [])) != 1 for label in ('MY NETWORKS', 'OTHER NETWORKS', name)):
        raise WDAError('Saved network is not uniquely confirmed in the current WLAN screenshot')
    saved, other, target = (found[label][0] for label in ('MY NETWORKS', 'OTHER NETWORKS', name))
    titles = [point for point in found.get('WLAN', []) if point[1] < saved[1]]
    if not titles or not (0 < saved[1] < target[1] < other[1] < 1 and 0 < target[0] < .8):
        raise WDAError('Saved network screenshot section order does not match WLAN')
    return target


def tap_saved_network(client, name):
    from .wlan import _saved_network_candidates, SETTINGS_BUNDLE_ID
    route = getattr(client, 'device_route', None)
    if route is None or route.id != 'iphone12-ios16.6-legacy-v1':
        raise WDAError('Saved network screenshot touch is unavailable for this model route')
    active = client.request('POST', client._session_path('/execute/sync'),
        {'script': 'mobile: activeAppInfo', 'args': []}).get('value', {})
    if active.get('bundleId') != SETTINGS_BUNDLE_ID:
        raise WDAError('Settings is not foreground; no network touch sent')
    source = client.source()
    root = ET.fromstring(source)
    if name not in _saved_network_candidates(source, include_invisible=True) or any(
            n.get('visible') == 'true' for tag in ('XCUIElementTypeAlert', 'XCUIElementTypeSecureTextField', 'XCUIElementTypeTextField')
            for n in root.iter(tag)):
        raise WDAError('Current Settings hierarchy does not confirm the saved network')
    png = base64.b64decode(client.request('GET', client._session_path('/screenshot'))['value'], validate=True)
    width, height = Image.open(io.BytesIO(png)).size
    window = client.request('GET', client._session_path('/window/rect')).get('value', {})
    if height <= width or not window.get('width') or not window.get('height') or abs(
            width / height - window['width'] / window['height']) > .005:
        raise WDAError('WLAN screenshot and current window dimensions disagree')
    result = subprocess.run([str(BINARY), 'stdin', 'stdout', '-l', 'eng', '--psm', '11', 'tsv'],
        input=png, capture_output=True, timeout=30,
        creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0) if os.name == 'nt' else 0)
    if result.returncode:
        raise WDAError('WLAN screenshot OCR failed')
    x, y = locate_saved_network(result.stdout.decode('utf8'), name, width, height)
    name_hash = hashlib.sha256(name.encode()).hexdigest()
    folder = codex_data_dir() / 'vinted-automation/evidence/wifi-scenes'
    folder.mkdir(parents=True, exist_ok=True)
    key = hashlib.sha256(json.dumps(['saved-network-native-visibility', window, name_hash], sort_keys=True).encode()).hexdigest()[:20]
    path = folder / (key + '.png')
    reused = path.exists()
    if not reused:
        path.write_bytes(png)
    point = {'x': round(x * window['width']), 'y': round(y * window['height'])}
    client.request('POST', client._session_path('/wda/tap'), point)
    return {'method': 'current-screenshot-ocr', 'path': str(path), 'scene_reused': reused,
            'image_sha256': hashlib.sha256(png).hexdigest(), 'network_name_sha256': name_hash,
            'window': window, **point, 'tap_command_sent': True}
