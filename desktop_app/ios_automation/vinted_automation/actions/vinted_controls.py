"""Touch the actual checkbox square, avoiding links in legacy native labels."""
import base64
import hashlib
import io
import json
import time
import xml.etree.ElementTree as ET
from PIL import Image
from ..paths import codex_data_dir
from ..wda import WDAError

NAMES = {'register_screen_terms_and_conditions_checkbox', 'register_screen_newsletter_acception_checkbox'}


def checkbox_point(image, frame, window):
    """Locate one connected square outline inside the AX row's leading area."""
    sx, sy = image.width / window['width'], image.height / window['height']
    if abs(sx - sy) > .02 or image.height <= image.width:
        raise WDAError('Checkbox screenshot and window dimensions disagree')
    x, y, width, height = (float(frame[k]) for k in ('x','y','width','height'))
    if not (0 <= x < x + width <= window['width'] and 0 <= y < y + height <= window['height']):
        raise WDAError('Checkbox row is outside the current window')
    left, top = round(x*sx), round(y*sy)
    right, bottom = round((x+width*.12)*sx), round((y+height)*sy)
    pixels = image.convert('RGB').load()
    remaining = {(a,b) for a in range(left,right) for b in range(top,bottom)
                 if min(pixels[a,b]) < 210}
    candidates = []
    while remaining:
        pending = [remaining.pop()]
        component = []
        while pending:
            a,b = pending.pop();component.append((a,b))
            for neighbor in ((a-1,b),(a+1,b),(a,b-1),(a,b+1)):
                if neighbor in remaining:
                    remaining.remove(neighbor);pending.append(neighbor)
        min_x, max_x = min(p[0] for p in component), max(p[0] for p in component)
        min_y, max_y = min(p[1] for p in component), max(p[1] for p in component)
        w,h = max_x-min_x+1,max_y-min_y+1
        if (18 <= w/sx <= 32 and 18 <= h/sy <= 32 and .85 <= w/h <= 1.18
                and (min_x+max_x)/2 < left+(right-left)*.6 and len(component) >= w+h):
            candidates.append({'x':round((min_x+max_x)/2/sx), 'y':round((min_y+max_y)/2/sy)})
    if len(candidates) != 1:
        raise WDAError('Current checkbox row does not contain one unique visible square')
    return candidates[0]


def check_registration_box(client, name):
    from .google_signup import _vinted_email_signup_form
    route = getattr(client, 'device_route', None)
    if getattr(route,'vinted_checkbox_touch',None) != 'screenshot-square' or name not in NAMES:
        raise WDAError('Checkbox screenshot route is not verified for this device/control')
    source = client.source()
    if not _vinted_email_signup_form(source):
        raise WDAError('The current screen is not the native email registration form')
    root = ET.fromstring(source)
    matches = [n for n in root.iter('XCUIElementTypeButton') if n.get('name') == name
               and n.get('visible') == 'true' and n.get('enabled') != 'false']
    if len(matches) != 1:
        raise WDAError('Native registration checkbox is not unique and visible')
    node = matches[0]
    if node.get('value','').casefold() == 'box checked':
        return {'control':name,'already_checked':True,'touch_sent':False}
    if node.get('value','').casefold() != 'box unchecked':
        raise WDAError('Native registration checkbox state is unknown')
    active = client.request('POST',client._session_path('/execute/sync'),
        {'script':'mobile: activeAppInfo','args':[]}).get('value',{})
    if active.get('bundleId') != 'lt.manodrabuziai.fr':
        raise WDAError('Vinted is not foreground; no checkbox touch sent')
    window = client.request('GET',client._session_path('/window/rect')).get('value',{})
    png = base64.b64decode(client.request('GET',client._session_path('/screenshot'))['value'],validate=True)
    point = checkbox_point(Image.open(io.BytesIO(png)),node.attrib,window)
    folder = codex_data_dir()/'vinted-automation/evidence/registration-scenes'
    folder.mkdir(parents=True,exist_ok=True)
    key = hashlib.sha256(json.dumps(['legacy-checkbox-square',name,window],sort_keys=True).encode()).hexdigest()[:20]
    path = folder/(key+'.png');reused = path.exists()
    if not reused:path.write_bytes(png)
    client.request('POST',client._session_path('/wda/tap'),point)
    deadline = time.monotonic()+6
    while time.monotonic()<deadline:
        source = client.source()
        if not _vinted_email_signup_form(source):
            raise WDAError('Checkbox touch left the registration form; no repeat touch sent')
        boxes = [n for n in ET.fromstring(source).iter('XCUIElementTypeButton') if n.get('name') == name]
        if len(boxes)==1 and boxes[0].get('value','').casefold() == 'box checked':
            return {'control':name,'touch_sent':True,'checked_readback':True,'method':'current-screenshot-square',
                    'path':str(path),'scene_reused':reused,'image_sha256':hashlib.sha256(png).hexdigest(),**point}
        time.sleep(.25)
    raise WDAError('Checkbox touch did not read back checked; no repeat touch sent')
