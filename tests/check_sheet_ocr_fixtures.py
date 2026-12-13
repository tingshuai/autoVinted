"""Test each offline language model on synthetic wireless and account screens."""
import subprocess
from pathlib import Path
from db.client import Recorder
import vinted_automation.offline_ocr as ocr

codes={'bg':'bul','hr':'hrv','cs':'ces','da':'dan','nl':'nld','en':'eng','et':'est','fi':'fin','fr':'fra','de':'deu','el':'ell','hu':'hun','ga':'gle','it':'ita','lv':'lav','lt':'lit','mt':'mlt','pl':'pol','pt':'por','ro':'ron','sk':'slk','sl':'slv','es':'spa','sv':'swe'}
ocr.APPLE_ACCOUNT='test@example.invalid'  # synthetic data only
misses=[]
with Recorder('Verify EU OCR on synthetic permission and authentication screens',app_name='Vinted',labels=['localization','synthetic']) as run:
 print('test_run_id='+run.run_id,flush=True)
 for locale,model in codes.items():
  for kind,state in [('wireless','wireless_permission'),('password','authorized_password')]:
   with run.step('Recognize synthetic localized sheet',target=locale,metadata={'locale':locale,'model':model,'kind':kind,'synthetic':True}) as sid:
    image=Path('/private/tmp/vinted-ocr-fixtures',locale+'-'+kind+'.png').read_bytes()
    group='eng+'+model if model!='eng' else 'eng'
    if locale == 'pl' and kind == 'password': group = 'pol'
    p=subprocess.run([str(ocr.BINARY),'stdin','stdout','-l',group,'--psm','11','tsv'],input=image,capture_output=True,timeout=25)
    result=ocr._classify_tsv(p.stdout.decode('utf-8',errors='replace'),modes=(state,),
                             account_verified_by_vision=(kind=='password')) if p.returncode==0 else {'state':'unknown'}
    ok=result['state']==state
    run.record_evidence(sid,{'recognized':ok,'engine_exit_code':p.returncode})
    if not ok: misses.append((locale,kind))
    print(locale,kind,'ok' if ok else 'miss',flush=True)
 if misses: run.finish('failed',result_code='ocr_fixture_misses',summary='One or more synthetic language and sheet combinations were not recognized; see step evidence.')
if misses: raise SystemExit(1)
