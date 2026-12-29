"""Merge terminal real-phone runs referenced by online jobs; never overwrite rows."""
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import sqlite3

directory=Path('D:/CodexData/CodexDownloads/ios-network-evidence')
source_path=directory/'recorder.sqlite3'
target_path=Path(os.environ['APPDATA'])/'autovinted/recorder/evidence.sqlite3'
manifest=json.loads((directory/'ios-resume-library-source.json').read_text(encoding='utf8'))
assert not manifest['activeLeases'],'Finish actual network cleanup before importing evidence'
backup_dir=directory/('recorder-library-backup-'+datetime.now().strftime('%Y%m%d-%H%M%S'))
backup_dir.mkdir()

def digest(rows):
    return hashlib.sha256(json.dumps([dict(row) for row in rows],sort_keys=True).encode()).hexdigest()

with sqlite3.connect('file:'+source_path.as_posix()+'?mode=ro',uri=True) as source,sqlite3.connect(target_path,timeout=10) as target:
    source.row_factory=target.row_factory=sqlite3.Row
    assert source.execute("select count(*) from test_runs where status='running'").fetchone()[0]==0
    assert target.execute("select count(*) from test_runs where status='running'").fetchone()[0]==0
    for name,connection in [('source',source),('target-before',target)]:
        with sqlite3.connect(backup_dir/(name+'.sqlite3')) as backup:connection.backup(backup)
    target.execute('BEGIN IMMEDIATE')
    old={table:list(target.execute('select * from '+table+' order by id')) for table in ('test_runs','test_steps')}
    inserted={'test_runs':0,'test_steps':0};missing=[];selected=[]
    for run_id in manifest['runIds']:
        run=source.execute('select * from test_runs where id=?',(run_id,)).fetchone()
        if run is None:
            missing.append(run_id);continue
        assert run['status']!='running'
        selected.append(run_id)
        for table,rows in [('test_runs',[run]),('test_steps',list(source.execute('select * from test_steps where run_id=?',(run_id,))))]:
            for row in rows:
                existing=target.execute('select * from '+table+' where id=?',(row['id'],)).fetchone()
                if existing is not None:
                    assert dict(existing)==dict(row),'Refuse to overwrite conflicting evidence: '+table+'/'+row['id']
                    continue
                columns=list(row.keys())
                target.execute('insert into '+table+' ('+','.join(columns)+') values ('+','.join('?' for _ in columns)+')',tuple(row))
                inserted[table]+=1
    for table,rows in old.items():
        after=[target.execute('select * from '+table+' where id=?',(row['id'],)).fetchone() for row in rows]
        assert digest(after)==digest(rows),'Pre-existing evidence changed'
    for run_id in selected:
        for table,condition in [('test_runs','id'),('test_steps','run_id')]:
            assert digest(source.execute('select * from '+table+' where '+condition+'=? order by id',(run_id,)))==digest(
                target.execute('select * from '+table+' where '+condition+'=? order by id',(run_id,)))
    target.commit()
    integrity=target.execute('pragma quick_check').fetchone()[0];assert integrity=='ok'
    receipt={'capturedAt':datetime.now(timezone.utc).isoformat(),'source':str(source_path),'target':str(target_path),
        'backups':str(backup_dir),'inserted':inserted,'selectedRuns':selected,'missingSourceRuns':missing,
        'existingRowsUnchanged':True,'allSelectedRowsVerified':True,'integrity':integrity}
    (directory/'ios-resume-recorder-library-import.json').write_text(json.dumps(receipt,ensure_ascii=False,indent=2),encoding='utf8')
    print(json.dumps({k:v for k,v in receipt.items() if k not in {'selectedRuns','missingSourceRuns'}},ensure_ascii=False))
    print(json.dumps({'missingSourceCount':len(missing)}))
