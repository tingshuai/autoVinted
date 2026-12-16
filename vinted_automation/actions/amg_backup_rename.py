"""Rename the uniquely selected AMG backup to Task 4's verified AD number."""

from __future__ import annotations

import json
import re
import time
from urllib.parse import urlencode
from urllib.request import urlopen
import xml.etree.ElementTree as ET

from db.client import Recorder
from .tencent_docs import _read_xlsx_sheet
from ..workflow_config import WorkflowResources
from ..wda import WDAError

AMG_BUNDLE_ID = "com.superdev.AMG"
STRATEGY_ID = "amg-selected-record-official-api-v1"


def resolve_task4_number(run: Recorder, resources: WorkflowResources) -> tuple[int, str, str]:
    """Resolve the latest successful Task 4 C-cell from Recorder and verify XLSX."""
    with run.step("Resolve the latest verified Task 4 AD number", target="local Recorder and XLSX",
                  metadata={"action_id": "amg.backup.rename", "number_value_recorded": False}) as sid:
        runs = []
        offset = 0
        while True:
            page = run._request("GET", f"/runs?limit=500&offset={offset}")
            runs.extend(page)
            if len(page) < 500:
                break
            offset += len(page)
        candidates = []
        for item in runs:
            try:
                labels = json.loads(item.get("labels_json") or "[]")
            except (TypeError, ValueError):
                continue
            if "action:vinted.password_number" in labels and item.get("status") == "passed":
                candidates.append(item)
        if not candidates:
            raise RuntimeError("No successful Task 4 run is available to supply the AMG backup name")
        source_run = max(candidates, key=lambda item: item.get("started_at", ""))
        steps = run._request("GET", "/steps?run_id=" + source_run["id"])
        verified = []
        for step in steps:
            if (step.get("status") != "passed" or "AD/phone number" not in step.get("action", "")
                    or not any(token in step.get("action", "").casefold()
                               for token in ("increment", "number"))):
                continue
            try:
                evidence = json.loads(step.get("evidence_json") or "{}")
            except (TypeError, ValueError):
                continue
            target = step.get("target", "")
            match = re.fullmatch(r"local (?:workbook|XLSX) 工作表1 C([3-9]|[12][0-9]|30)", target)
            cell_match = re.fullmatch(r"C([3-9]|[12][0-9]|30)", evidence.get("cell", ""))
            if match and cell_match and match.group(1) == cell_match.group(1) and evidence.get("writeback_verified"):
                verified.append(int(match.group(1)))
        if len(set(verified)) != 1:
            raise RuntimeError("Latest Task 4 run does not contain one verified AD-number target row")
        row = verified[0]
        rows = _read_xlsx_sheet(__import__("pathlib").Path(resources.tencent_local_workbook_path).expanduser(),
                                resources.tencent_sheet_name)
        if rows.get(2, {}).get(resources.tencent_device_number_column, "").strip() != resources.tencent_device_number_field:
            raise RuntimeError("Configured workbook AD/phone-number header does not match")
        value = rows.get(row, {}).get(resources.tencent_device_number_column, "").strip()
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{1,63}", value):
            raise RuntimeError("Task 4 AD number is empty or contains unsupported characters")
        run.record_evidence(sid, {"source_task4_run_id": source_run["id"], "row": row,
                                  "cell": f"C{row}", "number_value_recorded": False,
                                  "recorder_step_verified": True, "workbook_readback_verified": True})
        return row, value, source_run["id"]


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
    source = client.source()
    if resources.amg_backup_records_label not in source:
        label = resources.amg_backup_records_label
        client.click(client.find("xpath", f"//*[(@label={json.dumps(label)} or @name={json.dumps(label)})]", timeout=4))
        time.sleep(1)
    source = client.source()
    if "XCUIElementTypeCell" not in source:
        raise WDAError("AMG backup list did not expose accessible record cells")
    return source


def run_action(run: Recorder, client, wda_url: str, resources: WorkflowResources) -> dict:
    row, target_name, task4_run_id = resolve_task4_number(run, resources)
    with run.step("Open AMG backup records and uniquely identify current backup",
                  target="AMG backup records", metadata={"action_id": "amg.backup.rename"}) as sid:
        source = _open_records(client, resources)
        old_name, row_count, all_names = _selected_record_name(source)
        api_base = re.sub(r":8100(?=/|$)", ":8080", wda_url.rstrip("/")) + "/cmd"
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
                  metadata={"action_id": "amg.backup.rename", "strategy_id": STRATEGY_ID,
                            "old_name_recorded": False, "new_name_recorded": False}) as sid:
        _api_call(api_base, "setRecordName", oldName=api_name, newName=target_name)
        time.sleep(1)
        renamed = _api_value(api_base, "getCurrentRecordName")
        if renamed != target_name:
            raise RuntimeError("AMG API did not confirm the requested current-record name")
        run.record_evidence(sid, {"http_call_completed": True, "api_readback_verified": True,
                                  "name_value_recorded": False})

    with run.step("Refresh AMG backup list and verify selected record name",
                  target="AMG current backup UI", metadata={"action_id": "amg.backup.rename"}) as sid:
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
    return {"status": "passed", "action_id": "amg.backup.rename", "row": row,
            "task4_run_id": task4_run_id, "name": target_name,
            "strategy_id": STRATEGY_ID}
