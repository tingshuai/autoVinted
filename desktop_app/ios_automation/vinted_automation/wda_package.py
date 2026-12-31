"""Select a managed WDA IPA from the configured distribution and stage one immutable copy."""

import base64
from contextlib import contextmanager
from datetime import timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import plistlib
import re
import subprocess
import tempfile
from zipfile import ZipFile

from .managed_wda import now, utc_date, validate_release
from .paths import codex_downloads_dir
from .wda import WDAError


def os_version(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]+(?:\.[0-9]+){0,2}", value):
        raise WDAError("iOS 版本格式无效")
    return tuple(int(part) for part in (value.split(".") + ["0", "0"])[:3])


def unique_keys(items):
    result = {}
    for key, value in items:
        if key in result:
            raise WDAError("签名清单包含重复字段")
        result[key] = value
    return result


def select_release(directory, udid, version):
    with (directory / "catalog.json").open("rb") as stream:
        data = stream.read(4 * 1024 * 1024 + 1)
    if len(data) > 4 * 1024 * 1024:
        raise WDAError("签名清单大小超限")
    catalog = json.loads(data, object_pairs_hook=unique_keys)
    if catalog["schemaVersion"] != 1:
        raise WDAError("签名清单格式暂不支持")
    teams = [team for device, team in catalog["devices"].items() if device.casefold() == udid.casefold()]
    if len(teams) != 1:
        raise WDAError("此 UDID 尚未唯一绑定开发者团队，请在 Mac 登记后重新签发")
    releases = [r for r in catalog["packages"] if r["teamId"] == teams[0]]
    if len(releases) != 1:
        raise WDAError(f"团队 {teams[0]} 没有唯一可用的增强版签名包")
    release = releases[0]
    validate_release(release)
    if release["ipa"] != release["buildId"] + ".ipa":
        raise WDAError("签名包文件名与构建标识不符")
    if not isinstance(release["udids"], list) or udid.upper() not in release["udids"]:
        raise WDAError("该团队的签名包未覆盖此手机 UDID")
    if not release.get("wdaVersion") or os_version(version) < os_version(release["minimumOSVersion"]):
        raise WDAError("签名包缺少 WDA 版本或不支持该手机的 iOS 版本")
    if utc_date(release["issuedAt"]) > now() or utc_date(release["expiresAt"]) <= now():
        raise WDAError("签名包尚未生效或已到期，请先在 Mac 续签")
    if release.get("signingExpiresAt") and utc_date(release["signingExpiresAt"]) < utc_date(release["expiresAt"]):
        raise WDAError("包内签名证书有效期不足以覆盖清单声明的续签期限")
    return release


def read_profile(cms):
    # Decode the embedded CMS with the Windows standard library. The iPhone
    # independently enforces Apple signing and provisioning on installation.
    exe = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    command = (
        "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; "
        "$cms=New-Object System.Security.Cryptography.Pkcs.SignedCms; "
        "$cms.Decode([Convert]::FromBase64String([Console]::In.ReadToEnd())); "
        "$cms.CheckSignature($true); "
        "[Console]::Write([Convert]::ToBase64String($cms.ContentInfo.Content))"
    )
    result = subprocess.run([str(exe), "-NoProfile", "-NonInteractive", "-Command", command],
                            input=base64.b64encode(cms), capture_output=True, timeout=30,
                            creationflags=subprocess.CREATE_NO_WINDOW)
    if result.returncode:
        raise WDAError("无法读取并核实 WDA 包内描述文件的 CMS 签名")
    return plistlib.loads(base64.b64decode(result.stdout, validate=True))


def inspect_ipa(file, release, udid, version):
    with ZipFile(file) as ipa:
        infos = [name for name in ipa.namelist() if re.fullmatch(r"Payload/[^/]+\.app/Info\.plist", name)]
        if len(infos) != 1 or len(set(ipa.namelist())) != len(ipa.namelist()):
            raise WDAError("WDA 签名包内没有唯一的 Runner")
        root = infos[0].removesuffix("Info.plist")
        def read_entry(name, maximum):
            if ipa.getinfo(name).file_size > maximum:
                raise WDAError("WDA 签名包成员大小超限")
            return ipa.read(name)
        info = plistlib.loads(read_entry(infos[0], 1024 * 1024))
        if (info["CFBundleIdentifier"] != release["bundleId"]
                or "iPhoneOS" not in info["CFBundleSupportedPlatforms"]
                or os_version(info["MinimumOSVersion"]) > os_version(version)):
            raise WDAError("IPA 中的运行平台、Bundle ID 或兼容版本与目标手机不符")
        profile = read_profile(read_entry(root + "embedded.mobileprovision", 4 * 1024 * 1024))
        app_id = profile["Entitlements"]["application-identifier"]
        prefixes = profile["ApplicationIdentifierPrefix"]
        if not any(app_id == prefix + "." + release["bundleId"] or
                   (app_id.startswith(prefix + ".") and app_id.endswith("*") and
                    (prefix + "." + release["bundleId"]).startswith(app_id[:-1])) for prefix in prefixes):
            raise WDAError("签名描述文件未授权此 WDA Bundle ID")
        covered = {item.upper() for item in profile["ProvisionedDevices"]}
        if (release["teamId"] not in profile["TeamIdentifier"] or udid.upper() not in covered
                or not set(release["udids"]) <= covered
                or profile["CreationDate"].replace(tzinfo=timezone.utc) != utc_date(release["issuedAt"])
                or profile["ExpirationDate"].replace(tzinfo=timezone.utc) != utc_date(release["expiresAt"])):
            raise WDAError("IPA 内的签名团队、设备名单或真实有效期与清单不符")
        library = root + "PlugIns/WebDriverAgentRunner.xctest/Frameworks/WebDriverAgentLib.framework/WebDriverAgentLib"
        marker = ("AUTOVINTED_WDA_BUILD_" + release["buildId"]).encode("ascii")
        if marker not in read_entry(library, 128 * 1024 * 1024):
            raise WDAError("签名包的 WebDriverAgentLib 缺少此增强版构建标识")


@contextmanager
def staged_ipa(directory, release, udid, version):
    staging = codex_downloads_dir() / "wda-renewal-staging"
    staging.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=staging) as working:
        local = Path(working) / release["ipa"]
        digest = sha256()
        with (directory / release["ipa"]).open("rb") as source, local.open("xb") as target:
            while chunk := source.read(1024 * 1024):
                target.write(chunk)
                if target.tell() > 200 * 1024 * 1024:
                    raise WDAError("WDA 签名包大小超限")
                digest.update(chunk)
        if digest.hexdigest() != release["sha256"].lower():
            raise WDAError("签名包 SHA-256 与清单不符")
        inspect_ipa(local, release, udid, version)
        yield local
