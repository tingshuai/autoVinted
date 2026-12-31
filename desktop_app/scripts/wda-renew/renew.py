"""Manually build device-bound, enhanced WebDriverAgent packages on the signing Mac."""
import base64
import fcntl
import hashlib
import json
import os
import plistlib
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.request import urlopen


HERE = Path(__file__).resolve().parent
HOME_DIR = Path.home() / "CodexData/wda-renewal"
DIST = HOME_DIR / "distribution"
CATALOG = DIST / "catalog.json"
VERSION = "16.17.7"
EXTENSION = "autovinted-native-https-v1"
MIN_OS = "16.6"
INTEGRITY = "vQ05B86zpdwIRm0Fuy0G7BQBdRnHoXoMaUZ4k7zg3DRbujCA8PaLvAyXjeu4Qgz+SRA7o7M6q89oe3EDcMzxVA=="
DUE = timedelta(hours=48)
UTC = timezone.utc


def iso(date):
    return date.replace(tzinfo=UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def instant(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def source_digest():
    native = HERE.parents[1] / "ios_automation/vinted_automation/native"
    digest = hashlib.sha256()
    for path in (HERE.parent / "extend-wda-egress.py", native / "AVEgressProbe.inc", native / "AVEgressRoutes.inc"):
        digest.update(hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def atomic_json(path, value):
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(temp, path)


def get_teams():
    path = HOME_DIR / "devices.json"
    if not path.exists():
        shutil.copyfile(HERE / "devices.example.json", path)
    teams = json.loads(path.read_text())["teams"]
    bindings, bundles = {}, set()
    if not teams:
        raise ValueError(f"请先在 {path} 登记设备和签名团队")
    for team, row in teams.items():
        base = row["bundleBase"]
        if not re.fullmatch("[A-Z0-9]{10}", team) or not re.fullmatch(r"[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+", base):
            raise ValueError(f"签名团队或 Bundle ID 格式错误，请核对 {path}")
        if not base.endswith(".WebDriverAgentRunner") or base in bundles:
            raise ValueError(f"每个团队需要独立的 WebDriverAgentRunner Bundle ID，请核对 {path}")
        bundles.add(base)
        devices = [v.upper() for v in row["devices"]]
        if not devices:
            raise ValueError(f"团队 {team} 没有登记设备")
        for udid in devices:
            if not re.fullmatch(r"(?:[0-9A-F]{8}-[0-9A-F]{16}|[0-9A-F]{40})", udid) or udid in bindings:
                raise ValueError(f"UDID 无效或重复，请核对 {path}")
            bindings[udid] = team
        row["devices"] = sorted(devices)
    return teams, bindings


def extract_baseline(work):
    archive = HOME_DIR / f"appium-webdriveragent-{VERSION}.tgz"
    if not archive.exists():
        url = f"https://registry.npmjs.org/appium-webdriveragent/-/{archive.name}"
        with urlopen(url, timeout=90) as response:
            data = response.read(48 * 1024 * 1024)
        if hashlib.sha512(data).digest() != base64.b64decode(INTEGRITY):
            raise ValueError("下载的 WDA 源码与锁定的 npm 摘要不一致")
        archive.write_bytes(data)
    if hashlib.sha512(archive.read_bytes()).digest() != base64.b64decode(INTEGRITY):
        raise ValueError(f"WDA 缓存源码摘要异常，请移开 {archive} 后重新运行")
    with tarfile.open(archive, "r:gz") as tar:
        for member in tar:
            parts = Path(member.name).parts
            if not parts or parts[0] != "package" or ".." in parts or not (member.isdir() or member.isfile()):
                raise ValueError("WDA 源码归档包含异常条目")
            tar.extract(member, path=work)
    return work / "package"


def build(team, config, previous):
    now = datetime.now(UTC)
    build_id = now.strftime("%Y%m%dT%H%M%S%fZ-") + uuid.uuid4().hex[:8]
    if previous and build_id <= previous["buildId"]:
        raise ValueError("Mac 时间早于上一构建，请核对时间")
    bundle = config["bundleBase"] + ".xctrunner"
    log = HOME_DIR / "logs" / (build_id + ".log")
    log.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=HOME_DIR, prefix="build-") as tmp:
        work = Path(tmp)
        source = extract_baseline(work)
        patch = HERE.parent / "extend-wda-egress.py"
        subprocess.run([sys.executable, str(patch), str(source), "--build-id", build_id], check=True)
        args = ["xcodebuild", "-project", str(source / "WebDriverAgent.xcodeproj"),
                "-scheme", "WebDriverAgentRunner", "-destination", "generic/platform=iOS",
                "-derivedDataPath", str(work / "derived"), "-allowProvisioningUpdates",
                "DEVELOPMENT_TEAM=" + team, "CODE_SIGN_STYLE=Automatic",
                "PRODUCT_BUNDLE_IDENTIFIER=" + config["bundleBase"], "CODE_SIGNING_REQUIRED=YES",
                "CODE_SIGNING_ALLOWED=YES", "IPHONEOS_DEPLOYMENT_TARGET=" + MIN_OS, "ARCHS=arm64",
                "ONLY_ACTIVE_ARCH=NO", "RUN_CLANG_STATIC_ANALYZER=NO",
                "WARNING_CFLAGS=-Wno-error=poison-system-directories", "build-for-testing"]
        print(f"{team} 正在编译增强版 WDA。日志 {log}", flush=True)
        with log.open("w") as output:
            subprocess.run(args, stdout=output, stderr=subprocess.STDOUT, check=True)
        app = work / "derived/Build/Products/Debug-iphoneos/WebDriverAgentRunner-Runner.app"
        with (app / "Info.plist").open("rb") as stream:
            info = plistlib.load(stream)
        binaries = list(app.glob("PlugIns/*.xctest/Frameworks/WebDriverAgentLib.framework/WebDriverAgentLib"))
        if (info["CFBundleIdentifier"] != bundle or len(binaries) != 1 or
                ("AUTOVINTED_WDA_BUILD_" + build_id).encode() not in binaries[0].read_bytes()):
            raise ValueError("已编译的 Runner 身份或原生增强构建标记不符")
        profile = plistlib.loads(subprocess.check_output(
            ["security", "cms", "-D", "-i", str(app / "embedded.mobileprovision")]))
        entitlements = profile["Entitlements"]
        allowed = {u.upper() for u in profile.get("ProvisionedDevices", [])}
        missing = set(config["devices"]) - allowed
        if missing:
            raise ValueError("请在此 Apple 团队登记设备并更新描述文件：" + ", ".join(sorted(missing)))
        app_id = entitlements["application-identifier"]
        # The provisioning profile may use an app-ID prefix different from the team ID.
        app_pattern = app_id.split(".", 1)[1]
        permitted = bundle == app_pattern or (app_pattern.endswith("*") and bundle.startswith(app_pattern[:-1]))
        if (team not in profile["TeamIdentifier"] or entitlements["com.apple.developer.team-identifier"] != team
                or not permitted):
            raise ValueError("描述文件团队或应用标识不匹配")
        expiry = profile["ExpirationDate"].replace(tzinfo=UTC)
        if expiry <= now:
            raise ValueError("描述文件已过期，请在 Xcode 更新该团队的签名资料")
        cert = str(work / "signer")
        subprocess.run(["codesign", "-d", "--extract-certificates", cert, str(app)], check=True)
        end = subprocess.check_output(["openssl", "x509", "-inform", "DER", "-in", cert + "0",
                                       "-enddate", "-noout"], text=True).strip().split("=", 1)[1]
        cert_expiry = datetime.strptime(end, "%b %d %H:%M:%S %Y %Z").replace(tzinfo=UTC)
        if cert_expiry < expiry:
            raise ValueError("签名证书早于描述文件到期，请在 Xcode 更新签名证书")
        same_group = previous and set(config["devices"]).issubset(previous["udids"]) and previous["bundleId"] == bundle
        if same_group and expiry <= instant(previous["expiresAt"]) and expiry - now <= DUE:
            raise ValueError(f"仍待续签。Xcode 的描述文件有效期没有延长（{iso(expiry)}），请在 Xcode 更新后重试")
        payload = work / "Payload"
        payload.mkdir()
        os.rename(app, payload / app.name)
        ipa = work / (build_id + ".ipa")
        # ditto retains the signed app bundle's modes and symlinks.
        subprocess.run(["ditto", "-c", "-k", "--norsrc", "--keepParent", str(payload), str(ipa)], check=True)
        digest = hashlib.sha256(ipa.read_bytes()).hexdigest()
        os.replace(ipa, DIST / ipa.name)
        return {"teamId": team, "bundleId": bundle, "udids": config["devices"], "buildId": build_id,
                "wdaVersion": VERSION, "extensionVersion": EXTENSION, "extensionSha256": source_digest(),
                "minimumOSVersion": MIN_OS,
                "issuedAt": iso(profile["CreationDate"]), "expiresAt": iso(expiry),
                "signingExpiresAt": iso(cert_expiry), "ipa": ipa.name, "sha256": digest}


def renew():
    DIST.mkdir(exist_ok=True)
    teams, bindings = get_teams()
    old = json.loads(CATALOG.read_text()) if CATALOG.exists() else {"schemaVersion": 1, "packages": []}
    if old.get("schemaVersion") != 1:
        raise ValueError("不支持此清单版本")
    current = {p["teamId"]: p for p in old["packages"] if p["teamId"] in teams}
    errors = 0
    for team, config in teams.items():
        previous = current.get(team)
        try:
            if (previous and previous["bundleId"] == config["bundleBase"] + ".xctrunner"
                    and set(config["devices"]) == set(previous["udids"])
                    and previous["extensionVersion"] == EXTENSION and previous["wdaVersion"] == VERSION
                    and previous.get("extensionSha256") == source_digest()
                    and (DIST / previous["ipa"]).is_file()
                    and instant(previous["expiresAt"]) - datetime.now(UTC) > DUE):
                print(f"{team} 当前包有效至 {previous['expiresAt']}，尚未进入续签期")
                continue
            current[team] = build(team, config, previous)
            print(f"{team} 已生成 {current[team]['ipa']}，有效至 {current[team]['expiresAt']}")
        except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
            print(f"{team} 未能生成新包：{error}", file=sys.stderr)
            errors += 1
    # Immutable IPA files become visible before the single atomic catalog replacement.
    # A failed team keeps its previous entry. Windows still enforces expiry and bindings.
    atomic_json(CATALOG, {"schemaVersion": 1, "devices": bindings, "packages": list(current.values())})
    print(f"分发目录：{DIST}")
    return int(bool(errors))


if __name__ == "__main__":
    HOME_DIR.mkdir(parents=True, exist_ok=True)
    with (HOME_DIR / "renew.lock").open("a+") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            sys.exit("已有续签操作正在进行")
        sys.exit(renew())
