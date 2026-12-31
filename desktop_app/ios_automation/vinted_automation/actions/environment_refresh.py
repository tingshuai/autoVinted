"""Independent environment refresh action (Shadowrocket, IP refresh, AMG).

The Pastee/change-IP authorization URL is never stored or printed. The browser
adapter only returns a boolean status and reuses an already-open matching tab.
"""
from __future__ import annotations

import subprocess
import sys
import time
import json
import os
from pathlib import Path
import secrets
import re
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import urlopen
import xml.etree.ElementTree as ET

from ..wda import WDAClient, WDAError
from ..workflow_config import WorkflowResources
from .errors import HumanRequired
from . import shadowrocket_network
from db.client import sanitize_diagnostic

SHADOWROCKET = "com.liguangming.Shadowrocket"
AMG = "com.superdev.AMG"
SWITCH_XPATH = "//XCUIElementTypeSwitch"
NEW_DEVICE_XPATH = ("//XCUIElementTypeButton[@label='一键新机' or @name='一键新机'] | "
                    "//XCUIElementTypeStaticText[@label='一键新机' or @name='一键新机'] | "
                    "//XCUIElementTypeOther[@label='一键新机' or @name='一键新机']")
IP_RESULT_TIMEOUT_SECONDS = 180
IP_REFRESH_READY_TIMEOUT_SECONDS = 60


def _click_proxy_with_evidence(run, sid, client, element):
    """Preserve the native failure before cleanup changes the phone screen."""
    try:
        client.click(element)
    except WDAError as error:
        _record_proxy_failure(run, sid, client, error)
        raise


def _record_proxy_failure(run, sid, client, error):
    diagnostic = {"proxy_restore_failed": True, "error_type": type(error).__name__,
                  "driver_diagnostics": getattr(error, 'diagnostics', {})}
    cause = error.__cause__
    if isinstance(cause, HTTPError):
        diagnostic["http_status"] = cause.code
        try:
            value = json.loads(cause.read()).get("value", {})
            diagnostic["protocol_error"] = sanitize_diagnostic(value.get("error"), limit=120)
            diagnostic["protocol_message"] = sanitize_diagnostic(value.get("message"), limit=1200)
        except (ValueError, AttributeError, OSError):
            diagnostic["protocol_body_unreadable"] = True
    try:
        diagnostic["scene_path"] = shadowrocket_network.capture_scene(run, client, "proxy-post-amg-click-failed")
    except Exception as scene_error:
        diagnostic["scene_capture_error"] = type(scene_error).__name__
    run.record_evidence(sid, diagnostic)


def _unique_visible(client: WDAClient, xpath: str,
                    resources: WorkflowResources | None = None, *,
                    wait_timeout: float | None = None,
                    reference_window=None,
                    sleep=time.sleep) -> tuple[str, dict]:
    """Find one visible semantic control; wait for AMG's main screen to settle."""
    resources = resources or WorkflowResources()
    if wait_timeout is None:
        wait_timeout = 25 if xpath == NEW_DEVICE_XPATH else 0
    deadline = time.monotonic() + wait_timeout
    last_state = {"match_count": 0}
    while True:
        try:
            root = ET.fromstring(client.source())
        except WDAError:
            route=getattr(client,'device_route',None)
            if xpath!=NEW_DEVICE_XPATH or route is None or route.amg_strategy!='springboard-ocr':raise
            from .amg_controls import one_tap_target
            previous=client.request('GET',client._session_path('/appium/settings')).get('value',{}).get('defaultActiveApplication','auto')
            client.request('POST',client._session_path('/appium/settings'),{'settings':{'defaultActiveApplication':'com.apple.springboard'}})
            try:target=one_tap_target(client,reference_window)
            except Exception:
                client.request('POST',client._session_path('/appium/settings'),{'settings':{'defaultActiveApplication':previous}})
                raise
            target['previous_active_application']=previous
            return target,{'accessibility_visible':False,'reference_geometry_used':False,'ocr':target}
        except ET.ParseError as exc:
            raise WDAError("Invalid app accessibility source") from exc
        pmap = {child: parent for parent in root.iter() for child in parent}
        matches = [node for node in root.iter() if _matches_xpath_node(node, xpath)]
        if len(matches) > 1:
            raise WDAError("Expected one visible semantic control; multiple exact controls were exposed")
        if len(matches) == 1:
            node = matches[0]
            visible = node.get("visible", "true").lower() == "true"
            frame = tuple(int(float(node.get(key, "-1")))
                          for key in ("x", "y", "width", "height"))
            parent = pmap.get(node)
            parent_visible = parent is not None and parent.get("visible", "false").lower() == "true"
            last_state = {"match_count": 1, "accessibility_visible": visible,
                          "parent_visible": parent_visible, "frame": frame}
            if visible:
                try:
                    element = client.find("xpath", xpath, timeout=2)
                    return element, {"accessibility_visible": True,
                                     "reference_geometry_used": False}
                except WDAError:
                    if xpath != NEW_DEVICE_XPATH or time.monotonic() >= deadline:
                        raise
                    last_state["element_lookup_succeeded"] = False
            elif xpath == SWITCH_XPATH:
                # This device reports the visibly rendered Shadowrocket switch as
                # invisible to XCTest. Permit it only at the confirmed frame,
                # with a visible parent and matching iPhone 11 point dimensions.
                window = client.request("GET", f"/session/{client.session_id}/window/rect").get("value", {})
                screen_points = (int(window.get("width", -1)), int(window.get("height", -1)))
                if (not parent_visible or frame != resources.shadowrocket_switch_reference_frame or
                        screen_points != resources.reference_screen_points):
                    raise WDAError("Semantic proxy switch visibility/geometry did not match the verified layout")
                return None, {"accessibility_visible": False,
                              "reference_geometry_used": True, "parent_visible": True}
        if xpath != NEW_DEVICE_XPATH or time.monotonic() >= deadline:
            raise WDAError(
                "AMG one-tap control did not become uniquely visible; "
                f"observed match_count={last_state['match_count']}, "
                f"visible={last_state.get('accessibility_visible')}, "
                f"parent_visible={last_state.get('parent_visible')}, "
                f"frame={last_state.get('frame')}; no tap was sent"
            )
        sleep(.5)


def _matches_xpath_node(node: ET.Element, xpath: str) -> bool:
    if xpath == SWITCH_XPATH:
        return node.tag == "XCUIElementTypeSwitch"
    if xpath == NEW_DEVICE_XPATH:
        return node.tag in {"XCUIElementTypeButton", "XCUIElementTypeOther", "XCUIElementTypeStaticText"} and (node.get("label") == "一键新机" or node.get("name") == "一键新机")
    return False


def _switch_state(client: WDAClient) -> str:
    try:
        root = ET.fromstring(client.source())
    except ET.ParseError as exc:
        raise WDAError("Invalid Shadowrocket accessibility source") from exc
    switches = [node for node in root.iter() if node.tag == "XCUIElementTypeSwitch"]
    if len(switches) != 1:
        raise WDAError("Shadowrocket proxy switch is no longer uniquely exposed")
    value = switches[0].get("value", "")
    if value not in {"0", "1"}:
        raise WDAError("Shadowrocket proxy switch state is unknown")
    return value


def _current_amg_record_name(wda_url: str, *, api_url: str | None = None) -> str:
    """Read the selected backup identity from AMG's local API, not visible row counts."""
    api_base = (api_url or re.sub(r":8100(?=/|$)", ":8080", wda_url)).rstrip("/") + "/cmd"
    query = urlencode({"fun": "getCurrentRecordName"})
    with urlopen(api_base + "?" + query, timeout=10) as response:
        body = response.read().decode("utf-8", "replace")
        if response.status != 200:
            raise WDAError(f"AMG current-record API returned HTTP {response.status}")
    try:
        data = json.loads(body)
        candidates = [data]
        while candidates:
            item = candidates.pop()
            if isinstance(item, dict):
                for key in ("data", "name", "recordName", "currentRecordName", "result"):
                    value = item.get(key)
                    if isinstance(value, str) and value.strip():
                        return value.strip()
                    if isinstance(value, (dict, list)):
                        candidates.append(value)
            elif isinstance(item, list):
                candidates.extend(item)
        if isinstance(data, str) and data.strip():
            return data.strip()
    except (TypeError, ValueError):
        pass
    value = body.strip().strip('"')
    if not value or value.casefold() in {"ok", "success", "true", "1"}:
        raise WDAError("AMG current-record API did not return a record identity")
    return value


class ChromeRefresh:
    """Find and reload the already-open authorized Chrome tab, without exposing its URL."""

    def __init__(self, resources: WorkflowResources | None = None):
        self.resources = resources or WorkflowResources()
        self.last_result = {
            "page_loaded": False,
            "link_valid": False,
            "ip_changed": False,
            "ipv6_address_count": 0,
            "old_new_ipv6_distinct": False,
        }
        self.last_wait_seconds = 0
        self.last_accessibility_diagnostic = ""

    def reload_existing(self) -> bool:
        # The response page shows a cooldown after a successful change. Do not
        # reload while that timer is active: doing so submits another request
        # too early and can replace the successful response with a throttle page.
        self.inspect_existing_result()
        remaining = int(self.last_result.get("cooldown_seconds_remaining", 0))
        if remaining > 0:
            if remaining > 1800:
                raise IPRefreshTimeout("The IP refresh cooldown exceeds the supported wait limit")
            self.last_wait_seconds = remaining + 2
            time.sleep(self.last_wait_seconds)
        ready_deadline = time.monotonic() + IP_REFRESH_READY_TIMEOUT_SECONDS
        while True:
            self.inspect_existing_result()
            if self.last_result.get("can_refresh_now_present"):
                break
            if self.last_result.get("service_error_notice_present"):
                raise WDAError("IP refresh page reports a service error; no refresh request was sent")
            if time.monotonic() >= ready_deadline:
                raise IPRefreshTimeout(
                    "IP refresh page did not confirm readiness before timeout; no refresh request was sent"
                )
            # The service can briefly replace its success/cooldown text while
            # publishing the next allowed state. Treat an absent readiness cue
            # as unknown and poll; never reload until the explicit ready cue appears.
            time.sleep(1)
        return self._read_existing_result(reload_page=True)

    def inspect_existing_result(self) -> bool:
        """Check the currently loaded authorized response without triggering another refresh."""
        return self._read_existing_result(reload_page=False)

    def _read_existing_result(self, *, reload_page: bool) -> bool:
        # The authorized URL stays inside AppleScript variables. The page is
        # inspected in place and only booleans/counts return to Python; neither
        # its URL query nor the old/new IP values are emitted or recorded.
        host = self.resources.ip_refresh_host
        path = self.resources.ip_refresh_path
        reload_commands = '''tell application "System Events" to keystroke "r" using {command down}
        repeat 60 times
          delay 1
          if (loading of t) is false then
            return "page_loaded"
          end if
        end repeat
        return "timeout"'''
        inspect_commands = '''if (loading of t) is false then
          return "page_loaded"
        end if
        return "timeout"'''
        page_commands = reload_commands if reload_page else inspect_commands
        script = f'''tell application "Google Chrome"
  repeat with w in windows
    repeat with i from 1 to count of tabs of w
      set t to tab i of w
      set u to URL of t
      if u is "https://{host}{path}" or u starts with "https://{host}{path}?" or u is "http://{host}{path}" or u starts with "http://{host}{path}?" then
        set active tab index of w to i
        set index of w to 1
        activate
        {page_commands}
      end if
    end repeat
  end repeat
end tell
return "not_found"'''
        result = subprocess.run(["osascript", "-e", script], capture_output=True,
                                text=True, timeout=75)
        if result.returncode:
            diagnostic = sanitize_diagnostic(result.stderr or result.stdout)
            lower = diagnostic.casefold()
            if "-1743" in lower or "not authorized" in lower or "not permitted" in lower:
                raise ChromeAutomationPermissionError(
                    f"macOS denied Chrome/System Events automation: {diagnostic or 'permission denied'}")
            if "-1712" in lower or "timed out" in lower or "timeout" in lower:
                raise ChromeAutomationTimeout(
                    f"Chrome/System Events Apple Event timed out: {diagnostic or 'timeout'}")
            raise WDAError(f"Chrome AppleScript failed: {diagnostic or 'no diagnostic text returned'}")
        outcome = result.stdout.strip()
        if outcome == "page_loaded":
            helper = Path(__file__).resolve().parents[1] / "native" / "chrome_ip_page_status.swift"
            bundled_helper = (Path.home() / "CodexData/vinted-webconsole/ChromeAXVerifier.app/Contents"
                             / "MacOS/ChromeAXVerifier")
            helper_command = ([str(bundled_helper)] if bundled_helper.is_file()
                              else ["/usr/bin/swift", str(helper)])
            # The service can finish updating the response page after Chrome
            # reports that navigation has completed. Real-device runs have
            # shown this can exceed one minute, so keep polling status flags
            # without issuing another refresh request for up to three minutes.
            deadline = time.monotonic() + (IP_RESULT_TIMEOUT_SECONDS if reload_page else 0)
            while True:
                try:
                    status = subprocess.run(helper_command, capture_output=True,
                                            text=True, timeout=30)
                except (OSError, subprocess.TimeoutExpired) as exc:
                    raise WDAError(f"Chrome accessibility verification could not run ({type(exc).__name__})") from exc
                if status.returncode:
                    diagnostic = sanitize_diagnostic(status.stderr or status.stdout)
                    self.last_accessibility_diagnostic = diagnostic
                    if "accessibility_permission_required" in diagnostic:
                        raise WDAError(
                            "Chrome page verification requires Accessibility permission for the installed verifier app"
                        )
                    raise WDAError(f"Chrome accessibility verification failed: {diagnostic or 'no safe diagnostic'}")
                self.last_accessibility_diagnostic = ""
                fields = dict(part.split("=", 1) for part in status.stdout.strip().split("|")
                              if "=" in part)
                try:
                    link_valid = fields["link_valid"] == "true"
                    ip_changed = fields["ip_changed"] == "true"
                    count = int(fields["ipv6_address_count"])
                    addresses_distinct = fields["old_new_ipv6_distinct"] == "true"
                    cooldown_notice = fields["cooldown_notice_present"] == "true"
                    cooldown_seconds = int(fields["cooldown_seconds_remaining"])
                    can_refresh_now = fields["can_refresh_now_present"] == "true"
                    service_error = fields["service_error_notice_present"] == "true"
                except (KeyError, ValueError) as exc:
                    raise WDAError("Chrome accessibility verification returned an invalid status") from exc
                self.last_result = {
                    "page_loaded": True,
                    "link_valid": link_valid,
                    "ip_changed": ip_changed,
                    "ipv6_address_count": count,
                    "old_new_ipv6_distinct": addresses_distinct,
                    "cooldown_notice_present": cooldown_notice,
                    "cooldown_seconds_remaining": cooldown_seconds,
                    "can_refresh_now_present": can_refresh_now,
                    "service_error_notice_present": service_error,
                    "verification_mode": "native accessibility tree",
                }
                if link_valid and ip_changed and count == 2 and addresses_distinct:
                    return True
                if not reload_page or time.monotonic() >= deadline:
                    return False
                time.sleep(1)
        if outcome == "not_found":
            raise AuthorizedTabNotFound(
                "No already-open tab matched the authorized IP refresh host and path")
        if outcome == "timeout":
            raise IPRefreshTimeout(
                "The matching IP refresh tab did not finish loading within 60 seconds")
        raise WDAError("Chrome refresh returned an unrecognized status token")


class WindowsChromeRefresh:
    """Operate on an existing Chrome tab via Windows UI Automation."""

    def __init__(self, resources: WorkflowResources | None = None, *, selector: str | None = None,
                 observe=None):
        self.resources = resources or WorkflowResources()
        self.selector = selector
        self.observe = observe
        self.last_result = {}
        self.last_wait_seconds = 0

    def reload_existing(self) -> bool:
        if self.observe is None:
            return self._run()
        self.observe("pending", 0)
        verified = False
        try:
            verified = self._run()
            return verified
        finally:
            cooldown = self.last_result.get("cooldown_seconds_remaining", 0)
            if verified:
                self.observe("verified", cooldown)
            elif self.last_result.get("refresh_request_sent") is False:
                self.observe("not-sent", cooldown)

    def inspect_existing_result(self) -> bool:
        return self._run(inspect_only=True)

    def _run(self, *, inspect_only: bool = False) -> bool:
        helper = Path(__file__).resolve().parents[1] / "native" / "chrome_ip_page_status.ps1"
        # Windows PowerShell 5.1 expects a BOM on UTF-8 scripts.
        command = ["powershell.exe", "-NoProfile", "-NonInteractive", "-File", str(helper),
                   "-TargetHost", self.resources.ip_refresh_host,
                   "-TargetPath", self.resources.ip_refresh_path]
        if self.selector:
            command.extend(("-TargetSelector", self.selector))
        if inspect_only:
            command.append("-InspectOnly")
        self.last_result = {"refresh_request_sent": None if not inspect_only else False}
        try:
            result = subprocess.run(command, capture_output=True, text=True, timeout=20 if inspect_only else 2100,
                                    creationflags=subprocess.CREATE_NO_WINDOW)
            if result.returncode:
                raise WDAError("Windows Chrome accessibility helper failed to start")
            state = json.loads(result.stdout)
            outcome = state.pop("outcome")
            self.last_wait_seconds = state.pop("cooldown_wait_seconds")
        except (OSError, ValueError, KeyError, subprocess.TimeoutExpired) as exc:
            raise WDAError(f"Windows Chrome accessibility helper failed ({type(exc).__name__})") from None
        self.last_result = state
        if outcome == "not_found":
            raise AuthorizedTabNotFound("No accessible Chrome tab matched the authorized IP refresh page")
        if outcome in {"not_ready", "cooldown_too_long", "result_timeout"}:
            raise IPRefreshTimeout(f"Windows Chrome IP refresh timed out ({outcome})")
        if outcome not in {"inspected", "verified"}:
            raise WDAError(f"Windows Chrome IP refresh stopped ({outcome})")
        return outcome == "verified" or (
            state["link_valid"] and state["ip_changed"] and state["old_new_ipv6_distinct"])


class DesktopRefresh:
    """Wait for the Electron worker's sanitized receipt after enabling the proxy."""

    def __init__(self, execute, observe):
        self.execute = execute
        self.observe = observe
        self.last_result = {"verification_mode": "desktop_background", "refresh_request_sent": None}

    def reload_existing(self) -> bool:
        self.observe("pending", 0)
        receipt = self.execute()
        self.last_receipt = receipt
        state, seconds = receipt.get("state"), receipt.get("cooldown")
        if type(seconds) is not int or not 0 <= seconds <= 604800:
            raise WDAError("桌面刷新回执无效，需核实供应商结果")
        self.last_result["cooldown_seconds_remaining"] = seconds
        self.last_result.update(supplier_outcome=state, refresh_attempt=receipt.get('attempt'),
                                refresh_request_sent=receipt.get('attempt', {}).get('requestSent'))
        if state == "success":
            self.observe("verified", seconds)
            self.last_result.update(link_valid=True)
            return True
        if state in {'failed', 'unknown'}:
            self.last_result['supplier_error'] = receipt.get('attempt', {}).get('detail', 'unknown')
            return False  # Still perform exactly the already-planned after-refresh phone probe.
        if state == "not-sent":
            self.observe("not-sent", seconds)
            self.last_result["ip_changed"] = False
            raise WDAError("刷新服务未开始换 IP，请核对链接或等待服务冷却")
        raise WDAError("桌面端未取得明确的换 IP 回执，请核实供应商结果")


def _refresh_receipt_summary(result):
    attempt = result.get('refresh_attempt') or {}
    summary = '刷新被拒绝' if result.get('supplier_outcome') == 'failed' else '刷新结果不明'
    error = attempt.get('error')
    code = error.get('code') if isinstance(error, dict) else None
    if code and code != 'unknown':
        return f'{summary}（{code}）'
    if result.get('supplier_outcome') == 'failed' and attempt.get('detail'):
        return attempt['detail'].split('；')[0]
    if attempt.get('httpStatus'):
        return f"{summary}（HTTP {attempt['httpStatus']}）"
    return summary


def _exit_summary(before, after):
    first, second = before['family'], after['family']
    if first != second:
        return f'手机出口 IPv{first} → IPv{second}，无法比较'
    change = '已改变' if after['comparison']['ip_changed_confirmed'] else '未改变'
    return f'手机出口 IPv{second} {change}'


class ChromeAutomationPermissionError(WDAError):
    pass


class ChromeAutomationTimeout(WDAError):
    pass


class AuthorizedTabNotFound(WDAError):
    pass


class IPRefreshTimeout(WDAError):
    pass


class CUARefreshAck:
    """Wait for a run-scoped, token-bound Computer Use page verification."""

    def __init__(self, ack_path: str | None = None, token: str | None = None,
                 timeout: float = 600):
        ack_path = ack_path or os.environ.get("VINTED_CUA_ACK_PATH")
        self.ack_path = Path(ack_path) if ack_path else None
        self.token = token or os.environ.get("VINTED_CUA_ACK_TOKEN", "")
        self.timeout = timeout
        self.last_result = {}
        self.last_wait_seconds = 0

    def reload_existing(self) -> bool:
        if self.ack_path is None or not self.token:
            raise WDAError("Computer Use acknowledgement channel is not configured")
        deadline = time.monotonic() + self.timeout
        while time.monotonic() < deadline:
            try:
                data = json.loads(self.ack_path.read_text())
            except (OSError, ValueError):
                time.sleep(.25)
                continue
            if not secrets.compare_digest(str(data.get("token", "")), self.token):
                raise WDAError("Computer Use acknowledgement token mismatch")
            self.last_wait_seconds = max(0, int(data.get("cooldown_wait_seconds", 0)))
            flags = (data.get("page_loaded") is True,
                     data.get("refresh_ready_before_reload") is True,
                     data.get("link_valid") is True,
                     data.get("ip_changed") is True, data.get("ipv6_count") == 2,
                     data.get("ipv6_distinct") is True)
            self.last_result = {"page_loaded": flags[0],
                                "refresh_ready_verified_before_reload": flags[1],
                                "can_refresh_now_present": data.get("page_can_refresh_now") is True,
                                "link_valid": flags[2], "ip_changed": flags[3],
                                "ipv6_address_count": 2 if flags[4] else 0,
                                "old_new_ipv6_distinct": flags[5],
                                "cooldown_notice_present": data.get("cooldown_notice_present") is True,
                                "cooldown_seconds_remaining": max(0, int(data.get("cooldown_seconds_remaining", 0))),
                                "cooldown_wait_seconds": self.last_wait_seconds,
                                "verification_mode": "operator_confirmed_browser_page"}
            try:
                self.ack_path.unlink()
            except OSError:
                pass
            return all(flags)
        raise WDAError("Timed out waiting for Computer Use IP page verification")


def run(run, *, wda_url: str, udid: str, device_id: str,
        browser: ChromeRefresh | None = None,
        client_factory=WDAClient, sleep=time.sleep,
        switch_timeout: float = 12,
        amg_current_record_reader=_current_amg_record_name,
        amg_api_url: str | None = None, network_assignment=None,
        network_reference=None, network_evidence=None) -> dict:
    """Run only environment.refresh; no backup rename or other Vinted actions."""
    resources = WorkflowResources()
    browser = browser or ChromeRefresh(resources)
    client = None
    current_record_before = None
    amg_reference_window = None
    record_reader_options = {"api_url": amg_api_url} if amg_api_url else {}
    stages = {key: 'not_executed' for key in ('before-refresh', 'refresh', 'after-refresh', 'amg', 'proxy-restore', 'after-amg')}
    try:
        if isinstance(browser, WindowsChromeRefresh) and browser.selector:
            with run.step("Check assigned Chrome refresh tab before touching the iPhone network",
                          target="authorized Chrome tab") as sid:
                try:
                    browser.inspect_existing_result()
                except WDAError as exc:
                    raise HumanRequired("The assigned Chrome refresh tab could not be inspected",
                                        page="对应的 Chrome 授权刷新页面未就绪",
                                        options=["open_assigned_refresh_tab"]) from exc
                finally:
                    state = browser.last_result
                    run.record_evidence(sid, {"page_loaded": bool(state.get("page_loaded")),
                                              "link_valid": bool(state.get("link_valid")),
                                              "service_error": bool(state.get("service_error_notice_present")),
                                              "refresh_request_sent": False, "phone_network_changed": False})
                if (not state.get("page_loaded") or not state.get("link_valid")
                        or state.get("service_error_notice_present")):
                    raise HumanRequired("The assigned refresh page did not confirm a valid link",
                                        page="对应的 Chrome 刷新链接未通过有效性核验",
                                        options=["verify_assigned_refresh_tab"])
        with run.step("Open Shadowrocket and inspect proxy switch", target=SHADOWROCKET,
                      metadata={"action_id": "environment.refresh", "phase": "proxy"}) as sid:
            client = client_factory(wda_url)
            client.create_session(bundle_id=SHADOWROCKET, udid=udid, preserve_app=True)
            if network_assignment is not None:
                from ..native_egress import require_extension
                with run.step('Confirm native HTTPS WDA capability before network changes', target='phone USB WDA') as capability_step:
                    run.record_evidence(capability_step, require_extension(client))
                shadowrocket_network.configure(run, client, network_assignment)
            _, switch_diagnostic = _unique_visible(client, SWITCH_XPATH, resources)
            start = _switch_state(client)
            run.record_evidence(sid, {"switch_unique_visible": True,
                                      **switch_diagnostic,
                                      "proxy_initially_enabled": start == "1"})
        with run.step("Enable Shadowrocket proxy and verify switch", target="Shadowrocket proxy switch",
                      metadata={"action_id": "environment.refresh", "phase": "proxy"}) as sid:
            enabled = start == "1"
            if not enabled:
                element, diagnostic = _unique_visible(client, SWITCH_XPATH, resources)
                if diagnostic["reference_geometry_used"]:
                    x, y, width, height = resources.shadowrocket_switch_reference_frame
                    client.request("POST", client._session_path("/wda/tap"), {
                        "x": x + width / 2, "y": y + height / 2,
                    })
                else:
                    client.click(element)
                deadline = time.monotonic() + switch_timeout
                while time.monotonic() < deadline:
                    try:
                        if _switch_state(client) == "1":
                            enabled = True
                            break
                    except WDAError:
                        pass
                    sleep(.25)
            run.record_evidence(sid, {"proxy_enabled": enabled})
            if not enabled:
                raise WDAError("Shadowrocket proxy did not become enabled")
        phone_before = phone_after = None
        if network_assignment is not None:
            stages['before-refresh'] = 'started'
            phone_before = shadowrocket_network.phone_exit(run, client, network_assignment, 'before-refresh')
            stages['before-refresh'] = 'observed'
            if network_assignment.get('standaloneValidation'):
                # Extra read-only provider checks belong only to this explicitly authorized
                # standalone network task. They do not rotate IP or invoke AMG.
                for provider in ('ipinfo4', 'ipinfo6', 'ipwhois', 'ipapi'):
                    try:
                        shadowrocket_network.phone_exit(run, client, network_assignment,
                            'standalone-provider-'+provider, providers=[provider])
                    except WDAError as error:
                        # A diagnostic provider failure remains a failed Recorder step.
                        # The standard checkpoint remains authoritative for continuation.
                        if getattr(error, 'evidence', {}).get('category') != 'all_services_failed':
                            raise
        # Preserve the Shadowrocket AUT across WDA session teardown. On this
        # device WDA's default termination behavior disconnects its VPN service.
        amg_reference_window=client.request('GET',client._session_path('/window/rect')).get('value')
        client.quit()
        client = None

        desktop_refresh = isinstance(browser, DesktopRefresh)
        with run.step("Refresh through the desktop worker and verify its result" if desktop_refresh else
                      "Reuse matching open IP refresh tab",
                      target="authorized desktop refresh link" if desktop_refresh else "authorized Chrome tab",
                      metadata={"action_id": "environment.refresh", "phase": "ip_refresh",
                                "url_query_recorded": False}) as sid:
            try:
                stages['refresh'] = 'started'
                refreshed = browser.reload_existing()
                stages['refresh'] = getattr(browser, 'last_receipt', {}).get('state', 'success' if refreshed else 'failed')
            except Exception:
                state = getattr(browser, "last_result", {}) or {}
                safe_keys = ("page_loaded", "link_valid", "ip_changed", "ipv6_address_count",
                             "old_new_ipv6_distinct", "cooldown_notice_present",
                             "cooldown_seconds_remaining", "can_refresh_now_present",
                             "service_error_notice_present", "verification_mode")
                run.record_evidence(sid, {key: state[key] for key in safe_keys if key in state}
                                    | {"refresh_request_sent": state.get("refresh_request_sent"),
                                       "cooldown_wait_seconds": getattr(browser, "last_wait_seconds", 0),
                                       "chrome_ax_diagnostic": getattr(
                                           browser, "last_accessibility_diagnostic", "")[:300],
                                       "full_url_recorded": False,
                                       "ip_values_recorded": False})
                raise
            page_result = getattr(browser, "last_result", None) or {
                "page_loaded": refreshed,
                "link_valid": refreshed,
                "ip_changed": refreshed,
                "ipv6_address_count": 2 if refreshed else 0,
                "old_new_ipv6_distinct": refreshed,
                "verification_mode": "computer_use_acknowledgement",
            }
            run.record_evidence(sid, {"matching_existing_tab_found_and_reloaded": bool(
                                          page_result.get("page_loaded")),
                                      **page_result, "full_url_recorded": False,
                                      "ip_values_recorded": False,
                                      "cooldown_wait_seconds": getattr(browser, "last_wait_seconds", 0)})
            if not refreshed and not desktop_refresh:
                if not page_result.get("page_loaded"):
                    raise WDAError("Authorized IP refresh tab was not found or did not finish reloading")
                raise WDAError("IP refresh page did not confirm a valid link, changed IP, and two distinct IPv6 addresses")

        if network_assignment is not None:
            client = client_factory(wda_url)
            client.create_session(bundle_id=SHADOWROCKET, udid=udid, preserve_app=True)
            stages['after-refresh'] = 'started'
            phone_after = shadowrocket_network.phone_exit(run, client, network_assignment, 'after-refresh',
                previous=phone_before)
            stages['after-refresh'] = 'observed'
            # Persist observation separately even when supplier outcome blocks continuation.
            network_evidence({'runId': run.run_id, 'before': phone_before, 'after': phone_after})
            if not refreshed:
                raise WDAError(f'{_refresh_receipt_summary(browser.last_result)}，{_exit_summary(phone_before, phone_after)}')
            if not phone_after['comparison']['continue']:
                raise WDAError(f'刷新接口已确认成功，{_exit_summary(phone_before, phone_after)}')
            client.quit()
            client = None

        with run.step("Open AMG and inspect one-tap new-device control", target=resources.amg_bundle_id,
                      metadata={"action_id": "environment.refresh", "phase": "amg_preflight"}) as sid:
            client = client_factory(wda_url)
            client.create_session(bundle_id=resources.amg_bundle_id, udid=udid)
            current_record_before = amg_current_record_reader(wda_url, **record_reader_options)
            button, button_diagnostic = _unique_visible(client, NEW_DEVICE_XPATH, resources,reference_window=amg_reference_window)
            # Confirmation dialogs are not guessed or accepted: only the known unique control is tapped.
            run.record_evidence(sid, {"one_tap_control_unique_visible": True,
                                      **button_diagnostic,
                                      "current_record_identity_available": bool(current_record_before),
                                      "record_name_recorded": False,
                                      "pre_action_confirmation_present": False})
        with run.step("Trigger AMG one-tap new device", target="AMG 一键新机",
                      metadata={"action_id": "environment.refresh", "phase": "amg_execute"}) as sid:
            stages['amg'] = 'started'
            if isinstance(button,dict):
                from .amg_controls import click_one_tap
                try:click_one_tap(client,button)
                finally:client.request('POST',client._session_path('/appium/settings'),{'settings':{'defaultActiveApplication':button['previous_active_application']}})
            else:client.click(button)
            run.record_evidence(sid, {"tap_command_sent": True, "triggered_once": True})
            stages['amg'] = 'triggered_once'
        with run.step("Verify AMG selected a newly created backup", target="AMG current-record API",
                      metadata={"action_id": "environment.refresh", "phase": "amg_postcondition",
                                "record_name_recorded": False}) as sid:
            deadline = time.monotonic() + 60
            current_record_after = current_record_before
            last_read_error = None
            while time.monotonic() < deadline:
                try:
                    current_record_after = amg_current_record_reader(wda_url, **record_reader_options)
                    last_read_error = None
                    if current_record_after != current_record_before:
                        break
                except Exception as exc:
                    # Retry only the read; never repeat the one-tap action.
                    last_read_error = type(exc).__name__
                sleep(1)
            record_changed = bool(current_record_after and current_record_after != current_record_before)
            run.record_evidence(sid, {"current_record_changed": record_changed,
                                      "record_name_recorded": False,
                                      "last_read_error_type": last_read_error,
                                      "verification_source": "AMG official current-record API"})
            if not record_changed:
                raise WDAError("AMG current backup did not change after the one-tap action")

        try:
            client.quit()
        except WDAError:
            pass
        client = client_factory(wda_url)
        with run.step("Verify Shadowrocket proxy after IP and AMG actions",
                      target="Shadowrocket proxy switch",
                      metadata={"action_id": "environment.refresh", "phase": "proxy_postcondition"}) as sid:
            stages['proxy-restore'] = 'started'
            client.create_session(bundle_id=SHADOWROCKET, udid=udid, preserve_app=True)
            route = getattr(client, 'device_route', None)
            if network_assignment is not None and getattr(route, 'shadowrocket_touch', None) == 'live-frame':
                try:
                    diagnostic = shadowrocket_network.restore_assigned_connection(client, network_assignment)
                except (WDAError, HumanRequired) as error:
                    _record_proxy_failure(run, sid, client, error)
                    raise
                run.record_evidence(sid, diagnostic)
                final_enabled = True
            else:
                final_enabled = _restore_native_proxy(run, sid, client, resources, switch_timeout, sleep)
            stages['proxy-restore'] = 'verified'
        if network_assignment is not None:
            stages['after-amg'] = 'started'
            final_exit = shadowrocket_network.phone_exit(run, client, network_assignment, 'after-amg', previous=phone_after)
            stages['after-amg'] = 'observed'
            network_evidence({'runId': run.run_id, 'before': phone_before, 'after': phone_after, 'final': final_exit})
        return {"action_id": "environment.refresh", "proxy_enabled": True,
                "ip_refresh_reloaded": True, "amg_triggered_once": True}
    finally:
        with run.step('Record actual network checkpoint execution', target='current phone/network task') as sid:
            run.record_evidence(sid, {'stages': stages, 'unexecuted_stages': [key for key,value in stages.items() if value == 'not_executed']})
        if client is not None:
            try:
                client.quit()
            except WDAError:
                # The app may hand control to an iOS system surface while the
                # VPN service starts; do not mask the actual failed step.
                pass


def _restore_native_proxy(run, sid, client, resources, switch_timeout, sleep):
    """Preserve the existing native-route interaction and its timing."""
    element, diagnostic = _unique_visible(client, SWITCH_XPATH, resources)
    final_enabled = _switch_state(client) == "1"
    restored = False
    if not final_enabled:
        if diagnostic["reference_geometry_used"]:
            x, y, width, height = resources.shadowrocket_switch_reference_frame
            client.request("POST", client._session_path("/wda/tap"), {
                "x": x + width / 2, "y": y + height / 2,
            })
        else:
            _click_proxy_with_evidence(run, sid, client, element)
        deadline = time.monotonic() + switch_timeout
        while time.monotonic() < deadline:
            try:
                if _switch_state(client) == "1":
                    final_enabled = True
                    restored = True
                    break
            except WDAError:
                pass
            sleep(.25)
    run.record_evidence(sid, {"proxy_enabled_after_all_phases": final_enabled,
                            "proxy_reenabled_after_interruption": restored, **diagnostic})
    if not final_enabled:
        raise WDAError("Shadowrocket proxy was not enabled at task completion")
    return final_enabled
