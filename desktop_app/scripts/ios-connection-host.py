"""Own the elevated USB tunnel process without allocating a console window."""

from datetime import datetime, timezone
import hashlib
import os
from pathlib import Path
import subprocess
import win32com.client
import win32job


def remove_orphaned_host(tools, log):
    """Repair only this installation's host left behind by an older launcher."""
    expected = subprocess.list2cmdline([str(tools / 'node.exe'), str(tools / 'start-remotexpc.mjs')])
    wmi = win32com.client.GetObject('winmgmts:')
    for process in wmi.ExecQuery("SELECT * FROM Win32_Process WHERE Name='node.exe'"):
        if str(process.CommandLine or '').casefold() != expected.casefold():
            continue
        if list(wmi.ExecQuery('SELECT ProcessId FROM Win32_Process WHERE ProcessId=' + str(process.ParentProcessId))):
            continue
        log.write('Stopping orphaned host from this installation: ' + str(process.ProcessId) + '\n')
        if process.ExecMethod_('Terminate').ReturnValue != 0:
            raise OSError('Could not stop the orphaned connection host')


def run_host(resources=None):
    resources = Path(__file__).resolve().parent if resources is None else Path(resources)
    tools = resources / 'ios-tools'
    installation = hashlib.sha256(str(resources).lower().encode()).hexdigest()[:12]
    logs = Path(os.environ['LOCALAPPDATA']) / 'AutoVinted' / 'ios-connection'
    logs.mkdir(parents=True, exist_ok=True)
    env = {key: value for key, value in os.environ.items()
           if key.upper() not in {'NODE_OPTIONS', 'NODE_PATH'}}
    with (logs / (installation + '.log')).open('a', encoding='utf-8') as log:
        log.write('\n' + datetime.now(timezone.utc).isoformat() + ' Starting iOS connection\n')
        log.flush()
        try:
            remove_orphaned_host(tools, log)
            job = win32job.CreateJobObject(None, '')
            try:
                limits = win32job.QueryInformationJobObject(job, win32job.JobObjectExtendedLimitInformation)
                limits['BasicLimitInformation']['LimitFlags'] |= win32job.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                win32job.SetInformationJobObject(job, win32job.JobObjectExtendedLimitInformation, limits)
                with subprocess.Popen([str(tools / 'node.exe'), str(tools / 'start-remotexpc.mjs')],
                    cwd=tools, env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                    creationflags=subprocess.CREATE_NO_WINDOW) as child:
                    try:
                        win32job.AssignProcessToJobObject(job, int(child._handle))
                    except Exception:
                        if child.poll() is None:
                            child.terminate()
                            raise
                    return child.wait()
            finally:
                job.Close()
        except Exception as error:
            log.write(str(error) + '\n')
            return 1


if __name__ == '__main__':
    raise SystemExit(run_host())
