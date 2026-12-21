"""Evidence-based route selection and one-cycle feedback recording."""

from __future__ import annotations

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import statistics
from urllib.request import Request, urlopen
from concurrent.futures import ThreadPoolExecutor
from collections import Counter

from db.client import Recorder
from .versioning import action_version
from .paths import codex_data_dir

DB_URL = os.environ.get("VINTED_TEST_DB_URL", "http://127.0.0.1:8765").rstrip("/")
STATE_PATH = codex_data_dir() / "vinted-automation/optimizer-state.json"
REPORT_DIR = codex_data_dir() / "vinted-automation/reports"
FREEZE_SUCCESSES = 5

ACTION_REGISTRY = {
    "wlan.toggle": {
        "name": "WLAN off/on",
        "risk_order": 0,
        "routes": ["wda-settings-accessibility-v2", "wda-settings-xpath-v1"],
        "default_route": "wda-settings-accessibility-v2",
        "legacy_patterns": ("wlan off/on", "verify wlan reconnect"),
        "manual_gate": False,
    },
    "environment.refresh": {
        "name": "Proxy/IP/AMG environment refresh",
        "risk_order": 1,
        "routes": ["wda-chrome-amg-v1"],
        "default_route": "wda-chrome-amg-v1",
        "legacy_patterns": (),
        "manual_gate": False,
    },
    "vinted.reinstall": {
        "name": "Vinted uninstall/reinstall",
        "risk_order": 2,
        "routes": ["devicectl-appstore-v10", "appium-appstore-windows-v1"],
        "default_route": "devicectl-appstore-v10",
        "legacy_patterns": ("reinstall vinted",),
        "manual_gate": False,
    },
    "vinted.google_signup": {
        "name": "Vinted Google signup",
        "risk_order": 3,
        "routes": ["vinted-google-oauth-v2"],
        "default_route": "vinted-google-oauth-v2",
        "legacy_patterns": ("vinted google registration",),
        "manual_gate": True,
    },
    "vinted.google_register": {
        "name": "Vinted Google registration",
        "risk_order": 3,
        "routes": ["vinted-google-oauth-register-v19"],
        "default_route": "vinted-google-oauth-register-v19",
        "legacy_patterns": (),
        "manual_gate": True,
    },
    "vinted.safari_register": {
        "name": "Vinted Safari private registration",
        "risk_order": 3,
        "routes": ["safari-private-register-v1"],
        "default_route": "safari-private-register-v1",
        "legacy_patterns": (),
        "manual_gate": True,
    },
    "vinted.password_number": {
        "name": "Vinted password and AD/phone number maintenance",
        "risk_order": 3,
        "routes": ["vinted-password-number-v2"],
        "default_route": "vinted-password-number-v2",
        "legacy_patterns": (),
        "manual_gate": True,
    },
}


def _get(path: str):
    req = Request(DB_URL + path, headers={"Accept": "application/json"})
    with urlopen(req, timeout=10) as response:
        return json.loads(response.read())


def read_history():
    runs = []
    offset = 0
    while True:
        page = _get(f"/runs?limit=500&offset={offset}")
        runs.extend(page)
        if len(page) < 500:
            break
        offset += len(page)
    # Runs already contain start/end timestamps; this keeps the pass linear and avoids
    # one HTTP round trip per test step when the database grows.
    return runs, {}


def localization_followups(runs: list[dict]) -> list[dict]:
    """Aggregate redacted unknown-screen events; do not infer UI language from region."""
    ids = [r['id'] for r in runs if any(x.startswith('action:') for x in _labels(r))]
    with ThreadPoolExecutor(max_workers=6) as pool:
        groups = list(pool.map(lambda run_id: _get(f'/steps?run_id={run_id}'), ids))
    counts = Counter()
    for steps in groups:
        for step in steps:
            try:
                meta = json.loads(step.get('metadata_json') or '{}')
            except (ValueError, TypeError):
                continue
            if meta.get('category') not in {'unrecognized_screen', 'ui_unrecognized_or_unavailable'}:
                continue
            try:
                evidence = json.loads(step.get('evidence_json') or '{}')
                guess = evidence.get('ui_language_guess', {})
                language = guess.get('language', 'unknown') if isinstance(guess, dict) else 'unknown'
                if not isinstance(language, str) or not language.isalpha() or len(language) not in (2, 3):
                    language = 'unknown'
            except (ValueError, TypeError):
                language = 'unknown'
            counts[(meta.get('action_id', 'unknown'), meta.get('device_region_locale', 'unknown'),
                    meta.get('category', 'unknown'), language)] += 1
    return [{'action_id': action, 'device_region_locale': locale, 'category': category, 'count': count,
             'ui_language_guess': language} for (action, locale, category, language), count in counts.most_common()]


def _labels(run: dict) -> list[str]:
    try:
        value = json.loads(run.get("labels_json") or "[]")
        return value if isinstance(value, list) else []
    except (TypeError, json.JSONDecodeError):
        return []


def _duration_ms(run: dict, steps: list[dict]) -> int | None:
    durations = [s.get("duration_ms") for s in steps if isinstance(s.get("duration_ms"), int)]
    if durations:
        return sum(durations)
    try:
        start = datetime.fromisoformat(run["started_at"].replace("Z", "+00:00"))
        end = datetime.fromisoformat(run["ended_at"].replace("Z", "+00:00"))
        return round((end - start).total_seconds() * 1000)
    except (KeyError, ValueError, TypeError):
        return None


def _matches_action(run: dict, action_id: str, profile: dict) -> bool:
    labels = _labels(run)
    if f"action:{action_id}" in labels:
        return True
    haystack = " ".join([run.get("flow_name", ""), *labels]).lower()
    return any(pattern in haystack for pattern in profile["legacy_patterns"])


def _metadata(run: dict) -> dict:
    try:
        value = json.loads(run.get("metadata_json") or "{}")
        return value if isinstance(value, dict) else {}
    except (TypeError, json.JSONDecodeError):
        return {}


def summarize(runs: list[dict], steps_by_run: dict[str, list[dict]], *,
              environment_fingerprint: str | None = None) -> dict:
    result = {}
    for action_id, profile in ACTION_REGISTRY.items():
        matching = [r for r in runs if _matches_action(r, action_id, profile)]
        routes = {}
        for strategy_id in profile["routes"]:
            tagged_all = [r for r in matching if f"strategy:{strategy_id}" in _labels(r)]
            tagged = [r for r in tagged_all
                      if environment_fingerprint and
                      _metadata(r).get("environment_fingerprint") == environment_fingerprint and
                      r.get("flow_version") == action_version(action_id)]
            legacy = [r for r in matching if f"strategy:{strategy_id}" not in _labels(r)]
            # Unversioned or older data is context only; it must not decide the
            # success rate or maturity of this implementation.
            evidence_runs = tagged
            ordered = sorted(tagged, key=lambda r: r.get("started_at", ""))
            tail = ordered[-FREEZE_SUCCESSES:]
            frozen = len(tail) == FREEZE_SUCCESSES and all(r.get("status") == "passed" for r in tail)
            duration_values = [d for r in evidence_runs
                               if (d := _duration_ms(r, steps_by_run.get(r["id"], []))) is not None]
            passed = sum(r.get("status") == "passed" for r in evidence_runs)
            failed = sum(r.get("status") == "failed" for r in evidence_runs)
            blocked = sum(r.get("status") == "blocked" for r in evidence_runs)
            total = len(evidence_runs)
            routes[strategy_id] = {
                "tagged_samples": len(tagged),
                "other_environment_samples": len(tagged_all) - len(tagged),
                "legacy_samples": len(legacy),
                "passed": passed,
                "failed": failed,
                "blocked": blocked,
                "success_rate": round(passed / total, 3) if total else None,
                "median_duration_ms": round(statistics.median(duration_values)) if duration_values else None,
                "mature": frozen,
                "status": "mature/frozen" if frozen else
                         ("mixed history with blocks" if blocked and passed else
                          ("blocked history" if blocked else "provisional")),
            }
        result[action_id] = {"name": profile["name"], "routes": routes}
    return result


def choose_best_route(action_id: str, summary: dict) -> str:
    candidates = summary[action_id]["routes"]
    if not candidates:
        raise ValueError(f"No routes are registered for {action_id}")

    def rank(item):
        strategy_id, stats = item
        rate = stats["success_rate"] if stats["success_rate"] is not None else -1
        median = stats["median_duration_ms"]
        preferred = strategy_id == ACTION_REGISTRY[action_id].get("default_route")
        return (int(stats["mature"]), rate, -stats["blocked"], -stats["failed"],
                -(median if median is not None else 10**15), stats["tagged_samples"], preferred)

    return max(candidates.items(), key=rank)[0]


def choose_probe(summary: dict, *, allow_destructive: bool = False) -> tuple[str | None, str | None]:
    candidates = []
    for action_id, profile in ACTION_REGISTRY.items():
        if profile["manual_gate"] and not allow_destructive:
            continue
        route_status = summary[action_id]["routes"]
        best_route = choose_best_route(action_id, summary)
        if route_status.get(best_route, {}).get("mature"):
            continue
        if action_id == "vinted.google_signup":
            # Do not retry a recent provider challenge without a changed authorized recovery context.
            latest = route_status.get("vinted-google-oauth-v2", {})
            if latest.get("blocked"):
                continue
        probe_route = next((route for route in profile["routes"]
                            if summary[action_id]["routes"][route]["tagged_samples"] == 0), best_route)
        candidates.append((profile["risk_order"], action_id, probe_route))
    if not candidates:
        return None, None
    _, action_id, strategy_id = min(candidates)
    return action_id, strategy_id


def save_state(summary: dict, cycle_id: str, probe: str | None):
    STATE_PATH.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    STATE_PATH.parent.chmod(0o700)
    old = {}
    if STATE_PATH.exists():
        try:
            old = json.loads(STATE_PATH.read_text())
        except (OSError, json.JSONDecodeError):
            old = {}
    state = {"loop_name": "Vinted 动作自优化闭环", "last_cycle_id": cycle_id,
             "last_updated_at": datetime.now(timezone.utc).isoformat(),
             "freeze_successes": FREEZE_SUCCESSES, "probe_action": probe,
             "actions": summary, "previous_state": old.get("last_cycle_id")}
    STATE_PATH.write_text(json.dumps(state, ensure_ascii=False, indent=2) + "\n")
    STATE_PATH.chmod(0o600)
    return state


def render_report(cycle_id: str, summary: dict, probe: str | None, result: dict | None = None) -> str:
    lines = ["# Vinted 动作自优化闭环：本轮报告", "", f"- 轮次 ID：`{cycle_id}`",
             f"- 选择的探索动作：`{probe or '无（目前候选均已冻结或需要外部授权）'}`",
             f"- 执行结果：`{(result or {}).get('status', '未执行')}`",
             f"- 成熟门槛：同环境连续 {FREEZE_SUCCESSES} 次通过；本轮不把样本不足表述为最优。", ""]
    for action_id, item in summary.items():
        lines.extend([f"## {item['name']}", ""])
        for strategy_id, stats in item["routes"].items():
            lines.append(
                f"- `{strategy_id}`：{stats['status']}；显式样本 {stats['tagged_samples']}，"
                f"历史基线 {stats['legacy_samples']}；通过 {stats['passed']}、失败 {stats['failed']}、"
                f"阻塞 {stats['blocked']}；中位耗时 {stats['median_duration_ms'] or '未知'} ms。"
            )
        lines.append("")
    lines.extend(["## 约束", "", "本轮只从授权且可验证的路线中选择；安全验证或法律条款不会被绕过或自动接受。", ""])
    return "\n".join(lines)


def run_cycle(*, action: str | None = None, wda_url: str | None = None,
              udid: str | None = None, device_id: str | None = None,
              allow_destructive: bool = False, account_row: int | None = None,
              account_index: int = 1):
    labels = ["optimization-loop", "loop-name:vinted-action-self-optimization"]
    with Recorder("Vinted 动作自优化闭环", device_id="iphone11-ios18.5",
                  app_name="Vinted automation", labels=labels) as cycle:
        from .wda_bootstrap import discover_device
        with cycle.step("Identify current iPhone and runtime environment", target="connected iPhone 11",
                        metadata={"action_id": "loop.environment", "device_identifiers_redacted": True}) as step_id:
            _, _, os_version = discover_device()
            environment_fingerprint = f"iphone11-ios{os_version}-wda-direct"
            cycle.update_context(device_id=f"iphone11-ios{os_version}", metadata={
                "environment_fingerprint": environment_fingerprint,
                "device_model": "iPhone 11", "ios_version": os_version,
                "driver": "WDA direct",
            })
            cycle.record_evidence(step_id, {"device_model": "iPhone 11", "ios_version": os_version,
                                            "connected": True})
        with cycle.step("Read all historical test runs by page", target="local test database",
                        metadata={"action_id": "loop.analyze"}):
            runs, steps = read_history()
            summary = summarize(runs, steps, environment_fingerprint=environment_fingerprint)
        with cycle.step("Aggregate unknown localization and UI events", target="local test database",
                        metadata={"action_id": "loop.localization", "ui_language_inferred": False}) as step_id:
            followups = localization_followups(runs)
            cycle.record_evidence(step_id, {'groups': followups})
        if followups:
            from .localization_optimizer import discover_store_resources, optimize_store_labels
            for kind, eligible in [('store', ['get', 'install']),
                                   ('media', ['always_require', 'apple_sign_in'])]:
                with cycle.step("Validate candidate Apple labels from local iOS resources",
                                target=kind, metadata={"action_id": "loop.localization",
                                                       "eligible_categories": eligible}) as step_id:
                    resource_root = discover_store_resources(os_version, kind=kind)
                    result = (optimize_store_labels(resource_root, kind=kind) if resource_root else
                              {'status': 'no_resources', 'source_entries': 0})
                    cycle.record_evidence(step_id, result)
                    if result.get('status') == 'updated':
                        # Recalculate after the catalog changes, before probing.
                        summary = summarize(runs, steps, environment_fingerprint=environment_fingerprint)
        selected_action, selected_strategy = choose_probe(summary, allow_destructive=allow_destructive)
        if action:
            selected_action = action
            selected_strategy = choose_best_route(action, summary)
        with cycle.step("Select best-known routes and next probe", target="strategy registry",
                        metadata={"action_id": "loop.select", "probe_action": selected_action,
                                  "probe_strategy": selected_strategy,
                                  "history_run_count": len(runs),
                                  "maturity_threshold": FREEZE_SUCCESSES}) as step_id:
            cycle.record_evidence(step_id, {
                "selected_action": selected_action,
                "selected_strategy": selected_strategy,
                "mature_actions": [aid for aid, item in summary.items()
                                   if item["routes"] and all(route["mature"] for route in item["routes"].values())],
                "history_run_count": len(runs),
            })

        action_result = None
        if selected_action:
            from .runner import execute_action
            try:
                with cycle.step("Execute one selected action script", target=selected_action,
                                metadata={"action_id": selected_action, "strategy_id": selected_strategy}):
                    action_result = execute_action(
                        selected_action, wda_url=wda_url, udid=udid, device_id=device_id,
                        cycle_id=cycle.run_id, allow_destructive=allow_destructive,
                        strategy_id=selected_strategy, account_row=account_row,
                        account_index=account_index,
                    )
            except Exception as exc:
                action_result = {"status": "failed", "error_type": type(exc).__name__}
                cycle.finish("failed", result_code="action_script_failed",
                             summary="Selected action script failed; inspect its redacted step records.")
            if action_result.get("status") == "blocked":
                cycle.finish("blocked", result_code="selected_action_blocked",
                             summary="The selected action reached a documented holder-required checkpoint.")

        with cycle.step("Refresh metrics after the selected action", target="local test database",
                        metadata={"action_id": "loop.feedback"}):
            updated_runs, updated_steps = read_history()
            summary = summarize(updated_runs, updated_steps,
                                environment_fingerprint=environment_fingerprint)

        REPORT_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
        report_path = REPORT_DIR / f"{cycle.run_id}.md"
        report_path.write_text(render_report(cycle.run_id, summary, selected_action, action_result))
        report_path.chmod(0o600)
        with cycle.step("Persist redacted cycle report and optimizer state", target="local CodexData",
                        metadata={"action_id": "loop.persist", "report_written": True}):
            save_state(summary, cycle.run_id, selected_action)
        return cycle.run_id, summary, selected_action, report_path, action_result
