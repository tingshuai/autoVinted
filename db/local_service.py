#!/usr/bin/env python3
"""Small loopback-only SQLite service for Vinted test telemetry."""
import json
import hmac
import os
import sqlite3
import sys
import threading
from contextlib import closing, contextmanager
from uuid import uuid4
from urllib.parse import parse_qs, urlparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

DB_PATH = Path(os.environ.get("VINTED_TEST_DB", Path.home() / "CodexData/vinted-test-db/vinted-tests.sqlite3"))
SCHEMA_PATH = Path(__file__).with_name("schema.sql")
SESSION_KEY = os.environ.get("AUTOVINTED_RECORDER_KEY", "")


@contextmanager
def database_connection():
    # Transactions must release their connection as well as commit/roll back.
    with closing(sqlite3.connect(DB_PATH, timeout=1)) as db:
        with db:
            yield db


class RecorderServer(ThreadingHTTPServer):
    request_queue_size = 64
    daemon_threads = False

    def __init__(self, *args, **kwargs):
        self.request_slots = threading.BoundedSemaphore(32)
        super().__init__(*args, **kwargs)

    def get_request(self):
        connection, address = super().get_request()
        connection.settimeout(2)
        return connection, address

    def process_request(self, request, client_address):
        if not self.request_slots.acquire(blocking=False):
            try:
                request.settimeout(0.1)
                body = b'{"error":"recorder_busy"}'
                request.sendall(b'HTTP/1.0 503 Service Unavailable\r\nContent-Type: application/json\r\n'
                                + b'Content-Length: ' + str(len(body)).encode()
                                + b'\r\nConnection: close\r\n\r\n' + body)
            except OSError:
                pass
            finally:
                self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.request_slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.request_slots.release()


class Handler(BaseHTTPRequestHandler):
    ROUTES = {
        "/environments": ("environments", {"id", "os_family"}),
        "/devices": ("devices", {"id", "platform"}),
        "/runs": ("test_runs", {"id", "project", "flow_name", "status"}),
        "/steps": ("test_steps", {"id", "run_id", "seq", "action", "status"}),
        "/artifacts": ("artifacts", {"id", "run_id", "kind"}),
        "/secret-refs": ("secret_refs", {"id", "provider", "vault_name", "vault_item_ref", "purpose"}),
    }
    COLUMNS = {
        "environments": {"id", "os_family", "os_version", "host_label", "driver_name", "driver_version", "metadata_json"},
        "devices": {"id", "platform", "vendor", "model", "os_version", "alias", "fingerprint_hash", "metadata_json"},
        "test_runs": {"id", "project", "flow_name", "flow_version", "status", "started_at", "ended_at", "environment_id", "device_id", "app_name", "app_version", "result_code", "summary", "labels_json", "metadata_json"},
        "test_steps": {"id", "run_id", "seq", "action", "target", "status", "started_at", "ended_at", "duration_ms", "error_type", "error_message", "evidence_json", "metadata_json"},
        "artifacts": {"id", "run_id", "step_id", "kind", "local_path", "content_hash", "redacted", "metadata_json"},
        "secret_refs": {"id", "provider", "vault_name", "vault_item_ref", "purpose"},
    }
    FORBIDDEN = {"cookie", "cookies", "token", "otp_seed", "recovery_code", "authorization_url", "authorizationurl", "secret_value", "secret"}

    @classmethod
    def contains_forbidden(cls, value):
        if isinstance(value, dict):
            return any(str(k).lower() in cls.FORBIDDEN or cls.contains_forbidden(v) for k, v in value.items())
        if isinstance(value, list):
            return any(cls.contains_forbidden(v) for v in value)
        return False

    def respond(self, status, obj):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def authorized(self):
        if SESSION_KEY and not hmac.compare_digest(
            self.headers.get("X-AutoVinted-Recorder", "").encode(), SESSION_KEY.encode()
        ):
            self.respond(403, {"error": "recorder_access_denied"})
            return False
        return True

    def do_GET(self):
        if not self.authorized():
            return
        parsed = urlparse(self.path)
        if parsed.path == "/ready":
            try:
                with database_connection() as db:
                    probe = str(uuid4())
                    db.execute("INSERT INTO test_runs(id,project,flow_name,status) VALUES (?,'Recorder','Readiness','passed')", (probe,))
                    if db.execute("SELECT status FROM test_runs WHERE id=?", (probe,)).fetchone() != ("passed",):
                        return self.respond(503, {"error": "readback_mismatch"})
                    db.rollback()
            except sqlite3.Error:
                return self.respond(503, {"error": "database_not_writable"})
            return self.respond(200, {"status": "ok"})
        if parsed.path == "/health":
            with database_connection() as db:
                tables = [r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")]
                version = db.execute("SELECT MAX(version) FROM schema_migrations").fetchone()[0]
            return self.respond(200, {"status": "ok", "schema_version": version, "database": str(DB_PATH), "tables": tables})
        if parsed.path == "/runs":
            params = parse_qs(parsed.query)
            limit = max(1, min(int(params.get("limit", ["100"])[0]), 500))
            offset = max(0, int(params.get("offset", ["0"])[0]))
            with database_connection() as db:
                db.row_factory = sqlite3.Row
                rows = db.execute("SELECT * FROM test_runs WHERE (? IS NULL OR flow_name=?) AND (? IS NULL OR status=?) ORDER BY started_at DESC,id DESC LIMIT ? OFFSET ?", (params.get("flow_name", [None])[0], params.get("flow_name", [None])[0], params.get("status", [None])[0], params.get("status", [None])[0], limit, offset)).fetchall()
            return self.respond(200, [dict(r) for r in rows])
        if parsed.path == "/steps":
            run_id = parse_qs(parsed.query).get("run_id", [None])[0]
            if not run_id:
                return self.respond(400, {"error": "run_id_required"})
            with database_connection() as db:
                db.row_factory = sqlite3.Row
                rows = db.execute("SELECT * FROM test_steps WHERE run_id=? ORDER BY seq", (run_id,)).fetchall()
            return self.respond(200, [dict(r) for r in rows])
        if parsed.path == "/metrics":
            with database_connection() as db:
                db.row_factory = sqlite3.Row
                totals = db.execute("SELECT flow_name, COUNT(*) AS run_count, SUM(status='passed') AS passed, SUM(status='failed') AS failed, SUM(status='blocked') AS blocked FROM test_runs GROUP BY flow_name ORDER BY flow_name").fetchall()
                failures = db.execute("SELECT flow_name, result_code, COUNT(*) AS occurrences FROM test_runs WHERE status IN ('failed','blocked') GROUP BY flow_name,result_code ORDER BY occurrences DESC").fetchall()
                steps = db.execute("SELECT action, error_type, COUNT(*) AS occurrences, AVG(duration_ms) AS avg_duration_ms FROM test_steps GROUP BY action,error_type ORDER BY occurrences DESC").fetchall()
            return self.respond(200, {"runs_by_flow": [dict(r) for r in totals], "failure_codes": [dict(r) for r in failures], "steps": [dict(r) for r in steps]})
        if parsed.path.startswith("/runs/"):
            run_id = parsed.path.removeprefix("/runs/")
            with database_connection() as db:
                db.row_factory = sqlite3.Row
                row = db.execute("SELECT * FROM test_runs WHERE id=?", (run_id,)).fetchone()
            return self.respond(200, dict(row) if row else {"error": "not_found"})
        else:
            return self.respond(404, {"error": "not_found"})

    def do_POST(self):
        if not self.authorized():
            return
        route = self.ROUTES.get(self.path)
        if route is None:
            return self.respond(404, {"error": "not_found"})
        try:
            payload = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0"))))
            table, required = route
            if not isinstance(payload, dict) or not required <= payload.keys():
                return self.respond(400, {"error": "required_fields", "fields": sorted(required)})
            if self.contains_forbidden(payload):
                return self.respond(400, {"error": "sensitive_fields_not_accepted"})
            cols = [k for k in payload if k in self.COLUMNS[table]]
            if len(cols) != len(payload):
                return self.respond(400, {"error": "unknown_fields", "fields": sorted(set(payload) - self.COLUMNS[table])})
            vals = [payload[k] for k in cols]
            for i, key in enumerate(cols):
                if key.endswith("_json") and not isinstance(vals[i], str):
                    vals[i] = json.dumps(vals[i])
            with database_connection() as db:
                db.execute(f"INSERT INTO {table} ({','.join(cols)}) VALUES ({','.join('?' for _ in cols)})", vals)
            return self.respond(201, {"id": payload["id"], "status": "created"})
        except (ValueError, sqlite3.Error) as exc:
            return self.respond(400, {"error": type(exc).__name__})

    def do_PATCH(self):
        if not self.authorized():
            return
        parsed = urlparse(self.path)
        parts = parsed.path.strip("/").split("/")
        if len(parts) != 2 or parts[0] not in {"runs", "steps"}:
            return self.respond(404, {"error": "not_found"})
        table, record_id = ("test_runs" if parts[0] == "runs" else "test_steps"), parts[1]
        allowed = {"status", "ended_at", "duration_ms", "result_code", "summary", "error_type", "error_message", "evidence_json", "metadata_json", "device_id", "environment_id", "app_version"}
        try:
            payload = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0"))))
            if not isinstance(payload, dict) or not payload or not set(payload) <= allowed or self.contains_forbidden(payload):
                return self.respond(400, {"error": "invalid_or_sensitive_fields"})
            cols = list(payload)
            vals = [json.dumps(payload[k]) if k.endswith("_json") and not isinstance(payload[k], str) else payload[k] for k in cols]
            with database_connection() as db:
                cur = db.execute(f"UPDATE {table} SET {','.join(k+'=?' for k in cols)} WHERE id=?", (*vals, record_id))
            return self.respond(200 if cur.rowcount else 404, {"id": record_id, "updated": bool(cur.rowcount)})
        except (ValueError, sqlite3.Error) as exc:
            return self.respond(400, {"error": type(exc).__name__})

    def log_message(self, *_):
        pass


if __name__ == "__main__":
    os.umask(0o077)
    if os.environ.get("VINTED_TEST_DB_HOST", "127.0.0.1") != "127.0.0.1":
        raise SystemExit("Service must bind to loopback only")
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    if os.name != "nt":
        DB_PATH.parent.chmod(0o700)
    with database_connection() as db:
        db.execute("PRAGMA journal_mode=WAL")
        db.executescript(SCHEMA_PATH.read_text(encoding="utf-8"))
    if os.name != "nt":
        DB_PATH.chmod(0o600)
    with RecorderServer(("127.0.0.1", 0 if SESSION_KEY else 8765), Handler) as server:
        if SESSION_KEY:
            def watch_parent():
                sys.stdin.buffer.read()
                server.shutdown()

            threading.Thread(target=watch_parent, daemon=True).start()
            print(json.dumps({"port": server.server_port}), flush=True)
        else:
            print(f"SQLite service listening on 127.0.0.1:8765; database={DB_PATH}", flush=True)
        server.serve_forever()
