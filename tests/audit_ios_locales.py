"""Audit App Store's two safe labels against installed iOS simulator resources."""
import json
import plistlib
import os
from pathlib import Path
from db.client import Recorder
from vinted_automation.localization import catalog, labels, normalize

root=Path(os.environ.get('VINTED_IOS_RESOURCE_ROOT', '/Library/Developer/CoreSimulator/Volumes/iOS_22G86/Library/Developer/CoreSimulator/Profiles/Runtimes/iOS 18.6.simruntime/Contents/Resources/RuntimeRoot/System/Library/PrivateFrameworks/MobileStoreUI.framework'))
version=os.environ.get('VINTED_IOS_RESOURCE_VERSION', '18.6')
results={}
mismatches=[]
with Recorder('Audit EU store labels against iOS simulator resources',app_name='Vinted',flow_version=version,labels=['localization','simulator-resource']) as run:
 print('test_run_id='+run.run_id,flush=True)
 for lang in sorted(catalog()['locales']):
  with run.step('Compare store labels with simulator localization resources',target=lang,metadata={'locale':lang,'ios_runtime':version}) as step:
   folder='pt_PT' if lang=='pt' else lang
   path=root/(folder+'.lproj')/'Localizable.strings'
   if not path.exists():
    result={'available':False}
   else:
    data=plistlib.load(path.open('rb')); a=data.get('ITEM_OFFER_BUTTON_GRATIS');b=data.get('ITEM_OFFER_BUTTON_INSTALL')
    result={'available':True,'get':a,'install':b,'get_matches':normalize(a) in labels('get'),'install_matches':normalize(b) in labels('install')}
    if not result['get_matches'] or not result['install_matches']:
     mismatches.append(lang)
   results[lang]=result
   run.record_evidence(step,result)
   print(lang,result,flush=True)
 if mismatches:
  run.finish('failed',result_code='ios_resource_mismatch',summary='Candidate catalog does not match some available iOS simulator store labels.')
print('resource_available',sum(r['available'] for r in results.values()),'of',len(results),flush=True)
if mismatches: raise SystemExit(1)
