"""Recorder-backed entry points for independent, versioned device actions."""

from __future__ import annotations

from db.client import Recorder

from .actions import google_signup, reinstall, wlan
from .actions.google_signup import HumanRequired
from .wda import WDAClient

ACTION_CONFIG = {
    "wlan.toggle": ("WLAN off/on", wlan.SETTINGS_BUNDLE_ID, wlan.run,
                    "wda-settings-accessibility-v2", "wlan.toggle"),
    "vinted.reinstall": ("Vinted uninstall/reinstall", reinstall.APP_STORE_BUNDLE_ID, reinstall.run,
                         "devicectl-appstore-v1", "vinted.reinstall"),
    "vinted.google_signup": ("Vinted Google signup", google_signup.VINTED_BUNDLE_ID, google_signup.run,
                              "vinted-google-oauth-v1", "vinted.google_signup"),
}


def execute_action(action_id: str, *, wda_url: str | None = None, udid: str | None = None,
                   device_id: str | None = None, cycle_id: str | None = None,
                   allow_destructive: bool = False, account_index: int = 1,
                   strategy_id: str | None = None):
    title, bundle_id, action_fn, default_strategy, label = ACTION_CONFIG[action_id]
    strategy_id = strategy_id or default_strategy
    run = Recorder(title, device_id="iphone11", app_name=bundle_id,
                   labels=[f"action:{label}", f"strategy:{strategy_id}",
                           "driver:wda-direct"] +
                          ([f"cycle:{cycle_id}"] if cycle_id else []))
    client = None
    lease = None
    with run as action_run:
        try:
            with action_run.step("Discover iPhone and ensure WDA is ready", target="connected iPhone 11",
                                 metadata={"action_id": label, "strategy_id": strategy_id,
                                           "device_identifiers_redacted": True}):
                from .wda_bootstrap import ensure_wda
                lease = ensure_wda(wda_url=wda_url, udid=udid, device_id=device_id)
                action_run.update_context(
                    device_id=f"iphone11-ios{lease.os_version}",
                    metadata={"environment_fingerprint": lease.environment_fingerprint,
                              "device_model": "iPhone 11", "ios_version": lease.os_version,
                              "driver": "WDA direct"},
                )
                client = WDAClient(lease.url)

            with action_run.step("Create target iOS automation session", target=bundle_id,
                                 metadata={"action_id": label, "strategy_id": strategy_id}):
                client.status()
                client.create_session(bundle_id=bundle_id, udid=lease.udid)
            if action_id == "wlan.toggle":
                result = action_fn(action_run, client, strategy_id=strategy_id)
            elif action_id == "vinted.reinstall":
                result = action_fn(action_run, client, device_id or lease.device_id,
                                   allow_uninstall=allow_destructive)
            else:
                result = action_fn(action_run, client, account_index=account_index)
            action_run.finish("passed", result_code="action_passed",
                              summary=f"{title} completed and its postcondition was checked.")
            return {"status": "passed", **result}
        except HumanRequired as exc:
            action_run.finish("blocked", result_code="holder_action_required",
                              summary=f"{exc.page}; available action-holder categories: {', '.join(exc.options) or 'confirmation'}. No secret values recorded.")
            return {"status": "blocked", "page": exc.page, "options": exc.options}
        finally:
            if client:
                client.quit()
            if lease:
                lease.close()
