"""Small, dependency-free WebDriverAgent client for an existing XCUITest tunnel."""

from __future__ import annotations

import json
import time
import threading
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from db.client import sanitize_diagnostic


class WDAError(RuntimeError):
    def __init__(self, message, *, diagnostics=None):
        super().__init__(message)
        self.diagnostics = diagnostics or {}


_device_locks = {}
_device_locks_guard = threading.Lock()


def _device_lock(endpoint):
    with _device_locks_guard:
        return _device_locks.setdefault(endpoint.rstrip('/'), threading.RLock())


class WDAClient:
    def __init__(self, base_url: str, *, session_id: str | None = None, timeout: float = 20,
                 appium_mode: bool = False, platform_version: str | None = None,
                 appium_wda_url: str | None = None, product_type: str | None = None):
        self.base_url = base_url.rstrip("/")
        self.session_id = session_id
        self.timeout = timeout
        self.appium_mode = appium_mode
        self.platform_version = platform_version
        self.product_type=product_type
        self.device_route=None
        if product_type:
            from .device_routes import resolve_device_route
            self.device_route=resolve_device_route(product_type,platform_version)
        self.appium_wda_url = appium_wda_url or "http://127.0.0.1:8100"
        self._command_lock = _device_lock(self.appium_wda_url if appium_mode else self.base_url)
        self._wait_cancelled = threading.Event()
        self.last_error = None
        self.udid = None

    def request(self, method: str, path: str, payload: dict | None = None, *, timeout: float | None = None):
        with self._command_lock:
            if self.appium_mode:
                method, path, payload = self._translate_appium_request(method, path, payload)
            return self._request_at(self.base_url, method, path, payload, timeout=timeout)

    def device_request(self, method: str, path: str, payload: dict | None = None, *, timeout: float | None = None):
        """Use only this phone's USB-forwarded WDA endpoint, with the same command lock."""
        with self._command_lock:
            return self._request_at(self.appium_wda_url if self.appium_mode else self.base_url,
                                    method, path, payload, timeout=timeout)

    def _request_at(self, endpoint, method, path, payload, *, timeout=None):
        body = None if payload is None else json.dumps(payload).encode()
        req = Request(endpoint + path, data=body,
                      headers={"Content-Type": "application/json"}, method=method)
        started = time.monotonic()
        diagnostics = {'method': method, 'path': path, 'session_id': self.session_id,
                       'driver': 'Appium XCUITest' if endpoint == self.base_url and self.appium_mode else 'WDA direct',
                       'timeout_seconds': self.timeout if timeout is None else timeout}
        try:
            with urlopen(req, timeout=self.timeout if timeout is None else timeout) as response:
                diagnostics['http_status'] = response.status
                result = json.loads(response.read())
        except (HTTPError, URLError, OSError, TimeoutError, json.JSONDecodeError) as exc:
            diagnostics.update(error_type=type(exc).__name__, elapsed_ms=round((time.monotonic()-started)*1000),
                               reason=sanitize_diagnostic(getattr(exc, 'reason', exc), limit=131072),
                               errno=getattr(getattr(exc, 'reason', exc), 'errno', None))
            if isinstance(exc, HTTPError):
                diagnostics['http_status'] = exc.code
                try:
                    raw = exc.read().decode('utf-8', 'replace')
                    diagnostics['response_body'] = sanitize_diagnostic(raw, limit=len(raw))
                    value = json.loads(raw).get('value', {})
                    if isinstance(value, dict):
                        for key in ('error', 'message', 'stacktrace'):
                            if key in value:
                                diagnostics['protocol_'+key] = sanitize_diagnostic(value[key], limit=131072)
                except (OSError, ValueError, AttributeError) as body_error:
                    diagnostics['response_read_error'] = sanitize_diagnostic(body_error, limit=4096)
            error = WDAError(f"WDA {method} {path}: {diagnostics.get('protocol_error') or type(exc).__name__}: "
                             f"{diagnostics.get('protocol_message') or diagnostics['reason']}", diagnostics=diagnostics)
            self.last_error = diagnostics
            raise error from exc
        value = result.get("value") if isinstance(result, dict) else None
        if isinstance(value, dict) and value.get("error"):
            diagnostics.update(elapsed_ms=round((time.monotonic()-started)*1000))
            for key in ('error', 'message', 'stacktrace'):
                if key in value:
                    diagnostics['protocol_'+key] = sanitize_diagnostic(value[key], limit=131072)
            self.last_error = diagnostics
            raise WDAError(f"WDA command failed: {value.get('error')}: {diagnostics.get('protocol_message', '')}",
                           diagnostics=diagnostics)
        return result

    def keepalive(self):
        """A read-only command belonging to the current session, never global /status."""
        if self._wait_cancelled.is_set():
            raise WDAError('Session wait was cancelled; no heartbeat was sent')
        value = self.request('GET', self._session_path('/window/rect'), timeout=min(self.timeout, 15)).get('value')
        if not isinstance(value, dict) or not all(isinstance(value.get(k), (int, float)) and value[k] > 0
                                                for k in ('width', 'height')):
            raise WDAError('The session heartbeat returned no valid window size',
                           diagnostics={'session_id': self.session_id, 'command': 'GET /window/rect', 'response': value})
        return value

    def _translate_appium_request(self, method: str, path: str, payload: dict | None):
        """Route the stable task client through Appium's single managed WDA session."""
        if method == "POST" and path == "/session":
            requested = payload or {}
            caps = (requested.get("capabilities") or {}).get("alwaysMatch") or requested.get("desiredCapabilities", {})
            appium_caps = {
                "platformName": "iOS",
                "appium:automationName": "XCUITest",
                "appium:deviceName": caps.get("deviceName", "iPhone 11"),
                "appium:noReset": True,
                "appium:webDriverAgentUrl": self.appium_wda_url,
                # A mailbox sync can wait several minutes for a fresh code.
                "appium:newCommandTimeout": 1800,
            }
            if caps.get("bundleId"):
                appium_caps["appium:bundleId"] = caps["bundleId"]
            if caps.get("udid"):
                appium_caps["appium:udid"] = caps["udid"]
            if self.platform_version:
                appium_caps["appium:platformVersion"] = self.platform_version
            appium_caps["appium:shouldTerminateApp"] = caps.get("shouldTerminateApp", True)
            appium_caps["appium:forceAppLaunch"] = caps.get("forceAppLaunch", True)
            return method, "/session", {"capabilities": {"alwaysMatch": appium_caps}}

        if method == "POST" and path == "/wda/apps/launch":
            return "POST", self._session_path("/execute/sync"), {
                "script": "mobile: activateApp",
                "args": [{"bundleId": (payload or {}).get("bundleId")}],
            }
        if method == "GET" and path == "/wda/device/info":
            return "POST", self._session_path("/execute/sync"), {
                "script": "mobile: deviceInfo", "args": []
            }
        if "/wda/tap" in path and method == "POST":
            point = payload or {}
            return "POST", self._session_path("/actions"), {"actions": [{
                "type": "pointer", "id": "touch", "parameters": {"pointerType": "touch"},
                "actions": [
                    {"type": "pointerMove", "duration": 0,
                     "x": int(round(point["x"])), "y": int(round(point["y"]))},
                    {"type": "pointerDown", "button": 0},
                    {"type": "pause", "duration": 120},
                    {"type": "pointerUp", "button": 0},
                ],
            }]}
        if "/wda/keys" in path and method == "POST":
            text = "".join((payload or {}).get("value", []))
            return "POST", self._session_path("/element/active/value"), {
                "text": text, "value": list(text)
            }
        return method, path, payload

    def status(self):
        result = self.request("GET", "/status")
        value = result.get("value", result)
        if not value.get("ready", False):
            raise WDAError("WebDriverAgent is not ready")
        return value

    def _foreground_app_store(self, bundle_id: str):
        # Use the WDA endpoint forwarded by this phone's lease. On iOS 18.5
        # a forced XCTest launch can leave App Store stuck in scene creation.
        device = WDAClient(self.appium_wda_url, timeout=self.timeout)
        if device.request("GET", "/wda/locked").get("value") is not False:
            raise WDAError("无法确认手机已解锁，无法打开 App Store")

        def foreground(timeout):
            info = device.request("GET", "/wda/activeAppInfo", timeout=timeout).get("value") or {}
            return info.get("bundleId")

        if foreground(self.timeout) == bundle_id:
            return
        device.request("POST", "/wda/apps/launchUnattached", {"bundleId": bundle_id})
        deadline = time.monotonic() + 30
        while (remaining := deadline - time.monotonic()) > 0:
            if foreground(min(self.timeout, remaining)) == bundle_id:
                return
            time.sleep(0.3)
        raise WDAError("已请求打开 App Store，30 秒内未确认它在前台")

    def create_session(self, *, bundle_id: str, device_name: str = "iPhone 11",
                       udid: str | None = None, preserve_app: bool = False):
        self._wait_cancelled.clear()
        self.udid = udid
        caps = {
            "platformName": "iOS",
            "automationName": "XCUITest",
            "deviceName": device_name,
            "bundleId": bundle_id,
            "noReset": True,
            # WDA otherwise terminates the AUT when its session is deleted.
            # Some apps own persistent services (for example, a VPN extension).
            "shouldTerminateApp": not preserve_app,
            "forceAppLaunch": not preserve_app,
        }
        if udid:
            caps["udid"] = udid
        timeout = None
        if self.appium_mode and bundle_id == "com.apple.AppStore" and self.device_route:
            attach_timeout = self.device_route.app_store_attach_timeout_seconds
            if attach_timeout is not None:
                self._foreground_app_store(bundle_id)
                caps["forceAppLaunch"] = False
                timeout = max(self.timeout, attach_timeout)
        result = self.request("POST", "/session", {
            "capabilities": {"alwaysMatch": caps, "firstMatch": [{}]},
            "desiredCapabilities": caps,
        }, timeout=timeout)
        value = result.get("value", {})
        self.session_id = result.get("sessionId") or value.get("sessionId")
        if not self.session_id:
            raise WDAError("WDA did not create a session")
        return self.session_id

    def _session_path(self, suffix: str = ""):
        if not self.session_id:
            raise WDAError("WDA session has not been created")
        return f"/session/{self.session_id}{suffix}"

    def source(self) -> str:
        return self.request("GET", self._session_path("/source")).get("value", "")

    def find(self, using: str, value: str, *, timeout: float = 10):
        deadline = time.monotonic() + timeout
        last_error = None
        while time.monotonic() < deadline:
            try:
                result = self.request("POST", self._session_path("/element"),
                                      {"using": using, "value": value})
                element = result.get("value", {})
                element_id = element.get("ELEMENT") or element.get("element-6066-11e4-a52e-4f735466cecf")
                if element_id:
                    return element_id
            except WDAError as exc:
                last_error = exc
            time.sleep(0.4)
        raise WDAError(f"Could not find UI element ({using})") from last_error

    def find_any(self, candidates: list[tuple[str, str]], *, timeout: float = 10):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            for using, value in candidates:
                try:
                    return self.find(using, value, timeout=0.6)
                except WDAError:
                    pass
        raise WDAError("None of the known UI elements were present")

    def click(self, element_id: str):
        self.request("POST", self._session_path(f"/element/{element_id}/click"), {})

    def send_keys(self, element_id: str, text: str):
        self.request("POST", self._session_path(f"/element/{element_id}/value"),
                     {"text": text, "value": list(text)})

    def attribute(self, element_id: str, name: str) -> str:
        result = self.request("GET", self._session_path(f"/element/{element_id}/attribute/{name}"))
        return str(result.get("value", ""))

    def launch(self, bundle_id: str):
        self.request("POST", "/wda/apps/launch", {"bundleId": bundle_id})

    def press_button(self, name: str):
        self.request("POST", self._session_path("/execute/sync"), {
            "script": "mobile: pressButton", "args": [{"name": name}],
        })

    def back(self):
        self.request("POST", self._session_path("/back"), {})

    def drag(self, x0: float, y0: float, x1: float, y1: float, *, steps: int = 34):
        """Drag with an eased, slightly uneven touch path in window points."""
        import math
        import random
        rect = self.request("GET", self._session_path("/window/rect")).get("value", {})
        width, height = rect.get("width"), rect.get("height")
        if not isinstance(width, (int, float)) or not isinstance(height, (int, float)):
            raise WDAError("WDA did not return a screen size for dragging")

        def clamp(value, limit):
            return max(1, min(int(limit) - 2, int(round(value))))

        actions = [
            {"type": "pointerMove", "duration": 0, "x": clamp(x0, width), "y": clamp(y0, height)},
            {"type": "pointerDown", "button": 0},
            {"type": "pause", "duration": random.randint(120, 220)},
        ]
        overshoot = 6 if x1 > x0 else -6
        for index in range(1, steps + 1):
            t = index / steps
            ease = t * t * (3 - 2 * t)
            wobble = math.sin(t * math.pi * 4) * random.uniform(0.2, 1.1)
            x = x0 + (x1 - x0) * ease
            if 0.82 < t < 0.94:
                x += overshoot * (t - 0.82) / 0.12
            y = y0 + wobble
            if t > 0.96:
                x = x1
                y = y1
            duration = random.randint(18, 36) if t < 0.7 else random.randint(28, 55)
            actions.append({"type": "pointerMove", "duration": duration,
                            "x": clamp(x, width), "y": clamp(y, height)})
        actions.append({"type": "pause", "duration": random.randint(80, 150)})
        actions.append({"type": "pointerUp", "button": 0})
        self.request("POST", self._session_path("/actions"), {"actions": [{
            "type": "pointer", "id": "touch", "parameters": {"pointerType": "touch"},
            "actions": actions,
        }]})

    def tap_relative(self, x_ratio: float, y_ratio: float):
        rect = self.request("GET", self._session_path("/window/rect")).get("value", {})
        width, height = rect.get("width"), rect.get("height")
        if not isinstance(width, (int, float)) or not isinstance(height, (int, float)):
            raise WDAError("WDA did not return a screen size for relative tapping")
        x, y = round(width * x_ratio), round(height * y_ratio)
        self.request("POST", self._session_path("/actions"), {"actions": [{
            "type": "pointer", "id": "touch", "parameters": {"pointerType": "touch"},
            "actions": [
                {"type": "pointerMove", "duration": 0, "x": x, "y": y},
                {"type": "pointerDown", "button": 0},
                {"type": "pause", "duration": 120},
                {"type": "pointerUp", "button": 0},
            ],
        }]})

    def quit(self):
        self._wait_cancelled.set()
        if self.session_id:
            try:
                self.request("DELETE", self._session_path())
            finally:
                self.session_id = None
