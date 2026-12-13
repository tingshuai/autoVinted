from db.client import Recorder
from vinted_automation.localization import catalog,labels,normalize
from pathlib import Path
import plistlib
import os
root=Path(os.environ.get('VINTED_IOS_MEDIA_RESOURCE_ROOT',str(Path.home()/'CodexData/CodexDownloads/vinted-ios/runtime-18.5/media-resources')))
mismatches=[]
with Recorder('Audit iOS 18.5 Apple media dialog labels',app_name='App Store',flow_version='18.5',labels=['localization','simulator-resource']) as run:
 print('test_run_id='+run.run_id,flush=True)
 for lang in sorted(catalog()['locales']):
  with run.step('Compare Apple media authentication label candidates',target=lang,metadata={'locale':lang}) as sid:
   folder='pt_PT' if lang=='pt' else lang;p=root/(folder+'.lproj')/'Localizable.strings'
   if not p.exists():r={'available':False}
   else:
    d=plistlib.load(p.open('rb'));r={'available':True}
    for key,k in [('always_require','ALWAYS_REQUIRE_OPTION'),('apple_sign_in','SIGN_IN_BUTTON_TITLE')]:
     val=d.get(k);r[key]=val;r[key+'_matches']=isinstance(val,str) and normalize(val) in labels(key)
     if not r[key+'_matches']:mismatches.append((lang,key))
   run.record_evidence(sid,r);print(lang,r,flush=True)
 if mismatches:run.finish('failed',result_code='ios_media_resource_mismatch',summary='Some available Apple media labels do not match the candidate catalog.')
if mismatches:raise SystemExit(1)
