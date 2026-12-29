"""Read the observed legacy AMG menu when its root AX window is unavailable."""
import base64
import csv
import hashlib
import io
import json
import os
import subprocess
from PIL import Image
from ..offline_ocr import BINARY
from ..paths import codex_data_dir
from ..wda import WDAError

def locate_one_tap(tsv, width, height):
    lines={}
    for word in csv.DictReader(io.StringIO(tsv),delimiter='\t'):
        if word.get('text','').strip():
            key=tuple(word.get(k) for k in ('page_num','block_num','par_num','line_num'))
            lines.setdefault(key,[]).append(word)
    labels={}
    for words in lines.values():
        text=''.join(w['text'].strip() for w in words)
        if text not in {'AMG','备份记录','一键新机','原始机器'}:continue
        if min(float(w['conf']) for w in words)<90:continue
        left=min(int(w['left']) for w in words);top=min(int(w['top']) for w in words)
        right=max(int(w['left'])+int(w['width']) for w in words)
        bottom=max(int(w['top'])+int(w['height']) for w in words)
        labels.setdefault(text,[]).append(((left+right)/2/width,(top+bottom)/2/height))
    if any(len(labels.get(label,[]))!=1 for label in ('AMG','备份记录','一键新机','原始机器')):
        raise WDAError('AMG screenshot did not expose the unique reviewed menu labels')
    title,backup,target,original=(labels[label][0] for label in ('AMG','备份记录','一键新机','原始机器'))
    if not (0<title[1]<.25 and title[1]<backup[1]<target[1]<original[1]<.8 and 0<target[0]<.4):
        raise WDAError('AMG screenshot menu order did not match the observed layout')
    return {'x_ratio':target[0],'y_ratio':target[1],'control':'一键新机','method':'current-screenshot-ocr'}

def one_tap_target(client,reference_window):
    png=base64.b64decode(client.request('GET',client._session_path('/screenshot'))['value'],validate=True)
    image=Image.open(io.BytesIO(png));width,height=image.size
    if height<=width:raise WDAError('AMG OCR requires the observed portrait orientation')
    result=subprocess.run([str(BINARY),'stdin','stdout','-l','chi_sim+eng','--psm','11','tsv'],
        input=png,capture_output=True,timeout=30,
        creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0) if os.name=='nt' else 0)
    if result.returncode:raise WDAError('AMG Chinese OCR is unavailable; verify the packaged chi_sim model')
    target=locate_one_tap(result.stdout.decode('utf8'),width,height)
    window=client.request('GET',client._session_path('/window/rect')).get('value',{})
    if not reference_window or any(window.get(k)!=reference_window.get(k) for k in ('width','height')):
        raise WDAError('AMG window differs from this session\'s verified phone dimensions')
    if not window.get('width') or not window.get('height') or abs(width/height-window['width']/window['height'])>.005:
        raise WDAError('AMG screenshot and live WDA window dimensions disagree')
    folder=codex_data_dir()/'vinted-automation/evidence/amg-scenes';folder.mkdir(parents=True,exist_ok=True)
    key=hashlib.sha256(json.dumps(['legacy-amg-one-tap',window],sort_keys=True).encode()).hexdigest()[:20]
    path=folder/(key+'.png');reused=path.exists()
    if not reused:path.write_bytes(png)
    return {**target,'x':round(target['x_ratio']*window['width']), 'y':round(target['y_ratio']*window['height']),
            'image_sha256':hashlib.sha256(png).hexdigest(),'path':str(path),'scene_reused':reused,
            'window':window}

def click_one_tap(client,target):
    client.request('POST',client._session_path('/actions'),{'actions':[{'type':'pointer','id':'touch',
        'parameters':{'pointerType':'touch'},'actions':[{'type':'pointerMove','duration':0,'x':target['x'],'y':target['y']},
        {'type':'pointerDown','button':0},{'type':'pause','duration':120},{'type':'pointerUp','button':0}]}]})
