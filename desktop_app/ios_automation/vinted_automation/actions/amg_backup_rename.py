"""Rename the uniquely selected AMG backup to Task 4's verified AD number."""

from __future__ import annotations

import json
import re
import time
from urllib.parse import urlencode
from urllib.request import urlopen
import xml.etree.ElementTree as ET

from db.client import Recorder
from ..workflow_config import WorkflowResources
from ..wda import WDAError

AMG_BUNDLE_ID = "com.superdev.AMG"
STRATEGY_ID = "amg-selected-record-official-api-v1"


def _selected_record_name(source: str) -> tuple[str, int, list[str]]:
    root = ET.fromstring(source)
    cells = []
    all_names = []
    for cell in root.iter("XCUIElementTypeCell"):
        texts = [(node.get("label") or node.get("name") or "").strip()
                 for node in cell.iter("XCUIElementTypeStaticText")]
        all_names.extend(text for text in texts if text and "当前使用" not in text and
                         "currently in use" not in text.casefold())
        if "Selected" not in (cell.get("traits") or ""):
            continue
        if any("当前使用" in text or "currently in use" in text.casefold() for text in texts):
            names = [text for text in texts if text and "当前使用" not in text and
                     "currently in use" not in text.casefold()]
            if names:
                cells.append(names[0])
    if len(cells) != 1:
        raise RuntimeError(f"AMG current backup is not uniquely identified (selected matches={len(cells)})")
    row_count = sum(1 for cell in root.iter("XCUIElementTypeCell") if cell.get("visible") not in ("false", "0"))
    return cells[0], row_count, all_names


def _api_value(api_base: str, fun: str, **params) -> str:
    query = urlencode({"fun": fun, **params})
    with urlopen(api_base + "?" + query, timeout=10) as response:
        body = response.read().decode("utf-8", "replace")
        if response.status != 200:
            raise RuntimeError(f"AMG local API returned HTTP {response.status}")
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
    except ValueError:
        pass
    value = body.strip().strip('"')
    if not value or value.casefold() in {"ok", "success", "true", "1"}:
        raise RuntimeError("AMG local API did not return a record name")
    return value


def _api_call(api_base: str, fun: str, **params) -> str:
    query = urlencode({"fun": fun, **params})
    with urlopen(api_base + "?" + query, timeout=10) as response:
        body = response.read().decode("utf-8", "replace")
        if response.status != 200:
            raise RuntimeError(f"AMG local API returned HTTP {response.status}")
    if not body.strip():
        raise RuntimeError("AMG local API returned an empty response")
    return body


def _open_records(client, resources: WorkflowResources):
    deadline = time.monotonic() + 45
    label = resources.amg_backup_records_label
    opened = False
    while time.monotonic() < deadline:
        source = client.source()
        if "XCUIElementTypeCell" in source and ("currently in use" in source.casefold()
                                                   or "当前使用" in source):
            return source
        if not opened:
            try:
                control = client.find("xpath", f"//*[(@label={json.dumps(label)} or @name={json.dumps(label)})]",
                                     timeout=1)
                client.click(control)
                opened = True
            except WDAError:
                pass
        time.sleep(0.5)
    raise WDAError("AMG backup list did not reach a verified current-record view")


def rename_current_backup(run: Recorder, client, wda_url: str, resources: WorkflowResources, *,
                          row: int, target_name: str, task4_run_id: str | None = None,
                          amg_api_url: str | None = None) -> dict:
    """Rename the uniquely selected current backup to an already verified Task 4 number."""
    with run.step("Open AMG backup records and uniquely identify current backup",
                  target="AMG backup records", metadata={"action_id": "vinted.password_number",
                                                         "subaction": "amg.rename"}) as sid:
        source = _open_records(client, resources)
        old_name, row_count, all_names = _selected_record_name(source)
        api_base = (amg_api_url or re.sub(r":8100(?=/|$)", ":8080", wda_url.rstrip("/"))) + "/cmd"
        api_name = _api_value(api_base, "getCurrentRecordName")
        if api_name.replace("\u202f", " ") != old_name.replace("\u202f", " "):
            raise RuntimeError("AMG UI selected record and official current-record API disagree")
        if old_name == target_name:
            raise RuntimeError("Current AMG backup already has the requested Task 4 name")
        if any(name == target_name for name in all_names if name != old_name):
            raise RuntimeError("Another AMG backup already uses the requested Task 4 name")
        run.record_evidence(sid, {"selected_row_count": 1, "api_ui_name_match": True,
                                  "visible_record_count": row_count, "target_row": row,
                                  "task4_run_id": task4_run_id, "name_value_recorded": False})

    with run.step("Rename current AMG backup through official local API", target="AMG current backup",
                  metadata={"action_id": "vinted.password_number", "subaction": "amg.rename",
                            "strategy_id": STRATEGY_ID,
                            "old_name_recorded": False, "new_name_recorded": False}) as sid:
        _api_call(api_base, "setRecordName", oldName=api_name, newName=target_name)
        time.sleep(1)
        renamed = _api_value(api_base, "getCurrentRecordName")
        if renamed != target_name:
            raise RuntimeError("AMG API did not confirm the requested current-record name")
        run.record_evidence(sid, {"http_call_completed": True, "api_readback_verified": True,
                                  "name_value_recorded": False})

    with run.step("Refresh AMG backup list and verify selected record name",
                  target="AMG current backup UI", metadata={"action_id": "vinted.password_number",
                                                             "subaction": "amg.rename"}) as sid:
        # Return to AMG home and reopen Backup Records so the list is reloaded.
        client.back()
        time.sleep(0.7)
        source = _open_records(client, resources)
        current_name, refreshed_count, _ = _selected_record_name(source)
        if current_name != target_name or refreshed_count != row_count:
            raise RuntimeError("Refreshed AMG list does not confirm the renamed selected record")
        run.record_evidence(sid, {"selected_name_matches_task4": True,
                                  "record_count_unchanged": True,
                                  "selected_record_remains_current": True})
    return {"status": "passed", "action_id": "vinted.password_number", "row": row,
            "task4_run_id": task4_run_id, "name": target_name,
            "strategy_id": STRATEGY_ID}
