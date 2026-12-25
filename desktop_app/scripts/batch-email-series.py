"""Sequential acceptance within the explicitly authorized batch; stop at verified email."""
import json
import subprocess
import sys
from pathlib import Path
ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT))
from db.client import Recorder
from test_db import ensure_db,get
sys.stdout.reconfigure(encoding='utf-8')
first=int(sys.argv[1]);assert first>=0
evidence=Path('D:/CodexData/CodexDownloads/vinted-test-evidence/batch-email')
ensure_db()
results=[]
with Recorder('Authorized batch sequential email acceptance',project='Vinted BitBrowser Desktop',flow_version='desktop-email-v5',app_name='AutoVinted') as run:
    print('RUN '+run.run_id,flush=True)
    # Build and verify the shared production gate before inventorying every country/batch.
    command=[sys.executable,str(ROOT/'desktop_app/scripts/record-command.py'),'Eligibility repair build, unit regression, and all-country batch inventory','powershell.exe','-NoProfile','-NonInteractive','-Command','$env:VINTED_RESTART_DEBUG_PORT="9337"; npm run build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npm test; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; node scripts/restart-production.mjs; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; node scripts/batch-email-inventory.mjs']
    subprocess.run(command,cwd=ROOT,check=True,timeout=120)
    inventory=json.loads((evidence/'all-account-inventory.json').read_text(encoding='utf-8'))
    with run.step('Inventory all countries and import batches through the account-list UI',metadata={'imports':inventory['imports'],'account_count':len(inventory['accounts'])}):
        assert len(inventory['accounts'])==sum(int(i['email_count']) for i in inventory['imports'])
    candidates=[a for a in inventory['accounts'] if a['enabled'] and a['eligibility']=='eligible']
    (evidence/'all-account-inventory.json').write_text(json.dumps({'run_id':run.run_id,'imports':inventory['imports'],'candidate_ids':[a['id'] for a in candidates],'accounts':inventory['accounts']},ensure_ascii=False,indent=2),encoding='utf-8')
    for candidate in candidates:
        account=candidate['id']
        country=candidate['country']
        with run.step('Run authorized account '+str(account)):
            command=[sys.executable,str(ROOT/'desktop_app/scripts/record-command.py'),f'{country} batch {candidate["import_id"]} account {account} production email validation','powershell.exe','-NoProfile','-NonInteractive','-Command',f'$env:BATCH_EMAIL_COUNTRY="{country}"; $env:VINTED_RESTART_DEBUG_PORT="9337"; node scripts/restart-production.mjs; if ($LASTEXITCODE -ne 0) {{ exit $LASTEXITCODE }}; node scripts/batch-email-live.mjs {account}']
            try:
                subprocess.run(command,cwd=ROOT,check=True,timeout=1500)
            except (subprocess.CalledProcessError,subprocess.TimeoutExpired) as error:
                print('START_ERROR '+json.dumps({'account_id':account,'country':country,'error':str(error)},ensure_ascii=False),flush=True)
                reconcile=[sys.executable,str(ROOT/'desktop_app/scripts/record-command.py'),f'{country} account {account} reconcile after terminal capture error','powershell.exe','-NoProfile','-NonInteractive','-Command',f'$env:BATCH_EMAIL_COUNTRY="{country}"; $env:VINTED_RESTART_DEBUG_PORT="9337"; node scripts/restart-production.mjs; if ($LASTEXITCODE -ne 0) {{ exit $LASTEXITCODE }}; node scripts/batch-email-terminal-reconcile.mjs {account}']
                subprocess.run(reconcile,cwd=ROOT,check=True,timeout=180)
        final=json.loads((evidence/f'{account}-final.json').read_text(encoding='utf-8'))
        if not (evidence/f'{account}-verified.json').exists() and (final['status']=='待验证邮箱' or final['status']=='未知' and final.get('confirmed')!='true'):
            with run.step('Recheck accepted or uncertain session without registering again',metadata={'account_id':account}):
                try:
                    subprocess.run([sys.executable,str(ROOT/'desktop_app/scripts/record-command.py'),f'{country} account {account} bound-session recovery','powershell.exe','-NoProfile','-NonInteractive','-Command',f'$env:BATCH_EMAIL_COUNTRY="{country}"; node scripts/batch-email-open.mjs {account} --verify'],cwd=ROOT,check=True,timeout=500)
                except (subprocess.CalledProcessError,subprocess.TimeoutExpired) as error:
                    print('RECOVERY_ERROR '+json.dumps({'account_id':account,'error':str(error)},ensure_ascii=False),flush=True)
        completed=(evidence/f'{account}-verified.json').exists()
        results.append({'account_id':account,'initial_result':final['status'],'email_verified':completed})
        (evidence/'series-progress.json').write_text(json.dumps({'run_id':run.run_id,'results':results,'complete':completed},indent=2),encoding='utf-8')
        print('ACCOUNT_RESULT '+json.dumps(results[-1]),flush=True)
        if completed:break
    else:
        run.finish('blocked',result_code='authorized_batch_exhausted',summary='No complete email verification in the remaining authorized accounts; see each account record.')
    with run.step('Verify batch steps persisted'):
        assert len(get('/steps?run_id='+run.run_id))==run.seq
