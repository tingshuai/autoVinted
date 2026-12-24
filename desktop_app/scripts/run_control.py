import sys,subprocess,json
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0,'D:/work/workspace/VintedDesktop')
sys.path.insert(0,'D:/work/workspace/VintedDesktop/desktop_app/scripts')
from test_db import ensure_db
from automation_session import begin, end
mode=sys.argv[1]
if mode=='end-session':
 end()
 print('Automation session ended; mouse released')
 sys.exit(0)
if mode=='begin-session':
 print(json.dumps(begin(),ensure_ascii=False))
 sys.exit(0)
begin()
ensure_db()
pid=int(sys.argv[2])
args='"D:/CodexData/CodexDownloads/desktop-automation/bhmailer-control.py" '+mode+' '+str(pid)
ps="$p=Start-Process -FilePath 'D:/CodexData/CodexDownloads/desktop-automation/venv/Scripts/python.exe' -Verb RunAs -WindowStyle Hidden -ArgumentList '"+args+"' -PassThru -Wait; exit $p.ExitCode"
r=subprocess.run(['powershell','-NoProfile','-Command',ps],timeout=180,capture_output=True,text=True,encoding='utf-8',errors='replace')
print('launcher_exit',r.returncode)
if r.stderr:print(r.stderr)
p=Path('D:/CodexData/CodexDownloads/desktop-automation')/(mode+'-result.json')
if p.exists():
 d=json.loads(p.read_text(encoding='utf-8')); print(json.dumps({k:d.get(k) for k in ['mode','status','run_id','error','screenshot','failure_screenshot']},ensure_ascii=False))
else:print('No worker result produced')
