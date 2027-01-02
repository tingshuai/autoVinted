"""Manually update one locally connected iPhone from its assigned team's catalog."""

import argparse
from contextlib import closing
from datetime import timedelta
import json
import os
from pathlib import Path
import re
import runpy
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vinted_automation import managed_wda
from vinted_automation.wda import WDAError
from vinted_automation.wda_bootstrap import (
    WDADeviceBusy, WDAProfileMissing, _ensure_wda_windows, _reserve_windows_device, _windows_device_inventory,
    _windows_legacy_xctest_tool,
)
from vinted_automation.wda_package import select_release, staged_ipa
from vinted_automation.windows_worker_job import ensure_worker_process_job


class Offline(WDAError):
    pass


class InstallUnconfirmed(WDAError):
    pass


def usb_phone(udid):
    here = Path(__file__).resolve().parent.parent
    script = os.environ.get("AUTOVINTED_USB_INVENTORY_SCRIPT") or here / "scripts/ios-usb-inventory.py"
    usb = runpy.run_path(str(script))
    with usb["apple_service"]() as stream:
        response = usb["usbmux_request"](stream, "ListDevices")
    attached = usb["usb_identities"](response)
    matches = [item for item in attached if item[0].casefold() == udid.casefold()]
    if not matches:
        raise Offline("这台手机已断开 USB，重新连接后可再次更新")
    transports = [p for entry in response["DeviceList"] if (p := entry.get("Properties", {}))
                  and str(p.get("SerialNumber", "")).casefold() == udid.casefold()]
    if len(matches) != 1 or len(transports) != 1:
        raise WDAError("该 UDID 有多个可用传输，请只保留此手机的 USB 连接")
    phone = usb["inspect_device"](matches[0]) or {}
    if not (phone.get("productType") or "").startswith("iPhone") or not phone.get("osVersion"):
        raise WDAError("USB 通道未读到 iPhone 型号和系统版本，请解锁并信任此电脑")
    if phone["osVersion"].split(".")[0] not in {"16", "18"}:
        raise WDAError("当前 WDA 维护仅支持 iOS 16.x 和 18.x")
    return phone


def inspect_runner(udid, bundle):
    rows = _windows_device_inventory(runner_bundle=bundle, selected_udid=udid)
    if len(rows) != 1 or rows[0].get("udid", "").casefold() != udid.casefold():
        raise Offline("无法在本机 USB 设备清单中定位此 iPhone")
    row = rows[0]
    if not isinstance(row.get("legacyWdaInstalled"), bool):
        raise WDAError("无法核实手机上已安装的 WDA：" + (row.get("runnerLookupError") or "请解锁设备"))
    return row


def identify(udid, bundle):
    with closing(_ensure_wda_windows(udid=udid, timeout=90, desktop_device=True,
                                     maintenance_bundle=bundle)) as lease:
        if lease.udid.casefold() != udid.casefold():
            raise WDAError("WDA 启动的手机与请求不一致")
        identity = managed_wda.read_identity(lease.appium_wda_url)
        usb_phone(udid)
        return identity


def actual_expiry(identity, previous, candidate):
    if not identity or not identity.get("buildId"):
        return None
    if identity.get("profileExpiresAt"):
        return managed_wda.utc_date(identity["profileExpiresAt"])
    for release in (candidate, previous):
        if release and release["buildId"] == identity["buildId"]:
            return managed_wda.utc_date(release["expiresAt"])
    return None


def install(udid, ipa):
    tool = _windows_legacy_xctest_tool()
    if not tool.is_file():
        raise WDAError("未找到随桌面应用提供的 iOS 安装工具")
    try:
        result = subprocess.run([str(tool), "--udid=" + udid, "install", "--path=" + str(ipa)],
                                capture_output=True, text=True, encoding="utf-8", errors="replace",
                                timeout=180, creationflags=subprocess.CREATE_NO_WINDOW)
    except subprocess.TimeoutExpired as error:
        raise WDAError("安装命令超时，结果待核实。再次点击更新会先读取当前设备") from error
    if result.returncode:
        detail = (result.stderr + "\n" + result.stdout).strip()[-1200:]
        raise WDAError(f"安装工具退出码 {result.returncode}。{detail}")


def update(udid, directory):
    ensure_worker_process_job()
    with _reserve_windows_device(udid, True):
        phone = usb_phone(udid)
        candidate = select_release(directory, udid, phone["osVersion"])
        state = managed_wda.read_state(udid)
        previous = state["release"] if state else None
        result = {k: candidate[k] for k in ("teamId", "buildId", "expiresAt")}

        if previous:
            if (previous["teamId"], previous["bundleId"]) != (candidate["teamId"], candidate["bundleId"]):
                raise WDAError("清单与此 UDID 在本机登记的团队或 Bundle ID 冲突")
            if (previous["buildId"] > candidate["buildId"]
                    or managed_wda.utc_date(previous["expiresAt"]) > managed_wda.utc_date(candidate["expiresAt"])):
                raise WDAError("包来源早于本机已登记的签名包，请选择最新分发目录")

        bundle = candidate["bundleId"]
        existing = inspect_runner(udid, bundle)
        installed_path = existing.get("wdaInstallationPath")
        if existing.get("wdaTeamId") and existing["wdaTeamId"] != candidate["teamId"]:
            raise WDAError("手机内的 Runner 与清单的签名团队不符")
        if existing.get("wdaBuildId") and existing["wdaBuildId"] > candidate["buildId"]:
            raise WDAError("手机已安装更新的 WDA，请更换包来源")

        with staged_ipa(directory, candidate, udid, phone["osVersion"]) as ipa:
            identity = None
            if existing["legacyWdaInstalled"]:
                try:
                    identity = identify(udid, bundle)
                except WDAError as error:
                    # An expired runner can no longer answer HTTP requests.
                    # A disconnection, unknown tunnel or permission error alone
                    # never establishes expiry or a need to overwrite the phone.
                    last = state if state and state["state"] == "verified" else (state or {}).get("replaced")
                    known_expired = (last and managed_wda.utc_date(last["release"]["expiresAt"]) <= managed_wda.now()
                                     and (existing.get("wdaBuildId") == last["release"]["buildId"]
                                          or (installed_path and installed_path == last.get("installationPath"))))
                    explicit_expiry = re.search(r"(?:signature|provisioning profile|certificate).{0,50}expired",
                                                str(error), re.IGNORECASE)
                    missing_profile = (isinstance(error, WDAProfileMissing)
                                       and existing.get("wdaTeamId") == candidate["teamId"])
                    if not explicit_expiry and not known_expired and not missing_profile:
                        raise

            live_id = (identity or {}).get("buildId")
            expiry = actual_expiry(identity, previous, candidate)
            expires = managed_wda.utc_date(candidate["expiresAt"])
            due = managed_wda.now() + timedelta(hours=48)
            if live_id and live_id > candidate["buildId"]:
                raise WDAError("手机正在运行更新的增强版 WDA，请选择最新分发目录")
            if expiry and expires < expiry:
                raise WDAError("此清单的签名有效期短于手机当前版本，请先在 Mac 续签")

            if live_id == candidate["buildId"]:
                if identity.get("version") != candidate["extensionVersion"] or expiry != expires:
                    raise WDAError("手机内的构建版本或签名有效期与清单不一致")
                verified = managed_wda.save_state(udid, candidate, "verified", installed_path=installed_path)
                pending = expires <= due
                return dict(result, status="pending" if pending else "current", verifiedAt=verified["recordedAt"],
                            message="签名即将到期，当前包尚未延长有效期" if pending else "已通过 USB 确认当前增强版")

            if expiry and expiry > due and identity.get("version") == candidate["extensionVersion"]:
                if previous and live_id == previous["buildId"]:
                    verified = managed_wda.save_state(udid, previous, "verified", installed_path=installed_path,
                                                      source=state.get("source", "catalog"))
                    return dict(result, buildId=live_id, expiresAt=previous["expiresAt"],
                                verifiedAt=verified["recordedAt"], status="current", message="已通过 USB 确认，尚未进入续签期")
                if not previous or live_id > previous["buildId"]:
                    # First contact with a runner from another PC. Retain the
                    # actual device values separately from the offered package.
                    observed = {"buildId": live_id, "bundleId": bundle, "teamId": candidate["teamId"],
                                "expiresAt": expiry.isoformat(), "extensionVersion": identity["version"]}
                    verified = managed_wda.save_state(udid, observed, "verified", installed_path=installed_path, source="usb")
                    return dict(result, buildId=live_id, expiresAt=expiry.isoformat(),
                                verifiedAt=verified["recordedAt"], status="current",
                                message="USB 确认手机上的增强版仍有效，进入 48 小时续签期后再更新")
            if live_id and not expiry:
                raise WDAError("已确认当前增强版，但缺少该构建的签名有效期，无法判定是否需要续签")
            if live_id and expiry and expires == expiry and expiry <= due:
                return dict(result, buildId=live_id, expiresAt=expiry.isoformat(), status="pending",
                            message="当前包仍沿用相同到期时间，请先在 Mac 续签")

            current = usb_phone(udid)
            if (current["productType"], current["osVersion"]) != (phone["productType"], phone["osVersion"]):
                raise WDAError("安装前 USB 设备信息已改变")
            replaced = state if state and state["state"] == "verified" else (state or {}).get("replaced")
            managed_wda.save_state(udid, candidate, "installing", replaced=replaced)
            try:
                install(udid, ipa)
                usb_phone(udid)
                with closing(_ensure_wda_windows(udid=udid, timeout=90, desktop_device=True,
                                                 maintenance_bundle=bundle)) as lease:
                    if lease.udid.casefold() != udid.casefold():
                        raise WDAError("安装后的 USB 通道与目标手机不符")
                    evidence = managed_wda.verify_identity(lease.appium_wda_url, candidate)
                    if evidence.get("profileExpiresAt") and managed_wda.utc_date(evidence["profileExpiresAt"]) != expires:
                        raise WDAError("设备实际运行的签名到期时间与清单不符")
                usb_phone(udid)
                installed = inspect_runner(udid, bundle)
                if not installed["legacyWdaInstalled"]:
                    raise WDAError("USB 安装清单未能确认当前 Runner")
                verified = managed_wda.save_state(udid, candidate, "verified", installed_path=installed.get("wdaInstallationPath"))
            except Exception as error:
                raise InstallUnconfirmed(str(error)) from error
            message = "已安装，USB 已确认增强版和构建标识"
            if expires <= due:
                message += "；当前包仍在 48 小时续签期内"
            return dict(result, status="pending" if expires <= due else "updated",
                        message=message, verifiedAt=verified["recordedAt"], installedNow=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--udid", required=True)
    parser.add_argument("--catalog", type=Path, required=True)
    args = parser.parse_args()
    try:
        if not re.fullmatch(r"[0-9a-fA-F-]{20,40}", args.udid):
            raise WDAError("iPhone UDID 格式无效")
        result = update(args.udid, args.catalog)
    except WDADeviceBusy as error:
        result = {"status": "busy", "message": str(error)}
    except Offline as error:
        result = {"status": "offline", "message": str(error)}
    except InstallUnconfirmed as error:
        result = {"status": "failed", "code": "install_unconfirmed", "message": str(error)}
    except Exception as error:
        result = {"status": "failed", "message": f"{type(error).__name__}: {error}"}
    print(json.dumps(dict(result, udid=args.udid), ensure_ascii=True), flush=True)
    return int(result["status"] == "failed")


if __name__ == "__main__":
    raise SystemExit(main())
