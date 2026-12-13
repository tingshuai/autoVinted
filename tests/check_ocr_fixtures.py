"""Run actual offline OCR on synthetic EU-language install sheets."""
import json
import subprocess
from pathlib import Path
from db.client import Recorder
from vinted_automation.offline_ocr import BINARY, GROUPS, _classify_tsv, recognize_install

models={'bg':2,'hr':1,'cs':1,'da':0,'nl':0,'en':0,'et':1,'fi':0,'fr':0,'de':0,'el':2,'hu':1,'ga':2,'it':0,'lv':1,'lt':1,'mt':2,'pl':1,'pt':0,'ro':1,'sk':1,'sl':1,'es':0,'sv':0}
failures=[]
with Recorder('Verify offline EU OCR against synthetic screens', app_name='Vinted', labels=['localization','synthetic']) as run:
    print('test_run_id=' + run.run_id, flush=True)
    for locale, group in models.items():
        with run.step('Recognize synthetic EU install sheet', target=locale,
                      metadata={'locale':locale, 'model_group':group, 'synthetic':True}) as step:
            image=Path('/private/tmp/vinted-ocr-fixtures', locale+'.png').read_bytes()
            p=subprocess.run([str(BINARY),'stdin','stdout','-l',GROUPS[group], '--psm','11','tsv'],
                             input=image,capture_output=True,timeout=45)
            result=_classify_tsv(p.stdout.decode('utf-8',errors='replace')) if p.returncode == 0 else {'state':'unknown'}
            if result.get('state') != 'install':
                result=recognize_install(image)
            ok=result.get('state') == 'install'
            run.record_evidence(step, {'recognized':ok, 'engine_exit_code':p.returncode})
            if not ok: failures.append(locale)
            print(locale, 'ok' if ok else 'not recognized', flush=True)
    if failures:
        run.finish('failed', result_code='ocr_fixture_misses', summary='Some synthetic language fixtures were not recognized; see locale step evidence.')
if failures: raise SystemExit(1)
