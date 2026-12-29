"""Snapshot modified source and existing evidence for a user-requested pause."""
from pathlib import Path
import hashlib
import json
import shutil
import sqlite3
import subprocess
import sys
from datetime import datetime,timezone
from zipfile import ZipFile,ZIP_DEFLATED
root=Path(__file__).resolve().parents[2]
destination=Path(sys.argv[1]).resolve()
evidence=Path('D:/CodexData/CodexDownloads/ios-network-evidence').resolve()
if not destination.is_relative_to(evidence) or not destination.name.startswith('archive-'):raise SystemExit('Unexpected archive path')
destination.mkdir(parents=True,exist_ok=True)
def git(*args):return subprocess.check_output(['git',*args],cwd=root)
branch=git('branch','--show-current').decode().strip()
if branch!='AutoVinted-bit-ios':raise SystemExit('Unexpected branch')
baseline='6ef234e8a36db40eb36f9f403bbedef5f3572c7b'
subprocess.run(['git','merge-base','--is-ancestor',baseline,'HEAD'],cwd=root,check=True)
files=set(git('diff','--name-only','-z',baseline).decode('utf8').split('\0'))
files.update(git('ls-files','--others','--exclude-standard','-z').decode('utf8').split('\0'))
files.discard('')
manifest={'archivedAt':datetime.now(timezone.utc).isoformat(),'status':'paused-by-user','branch':branch,
    'head':git('rev-parse','HEAD').decode().strip(),'baseline':baseline,'workspace':str(root),'sourceFiles':[],'evidenceFiles':[]}
(destination/'git-status.txt').write_bytes(git('status','--short'))
(destination/'working-tree.patch').write_bytes(git('diff','--binary','HEAD'))
(destination/'feature-changes.patch').write_bytes(git('diff','--binary',baseline))
subprocess.run(['git','bundle','create',str(destination/'feature-branch.bundle'),branch],cwd=root,check=True)
subprocess.run(['git','bundle','verify',str(destination/'feature-branch.bundle')],cwd=root,check=True,capture_output=True)
with ZipFile(destination/'code-snapshot.zip','w',compression=ZIP_DEFLATED,compresslevel=6) as archive:
    for name in sorted(files):
        path=root/name
        if not path.is_file() or not path.resolve().is_relative_to(root):continue
        data=path.read_bytes();archive.writestr(name,data)
        manifest['sourceFiles'].append({'path':name,'bytes':len(data),'sha256':hashlib.sha256(data).hexdigest()})
with ZipFile(destination/'code-snapshot.zip') as archive:
    if archive.testzip() is not None:raise RuntimeError('Code archive failed CRC verification')
    for entry in manifest['sourceFiles']:
        if hashlib.sha256(archive.read(entry['path'])).hexdigest()!=entry['sha256']:raise RuntimeError('Source digest mismatch')
source_db=evidence/'recorder.sqlite3'
with sqlite3.connect('file:'+source_db.as_posix()+'?mode=ro',uri=True) as source,sqlite3.connect(destination/'recorder.sqlite3') as backup:
    source.backup(backup)
    manifest['recorder']={'integrity':backup.execute('pragma quick_check').fetchone()[0],
        'runs':backup.execute('select count(*) from test_runs').fetchone()[0],
        'steps':backup.execute('select count(*) from test_steps').fetchone()[0],
        'running':backup.execute("select count(*) from test_runs where status='running'").fetchone()[0]}
    if manifest['recorder']['integrity']!='ok':raise RuntimeError('Recorder backup failed integrity check')
prefixes=('full-live','postgres-acceptance','usb-','devices-concurrent-live','amg-diagnostic',
          'wifi-recovery-','cleanup-diagnostic','desktop-final-tests','refresh-diagnostic',
          'sr-readonly-','settings-visibility-','parallel-network-','cleanup-recovery-',
          'recovery-readback-','desktop-resume','ios-resume-','vinted-form-',
          'devices-second-network-passed')
target_evidence=destination/'evidence';target_evidence.mkdir(exist_ok=True)
for path in evidence.iterdir():
    if path.is_file() and path.name.startswith(prefixes) and path.suffix in {'.json','.png','.log'}:
        shutil.copy2(path,target_evidence/path.name)
        manifest['evidenceFiles'].append({'path':'evidence/'+path.name,'sha256':hashlib.sha256(path.read_bytes()).hexdigest()})
original_scenes=Path('D:/CodexData/vinted-automation/evidence')
scene_files=[]
for folder in ('network-scenes','amg-scenes','wifi-scenes','registration-scenes'):
    scene_files.extend((path,Path(folder)/path.name) for path in (original_scenes/folder).glob('*.png'))
with sqlite3.connect('file:'+(destination/'recorder.sqlite3').as_posix()+'?mode=ro',uri=True) as backup:
    from uuid import UUID
    for (run_id,) in backup.execute('select id from test_runs'):
        path=original_scenes/('blocked-'+str(UUID(run_id))+'.png')
        if path.is_file():scene_files.append((path,Path('blocked-scenes')/path.name))
for path,relative in scene_files:
    target=target_evidence/relative;target.parent.mkdir(parents=True,exist_ok=True)
    shutil.copy2(path,target)
    manifest['evidenceFiles'].append({'path':'evidence/'+relative.as_posix(),'sha256':hashlib.sha256(path.read_bytes()).hexdigest()})
shutil.copy2(root/'docs/desktop/ios-network-handoff.md',destination/'STATUS.md')
shutil.copy2(root/'docs/desktop/ios-network-implementation.md',destination/'implementation-ledger.md')
manifest['originalEvidenceRoots']=[str(evidence),'D:/CodexData/vinted-automation/evidence']
for path in [destination/'code-snapshot.zip',destination/'recorder.sqlite3',destination/'working-tree.patch',destination/'feature-changes.patch',destination/'feature-branch.bundle']:
    manifest[path.name]={'bytes':path.stat().st_size,'sha256':hashlib.sha256(path.read_bytes()).hexdigest()}
(destination/'manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2),encoding='utf8')
print(json.dumps({'archive':str(destination),'sourceFiles':len(manifest['sourceFiles']),
    'evidenceFiles':len(manifest['evidenceFiles']),'recorder':manifest['recorder'],'sourceDigestsVerified':True},ensure_ascii=False))
