"""Independent environment refresh action (Shadowrocket, IP refresh, AMG).

The Pastee/change-IP authorization URL is never stored or printed. The browser
adapter only returns a boolean status and reuses an already-open matching tab.
"""
from __future__ import annotations

import subprocess
import sys
import time
import xml.etree.ElementTree as ET

from ..wda import WDAClient, WDAError
from ..workflow_config import WorkflowResources
from db.client import sanitize_diagnostic

SHADOWROCKET = "com.liguangming.Shadowrocket"
AMG = "com.superdev.AMG"
SWITCH_XPATH = "//XCUIElementTypeSwitch"
NEW_DEVICE_XPATH = ("//XCUIElementTypeButton[@label='一键新机' or @name='一键新机'] | "
                    "//XCUIElementTypeStaticText[@label='一键新机' or @name='一键新机'] | "
                    "//XCUIElementTypeOther[@label='一键新机' or @name='一键新机']")
BACKUPS_XPATH = ("//XCUIElementTypeButton[@label='备份记录' or @name='备份记录'] | "
                 "//XCUIElementTypeStaticText[@label='备份记录' or @name='备份记录'] | "
                 "//XCUIElementTypeOther[@label='备份记录' or @name='备份记录']")
BACK_XPATH = "//XCUIElementTypeNavigationBar/XCUIElementTypeButton[1]"


def _unique_visible(client: WDAClient, xpath: str,
                    resources: WorkflowResources | None = None) -> tuple[str, dict]:
    """Fail closed on missing, hidden, or ambiguous controls."""
    try:
        root = ET.fromstring(client.source())
    except ET.ParseError as exc:
        raise WDAError("Invalid app accessibility source") from exc
    pmap = {child: parent for parent in root.iter() for child in parent}
    matches = [node for node in root.iter() if _matches_xpath_node(node, xpath)]
    if len(matches) != 1:
        raise WDAError("Expected one visible semantic control")
    label = matches[0].get("label") or matches[0].get("name") or ""
    visible = matches[0].get("visible", "true").lower() == "true"
    diagnostic = {"accessibility_visible": visible, "reference_geometry_used": False}
    if not visible:
        # This device reports the visibly rendered Shadowrocket switch as
        # invisible to XCTest. Permit it only at the previously confirmed frame,
        # with a visible parent and the matching iPhone 11 point dimensions.
        resources = resources or WorkflowResources()
        frame = tuple(int(float(matches[0].get(key, "-1")))
                      for key in ("x", "y", "width", "height"))
        parent = pmap.get(matches[0])
        parent_visible = parent is not None and parent.get("visible", "false").lower() == "true"
        window = client.request("GET", f"/session/{client.session_id}/window/rect").get("value", {})
        screen_points = (int(window.get("width", -1)), int(window.get("height", -1)))
        if (xpath != SWITCH_XPATH or not parent_visible or
                frame != resources.shadowrocket_switch_reference_frame or
                screen_points != resources.reference_screen_points):
            raise WDAError("Semantic control visibility/geometry did not match the verified layout")
        diagnostic = {"accessibility_visible": False, "reference_geometry_used": True,
                      "parent_visible": True}
        return None, diagnostic
    if xpath == SWITCH_XPATH:
        element = client.find("xpath", xpath, timeout=2)
    else:
        element = client.find("xpath", xpath, timeout=2)
    return element, diagnostic


def _matches_xpath_node(node: ET.Element, xpath: str) -> bool:
    if xpath == SWITCH_XPATH:
        return node.tag == "XCUIElementTypeSwitch"
    if xpath == NEW_DEVICE_XPATH:
        return node.tag in {"XCUIElementTypeButton", "XCUIElementTypeOther", "XCUIElementTypeStaticText"} and (node.get("label") == "一键新机" or node.get("name") == "一键新机")
    if xpath == BACKUPS_XPATH:
        return node.tag in {"XCUIElementTypeButton", "XCUIElementTypeOther", "XCUIElementTypeStaticText"} and (node.get("label") == "备份记录" or node.get("name") == "备份记录")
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


def _backup_count(client: WDAClient) -> int:
    try:
        root = ET.fromstring(client.source())
    except ET.ParseError as exc:
        raise WDAError("Invalid AMG backup-list source") from exc
    return sum(node.tag == "XCUIElementTypeCell" and
               node.get("visible", "true").lower() == "true" for node in root.iter())


def _read_backup_count(client: WDAClient, resources: WorkflowResources) -> int:
    try:
        root = ET.fromstring(client.source())
    except ET.ParseError as exc:
        raise WDAError("Invalid AMG accessibility source") from exc
    in_backup_list = any(
        node.tag == "XCUIElementTypeNavigationBar" and any(
            child.tag == "XCUIElementTypeButton" for child in node
        ) for node in root.iter()
    )
    if not in_backup_list:
        button, _ = _unique_visible(client, BACKUPS_XPATH, resources)
        client.click(button)
    deadline = time.monotonic() + 5
    count = 0
    while time.monotonic() < deadline:
        count = _backup_count(client)
        if count > 0:
            break
        time.sleep(.25)
    if count < 1:
        raise WDAError("AMG backup list did not expose any visible record cells")
    client.click(client.find("xpath", BACK_XPATH, timeout=4))
    return count


class ChromeRefresh:
    """Find and reload the already-open authorized Chrome tab, without exposing its URL."""

    def __init__(self, resources: WorkflowResources | None = None):
        self.resources = resources or WorkflowResources()

    def reload_existing(self) -> bool:
        # URL values stay inside AppleScript variables; stdout is a fixed status token.
        host = self.resources.ip_refresh_host
        path = self.resources.ip_refresh_path
        script = f'''tell application "Google Chrome"
  repeat with w in windows
    repeat with i from 1 to count of tabs of w
      set t to tab i of w
      set u to URL of t
      if u is "https://{host}{path}" or u starts with "https://{host}{path}?" or u is "http://{host}{path}" or u starts with "http://{host}{path}?" then
        set active tab index of w to i
        set index of w to 1
        activate
        tell application "System Events" to keystroke "r" using {{command down}}
        repeat 60 times
          delay 1
          if (loading of t) is false then return "reloaded"
        end repeat
        return "timeout"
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
        if outcome == "reloaded":
            return True
        if outcome == "not_found":
            raise AuthorizedTabNotFound(
                "No already-open tab matched the authorized IP refresh host and path")
        if outcome == "timeout":
            raise IPRefreshTimeout(
                "The matching IP refresh tab did not finish loading within 60 seconds")
        raise WDAError("Chrome refresh returned an unrecognized status token")


class ChromeAutomationPermissionError(WDAError):
    pass


class ChromeAutomationTimeout(WDAError):
    pass


class AuthorizedTabNotFound(WDAError):
    pass


class IPRefreshTimeout(WDAError):
    pass


class CUARefreshAck:
    """Bridge for hosts where Chrome Apple Events are unavailable.

    The operator reloads the already-open, pre-verified tab in Computer Use,
    checks its result without copying the URL or response body, then sends the
    fixed acknowledgement token to this waiting action process.
    """

    def reload_existing(self) -> bool:
        print("Computer Use: reload the already-open authorized IP tab; after verifying a successful response, enter REFRESHED.", flush=True)
        return sys.stdin.readline().strip() == "REFRESHED"


def run(run, *, wda_url: str, udid: str, device_id: str,
        browser: ChromeRefresh | None = None,
        client_factory=WDAClient, sleep=time.sleep,
        switch_timeout: float = 12) -> dict:
    """Run only environment.refresh; no backup rename or other Vinted actions."""
    resources = WorkflowResources()
    browser = browser or ChromeRefresh(resources)
    client = None
    amg_backup_count_before = None
    try:
        with run.step("Open Shadowrocket and inspect proxy switch", target=SHADOWROCKET,
                      metadata={"action_id": "environment.refresh", "phase": "proxy"}) as sid:
            client = client_factory(wda_url)
            client.create_session(bundle_id=SHADOWROCKET, udid=udid, preserve_app=True)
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
        # Preserve the Shadowrocket AUT across WDA session teardown. On this
        # device WDA's default termination behavior disconnects its VPN service.
        client.quit()
        client = None

        with run.step("Reuse matching open IP refresh tab", target="authorized Chrome tab",
                      metadata={"action_id": "environment.refresh", "phase": "ip_refresh",
                                "url_query_recorded": False}) as sid:
            refreshed = browser.reload_existing()
            run.record_evidence(sid, {"matching_existing_tab_found_and_reloaded": refreshed,
                                      "full_url_recorded": False})
            if not refreshed:
                raise WDAError("Authorized IP refresh tab was not found or did not finish reloading")

        with run.step("Open AMG and inspect one-tap new-device control", target=resources.amg_bundle_id,
                      metadata={"action_id": "environment.refresh", "phase": "amg_preflight"}) as sid:
            client = client_factory(wda_url)
            client.create_session(bundle_id=resources.amg_bundle_id, udid=udid)
            button, button_diagnostic = _unique_visible(client, NEW_DEVICE_XPATH, resources)
            amg_backup_count_before = _read_backup_count(client, resources)
            # Confirmation dialogs are not guessed or accepted: only the known unique control is tapped.
            run.record_evidence(sid, {"one_tap_control_unique_visible": True,
                                      **button_diagnostic,
                                      "backup_count_before": amg_backup_count_before,
                                      "backup_names_recorded": False,
                                      "pre_action_confirmation_present": False})
        with run.step("Trigger AMG one-tap new device", target="AMG 一键新机",
                      metadata={"action_id": "environment.refresh", "phase": "amg_execute"}) as sid:
            client.click(button)
            run.record_evidence(sid, {"tap_command_sent": True, "triggered_once": True})
        with run.step("Verify AMG created exactly one new backup record", target="AMG backup records",
                      metadata={"action_id": "environment.refresh", "phase": "amg_postcondition",
                                "backup_names_recorded": False}) as sid:
            deadline = time.monotonic() + 30
            final_count = amg_backup_count_before
            last_read_error = None
            while time.monotonic() < deadline:
                try:
                    final_count = _read_backup_count(client, resources)
                    last_read_error = None
                    if final_count >= amg_backup_count_before + 1:
                        break
                except WDAError as exc:
                    # Retry only the read; never repeat the one-tap action.
                    last_read_error = type(exc).__name__
                sleep(.5)
            run.record_evidence(sid, {"backup_count_before": amg_backup_count_before,
                                      "backup_count_after": final_count,
                                      "new_record_count": final_count - amg_backup_count_before,
                                      "last_read_error_type": last_read_error,
                                      "backup_names_recorded": False})
            if final_count != amg_backup_count_before + 1:
                raise WDAError("AMG backup list did not increase by exactly one record")

        try:
            client.quit()
        except WDAError:
            pass
        client = client_factory(wda_url)
        with run.step("Verify Shadowrocket proxy after IP and AMG actions",
                      target="Shadowrocket proxy switch",
                      metadata={"action_id": "environment.refresh", "phase": "proxy_postcondition"}) as sid:
            client.create_session(bundle_id=SHADOWROCKET, udid=udid, preserve_app=True)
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
                    client.click(element)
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
                                      "proxy_reenabled_after_interruption": restored,
                                      **diagnostic})
            if not final_enabled:
                raise WDAError("Shadowrocket proxy was not enabled at task completion")
        return {"action_id": "environment.refresh", "proxy_enabled": True,
                "ip_refresh_reloaded": True, "amg_triggered_once": True}
    finally:
        if client is not None:
            try:
                client.quit()
            except WDAError:
                # The app may hand control to an iOS system surface while the
                # VPN service starts; do not mask the actual failed step.
                pass
