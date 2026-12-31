"""Per-phone managed WDA identity and USB-only, session-free capability reads."""

from datetime import datetime, timezone
from hashlib import sha256
import json
import os
import re
from urllib.error import HTTPError
from urllib.request import build_opener, HTTPRedirectHandler, ProxyHandler, Request
from uuid import uuid4

from .native_egress import VERSION
from .paths import codex_data_dir
from .wda import WDAError


BUILD_ID = re.compile(r"[0-9]{8}T[0-9]{12}Z-[0-9a-f]{8}")
BUNDLE = re.compile(r"(?:[A-Za-z0-9-]+\.)+WebDriverAgentRunner\.xctrunner")


def utc_date(value):
    date = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if date.utcoffset() is None:
        raise ValueError("WDA 日期缺少时区")
    return date.astimezone(timezone.utc)


def now():
    return datetime.now(timezone.utc)


def state_path(udid):
    key = sha256(udid.casefold().encode()).hexdigest()
    return codex_data_dir() / "vinted-automation" / "wda-renewal" / (key + ".json")


def validate_identity(release):
    if (release.get("extensionVersion") != VERSION
            or not BUILD_ID.fullmatch(release.get("buildId", ""))
            or not BUNDLE.fullmatch(release.get("bundleId", ""))
            or not re.fullmatch(r"[A-Z0-9]{10}", release.get("teamId", ""))):
        raise WDAError("WDA 增强版本、构建标识或团队格式无效")
    utc_date(release["expiresAt"])


def validate_release(release):
    validate_identity(release)
    if (not re.fullmatch(r"[a-fA-F0-9]{64}", release.get("sha256", ""))
            or utc_date(release["issuedAt"]) >= utc_date(release["expiresAt"])):
        raise WDAError("增强版 WDA 清单的版本、团队、签名日期或构建标识无效")


def read_state(udid):
    try:
        state = json.loads(state_path(udid).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    if state["udid"].casefold() != udid.casefold() or state.get("state") not in {"installing", "verified"}:
        raise WDAError("本机 WDA 安装记录与当前手机不符")
    if state.get("source") == "usb":
        validate_identity(state["release"])
    else:
        validate_release(state["release"])
    return state


def save_state(udid, release, state, *, installed_path=None, source="catalog", replaced=None):
    path = state_path(udid)
    path.parent.mkdir(parents=True, exist_ok=True)
    record = {"udid": udid, "release": release, "state": state, "source": source,
              "installationPath": installed_path, "recordedAt": now().isoformat()}
    if replaced:
        record["replaced"] = replaced
    temporary = path.with_suffix("." + uuid4().hex + ".tmp")
    try:
        temporary.write_text(json.dumps(record), encoding="utf-8")
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)
    return record


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def read_identity(usb_url):
    if not re.fullmatch(r"http://127\.0\.0\.1:[0-9]{1,5}", usb_url or ""):
        raise WDAError("当前手机缺少独立的 USB WDA 转发通道")
    nonce = uuid4().hex
    request = Request(usb_url + "/wda/autovinted/egress/" + nonce, headers={"Cache-Control": "no-store"})
    opener = build_opener(ProxyHandler({}), NoRedirect())
    try:
        with opener.open(request, timeout=8) as response:
            value = json.loads(response.read(65536))["value"]
    except HTTPError as error:
        with error:
            if error.code == 404:
                return None
        raise
    if not isinstance(value, dict) or value.get("state") != "unknown_probe":
        raise WDAError("手机 WDA 增强接口返回了无效的能力回执")
    if value.get("buildId") and (not BUILD_ID.fullmatch(value["buildId"]) or value.get("nonce") != nonce):
        raise WDAError("手机 WDA 构建标识或本次 USB 请求标识不符")
    return value


def verify_identity(usb_url, release):
    identity = read_identity(usb_url)
    if (not identity or identity.get("version") != release["extensionVersion"]
            or identity.get("buildId") != release["buildId"]):
        raise WDAError("USB 读回的 WDA 增强版本或构建标识不符，请点击「更新本机到期设备」")
    if identity.get("profileExpiresAt") and utc_date(identity["profileExpiresAt"]) != utc_date(release["expiresAt"]):
        raise WDAError("USB 读回的签名到期时间与本机登记不符，请点击「更新本机到期设备」")
    if utc_date(release["expiresAt"]) <= now():
        raise WDAError("此手机的 WDA 签名已到期，请更新本机到期设备")
    return identity
