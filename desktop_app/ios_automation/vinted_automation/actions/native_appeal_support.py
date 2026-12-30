"""iOS-only appeal evidence and text helpers; no registration or bit controls."""
import base64
from datetime import datetime,timezone
import hashlib
import json
from pathlib import Path
import re
import csv
import io
import os
import random
import subprocess
import time
import unicodedata
from ..paths import codex_downloads_dir
from ..wda import WDAError

def tap_inline_appeal(run,client,context):
    """The observed native footer exposes one rich-text AX node, not a link.

    Locate the teal appeal word in that node's current screenshot, after
    checking the selected official notice. No saved coordinates are used.
    """
    from xml.etree import ElementTree as ET
    from PIL import Image
    from ..offline_ocr import BINARY
    if getattr(getattr(client,'device_route',None),'id',None)!='iphone12-ios16.6-legacy-v1':
        raise WDAError('The inline appeal link route is not verified for this model/iOS')
    with run.step('Open the selected native official inline appeal link',target='current moderation notice') as step:
        root=ET.fromstring(client.source())
        notices=[n for n in root.iter('XCUIElementTypeOther') if n.get('name')=='portal_conversation_bubble_message'
            and context['shopName']+',' in n.get('label','') and 'permanently banned your account' in n.get('label','')
            and 'Vinted Moderation Team' in n.get('label','')]
        footers=[n for n in root.iter('XCUIElementTypeOther') if n.get('name')=='conversation_status_body'
            and n.get('visible')=='true' and 'you can submit an appeal.' in n.get('label','')]
        if len(notices)!=1 or len(footers)!=1:raise WDAError('The selected official notice and appeal footer are not unique')
        active=(client.request('POST',client._session_path('/execute/sync'),{'script':'mobile: activeAppInfo','args':[]})
            if client.appium_mode else client.request('GET','/wda/activeAppInfo')).get('value',{})
        if active.get('bundleId')!='lt.manodrabuziai.fr':raise WDAError('Vinted is not foreground for the inline link')
        try:rect=client.request('GET',client._session_path('/window/rect')).get('value',{})
        except WDAError:
            if client.appium_mode:raise
            rect=client.request('GET',client._session_path('/window/size')).get('value',{})
        binary=base64.b64decode(client.request('GET',client._session_path('/screenshot'))['value'],validate=True)
        image=Image.open(io.BytesIO(binary)).convert('RGB')
        sx,sy=image.width/rect['width'],image.height/rect['height']
        if abs(sx-sy)>.02:raise WDAError('Current screenshot and native window scales disagree')
        footer=footers[0];x,y,w,h=[float(footer.get(k)) for k in ('x','y','width','height')]
        if min(x,y)<0 or x+w>rect['width'] or y+h>rect['height']:raise WDAError('The entire appeal footer is not in the current screen')
        cropped=image.crop((round(x*sx),round(y*sy),round((x+w)*sx),round((y+h)*sy)))
        buffer=io.BytesIO();cropped.save(buffer,format='PNG')
        result=subprocess.run([str(BINARY),'stdin','stdout','-l','eng','--psm','6','tsv'],input=buffer.getvalue(),
            capture_output=True,timeout=30,creationflags=subprocess.CREATE_NO_WINDOW if os.name=='nt' else 0)
        if result.returncode:raise WDAError('Current appeal-footer OCR failed')
        words=[r for r in csv.DictReader(io.StringIO(result.stdout.decode('utf8')),delimiter='\t')
            if re.sub('[^a-z]','',r.get('text','').casefold())=='appeal' and float(r.get('conf','-1'))>=70]
        if len(words)!=1:raise WDAError('No unique high-confidence appeal word in the current footer')
        word=words[0];left,top,width,height=[int(word[k]) for k in ('left','top','width','height')]
        pixels=list(cropped.crop((left,top,left+width,top+height)).getdata())
        if sum(1 for r,g,b in pixels if g>r+30 and b>r+30)<10:raise WDAError('The appeal word is not the observed teal link')
        point={'x':round(x+(left+width/2)/sx),'y':round(y+(top+height/2)/sy)}
        time.sleep(random.uniform(.45,1.2))
        client.request('POST',client._session_path('/wda/tap'),point)
        proof={'official_notice_verified':True,'selected_shop_matched':True,'current_footer_verified':True,
            'unique_teal_appeal_word':True,'method':'live-footer-ocr','screenshot_sha256':hashlib.sha256(binary).hexdigest(),
            'notice_digest':text_digest(notices[0].get('label','')),**point}
        run.record_evidence(step,proof)
        return proof

def normalized(text):
    return ' '.join(unicodedata.normalize('NFC',str(text or '')).split())

def text_digest(text):
    return hashlib.sha256(normalized(text).encode('utf8')).hexdigest()

def acknowledged(text):
    text=normalized(text)
    return bool(re.search(r"(?:our team has received your appeal|we(?: have|['’]ve) received your appeal)",text,re.I)
        or (re.search(r'this is an automated response',text,re.I)
            and re.search(r'our team is working on your request\. please allow up to \d+ days for us to reply',text,re.I)
            and re.search(r'you don.t need to create another ticket for this issue',text,re.I)
            and re.search(r'team vinted',text,re.I)))

def capture_scene(run,client,context,scene,*,root=None):
    """Keep one original complete image per iOS scene/route and link reuses."""
    directory=codex_downloads_dir()/'ios-post-email-appeal'/'scenes'
    directory.mkdir(parents=True,exist_ok=True)
    route=getattr(getattr(client,'device_route',None),'id','unknown-route')
    if not re.fullmatch(r'[a-z0-9-]{1,100}',scene):raise ValueError('Invalid scene key')
    key=route+'-'+scene
    manifest=directory/(key+'.json')
    with run.step('Preserve complete iOS appeal scene: '+scene,target='original iPhone screen') as step:
        existing=json.loads(manifest.read_text(encoding='utf8')) if manifest.exists() else None
        if existing and Path(existing['file']).is_file():
            if hashlib.sha256(Path(existing['file']).read_bytes()).hexdigest()!=existing['sha256']:
                raise ValueError('The saved original appeal scene changed; preserve it for review')
            run.record_evidence(step,{'screenshot_reused':True,'original':existing,'scene':scene})
            return existing['file']
        binary=base64.b64decode(client.request('GET',client._session_path('/screenshot'))['value'],validate=True)
        if not binary.startswith(b'\x89PNG\r\n\x1a\n'):raise ValueError('Original screenshot is not PNG')
        image=directory/(key+'.png');image.write_bytes(binary)
        proof={'scene':scene,'file':str(image),'sha256':hashlib.sha256(binary).hexdigest(),
            'firstSeenUtc':datetime.now(timezone.utc).isoformat(),'accountId':context['accountId'],
            'udid':context['udid'],'runId':run.run_id,'stepId':step,'route':route,'redacted':False}
        manifest.write_text(json.dumps(proof,ensure_ascii=False,indent=2),encoding='utf8')
        if root is not None:
            from xml.etree import ElementTree as ET
            (directory/(key+'.xml')).write_text(ET.tostring(root,encoding='unicode'),encoding='utf8')
        run.record_evidence(step,{'screenshot_saved':True,'scene':scene,'original':proof})
        return str(image)
