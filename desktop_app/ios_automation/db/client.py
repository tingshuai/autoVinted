"""Convenience client for recording automation runs and steps."""
from contextlib import contextmanager
from datetime import datetime, timezone
import json
import os
import re
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
import uuid


_URL_QUERY = re.compile(r"(?i)\b(https?://[^\s?#\"'<>]+)\?[^\s#\"'<>]*")
_SECRET_PAIR = re.compile(
    r"(?i)\b(secret|token|cookie|authorization|recovery[_ -]?code)"
    r"(\s*[:=]\s*)([^\s,;&\"']+)"
)
_VERIFICATION_CODE_PAIR = re.compile(
    r"(?i)\b(verification[_ -]?code)(\s*[:=]\s*)([^\s,;&\"']+)"
)
_BEARER = re.compile(r"(?i)\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]+")


def sanitize_diagnostic(value, *, limit=600):
    """Keep local test diagnostics, including authorized passwords and verification codes."""
    text = str(value or "").replace("\r", " ").replace("\n", " ")
    text = _URL_QUERY.sub(r"\1?[query redacted]", text)
    text = _SECRET_PAIR.sub(r"\1\2[redacted]", text)
    text = _VERIFICATION_CODE_PAIR.sub(r"\1\2\3", text)
    text = _BEARER.sub(lambda match: match.group(1) + " [redacted]", text)
    return text[:limit]


class Recorder:
    def __init__(self, flow_name, *, project="Vinted", flow_version=None,
                 base_url=None, environment_id=None,
                 device_id=None, app_name=None, app_version=None, labels=None):
        base_url = base_url or os.environ.get("VINTED_TEST_DB_URL", "http://127.0.0.1:8765")
        self.base_url = base_url.rstrip("/")
        parsed = urlsplit(self.base_url)
        local_hosts = {"localhost", "127.0.0.1", "::1"}
        if parsed.scheme != "https" and not (parsed.scheme == "http" and parsed.hostname in local_hosts):
            raise ValueError("Non-local database endpoints must use HTTPS")
        self.run_id = str(uuid.uuid4())
        self.seq = 0
        self._request("POST", "/runs", {
            "id": self.run_id, "project": project, "flow_name": flow_name,
            "flow_version": flow_version, "status": "running",
            "environment_id": environment_id, "device_id": device_id,
            "app_name": app_name, "app_version": app_version,
            "labels_json": labels or [],
        })
        self._finished = False

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, traceback):
        if not self._finished:
            failed = exc_type is not None
            self.finish(
                "failed" if failed else "passed",
                result_code="unhandled_exception" if failed else "completed",
                summary="Run ended with an exception; see the recorded step details." if failed else "Run completed.",
            )
        return False

    def _request(self, method, path, payload=None):
        body = None if payload is None else json.dumps(payload).encode()
        headers = {"Content-Type": "application/json"}
        recorder_key = os.environ.get("AUTOVINTED_RECORDER_KEY")
        if recorder_key:
            headers["X-AutoVinted-Recorder"] = recorder_key
        req = Request(self.base_url + path, data=body, headers=headers, method=method)
        last_error = None
        for attempt in range(3 if method == 'PATCH' else 1):
            try:
                with urlopen(req, timeout=10) as response:
                    return json.loads(response.read())
            except (HTTPError, URLError, TimeoutError) as exc:
                last_error = exc
                if method != 'PATCH' or attempt == 2:
                    break
                time.sleep(0.25 * (attempt + 1))
        status = f' HTTP {last_error.code}' if isinstance(last_error, HTTPError) else ''
        raise RuntimeError(f"Test recorder request failed ({method} {path}){status}") from last_error

    @staticmethod
    def _now():
        return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")

    @contextmanager
    def step(self, action, *, target=None, metadata=None):
        self.seq += 1
        step_id = str(uuid.uuid4())
        started = time.monotonic()
        start_iso = self._now()
        self._request("POST", "/steps", {
            "id": step_id, "run_id": self.run_id, "seq": self.seq,
            "action": action, "target": target, "status": "running",
            "started_at": start_iso, "metadata_json": metadata or {},
        })
        try:
            yield step_id
        except Exception as exc:
            detail = sanitize_diagnostic(exc)
            try:
                self._request("PATCH", f"/steps/{step_id}", {
                    "status": "failed", "ended_at": self._now(),
                    "duration_ms": round((time.monotonic() - started) * 1000),
                    "error_type": type(exc).__name__,
                    "error_message": detail or "No additional safe diagnostic detail was available.",
                })
            except Exception as recorder_error:
                exc.add_note(sanitize_diagnostic(recorder_error))
            raise
        else:
            self._request("PATCH", f"/steps/{step_id}", {
                "status": "passed", "ended_at": self._now(),
                "duration_ms": round((time.monotonic() - started) * 1000),
            })

    def finish(self, status, *, result_code=None, summary=None):
        if status not in {"passed", "failed", "blocked", "cancelled"}:
            raise ValueError("invalid terminal run status")
        self._request("PATCH", f"/runs/{self.run_id}", {
            "status": status, "ended_at": self._now(),
            "result_code": result_code, "summary": summary,
        })
        self._finished = True

    def record_evidence(self, step_id, evidence):
        """Attach non-secret structured evidence to a step after it has been created."""
        self._request("PATCH", f"/steps/{step_id}", {"evidence_json": evidence})

    def update_context(self, *, device_id=None, environment_id=None, app_version=None, metadata=None):
        """Attach discovered non-sensitive device/runtime context to this run."""
        payload = {"metadata_json": metadata or {}}
        if device_id is not None:
            payload["device_id"] = device_id
        if environment_id is not None:
            payload["environment_id"] = environment_id
        if app_version is not None:
            payload["app_version"] = app_version
        self._request("PATCH", f"/runs/{self.run_id}", payload)


__all__ = ["Recorder"]
