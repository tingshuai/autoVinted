"""Small, dependency-free WebDriverAgent client for an existing XCUITest tunnel."""

from __future__ import annotations

import json
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


class WDAError(RuntimeError):
    pass


class WDAClient:
    def __init__(self, base_url: str, *, session_id: str | None = None, timeout: float = 20):
        self.base_url = base_url.rstrip("/")
        self.session_id = session_id
        self.timeout = timeout

    def request(self, method: str, path: str, payload: dict | None = None):
        body = None if payload is None else json.dumps(payload).encode()
        req = Request(self.base_url + path, data=body,
                      headers={"Content-Type": "application/json"}, method=method)
        try:
            with urlopen(req, timeout=self.timeout) as response:
                result = json.loads(response.read())
        except (HTTPError, URLError, OSError, TimeoutError, json.JSONDecodeError) as exc:
            raise WDAError(f"WDA {method} {path} failed: {type(exc).__name__}") from exc
        value = result.get("value") if isinstance(result, dict) else None
        if isinstance(value, dict) and value.get("error"):
            raise WDAError(f"WDA command failed: {value.get('error')}")
        return result

    def status(self):
        result = self.request("GET", "/status")
        value = result.get("value", result)
        if not value.get("ready", False):
            raise WDAError("WebDriverAgent is not ready")
        return value

    def create_session(self, *, bundle_id: str, device_name: str = "iPhone 11",
                       udid: str | None = None, preserve_app: bool = False):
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
        result = self.request("POST", "/session", {
            "capabilities": {"alwaysMatch": caps, "firstMatch": [{}]},
            "desiredCapabilities": caps,
        })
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
        if self.session_id:
            try:
                self.request("DELETE", self._session_path())
            finally:
                self.session_id = None
