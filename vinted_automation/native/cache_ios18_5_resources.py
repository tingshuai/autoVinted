from db.client import Recorder
from pathlib import Path
import plistlib,json,hashlib,os
root=Path('/private/tmp/vinted-ios18.5-inner/Library/Developer/CoreSimulator/Profiles/Runtimes/iOS 18.5.simruntime/Contents/Resources/RuntimeRoot')
source=root/'System/Library/PrivateFrameworks/MobileStoreUI.framework'
target=Path.home()/'CodexData/CodexDownloads/vinted-ios/runtime-18.5/store-resources'
langs='bg hr cs da nl en et fi fr de el hu ga it lv lt mt pl pt ro sk sl es sv'.split()
with Recorder('Cache verified iOS 18.5 App Store localization resources',app_name='Vinted',labels=['localization']) as run:
 print('test_run_id='+run.run_id,flush=True)
 with run.step('Verify mounted Apple simulator system version') as sid:
  sys=plistlib.load((root/'System/Library/CoreServices/SystemVersion.plist').open('rb'))
  run.record_evidence(sid,{'ios_version':sys['ProductVersion'],'build':sys['ProductBuildVersion']})
  if sys['ProductVersion']!='18.5':raise RuntimeError('Runtime version mismatch')
 target.mkdir(parents=True,exist_ok=True)
 entries={}
 for lang in langs:
  folder='pt_PT' if lang=='pt' else lang
  with run.step('Cache a simulator store localization resource',target=lang,metadata={'locale':lang}) as sid:
   src=source/(folder+'.lproj')/'Localizable.strings'
   if src.exists():
    data=src.read_bytes();d=plistlib.loads(data)
    if not all(isinstance(d.get(k),str) for k in ('ITEM_OFFER_BUTTON_GRATIS','ITEM_OFFER_BUTTON_INSTALL')):raise RuntimeError('Expected store labels absent')
    out=target/(folder+'.lproj')/'Localizable.strings';out.parent.mkdir(parents=True,exist_ok=True);out.write_bytes(data);os.chmod(out,0o600)
    entries[folder]=hashlib.sha256(data).hexdigest()
   run.record_evidence(sid,{'available':folder in entries})
 with run.step('Persist resource version and checksums') as sid:
  manifest={'ios_version':sys['ProductVersion'],'build':sys['ProductBuildVersion'],'files':entries}
  p=target/'manifest.json';p.write_text(json.dumps(manifest,indent=2)+'\n');os.chmod(p,0o600)
  run.record_evidence(sid,{'ios_version':'18.5','build':sys['ProductBuildVersion'],'locale_count':len(entries)})
  print('available_locale_count',len(entries),flush=True)
 media_source=root/'System/Library/PrivateFrameworks/AppleMediaServicesUI.framework'
 media_target=target.parent/'media-resources';media_target.mkdir(parents=True,exist_ok=True)
 media_entries={}
 for lang in langs:
  folder='pt_PT' if lang=='pt' else lang
  with run.step('Cache a simulator media localization resource',target=lang,metadata={'locale':lang}) as sid:
   src=media_source/(folder+'.lproj')/'Localizable.strings'
   if src.exists():
    data=src.read_bytes();d=plistlib.loads(data)
    if not all(isinstance(d.get(k),str) for k in ('ALWAYS_REQUIRE_OPTION','SIGN_IN_BUTTON_TITLE')):raise RuntimeError('Expected media labels absent')
    out=media_target/(folder+'.lproj')/'Localizable.strings';out.parent.mkdir(parents=True,exist_ok=True);out.write_bytes(data);os.chmod(out,0o600)
    media_entries[folder]=hashlib.sha256(data).hexdigest()
   run.record_evidence(sid,{'available':folder in media_entries})
 with run.step('Persist media resource version and checksums') as sid:
  manifest={'ios_version':sys['ProductVersion'],'build':sys['ProductBuildVersion'],'files':media_entries}
  p=media_target/'manifest.json';p.write_text(json.dumps(manifest,indent=2)+'\n');os.chmod(p,0o600)
  run.record_evidence(sid,{'ios_version':'18.5','build':sys['ProductBuildVersion'],'locale_count':len(media_entries)})
