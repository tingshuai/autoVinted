"""Keep a Windows iOS worker and its descendants in one lifetime-owned job."""

from __future__ import annotations

import os
import threading


_job_handle: int | None = None
_job_lock = threading.Lock()


def ensure_worker_process_job() -> None:
    """Contain descendants before creating them, including during forced exit.

    Assigning the worker first makes child job membership atomic with process
    creation. A child cannot outlive a worker killed between Popen and a later
    AssignProcessToJobObject call. Descendants inherit this job without inheriting
    its handle, so killing the worker closes the last handle and kills the tree.

    Keep the raw handle until Windows tears down the worker. Closing it in an
    interpreter finalizer would also terminate this still-running worker and
    could replace its normal exit code. A WDA lease closes its own processes as
    usual; it must never close this worker-lifetime handle.
    """
    global _job_handle
    if os.name != "nt":
        return
    with _job_lock:
        if _job_handle is not None:
            return
        import win32api
        import win32job

        job = win32job.CreateJobObject(None, "")
        try:
            limits = win32job.QueryInformationJobObject(
                job, win32job.JobObjectExtendedLimitInformation
            )
            limits["BasicLimitInformation"]["LimitFlags"] |= (
                win32job.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            )
            win32job.SetInformationJobObject(
                job, win32job.JobObjectExtendedLimitInformation, limits
            )
            # Detach before assigning this process: no Python handle finalizer
            # may close a job which already contains its own worker.
            handle = job.Detach()
        except BaseException:
            job.Close()
            raise
        try:
            win32job.AssignProcessToJobObject(handle, win32api.GetCurrentProcess())
        except BaseException:
            win32api.CloseHandle(handle)
            raise
        _job_handle = handle
