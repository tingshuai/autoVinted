"""Cooperative session keepalive while a mailbox RPC waits on its original result.

Only the input reader thread blocks on stdin. Every device command, including
heartbeats, runs on the task thread under WDAClient's device command lock.
No timer, extra mailbox call, registration action or global /status is used.
"""
from contextvars import ContextVar
from contextlib import contextmanager
from datetime import datetime, timezone
import queue
import threading
import time

from .wda import WDAError


_current_wait = ContextVar('ios_session_wait', default=None)


class SessionWait:
    def __init__(self, client, run, step_id, *, interval=45):
        if not 30 <= interval <= 60:
            raise ValueError('Session keepalive interval must be between 30 and 60 seconds')
        if not client.session_id:
            raise WDAError('A current session is required before waiting for mail')
        self.client, self.run, self.step_id = client, run, step_id
        self.session_id = client.session_id
        self.interval = interval
        self.started = time.monotonic()
        self.next_due = self.started + interval
        self.cancelled = False
        self.heartbeats = []
        self.failure = None

    def evidence(self):
        return {'keepalive': {'session_id': self.session_id, 'interval_seconds': self.interval,
                              'new_command_timeout_seconds': 1800, 'command': 'GET /session/:id/window/rect',
                              'elapsed_seconds': round(time.monotonic()-self.started, 3),
                              'heartbeats': self.heartbeats, 'cancelled': self.cancelled,
                              'failure': self.failure, 'automatic_session_recovery': False}}

    def persist(self):
        self.run.record_evidence(self.step_id, self.evidence())

    def tick(self, *, force=False):
        if self.cancelled:
            raise WDAError('The mailbox session wait has ended')
        if self.client._wait_cancelled.is_set():
            raise WDAError('The original session wait was cancelled; no heartbeat was sent')
        if self.failure:
            raise WDAError('The original Appium session failed during mailbox waiting', diagnostics=self.failure)
        if not force and time.monotonic() < self.next_due:
            return
        started = time.monotonic()
        observed_at = datetime.now(timezone.utc).isoformat()
        try:
            if self.client.session_id != self.session_id:
                raise WDAError('Mailbox waiting no longer owns the original Appium session',
                               diagnostics={'original_session_id': self.session_id,
                                            'current_session_id': self.client.session_id})
            self.client.keepalive()
            self.heartbeats.append({'observed_at': observed_at, 'session_id': self.session_id,
                                    'duration_ms': round((time.monotonic()-started)*1000), 'status': 'passed'})
        except WDAError as error:
            self.failure = {'message': str(error), **getattr(error, 'diagnostics', {})}
            self.heartbeats.append({'observed_at': observed_at, 'session_id': self.session_id,
                                    'duration_ms': round((time.monotonic()-started)*1000), 'status': 'failed'})
            self.persist()
            raise
        self.next_due = time.monotonic() + self.interval
        self.persist()


@contextmanager
def keep_session_alive(client, run, step_id, *, interval=45):
    wait = SessionWait(client, run, step_id, interval=interval)
    token = _current_wait.set(wait)
    try:
        yield wait
    except WDAError as error:
        wait.failure = {'message': str(error), **getattr(error, 'diagnostics', {})}
        raise
    finally:
        wait.cancelled = True
        _current_wait.reset(token)
        wait.persist()


def tick_session_wait():
    if wait := _current_wait.get():
        wait.tick()


def wait_seconds(seconds):
    """Preserve the existing wait budget while allowing periodic device reads."""
    deadline = time.monotonic() + seconds
    while (remaining := deadline-time.monotonic()) > 0:
        time.sleep(min(.5, remaining))
        tick_session_wait()


def read_rpc_line(stream):
    """Poll the original input read without submitting or consuming another RPC.

    If keepalive fails, stop device commands immediately, drain only this RPC's
    eventual reply, then surface the exact failure before any code can be used.
    This keeps cleanup from reading a late code reply as its own acknowledgement.
    The provider's existing mailbox wait budget is unchanged.
    """
    result = queue.Queue(maxsize=1)
    def receive():
        try:
            result.put((True, stream.readline()))
        except BaseException as error:
            result.put((False, error))
    threading.Thread(target=receive, name='ios-rpc-input', daemon=True).start()
    failure = None
    while True:
        try:
            ok, value = result.get(timeout=.5)
            break
        except queue.Empty:
            if failure is None:
                try:
                    tick_session_wait()
                except Exception as error:
                    failure = error
    if failure is not None:
        failure.add_note('Original mailbox RPC was drained without using its returned code; no session was recreated.')
        raise failure
    if not ok:
        raise value
    if not value:
        raise RuntimeError('Desktop request pipe closed before its original response arrived')
    return value
