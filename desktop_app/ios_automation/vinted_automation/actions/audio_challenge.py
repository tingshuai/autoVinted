"""Solve Vinted's DataDome-style audio verification on the live device.

Plan (see docs/Vinted验证.md):
1. Switch from the slider to audio mode when needed.
2. Capture App-internal audio via iOS Screen Recording (mic off).
3. Copy the recording over USB with pymobiledevice3 AFC.
4. Extract wav with a local ffmpeg under CodexDownloads.
5. Transcribe six English digits with local faster-whisper.
6. Type ``Input N out of 6`` and tap Verify. Never guess digits.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import time
import xml.etree.ElementTree as ET
from pathlib import Path

from ..wda import WDAClient, WDAError
from ..paths import codex_data_dir, codex_downloads_dir

EVIDENCE = codex_data_dir() / "vinted-automation" / "evidence"
AUDIO_TOOLS = codex_downloads_dir() / "vinted-audio"


def _venv_bin(name: str) -> Path:
    return AUDIO_TOOLS / "venv" / "bin" / name


def _ffmpeg() -> Path:
    for candidate in (
        AUDIO_TOOLS / "ffmpeg",
        codex_downloads_dir() / "ffmpeg",
        Path("/opt/homebrew/bin/ffmpeg"),
        Path("/usr/local/bin/ffmpeg"),
    ):
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return candidate
    which = shutil.which("ffmpeg")
    if which:
        return Path(which)
    raise WDAError("ffmpeg is not installed under CodexDownloads/vinted-audio")


def _visible_labels(client: WDAClient) -> list[str]:
    root = ET.fromstring(client.source())
    labels = []
    for element in root.iter():
        if element.attrib.get("visible") == "false":
            continue
        label = element.attrib.get("label") or element.attrib.get("name") or ""
        if label:
            labels.append(label)
    return labels


def audio_challenge_visible(client: WDAClient) -> bool:
    blob = "\n".join(_visible_labels(client)).casefold()
    return ("numbers you hear" in blob
            or "listen to the numbers" in blob
            or any(item.startswith("Input ") for item in _visible_labels(client)))


def switch_to_audio(client: WDAClient) -> None:
    if audio_challenge_visible(client):
        return
    client.click(client.find(
        "xpath",
        "//XCUIElementTypeButton[@name='Switch to the audio verification'"
        " or @label='Switch to the audio verification']",
        timeout=6,
    ))
    time.sleep(1.0)
    if not audio_challenge_visible(client):
        raise WDAError("Audio verification controls did not appear after switching")


def reload_challenge(client: WDAClient) -> None:
    for name in ("Reload the verification", "Retry the verification"):
        try:
            client.click(client.find(
                "xpath",
                f"//XCUIElementTypeButton[@name='{name}' or @label='{name}']",
                timeout=2,
            ))
            time.sleep(1.2)
            return
        except WDAError:
            continue
    raise WDAError("Neither Reload nor Retry verification control was unique")


def _tap(client: WDAClient, x: float, y: float) -> None:
    client.request("POST", client._session_path("/actions"), {"actions": [{
        "type": "pointer", "id": "touch", "parameters": {"pointerType": "touch"},
        "actions": [
            {"type": "pointerMove", "duration": 0, "x": int(x), "y": int(y)},
            {"type": "pointerDown", "button": 0},
            {"type": "pause", "duration": 80},
            {"type": "pointerUp", "button": 0},
        ],
    }]})


def _swipe(client: WDAClient, x0: float, y0: float, x1: float, y1: float,
           *, duration: int = 360) -> None:
    client.request("POST", client._session_path("/actions"), {"actions": [{
        "type": "pointer", "id": "touch", "parameters": {"pointerType": "touch"},
        "actions": [
            {"type": "pointerMove", "duration": 0, "x": int(x0), "y": int(y0)},
            {"type": "pointerDown", "button": 0},
            {"type": "pause", "duration": 40},
            {"type": "pointerMove", "duration": duration, "x": int(x1), "y": int(y1)},
            {"type": "pointerUp", "button": 0},
        ],
    }]})


def _start_screen_recording(client: WDAClient) -> None:
    """Open Control Center and tap Screen Recording. Geometry is iPhone 11 414×896."""
    rect = client.request("GET", client._session_path("/window/rect")).get("value", {})
    width = float(rect.get("width", 414))
    height = float(rect.get("height", 896))
    _swipe(client, width - 14, 0, width * 0.68, height * 0.31, duration=360)
    time.sleep(0.9)
    # Observed Screen Recording tile near mid-lower Control Center on iPhone 11.
    _tap(client, width * 0.59, height * 0.59)
    time.sleep(3.5)
    # Dismiss Control Center.
    _tap(client, width * 0.48, height * 0.78)
    time.sleep(0.8)


def _stop_screen_recording(client: WDAClient) -> None:
    rect = client.request("GET", client._session_path("/window/rect")).get("value", {})
    width = float(rect.get("width", 414))
    height = float(rect.get("height", 896))
    _tap(client, width * 0.13, height * 0.023)
    time.sleep(1.0)
    # Confirm Stop Recording if a dialog appears.
    try:
        client.click(client.find(
            "xpath",
            "//XCUIElementTypeButton[@name='Stop' or @label='Stop'"
            " or @name='停止' or @label='停止']",
            timeout=2,
        ))
    except WDAError:
        _tap(client, width * 0.66, height * 0.555)
    time.sleep(2.0)


def _play_audio_challenge(client: WDAClient) -> None:
    client.click(client.find(
        "xpath",
        "//XCUIElementTypeButton[@name='Listen to the numbers to write'"
        " or @label='Listen to the numbers to write']",
        timeout=6,
    ))
    # Prompt + six digits; wait for a full progress bar (~16s+) before stopping.
    time.sleep(18)


def _list_dcim() -> list[str]:
    pymobile = _venv_bin("pymobiledevice3")
    if not pymobile.is_file():
        raise WDAError("pymobiledevice3 is missing under CodexDownloads/vinted-audio/venv")
    result = subprocess.run(
        [str(pymobile), "afc", "ls", "/DCIM/100APPLE"],
        check=False, capture_output=True, text=True, timeout=60,
    )
    if result.returncode != 0:
        raise WDAError(f"AFC list failed: {result.stderr.strip() or result.stdout.strip()}")
    return [line.strip() for line in result.stdout.splitlines() if line.strip()]


def _pull_latest_recording(*, before: set[str], destination: Path) -> Path:
    after = set(_list_dcim())
    created = sorted(name for name in (after - before)
                     if name.upper().endswith((".MP4", ".MOV")))
    if not created:
        # Fall back to the newest media file if set-diff is empty.
        media = sorted(name for name in after if name.upper().endswith((".MP4", ".MOV")))
        if not media:
            raise WDAError("No new screen recording appeared in DCIM after capture")
        created = [media[-1]]
    remote = f"/DCIM/100APPLE/{created[-1]}"
    pymobile = _venv_bin("pymobiledevice3")
    destination.parent.mkdir(parents=True, exist_ok=True)
    result = subprocess.run(
        [str(pymobile), "afc", "pull", remote, str(destination)],
        check=False, capture_output=True, text=True, timeout=120,
    )
    if result.returncode != 0 or not destination.is_file():
        raise WDAError(f"AFC pull failed: {result.stderr.strip() or result.stdout.strip()}")
    destination.chmod(0o600)
    return destination


def _extract_wav(video: Path, wav: Path) -> Path:
    ffmpeg = _ffmpeg()
    wav.parent.mkdir(parents=True, exist_ok=True)
    result = subprocess.run(
        [str(ffmpeg), "-y", "-i", str(video), "-vn", "-ac", "1", "-ar", "16000",
         str(wav)],
        check=False, capture_output=True, text=True, timeout=120,
    )
    if result.returncode != 0 or not wav.is_file():
        raise WDAError(f"ffmpeg extract failed: {result.stderr[-400:]}")
    wav.chmod(0o600)
    return wav


def _transcribe_six_digits(wav: Path) -> list[str]:
    """Return exactly six digit characters or raise. Never invent missing digits."""
    venv_python = _venv_bin("python")
    if not venv_python.is_file():
        raise WDAError("faster-whisper venv python is missing")
    env = os.environ.copy()
    env["HF_HOME"] = str(AUDIO_TOOLS / "hf")
    script = (
        "import re, sys\n"
        "from faster_whisper import WhisperModel\n"
        "path = sys.argv[1]\n"
        "mapping = {'zero':'0','oh':'0','o':'0','one':'1','two':'2','three':'3',"
        "'four':'4','five':'5','six':'6','seven':'7','eight':'8','nine':'9'}\n"
        "model = WhisperModel('base.en', device='cpu', compute_type='int8')\n"
        "segments, _ = model.transcribe(path, language='en', vad_filter=False,\n"
        "    initial_prompt='Please type the numbers you hear. Six spoken English digits.')\n"
        "text = ' '.join(s.text.strip() for s in segments).lower()\n"
        "digits = []\n"
        "for token in re.findall(r'[a-z0-9]+', text):\n"
        "    if token in mapping: digits.append(mapping[token])\n"
        "    elif token.isdigit(): digits.extend(list(token))\n"
        "print(''.join(digits))\n"
    )
    result = subprocess.run(
        [str(venv_python), "-c", script, str(wav)],
        check=False, capture_output=True, text=True, timeout=180, env=env,
    )
    if result.returncode != 0:
        raise WDAError(f"Whisper transcription failed: {result.stderr[-400:]}")
    digits = [char for char in (result.stdout.strip().splitlines() or [""])[0] if char.isdigit()]
    if len(digits) != 6:
        raise WDAError(f"Transcription did not yield exactly six digits (got {len(digits)})")
    return digits


def _enter_digits_and_submit(client: WDAClient, digits: list[str]) -> dict:
    for index, digit in enumerate(digits, start=1):
        name = f"Input {index} out of 6"
        element = client.find("xpath", f"//XCUIElementTypeTextField[@name='{name}']", timeout=6)
        client.click(element)
        client.send_keys(element, digit)
    client.click(client.find(
        "xpath",
        "//XCUIElementTypeButton[@name='Verify' or @label='Verify']",
        timeout=6,
    ))
    time.sleep(3.0)
    labels = _visible_labels(client)
    blob = "\n".join(labels).casefold()
    cleared = ("verify you're human" not in blob
               and "incorrect response" not in blob
               and "input 1 out of 6" not in blob)
    return {"cleared": cleared, "incorrect": "incorrect response" in blob,
            "digits_count": len(digits)}


def solve_audio(client: WDAClient, *, attempts: int = 6, on_attempt=None) -> dict:
    """Capture, transcribe, and submit the audio challenge. Digits are not recorded."""
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    last = {"cleared": False, "attempts": 0, "mode": "audio"}
    for attempt in range(1, attempts + 1):
        switch_to_audio(client)
        before = set(_list_dcim())
        _start_screen_recording(client)
        try:
            _play_audio_challenge(client)
        finally:
            _stop_screen_recording(client)
        stamp = int(time.time())
        video = EVIDENCE / f"captcha-audio-{stamp}.mp4"
        wav = EVIDENCE / f"captcha-audio-{stamp}.wav"
        _pull_latest_recording(before=before, destination=video)
        _extract_wav(video, wav)
        try:
            digits = _transcribe_six_digits(wav)
        except WDAError as exc:
            last = {"cleared": False, "attempts": attempt, "mode": "audio",
                    "reason": "transcription_failed", "detail": str(exc)}
            last.update(retries=attempt-1,attempt_limit=attempts)
            if on_attempt:on_attempt(dict(last))
            if attempt < attempts:
                reload_challenge(client)
                switch_to_audio(client)
                continue
            return last
        result = _enter_digits_and_submit(client, digits)
        last = {"cleared": bool(result["cleared"]), "attempts": attempt, "mode": "audio",
                "incorrect": bool(result.get("incorrect")),
                "digits_count": 6, "digits_recorded": False}
        last.update(retries=attempt-1,attempt_limit=attempts)
        if on_attempt:on_attempt(dict(last))
        if last["cleared"]:
            return last
        if attempt < attempts:
            reload_challenge(client)
            switch_to_audio(client)
    return {**last, "reason": last.get("reason") or "audio_still_visible"}
