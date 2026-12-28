"""Private stdin/stdout interface between Electron and the existing iOS task runner."""

from __future__ import annotations

import base64
from contextlib import closing, contextmanager
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import sqlite3
from stat import S_ISREG
import subprocess
import sys
import time
from urllib.parse import urlencode
from urllib.request import urlopen
from uuid import UUID

from .desktop_account import AccountBinding, active_account
from .desktop_store import APPEAL_ACTIONS, DesktopReviewRequired, DesktopStore, REGISTRATION_ACTIONS, TERMINAL
from .paths import blocked_evidence_path, codex_data_dir
from .wda_bootstrap import _windows_device_inventory, _windows_legacy_xctest_tool, desktop_device_key
from .workflow_config import WorkflowResources


SITES = {
    "GB": "www.vinted.co.uk", "US": "www.vinted.com", "FR": "www.vinted.fr",
    "DE": "www.vinted.de", "IT": "www.vinted.it", "ES": "www.vinted.es",
    "NL": "www.vinted.nl", "BE": "www.vinted.be", "PL": "www.vinted.pl",
    "PT": "www.vinted.pt",
}


def _output(data):
    print(json.dumps(data, ensure_ascii=True), flush=True)


def _inventory():
    devices = []
    legacy_tool = _windows_legacy_xctest_tool().is_file()
    for device in _windows_device_inventory(include_legacy_runner=legacy_tool):
        udid, version = device.get("udid"), device.get("osVersion")
        if not udid:
            continue
        ready, reason = False, "当前 Windows 真机驱动尚未验证该 iOS 版本"
        if not version:
            reason = "已通过 USBMUX 识别，暂时无法读取 iOS 版本"
        if version == "16.6":
            ready = legacy_tool and device.get("legacyWdaInstalled", False)
            reason = "USB XCTest 已配置" if ready else "需要旧版 USB 工具和已安装的签名 WDA"
        if version == "18.5":
            reason = "RemoteXPC 隧道未注册"
            try:
                with urlopen(f"http://127.0.0.1:43000/remotexpc/tunnels/{udid}?waitMs=200", timeout=1) as response:
                    tunnel = json.load(response)
                if tunnel.get("address"):
                    ready = "com.apple.dt.testmanagerd.remote" in (tunnel.get("services") or {})
                    reason = "XCTest 服务已就绪" if ready else "隧道已注册，XCTest 开发服务未就绪"
            except (OSError, ValueError):
                pass
        device_id = desktop_device_key(udid)
        devices.append({"id": device_id, "udid": udid, "ios": version,
                        "label": f"iPhone {device_id[-6:].upper()}", "ready": ready, "reason": reason})
    return devices


def _select_refresh_tab():
    resources = WorkflowResources()
    helper = Path(__file__).resolve().parent / "native" / "chrome_ip_page_status.ps1"
    result = subprocess.run(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-File", str(helper), "-ListSelectors",
         "-TargetHost", resources.ip_refresh_host, "-TargetPath", resources.ip_refresh_path],
        capture_output=True, check=True, encoding="utf-8", timeout=20,
        creationflags=subprocess.CREATE_NO_WINDOW)
    return json.loads(result.stdout)


@contextmanager
def _execution_lock(store, job_id):
    import msvcrt

    # A byte-range lock survives desktop relaunches while its worker lives.
    # It needs no heartbeats, and Windows releases it if the worker exits.
    offset = UUID(job_id).int & ((1 << 48) - 1)
    with (store.path.parent / "desktop-execution.lock").open("a+b") as lock:
        lock.seek(offset)
        try:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            yield False
            return
        yield True


_INTERRUPTED_DETAIL = "执行进程已退出，任务已停止。请核实已执行的步骤。"


def _recover_recorder(store, run_id):
    if not run_id:
        return "blocked", _INTERRUPTED_DETAIL
    uri = (store.path.parent / "recorder.sqlite3").resolve().as_uri() + "?mode=rw"
    with closing(sqlite3.connect(uri, uri=True, timeout=2)) as recorder, recorder:
        recorder.execute("BEGIN IMMEDIATE")
        row = recorder.execute("SELECT status,result_code FROM test_runs WHERE id=?", (run_id,)).fetchone()
        if row and row[0] == "passed" and row[1] == "email_verification_checkpoint":
            return "passed", "已到达 Vinted 邮箱验证页（初步验收）"
        if row and row[0] in TERMINAL and row[1] != "desktop_worker_interrupted":
            return row[0], "已从 Recorder 核对原任务结果。"
        if row and row[0] == "running":
            ended = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
            recorder.execute("""UPDATE test_steps SET status='blocked',ended_at=?,error_type='WorkerInterrupted',
                                 error_message=? WHERE run_id=? AND status='running'""",
                             (ended, _INTERRUPTED_DETAIL, run_id))
            recorder.execute("""UPDATE test_runs SET status='blocked',ended_at=?,result_code='desktop_worker_interrupted',
                                 summary=? WHERE id=? AND status='running'""", (ended, _INTERRUPTED_DETAIL, run_id))
    return "blocked", _INTERRUPTED_DETAIL


def _recover_interrupted(store, active_jobs):
    for job_id in store.tracked_running_jobs():
        if job_id in active_jobs:
            continue
        with _execution_lock(store, job_id) as acquired:
            if not acquired:
                continue
            job = store.tracked_running_job(job_id)
            if job is None:
                continue
            try:
                status, detail = _recover_recorder(store, job["recorder_id"])
            except sqlite3.Error:
                # Leave the reservation intact until the original Recorder can be checked.
                continue
            store.finish(job_id, status, detail)


def _run_phone(store, request, country):
    job_id = request["id"]
    with _execution_lock(store, job_id) as acquired:
        if not acquired:
            raise DesktopReviewRequired("该任务已有运行进程")
        job = store.claimed_job(country, job_id)
        try:
            result = _execute_phone_job(store, job, country, request.get("mailbox"),
                                        use_desktop_refresh=request.get("desktop_refresh") is True,
                                        stop_at_email_verification=request.get("stop_at_email_verification") is True)
        except DesktopReviewRequired as exc:
            result = {"status": "blocked", "detail": str(exc)}
        store.finish(job_id, result["status"], result.get("detail"))
        return result


def _execute_phone_job(store, job, country, mailbox, *, use_desktop_refresh=False, stop_at_email_verification=False):
    device = next((row for row in _inventory() if row["id"] == job["device"] and row["ready"]), None)
    if device is None:
        raise DesktopReviewRequired("执行前目标 iPhone 的隧道或 XCTest 服务未就绪")
    action = job["action"]
    background_refresh = None
    if use_desktop_refresh and action == "environment.refresh":
        if not job["link"] or not job["link"].get("refresh_url") or not job["link"].get("socks5"):
            raise DesktopReviewRequired("请先在系统配置保存刷新链接和 SOCKS5")

        def background_refresh():
            _output({"event": "refresh-ip"})
            try:
                answer = json.loads(sys.stdin.readline())
            except (ValueError, OSError) as exc:
                raise DesktopReviewRequired("未收到桌面端刷新回执") from exc
            if not isinstance(answer, dict):
                raise DesktopReviewRequired("桌面端刷新回执格式无效")
            return answer
    review_name, review_email = (store.mobile_review_identity(country, job["id"], device["id"])
                                 if action == "vinted.account_review" else (None, None))
    appeal_subject = (store.appeal_receipt_subject(country, job["id"])
                      if action in APPEAL_ACTIONS else None)
    binding = (AccountBinding(store, country, job["account_id"], action, mailbox,
                              f"no-reply@{SITES[country].removeprefix('www.')}")
               if job["account_id"] and review_name is None and appeal_subject is None else None)
    resume_registration = (action == "vinted.google_register" and binding is not None
                           and binding.read()["registration_state"] == "review")
    account = binding.registration_credential() if binding and action in REGISTRATION_ACTIONS else None
    if account is not None and not account.password:
        raise DesktopReviewRequired("所选账号没有可用于当前注册入口的邮箱密码")
    if action == "vinted.google_register" and account is not None:
        domain = account.email.rsplit("@", 1)[-1].strip().casefold()
        if domain not in {"gmail.com", "googlemail.com"}:
            from .desktop_mail import ENDPOINTS
            if (not isinstance(mailbox, dict) or mailbox.get("base") not in ENDPOINTS
                    or not str(mailbox.get("uid") or "").strip()
                    or not str(mailbox.get("sign") or "").strip()):
                raise DesktopReviewRequired("心蓝邮箱连接未就绪；请先在系统配置连接后再启动注册")
    if action == "vinted.safari_register":
        os.environ["VINTED_SAFARI_SIGNUP_URL"] = f"https://{SITES[country]}/member/signup/select_type"
    if action in {"vinted.google_register", "vinted.password_number"} and country != "GB":
        raise DesktopReviewRequired("当前原生 Vinted 任务仅验证了英国站的页面和账号归属")
    from .runner import execute_action

    scope = active_account.set(binding)
    try:
        def recorded(run_id):
            store.bind_recorder(job["id"], run_id)
            _output({"event": "recorder", "id": run_id})

        def refresh_state(state, provider_cooldown):
            store.record_refresh_state(job["id"], state, int(time.time()), provider_cooldown)

        def reviewed(result, run_id):
            store.record_mobile_review(country, job["id"], review_name, run_id,
                                       result["account_status"], result["payment_method"],
                                       email_verified=result.get("selected_email_verified", False))

        def appeal_verified(run_id, notice_at):
            if action == "vinted.appeal_open":
                return store.record_appeal_opened(country, job["id"], run_id, appeal_subject["shop_name"], notice_at)
            return store.record_appeal_receipt(country, job["id"], run_id, appeal_subject["shop_name"], notice_at)

        options = {"desktop_refresh": background_refresh} if background_refresh else {}
        if stop_at_email_verification and action == "vinted.google_register":
            options["stop_at_email_verification"] = True
        result = execute_action(
            action, udid=device["udid"], account=account, desktop_device=True,
            google_account_source="desktop", account_row=binding.slot if binding else None,
            resume_registration=resume_registration,
            on_recorded=recorded, refresh_selector=job["link"]["selector"] if job.get("link") else None,
            on_refresh_state=refresh_state if action == "environment.refresh" else None,
            review_shop_name=review_name, review_email=review_email,
            on_review_result=reviewed if review_name else None,
            review_requires_verified_email=bool(job.get("review_candidate")), appeal_subject=appeal_subject,
            on_appeal_result=appeal_verified if appeal_subject else None, **options)
    finally:
        active_account.reset(scope)
    detail = result.get("page") or result.get("result")
    if review_name and result["status"] == "passed":
        detail = " · ".join(value for value in ("已核对当前店铺身份", result["account_status"],
                                                   result["payment_method"]) if value)
    if result.get("appeal_receipt"):
        detail = "已核对官方通知、申诉正文和回执"
    if result.get("appeal_opened"):
        detail = "已打开对应官方申诉页，可在该 iPhone 上继续"
    return {"status": result["status"], "detail": detail,
            "evidence": result.get("screenshot_path")}


def _recorder_steps(run_id):
    identity = str(UUID(run_id))
    base = os.environ.get("VINTED_TEST_DB_URL", "http://127.0.0.1:8765")
    with urlopen(base.rstrip("/") + "/steps?" + urlencode({"run_id": identity}), timeout=4) as response:
        return [{key: row[key] for key in ("seq", "action", "status", "duration_ms")} for row in json.load(response)]


def _job_evidence(run_id, *, verify_file=False):
    if not run_id:
        return None
    try:
        path = blocked_evidence_path(run_id)
        if not S_ISREG(path.lstat().st_mode):
            return None
        if verify_file:
            with path.open("rb") as source:
                if source.read(8) != b"\x89PNG\r\n\x1a\n":
                    return None
        return path
    except (OSError, ValueError):
        return None


def _verify_refresh_link(store, country, link_id):
    from .actions.environment_refresh import WindowsChromeRefresh
    from .wda import WDAError

    link = store.refresh_link_for_review(country, link_id)
    browser = WindowsChromeRefresh(selector=link["selector"])
    try:
        browser.inspect_existing_result()
    except WDAError as exc:
        raise DesktopReviewRequired("请打开对应的授权刷新标签，再核实刷新状态") from exc
    state = browser.last_result
    cooldown = state.get("cooldown_seconds_remaining", 0)
    timing_known = (state.get("cooldown_notice_present") and cooldown > 0) or (
        state.get("can_refresh_now_present") and not state.get("cooldown_notice_present"))
    if not (state.get("page_loaded") and state.get("link_valid") and timing_known
            and not state.get("service_error_notice_present")):
        raise DesktopReviewRequired("页面尚未明确显示可刷新或剩余冷却时间")
    store.confirm_refresh_availability(country, link_id, link["result"], int(time.time()), cooldown)


def dispatch(store, request):
    command = request["command"]
    country = request.get("country", "GB")
    if country not in SITES:
        raise DesktopReviewRequired("请选择受支持的 Vinted 国家")
    if command == "snapshot":
        snapshot = store.snapshot(country, request.get("xinlanScope"))
        for job in snapshot["jobs"]:
            job["has_evidence"] = (bool(job.pop("can_show_evidence"))
                                   and _job_evidence(job["recorder_id"]) is not None)
        return snapshot
    if command == "inventory":
        return [{key: value for key, value in row.items() if key != "udid"} for row in _inventory()]
    if command == "archive":
        return store.archive(country, request["filename"], base64.b64decode(request["original"], validate=True),
                             request["rows"])
    if command == "account":
        return store.account(request["id"], country)
    if command == "account-copy-options":
        return store.account_copy_options(country, request["id"])
    if command == "account-copy-value":
        return store.account_copy_value(country, request["id"], request.get("field"))
    if command == "account-history":
        history = store.account_history(country, request["id"], request.get("before"))
        for entry in history["entries"]:
            allowed = entry.pop("can_show_evidence")
            entry["has_evidence"] = bool(allowed and entry["job_id"] and _job_evidence(entry["recorder_id"]))
        return history
    if command == "enable":
        return store.set_enabled(country, request["id"], bool(request["enabled"]))
    if command == "delete-account":
        return store.delete_account(country, request["id"])
    if command == "xinlan-pending-batch":
        return store.pending_xinlan_batch(country, request["importId"], request["scope"])
    if command == "xinlan-accounts":
        return store.xinlan_accounts(country, request["ids"])
    if command == "xinlan-inventory":
        return store.record_xinlan_inventory(country, request["scope"], request["ids"], request["verifiedIds"])
    if command == "xinlan-group":
        return store.record_xinlan_group(country, request["scope"], request["ids"], request["group"])
    if command == "enqueue":
        return store.enqueue(country, request["action"], request["ids"], request.get("device"), request.get("linkId"),
                             request.get("reviewCandidate"))
    if command == "appeal-receipt":
        return store.enqueue_appeal_receipt(country, request["id"], request["device"], request["noticeUrl"], request["body"])
    if command == "appeal-open":
        return store.enqueue_appeal_open(country, request["id"], request["device"], request["noticeUrl"])
    if command == "release-appeal-handoff":
        return store.release_appeal_handoff(country, request["id"])
    if command == "claim":
        return store.claim(request["devices"], int(time.time()),
                           configured_refresh_only=request.get("configured_refresh_only") is True)
    if command == "recover-interrupted":
        return _recover_interrupted(store, set(request["activeJobs"]))
    if command == "cancel-queued":
        return store.cancel_queued(country)
    if command == "run-phone":
        return _run_phone(store, request, country)
    if command == "recorder-steps":
        return _recorder_steps(request["id"])
    if command == "job-evidence":
        path = _job_evidence(store.evidence_job_run(country, request["id"]), verify_file=True)
        if path is None:
            raise DesktopReviewRequired("该任务没有可打开的原始截图")
        return str(path.resolve())
    if command == "list-tabs":
        return _select_refresh_tab()
    if command == "add-link":
        return store.add_link(country, request["label"], request["selector"], request["cooldown"],
                              refresh_url=request.get("refreshUrl"), socks5=request.get("socks5"))
    if command == "update-link":
        return store.update_link(country, request["id"], request["label"], request["cooldown"],
                                 selector=request.get("selector"), refresh_url=request.get("refreshUrl"), socks5=request.get("socks5"))
    if command == "saved-network-pair":
        return store.saved_network_pair(country, request["id"])
    if command == "legacy-refresh-urls":
        return store.legacy_refresh_urls()
    if command == "migrate-refresh-url":
        return store.migrate_refresh_url(request["id"], request["encrypted_url"], request["refreshUrl"])
    if command == "remove-link":
        return store.remove_link(country, request["id"], int(time.time()))
    if command == "verify-link":
        return _verify_refresh_link(store, country, request["id"])
    if command == "refresh-status-projection":
        return store.refresh_status_projection(request["scope"], int(time.time()))
    if command == "save-review":
        return store.save_review(country, request["id"], request["username"], request["result"])
    if command == "next-review":
        return store.next_review(int(time.time()))
    if command == "finish-review":
        return store.record_scheduled_review(request["id"], request["leaseToken"], request["result"], int(time.time()))
    raise DesktopReviewRequired("不支持的桌面操作")


def main():
    try:
        directory = Path(os.environ.get("AUTOVINTED_IOS_DATA", codex_data_dir() / "autovinted-ios"))
        store = DesktopStore(directory / "business.sqlite3")
        request = json.loads(sys.stdin.readline()) if os.environ.get("AUTOVINTED_REFRESH_PIPE") == "1" else json.load(sys.stdin)
        result = dispatch(store, request)
        _output({"ok": True, "result": result})
        return 0
    except DesktopReviewRequired as exc:
        _output({"ok": False, "error": str(exc)})
    except Exception as exc:
        # Exception messages from automation and mail providers can contain input data.
        _output({"ok": False, "error": f"执行失败（{type(exc).__name__}），请查看运行记录"})
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
