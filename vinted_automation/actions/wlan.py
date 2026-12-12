"""Toggle WLAN using iOS Settings and verify the switch returns to on."""

from __future__ import annotations

import time
import re

from ..wda import WDAClient, WDAError

SETTINGS_BUNDLE_ID = "com.apple.Preferences"


def _switch(client: WDAClient) -> str:
    element = client.find("xpath", "//XCUIElementTypeSwitch[1]")
    return client.attribute(element, "value")


def run(run, client: WDAClient, *, strategy_id: str = "wda-settings-accessibility-v2",
        reconnect_wait: float = 8) -> dict:
    """Run one off/on cycle inside an existing Recorder and WDA session."""
    with run.step("Open iOS WLAN settings", target=SETTINGS_BUNDLE_ID,
                  metadata={"action_id": "wlan.toggle", "strategy_id": strategy_id}):
        if strategy_id == "wda-settings-accessibility-v2":
            row = client.find_any([
                ("accessibility id", "WLAN"), ("accessibility id", "Wi-Fi"),
                ("accessibility id", "无线局域网"), ("accessibility id", "无线局域網")
            ], timeout=12)
        elif strategy_id == "wda-settings-xpath-v1":
            row = client.find_any([
                ("xpath", "//*[@name='WLAN']"), ("xpath", "//*[@name='Wi-Fi']"),
                ("xpath", "//*[contains(@label, '无线局域网') or contains(@name, '无线局域网')]")
            ], timeout=12)
        else:
            raise WDAError("Unknown WLAN route identifier")
        client.click(row)

    with run.step("Ensure WLAN starts enabled", target="iOS WLAN switch",
                  metadata={"action_id": "wlan.toggle", "assertion": "switch value is 1"}) as step_id:
        value = _switch(client)
        if value != "1":
            switch = client.find("xpath", "//XCUIElementTypeSwitch[1]")
            client.click(switch)
            time.sleep(2)
            value = _switch(client)
        if value != "1":
            raise WDAError("WLAN did not enter the enabled state")
        run.record_evidence(step_id, {"switch_enabled": True})

    with run.step("Turn WLAN off and verify switch state", target="iOS WLAN switch",
                  metadata={"action_id": "wlan.toggle", "assertion": "switch value is 0"}) as step_id:
        switch = client.find("xpath", "//XCUIElementTypeSwitch[1]")
        client.click(switch)
        time.sleep(2)
        if _switch(client) != "0":
            raise WDAError("WLAN did not enter the disabled state")
        run.record_evidence(step_id, {"switch_enabled": False})

    with run.step("Turn WLAN on and verify switch state", target="iOS WLAN switch",
                  metadata={"action_id": "wlan.toggle", "assertion": "switch value is 1"}) as step_id:
        switch = client.find("xpath", "//XCUIElementTypeSwitch[1]")
        client.click(switch)
        time.sleep(reconnect_wait)
        if _switch(client) != "1":
            raise WDAError("WLAN did not return to the enabled state")
        back = client.find_any([
            ("accessibility id", "Settings"), ("accessibility id", "设置"),
            ("accessibility id", "WLAN"), ("accessibility id", "Wi-Fi"),
            ("accessibility id", "返回")
        ], timeout=6)
        client.click(back)
        source = client.source()
        lower_source = source.lower()
        summary_has_network = bool(re.search(r"(?:WLAN|Wi-Fi|无线局域网)[,，:]\s*[^<,，]+", source, re.I))
        disconnected = any(term in lower_source for term in
                           ("not connected", "no network", "未连接", "无网络", "未接入"))
        connected = summary_has_network and not disconnected
        if not connected:
            raise WDAError("WLAN switch is on, but Settings did not confirm a connected network")
        run.record_evidence(step_id, {"switch_enabled": True, "network_connected": connected})

    return {
        "action_id": "wlan.toggle",
        "strategy_id": strategy_id,
        "switch_enabled": True,
        "network_connected": connected,
    }
