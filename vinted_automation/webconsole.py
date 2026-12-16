"""Loopback WebSocket console for independent Vinted device actions."""

from __future__ import annotations

import base64
import hashlib
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import socket
import struct
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone
from urllib.parse import urlencode
from urllib.request import urlopen


HOST = "127.0.0.1"
PORT = int(os.environ.get("VINTED_WEB_PORT", "8766"))
DB_URL = os.environ.get("VINTED_TEST_DB_URL", "http://127.0.0.1:8765").rstrip("/")
ROOT = Path(__file__).resolve().parent.parent
PAGE = ROOT / "vinted_automation" / "webconsole.html"
ACTIONS = {
    "vinted.reinstall": "Vinted uninstall/reinstall",
    "environment.refresh": "Environment refresh",
    "vinted.google_register": "Vinted Google registration",
    "vinted.password_number": "Vinted password and AD/phone number maintenance",
    "amg.backup.rename": "AMG backup rename (uses latest verified Task 4 number)",
}
ACTIVE = threading.Lock()


def _read_db(path: str):
    with urlopen(DB_URL + path, timeout=3) as response:
        return json.loads(response.read())


def _frame(payload: bytes, opcode: int = 1) -> bytes:
    size = len(payload)
    head = bytes([0x80 | opcode])
    if size < 126:
        return head + bytes([size]) + payload
    if size < 65536:
        return head + bytes([126]) + struct.pack("!H", size) + payload
    return head + bytes([127]) + struct.pack("!Q", size) + payload


def _send(ws, message: dict):
    data = json.dumps(message, ensure_ascii=False).encode("utf-8")
    ws.sendall(_frame(data))


def _receive(ws):
    def exact(size):
        data = bytearray()
        while len(data) < size:
            chunk = ws.recv(size - len(data))
            if not chunk:
                raise ConnectionError("websocket closed")
            data.extend(chunk)
        return bytes(data)

    first = exact(2)
    opcode, sizebyte = first
    opcode &= 0x0F
    size = sizebyte & 0x7F
    if size == 126:
        size = struct.unpack("!H", exact(2))[0]
    elif size == 127:
        size = struct.unpack("!Q", exact(8))[0]
    mask = exact(4) if sizebyte & 0x80 else b""
    chunks = bytearray()
    while len(chunks) < size:
        chunks.extend(exact(size - len(chunks)))
    if mask:
        for i in range(len(chunks)):
            chunks[i] ^= mask[i % 4]
    if opcode == 8:
        raise ConnectionError("websocket closed")
    return json.loads(chunks.decode("utf-8")) if opcode == 1 else None


def _event(ws, kind, **data):
    try:
        _send(ws, {"type": kind, **data})
        return True
    except (OSError, ConnectionError):
        return False


def _run_action(ws, action_id, account_index=1, account_row=None):
    if action_id not in ACTIONS:
        _event(ws, "error", message="Unknown action")
        return
    if not ACTIVE.acquire(blocking=False):
        _event(ws, "error", message="Another action is already running")
        return
    try:
        _event(ws, "status", status="starting", action=action_id,
               message="Starting the independent action")
        started = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        command = [sys.executable, "-m", "vinted_automation", "action", action_id]
        if action_id == "vinted.google_register":
            command.extend(["--account-index", str(account_index)])
        if action_id == "vinted.password_number":
            if not isinstance(account_row, int) or not 3 <= account_row <= 30:
                _event(ws, "error", message="Task 4 requires a valid workbook row")
                return
            command.extend(["--account-row", str(account_row)])
        for flag, env_name in (("--wda-url", "VINTED_WDA_URL"),
                               ("--udid", "VINTED_XCODE_UDID"),
                               ("--device-id", "VINTED_COREDEVICE_ID")):
            value = os.environ.get(env_name)
            if value:
                command.extend([flag, value])
        process = subprocess.Popen(command, cwd=ROOT, stdin=subprocess.DEVNULL,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                   start_new_session=True)
        _event(ws, "status", status="running", action=action_id,
               message="Action process started; waiting for Recorder steps")
        run_id = None
        seen_steps = {}
        last_runs_error = None
        process_exit_deadline = None
        while True:
            if run_id is None:
                try:
                    query = urlencode({"flow_name": ACTIONS[action_id], "limit": 20})
                    runs = _read_db("/runs?" + query)
                    candidate = next((row for row in runs if row.get("started_at", "") >= started
                                      and row.get("status") in {"running", "passed", "failed", "blocked"}), None)
                    if candidate:
                        run_id = candidate["id"]
                        _event(ws, "run", run_id=run_id, status=candidate.get("status"),
                               flow_name=ACTIONS[action_id])
                        last_runs_error = None
                except Exception as exc:
                    last_runs_error = type(exc).__name__
            if run_id:
                try:
                    steps = _read_db("/steps?" + urlencode({"run_id": run_id}))
                    for step in steps:
                        key = step.get("id")
                        state = (step.get("status"), step.get("ended_at"), step.get("error_type"))
                        if seen_steps.get(key) != state:
                            seen_steps[key] = state
                            _event(ws, "step", step={k: step.get(k) for k in
                                   ("seq", "action", "target", "status", "duration_ms",
                                    "error_type", "error_message")})
                    run = _read_db("/runs/" + run_id)
                    if run.get("status") in {"passed", "failed", "blocked", "cancelled"}:
                        # Re-read after observing the terminal run state so a final
                        # step transition cannot be left looking "running" in the UI.
                        final_steps = _read_db("/steps?" + urlencode({"run_id": run_id}))
                        for step in final_steps:
                            _event(ws, "step", step={k: step.get(k) for k in
                                   ("seq", "action", "target", "status", "duration_ms",
                                    "error_type", "error_message")})
                        if process.poll() is None:
                            process.wait(timeout=1)
                        _event(ws, "complete", run_id=run_id, status=run["status"],
                               summary=run.get("summary"), exit_code=process.poll())
                        return
                except Exception:
                    pass
            # Recorder writes its terminal run update immediately before the
            # action process exits. Keep polling briefly after exit so a
            # transient DB read failure cannot turn a recorded success into
            # an "unknown" console result (or miss the initial run insert).
            if process.poll() is not None:
                if process_exit_deadline is None:
                    process_exit_deadline = time.monotonic() + 10
                if time.monotonic() >= process_exit_deadline:
                    break
            time.sleep(0.5)
        # Recorder may fail before creating a row (for example, if its local DB is down).
        # Make one final reconciliation attempt before falling back to unknown.
        final_status = None
        if run_id:
            try:
                run = _read_db("/runs/" + run_id)
                if run.get("status") in {"passed", "failed", "blocked", "cancelled"}:
                    for step in _read_db("/steps?" + urlencode({"run_id": run_id})):
                        _event(ws, "step", step={k: step.get(k) for k in
                               ("seq", "action", "target", "status", "duration_ms",
                                "error_type", "error_message")})
                    final_status = run["status"]
            except Exception:
                pass
        _event(ws, "complete", run_id=run_id,
               status=final_status or ("failed" if process.returncode else "unknown"),
               exit_code=process.returncode,
               summary=("Action process ended; final status was recovered from Recorder."
                        if final_status else "Action process ended; inspect the local database service if no run was recorded."),
               recorder_error=last_runs_error)
    except Exception as exc:
        _event(ws, "error", message=f"Action could not start ({type(exc).__name__})")
    finally:
        ACTIVE.release()


class Handler(BaseHTTPRequestHandler):
    server_version = "VintedLocalConsole/1"
    protocol_version = "HTTP/1.1"

    def log_message(self, *_):
        pass

    def do_GET(self):
        if self.path == "/ws":
            self._websocket()
            return
        if self.path == "/health":
            body = json.dumps({"status": "ok", "actions": sorted(ACTIONS)}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
            return
        if self.path != "/":
            self.send_error(404)
            return
        body = PAGE.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", "default-src 'self'; connect-src 'self' ws://127.0.0.1:* ws://localhost:*; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'")
        self.end_headers()
        self.wfile.write(body)

    def _websocket(self):
        origin = self.headers.get("Origin", "")
        host = self.headers.get("Host", "")
        if origin not in {f"http://{host}", f"http://127.0.0.1:{PORT}", f"http://localhost:{PORT}"}:
            self.send_error(403)
            return
        key = self.headers.get("Sec-WebSocket-Key")
        if not key or self.headers.get("Upgrade", "").lower() != "websocket":
            self.send_error(400)
            return
        accept = base64.b64encode(hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()).decode()
        self.send_response(101, "Switching Protocols")
        self.send_header("Upgrade", "websocket")
        self.send_header("Connection", "Upgrade")
        self.send_header("Sec-WebSocket-Accept", accept)
        self.end_headers()
        self.close_connection = True
        ws = self.connection
        try:
            request = _receive(ws)
            if isinstance(request, dict) and request.get("type") == "start":
                account_index = request.get("account_index", 1)
                account_row = request.get("account_row")
                if not isinstance(account_index, int) or not 1 <= account_index <= 28:
                    _event(ws, "error", message="Invalid Task 3 account index")
                    return
                if account_row is not None and not isinstance(account_row, int):
                    _event(ws, "error", message="Invalid workbook row")
                    return
                _run_action(ws, request.get("action"), account_index, account_row)
            else:
                _event(ws, "error", message="Expected a start command")
        except (OSError, ConnectionError, ValueError, json.JSONDecodeError):
            pass


def main():
    if os.environ.get("VINTED_WEB_HOST", HOST) != HOST:
        raise SystemExit("Console must bind to loopback only")
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    server.daemon_threads = True
    print(f"Vinted local console listening on http://{HOST}:{PORT}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
