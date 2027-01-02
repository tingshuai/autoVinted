"""Discover the connected iPhone and start a task-scoped WDA XCTest runner."""

from __future__ import annotations

from contextlib import ExitStack
from collections import deque
import hashlib

import json
import os
from pathlib import Path
import re
import queue
import socket
import subprocess
import tempfile
import threading
import time
from urllib.request import urlopen

from .paths import codex_data_dir, codex_downloads_dir
from .wda import WDAError
from .diagnostics import emit, capture_backend, child_environment, update_context

TEAM_ID = "FG3WQSHC46"
RUNNER_BUNDLE = "com.vinted.qa.FG3WQSHC46.WebDriverAgentRunner"
DERIVED_DATA = Path.home() / "CodexData/CodexDownloads/vinted-ios/wda-diag-derived"
WDA_PROJECT = (Path.home() / "CodexData/CodexDownloads/vinted-ios/appium-home/node_modules"
               / "appium-xcuitest-driver/node_modules/appium-webdriveragent/WebDriverAgent.xcodeproj")


def desktop_device_key(udid: str) -> str:
    return hashlib.sha256(udid.casefold().encode()).hexdigest()[:24]


class WDALease:
    def __init__(self, url: str, coredevice_id: str, udid: str, os_version: str, process=None,
                 appium_mode: bool = False, server_process=None, appium_wda_url: str | None = None,
                 amg_api_url: str | None = None, product_type: str | None = None):
        self.url, self.device_id, self.udid = url, coredevice_id, udid
        self.os_version, self.process = os_version, process
        self.appium_mode = appium_mode
        self.server_process = server_process
        self.appium_wda_url = appium_wda_url
        self.amg_api_url = amg_api_url
        self.product_type = product_type
        self.device_lock = None
        self.log_readers = []
        self.environment_fingerprint = f"iphone11-ios{os_version}-wda-direct"

    def close(self):
        try:
            self._close_processes()
        finally:
            for reader in self.log_readers:reader.join(timeout=2)
            if self.device_lock is not None:
                self.device_lock.close()
                self.device_lock = None

    def _close_processes(self):
        if self.appium_mode and self.process and self.process.poll() is None:
            try:
                self.process.stdin.write("stop\n")
                self.process.stdin.flush()
                self.process.wait(timeout=15)
            except (OSError, subprocess.TimeoutExpired):
                self.process.terminate()
                try:
                    self.process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    self.process.kill()
                    self.process.wait(timeout=5)
        if self.server_process and self.server_process.poll() is None:
            self.server_process.terminate()
            try:
                self.server_process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.server_process.kill()
                self.server_process.wait(timeout=5)
        if self.appium_mode:
            return
        if self.process and self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait(timeout=5)


def _devicectl_json(args: list[str]):
    with tempfile.TemporaryDirectory(prefix="vinted-wda-discovery-") as temp_dir:
        path = Path(temp_dir) / "result.json"
        result = subprocess.run(["xcrun", "devicectl", *args, "--json-output", str(path)],
                                capture_output=True, text=True, timeout=90)
        if result.returncode:
            raise WDAError(f"Device discovery failed ({result.returncode})")
        try:
            return json.loads(path.read_text())
        except (OSError, json.JSONDecodeError) as exc:
            raise WDAError("Device discovery returned invalid JSON") from exc


def discover_device() -> tuple[str, str, str]:
    data = _devicectl_json(["list", "devices"])
    candidates = []

    def visit(value):
        if isinstance(value, dict):
            encoded = json.dumps(value).lower()
            if ("iphone 11" in encoded and "connected" in encoded
                    and ("deviceProperties" in value or "hardwareProperties" in value)):
                candidates.append(value)
            for child in value.values():
                visit(child)
        elif isinstance(value, list):
            for child in value:
                visit(child)

    visit(data)
    unique = []
    for row in candidates:
        if row not in unique:
            unique.append(row)
    if not unique:
        raise WDAError("No connected iPhone 11 is available")
    row = unique[0]
    ids = []
    def find_ids(value):
        if isinstance(value, dict):
            for key, child in value.items():
                if key.lower() in {"identifier", "deviceidentifier", "coredeviceidentifier"} and isinstance(child, str):
                    ids.append((key.lower(), child))
                find_ids(child)
        elif isinstance(value, list):
            for child in value:
                find_ids(child)
    find_ids(row)
    coredevice_id = next((value for key, value in ids if "coredevice" in key), None)
    if not coredevice_id:
        coredevice_id = next((value for key, value in ids if key == "identifier"), None)
    if not coredevice_id:
        raise WDAError("Connected iPhone CoreDevice identifier was not present")

    xctrace = subprocess.run(["xcrun", "xctrace", "list", "devices"], capture_output=True,
                             text=True, timeout=60)
    if xctrace.returncode:
        raise WDAError("Xcode device inventory is unavailable")
    udid = None
    os_version = None
    for line in xctrace.stdout.splitlines():
        if "iPhone" in line and "Simulator" not in line:
            groups = re.findall(r"\(([^()]*)\)", line)
            version = next((v for v in groups if re.fullmatch(r"\d+\.\d+(?:\.\d+)?", v)), None)
            identifier = next((v for v in reversed(groups)
                               if re.fullmatch(r"[A-Fa-f0-9-]{20,}", v)), None)
            if version and identifier:
                udid, os_version = identifier, version
                break
    if not udid or not os_version:
        raise WDAError("Xcode did not report the connected iPhone 11 and its OS version")
    return coredevice_id, udid, os_version


def _tunnel_address(coredevice_id: str) -> str:
    data = _devicectl_json(["device", "info", "details", "--device", coredevice_id])

    def visit(value):
        if isinstance(value, dict):
            props = value.get("connectionProperties")
            if isinstance(props, dict) and props.get("tunnelIPAddress"):
                return str(props["tunnelIPAddress"])
            for child in value.values():
                found = visit(child)
                if found:
                    return found
        elif isinstance(value, list):
            for child in value:
                found = visit(child)
                if found:
                    return found
        return None

    address = visit(data)
    if not address:
        raise WDAError("CoreDevice did not provide a WDA tunnel address")
    return address


def _ready(url: str) -> bool:
    try:
        with urlopen(url + "/status", timeout=2) as response:
            value = json.loads(response.read()).get("value", {})
            return bool(value.get("ready"))
    except Exception:
        return False


def ensure_wda(*, run=None, wda_url: str | None = None, udid: str | None = None,
               device_id: str | None = None, timeout: int = 120,
               forward_amg: bool = False, desktop_device: bool = False) -> WDALease:
    if os.name == "nt":
        if desktop_device:
            return _ensure_exclusive_wda_windows(udid=udid, timeout=timeout,
                                                 forward_amg=forward_amg, desktop_device=True)
        return _ensure_exclusive_wda_windows(udid=udid, timeout=timeout, forward_amg=forward_amg)
    core_id, device_udid, os_version = discover_device()
    if device_id:
        core_id = device_id
    if udid:
        device_udid = udid
    url = wda_url
    if not url:
        address = _tunnel_address(core_id)
        url = f"http://[{address.replace('%', '%25')}]:8100"
    if _ready(url):
        return WDALease(url, core_id, device_udid, os_version)
    if not WDA_PROJECT.exists():
        raise WDAError("WDA project is missing from the configured CodexDownloads tool directory")

    command = [
        "/Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild",
        "-project", str(WDA_PROJECT), "-scheme", "WebDriverAgentRunner",
        "-destination", f"id={device_udid}", f"DEVELOPMENT_TEAM={TEAM_ID}",
        "CODE_SIGN_STYLE=Automatic", f"PRODUCT_BUNDLE_IDENTIFIER={RUNNER_BUNDLE}",
        "-derivedDataPath", str(DERIVED_DATA), "CODE_SIGNING_REQUIRED=YES",
        "CODE_SIGNING_ALLOWED=YES", "CLANG_STATIC_ANALYZER_MODE=shallow",
        "test-without-building", "-quiet",
    ]
    process = subprocess.Popen(command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                               start_new_session=True)
    lease = WDALease(url, core_id, device_udid, os_version, process)
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise WDAError(f"WDA XCTest runner exited with status {process.returncode}")
        if _ready(url):
            return lease
        time.sleep(2)
    lease.close()
    raise WDAError("WDA did not become ready before timeout")


def _windows_appium_home() -> Path:
    return Path(os.environ.get(
        "APPIUM_HOME", r"D:\CodexData\CodexDownloads\vinted-windows\appium-home"
    ))


def _windows_legacy_xctest_tool() -> Path:
    return Path(os.environ.get("VINTED_GO_IOS_EXECUTABLE") or
                codex_downloads_dir() / "go-ios-1.3.2" / "bin" / "ios.exe")


class WDADeviceBusy(WDAError):
    pass


class WDAProfileMissing(WDAError):
    pass


def _reserve_windows_device(udid, desktop_device):
    import msvcrt

    directory = codex_data_dir() / "vinted-automation"
    directory.mkdir(parents=True, exist_ok=True)
    locks = ExitStack()
    try:
        global_lock = locks.enter_context((directory / "windows-wda.lock").open("a+b"))
        global_lock.seek(0)
        try:
            if desktop_device:
                if not udid:
                    raise WDAError("Desktop tasks require one explicitly assigned iPhone")
                _lock_shared_windows(global_lock)
                key = hashlib.sha256(udid.casefold().encode()).hexdigest()
                device_lock = locks.enter_context((directory / f"windows-wda-{key}.lock").open("a+b"))
                device_lock.seek(0)
                msvcrt.locking(device_lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                msvcrt.locking(global_lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError as exc:
            raise WDADeviceBusy("另一项任务正在占用这台 iPhone 或连接通道") from exc
        return locks
    except BaseException:
        locks.close()
        raise


def _ensure_exclusive_wda_windows(*, udid: str | None, timeout: int,
                                  forward_amg: bool = False, desktop_device: bool = False) -> WDALease:
    locks = _reserve_windows_device(udid, desktop_device)
    try:
        if desktop_device:
            lease = _ensure_wda_windows(udid=udid, timeout=timeout, forward_amg=forward_amg,
                                        desktop_device=True)
        else:
            lease = _ensure_wda_windows(udid=udid, timeout=timeout, forward_amg=forward_amg)
    except BaseException:
        locks.close()
        raise
    lease.device_lock = locks
    return lease


def _lock_shared_windows(file):
    import ctypes
    from ctypes import wintypes
    import msvcrt

    class Overlapped(ctypes.Structure):
        _fields_ = [("internal", ctypes.c_size_t), ("internal_high", ctypes.c_size_t),
                    ("offset", wintypes.DWORD), ("offset_high", wintypes.DWORD),
                    ("event", wintypes.HANDLE)]

    lock = ctypes.WinDLL("kernel32", use_last_error=True).LockFileEx
    lock.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.DWORD,
                     wintypes.DWORD, wintypes.DWORD, ctypes.POINTER(Overlapped)]
    lock.restype = wintypes.BOOL
    if not lock(msvcrt.get_osfhandle(file.fileno()), 1, 0, 1, 0, ctypes.byref(Overlapped())):
        raise OSError(ctypes.get_last_error(), "Windows tunnel is reserved")


def _windows_device_inventory(*, include_legacy_runner=False, runner_bundle=None, selected_udid="") -> list[dict]:
    module = (_windows_appium_home() / "node_modules" / "appium-xcuitest-driver"
              / "node_modules" / "appium-ios-device" / "build" / "lib" / "utilities.js")
    if not module.is_file():
        raise WDAError("Windows Appium XCUITest tools are missing from CodexDownloads")
    script = Path(__file__).with_name("windows_usb_inventory.cjs")
    runner = runner_bundle or (f"{RUNNER_BUNDLE}.xctrunner" if include_legacy_runner else "")
    command = ["node", str(script), str(module), runner, selected_udid]
    if runner_bundle:
        command.append("--inspect-runner")
    result = subprocess.run(command, capture_output=True,
                            text=True, encoding="utf-8", errors="replace", timeout=40)
    if result.returncode:
        raise WDAError("Windows USB device inventory could not be read: " + result.stderr.strip()[-512:])
    try:
        rows = json.loads(result.stdout)
    except json.JSONDecodeError as exc:
        raise WDAError("Windows USB device inventory returned invalid data") from exc
    return rows if isinstance(rows, list) else []


def _restart_windows_tunnel_task() -> bool:
    task_name = "AutoVinted-RemoteXPC"
    scheduler = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32" / "schtasks.exe"
    options = {"capture_output": True, "timeout": 15}
    if subprocess.run([str(scheduler), "/Query", "/TN", task_name], **options).returncode:
        return False

    def listening():
        try:
            with socket.create_connection(("127.0.0.1", 43000), timeout=0.5):
                return True
        except OSError:
            return False

    if listening():
        subprocess.run([str(scheduler), "/End", "/TN", task_name], **options)
        deadline = time.monotonic() + 10
        while listening():
            if time.monotonic() >= deadline:
                raise WDAError("Port 43000 is still occupied after stopping the RemoteXPC task")
            time.sleep(0.25)
        # The listener can close before Task Scheduler marks the old instance
        # stopped. IgnoreNew would silently discard /Run during that interval.
        powershell = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32" / "WindowsPowerShell" / "v1.0" / "powershell.exe"
        wait_stopped = (
            "$ErrorActionPreference='Stop'; $deadline=[DateTime]::UtcNow.AddSeconds(10); "
            "do { if ((Get-ScheduledTask -TaskName 'AutoVinted-RemoteXPC').State -ne 'Running') "
            "{ exit 0 }; Start-Sleep -Milliseconds 200 } "
            "while ([DateTime]::UtcNow -lt $deadline); exit 1"
        )
        if subprocess.run([str(powershell), "-NoProfile", "-NonInteractive", "-Command", wait_stopped], **options).returncode:
            raise WDAError("The previous RemoteXPC scheduled task did not stop")
    if subprocess.run([str(scheduler), "/Run", "/TN", task_name], **options).returncode:
        raise WDAError("Windows could not start the registered AutoVinted-RemoteXPC task")
    return True


def _read_host_output(process):
    """Drain both helper pipes without blocking the WDA readiness deadline."""
    ready_lines = queue.Queue(maxsize=8)
    stderr_tail = deque(maxlen=8)
    stderr_lock = threading.Lock()
    profile_missing = threading.Event()

    def read_stdout():
        try:
            for line in process.stdout:
                if line.startswith("READY ") and len(line) <= 128:
                    try:
                        ready_lines.put_nowait(line)
                    except queue.Full:
                        pass
        except (OSError, ValueError):
            pass

    def read_stderr():
        try:
            for chunk in process.stderr:
                with stderr_lock:
                    stderr_tail.append(chunk)
                try:
                    event=json.loads(chunk)
                    if not isinstance(event, dict):
                        continue
                    if event.get('event') == 'wda_host' and event.get('code') == 'WDA_PROFILE_MISSING':
                        profile_missing.set()
                    emit('backend',backend='wda-host',level=event.get('level'),message=event.get('message'),
                         backend_event=event.get('event'),code=event.get('code'))
                except ValueError:
                    # The helper emits fixed, filtered errors; do not echo arbitrary output.
                    emit('backend_unstructured_error',backend='wda-host',output_length=len(chunk))
        except (OSError, ValueError):
            pass

    def error_detail():
        with stderr_lock:
            return "".join(stderr_tail)[-500:]

    threading.Thread(target=read_stdout, name="ios-wda-stdout", daemon=True).start()
    error_reader = threading.Thread(target=read_stderr, name="ios-wda-stderr", daemon=True)
    error_reader.start()
    return ready_lines, error_detail, error_reader, profile_missing


def _ensure_wda_windows(*, udid: str | None, timeout: int,
                        forward_amg: bool = False, desktop_device: bool = False,
                        maintenance_bundle: str | None = None) -> WDALease:
    from . import managed_wda

    managed = managed_wda.read_state(udid) if udid and not maintenance_bundle else None
    if managed and managed["state"] != "verified":
        raise WDAError("该设备上次的 WDA 安装尚未通过 USB 确认，请点击「更新本机到期设备」")
    release = managed["release"] if managed else None
    if release and managed_wda.utc_date(release["expiresAt"]) <= managed_wda.now():
        raise WDAError("该手机的 WDA 签名已到期，请点击「更新本机到期设备」")
    bundle = maintenance_bundle or (release["bundleId"] if release else None)
    legacy_tool = _windows_legacy_xctest_tool()
    rows = _windows_device_inventory(include_legacy_runner=desktop_device and legacy_tool.is_file(),
                                     runner_bundle=bundle, selected_udid=udid or "")
    if not rows:
        raise WDAError(
            "Windows detected no USB-paired iPhone. Reconnect the iPhone to this PC, "
            "unlock it, and accept Trust This Computer if prompted."
        )
    if udid:
        rows = [row for row in rows if row.get("udid", "").lower() == udid.lower()]
        if not rows:
            raise WDAError("The configured iPhone is not in the Windows USB device inventory")
    if len(rows) != 1:
        raise WDAError("Multiple USB device matches; select exactly one iPhone with --udid")
    row = rows[0]
    device_udid = row.get("udid")
    os_version = row.get("osVersion")
    if not device_udid or not os_version:
        raise WDAError("Windows USB inventory did not report the device identity and iOS version")

    if maintenance_bundle:
        if not row.get("productType", "").startswith("iPhone") or os_version.split(".")[0] not in {"16", "18"}:
            raise WDAError("当前 USB WDA 维护入口支持 iOS 16.x 和 18.x 的 iPhone")
        legacy_usb = os_version.startswith("16.")
    else:
        from .device_routes import resolve_device_route
        route=resolve_device_route(row.get('productType'),os_version)
        update_context(udid=device_udid,product_type=row.get('productType'),ios_version=os_version,device_route=route.id)
        expected_route=os.environ.get('AUTOVINTED_IOS_ROUTE')
        if expected_route and route.id!=expected_route:raise WDAError('Selected device route changed before WDA startup')
        legacy_usb = desktop_device and route.transport=='legacy-usb'
    if legacy_usb:
        if not legacy_tool.is_file() or not row.get("legacyWdaInstalled"):
            raise WDAError("The selected iOS 16.6 iPhone requires the legacy USB tool and a preinstalled signed WDA")
    else:
        # The device lease is already held. Task Scheduler owns elevation.
        restarted = False if desktop_device else _restart_windows_tunnel_task()
        tunnel_registry = "http://127.0.0.1:43000/remotexpc/tunnels"
        deadline = time.monotonic() + (min(timeout, 45) if restarted else 0)
        while True:
            try:
                with urlopen(f"{tunnel_registry}/{device_udid}?waitMs=1000", timeout=3) as response:
                    tunnel = json.loads(response.read())
                if isinstance(tunnel, dict) and tunnel.get("address"):
                    break
            except (OSError, ValueError):
                pass
            if time.monotonic() >= deadline:
                if desktop_device:
                    raise WDAError("The selected iPhone has no prepared RemoteXPC tunnel")
                detail = ("The scheduled RemoteXPC task did not register the selected iPhone" if restarted
                          else "RemoteXPC did not register the selected iPhone; the automatic tunnel task is not installed")
                raise WDAError(detail)
            time.sleep(0.5)

    appium_home = _windows_appium_home()
    appium_entry = appium_home.parent / "node_modules" / "appium" / "index.js"
    if not maintenance_bundle and not appium_entry.is_file():
        raise WDAError("Windows Appium server is missing from CodexDownloads")
    from .windows_worker_job import ensure_worker_process_job
    ensure_worker_process_job()
    port = 4723
    if desktop_device:
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
    base_url = f"http://127.0.0.1:{port}"
    owned_process = None
    process = None
    lease = WDALease(base_url, "windows-usbmux", device_udid, os_version,
                     appium_mode=True, product_type=row.get("productType"))
    try:
        try:
            if not maintenance_bundle:
                with urlopen(base_url + "/status", timeout=2):
                    pass
        except Exception:
            env = os.environ.copy()
            env.update(child_environment())
            env["APPIUM_HOME"] = str(appium_home)
            owned_process = subprocess.Popen(
                ["node", str(appium_entry), "--address", "127.0.0.1", "--port", str(port),
                 "--log-level", "debug", "--log-timestamp"], stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,text=True,encoding='utf-8',errors='replace',env=env, creationflags=getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0),
            )
            lease.log_readers.extend([capture_backend(owned_process.stdout,'appium-stdout'),
                                      capture_backend(owned_process.stderr,'appium-stderr')])
            lease.server_process = owned_process
            deadline = time.monotonic() + min(timeout, 60)
            while time.monotonic() < deadline:
                if owned_process.poll() is not None:
                    raise WDAError("Windows Appium server exited before becoming ready")
                try:
                    with urlopen(base_url + "/status", timeout=2):
                        break
                except Exception:
                    time.sleep(0.5)
            else:
                raise WDAError("Windows Appium server did not become ready")
        helper = Path(__file__).with_name("windows_wda_host.mjs")
        if not helper.is_file():
            raise WDAError("Windows RemoteXPC XCTest host helper is missing from the project")
        env = os.environ.copy()
        env.update(child_environment())
        env["APPIUM_HOME"] = str(appium_home)
        if legacy_usb:
            env["VINTED_GO_IOS_EXECUTABLE"] = str(legacy_tool.resolve())
        command = ["node", str(helper), device_udid, os_version]
        if bundle:
            command.extend(["--runner-bundle", bundle])
        if maintenance_bundle:
            command.append("--maintenance")
        if forward_amg:
            command.append("--forward-amg")
        if desktop_device:
            command.append("--explicit-device")
        process = subprocess.Popen(
            command, stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8",
            errors="replace", env=env,
            creationflags=getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0),
        )
        lease.process = process
        ready_lines, error_detail, error_reader, profile_missing = _read_host_output(process)
        lease.log_readers.append(error_reader)
        deadline = time.monotonic() + min(timeout, 90)
        while time.monotonic() < deadline:
            if process.poll() is not None:
                error_reader.join(timeout=0.2)
                if maintenance_bundle and profile_missing.is_set():
                    raise WDAProfileMissing("手机系统确认当前 WDA 缺少签名描述文件")
                detail = error_detail()
                raise WDAError("Windows XCTest host failed to start WDA" + (f": {detail.strip()}" if detail else ""))
            try:
                line = ready_lines.get(timeout=min(0.25, max(0, deadline - time.monotonic())))
            except queue.Empty:
                continue
            ready = re.fullmatch(r"READY ([0-9]{1,5})(?: ([0-9]{1,5}))?", line.strip())
            if ready and (ready[2] is not None) == forward_amg and all(
                    0 < int(port) <= 65535 for port in ready.groups() if port is not None):
                lease.appium_wda_url = f"http://127.0.0.1:{ready[1]}"
                lease.amg_api_url = f"http://127.0.0.1:{ready[2]}" if forward_amg else None
                if release:
                    managed_wda.verify_identity(lease.appium_wda_url, release)
                return lease
        raise WDAError("Windows XCTest host did not report WDA readiness before timeout")
    except BaseException:
        try:
            lease.close()
        except Exception:
            pass
        raise
