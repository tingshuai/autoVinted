"""Solve Vinted's visible slide-right challenge from the device screenshot.

The on-screen control is the DataDome-style slider: a dark handle on the left
and a light target on the right. Live Vinted pages observed so far are
slide-to-end behaviour checks (not puzzle-gap puzzles). A coloured picture,
when present, may refine release distance, but a blank track still slides to
the right target. Audio challenges are handled by ``audio_challenge``.
"""

from __future__ import annotations

import time
from dataclasses import dataclass

from PIL import Image

from ..wda import WDAClient, WDAError


@dataclass(frozen=True)
class SliderGeometry:
    handle: tuple[float, float]
    target: tuple[float, float]
    scale: float
    puzzle_box: tuple[int, int, int, int] | None
    gap_ratio: float | None
    puzzle_variance: float

    @property
    def release(self) -> tuple[float, float]:
        start_x, start_y = self.handle
        end_x, _end_y = self.target
        travel = end_x - start_x
        if travel <= 0:
            raise WDAError("Slider handle is not to the left of its target")
        ratio = 1.0 if self.gap_ratio is None else min(0.98, max(0.05, self.gap_ratio))
        return (start_x + travel * ratio, start_y)


def _luma(pixel) -> float:
    red, green, blue = pixel[:3]
    return (red + green + blue) / 3


def _horizontal_runs(image: Image.Image, y: int, x0: int, x1: int, *,
                     low: float, high: float) -> list[tuple[int, int]]:
    pixels = image.load()
    runs = []
    start = None
    for x in range(x0, x1):
        value = _luma(pixels[x, y])
        if low <= value <= high:
            if start is None:
                start = x
        elif start is not None:
            if x - start >= 8:
                runs.append((start, x - 1))
            start = None
    if start is not None and x1 - start >= 8:
        runs.append((start, x1 - 1))
    return runs


def _box_is_handle(image: Image.Image, left: int, right: int, top: int, bottom: int, *,
                   border_low: float, border_high: float) -> bool:
    if right - left < 40 or bottom - top < 30:
        return False
    pixels = image.load()
    width = right - left + 1
    height = bottom - top + 1
    border = 0
    border_total = 0
    for x in range(left, right + 1):
        for y in (top, top + 1, bottom - 1, bottom):
            border_total += 1
            if border_low <= _luma(pixels[x, y]) <= border_high:
                border += 1
    for y in range(top, bottom + 1):
        for x in (left, left + 1, right - 1, right):
            border_total += 1
            if border_low <= _luma(pixels[x, y]) <= border_high:
                border += 1
    if border_total == 0 or border / border_total < 0.45:
        return False
    inset_left = left + max(6, width // 6)
    inset_right = right - max(6, width // 6)
    inset_top = top + max(6, height // 5)
    inset_bottom = bottom - max(6, height // 5)
    if inset_right <= inset_left or inset_bottom <= inset_top:
        return False
    light = 0
    samples = 0
    for y in range(inset_top, inset_bottom, 2):
        for x in range(inset_left, inset_right, 2):
            samples += 1
            if _luma(pixels[x, y]) >= 220:
                light += 1
    return samples > 0 and light / samples >= 0.55


def _match_vertical(image: Image.Image, left: int, right: int, top: int, *,
                    low: float, high: float, max_height: int) -> int | None:
    height = image.size[1]
    for depth in range(36, max_height):
        bottom = top + depth
        if bottom >= height:
            return None
        runs = _horizontal_runs(image, bottom, max(0, left - 8), min(image.size[0], right + 9),
                                low=low, high=high)
        if any(abs(run_left - left) <= 12 and abs(run_right - right) <= 12
               for run_left, run_right in runs):
            if _box_is_handle(image, left, right, top, bottom,
                              border_low=low, border_high=high):
                return bottom
    return None


def _find_handle(image: Image.Image, *, low: float, high: float,
                 x0_ratio: float, x1_ratio: float) -> tuple[int, int, int, int] | None:
    width, height = image.size
    y_start = int(height * 0.28)
    y_stop = int(height * 0.82)
    min_run = max(50, int(width * 0.08))
    max_run = max(min_run + 10, int(width * 0.28))
    for y in range(y_start, y_stop, 2):
        for left, right in _horizontal_runs(image, y, int(width * x0_ratio), int(width * x1_ratio),
                                            low=low, high=high):
            if not (min_run <= right - left <= max_run):
                continue
            bottom = _match_vertical(image, left, right, y, low=low, high=high,
                                     max_height=int(height * 0.12))
            if bottom is not None:
                return (left, y, right, bottom)
    return None


def _chroma(pixel) -> float:
    red, green, blue = pixel[:3]
    return abs(red - green) + abs(green - blue) + abs(red - blue)


def _row_has_mode_icons(image: Image.Image, y: int, left: int, right: int) -> bool:
    """The image/audio switch is a small colored cluster, not a full-width photo."""
    pixels = image.load()
    split = left + (right - left) // 3
    saturated = sum(1 for x in range(left, split) if _chroma(pixels[x, y]) > 80)
    rest = sum(1 for x in range(split, right, 2) if _chroma(pixels[x, y]) > 80)
    return saturated >= 8 and rest < 8


def _row_chroma_mean(image: Image.Image, y: int, left: int, right: int) -> float:
    pixels = image.load()
    samples = [_chroma(pixels[x, y]) for x in range(left, right, 3)]
    return sum(samples) / len(samples) if samples else 0.0


def _puzzle_metrics(image: Image.Image, handle, target) -> tuple[tuple[int, int, int, int] | None, float, float | None]:
    """Measure the color picture between the slider and the mode-icon row."""
    left = min(handle[0], target[0])
    right = max(handle[2], target[2])
    pixels = image.load()
    limit = max(12, handle[1] - int(image.size[1] * 0.36))
    y = handle[1] - 8
    bottom = None
    while y > limit:
        if _row_has_mode_icons(image, y, left, right):
            break
        if _row_chroma_mean(image, y, left, right) > 18:
            bottom = y
            break
        y -= 1
    if bottom is None:
        return None, 0.0, None
    top = bottom
    while top > limit and not _row_has_mode_icons(image, top, left, right):
        if _row_chroma_mean(image, top, left, right) < 8 and bottom - top > 24:
            break
        top -= 1
    top += 2
    if bottom - top < 28 or right - left < 40:
        return None, 0.0, None
    chromas = []
    for row in range(top, bottom, 2):
        for x in range(left, right, 2):
            chromas.append(_chroma(pixels[x, row]))
    if not chromas:
        return None, 0.0, None
    mean = sum(chromas) / len(chromas)
    variance = sum((value - mean) ** 2 for value in chromas) / len(chromas)
    box = (left, top, right, bottom)
    if variance < 80 or mean < 12:
        return box, variance, None
    columns = []
    for x in range(left, right):
        samples = [_luma(pixels[x, row]) for row in range(top + 2, bottom - 2, 2)]
        columns.append(sum(samples) / len(samples) if samples else 255)
    window = max(6, (right - left) // 40)
    smoothed = []
    for index, _value in enumerate(columns):
        chunk = columns[max(0, index - window): index + window + 1]
        smoothed.append(sum(chunk) / len(chunk))
    level = sum(smoothed) / len(smoothed)
    spread = (sum((value - level) ** 2 for value in smoothed) / len(smoothed)) ** 0.5
    cutoff = level - max(8, spread * 0.45)
    start_x = left + (right - left) // 6
    run_start = None
    best = None
    for index, value in enumerate(smoothed):
        x = left + index
        if x < start_x:
            continue
        if value <= cutoff:
            if run_start is None:
                run_start = x
        elif run_start is not None:
            if best is None or x - run_start > best[1] - best[0]:
                best = (run_start, x)
            run_start = None
    if run_start is not None and (best is None or right - run_start > best[1] - best[0]):
        best = (run_start, right)
    if best is None or best[1] - best[0] < 12:
        return box, variance, None
    ratio = (best[0] - left) / max(1, right - left)
    return box, variance, ratio


def locate_slider(image: Image.Image, *, screen_width: float, screen_height: float) -> SliderGeometry | None:
    if screen_width <= 0 or screen_height <= 0:
        raise WDAError("Slider location requires a positive screen size")
    scale_x = image.size[0] / screen_width
    scale_y = image.size[1] / screen_height
    if abs(scale_x - scale_y) > 0.2:
        raise WDAError("Screenshot scale does not match the device screen")
    handle = _find_handle(image, low=0, high=90, x0_ratio=0.04, x1_ratio=0.62)
    if handle is None:
        return None
    target = _find_handle(image, low=145, high=210, x0_ratio=0.45, x1_ratio=0.96)
    if target is None:
        return None
    if target[0] <= handle[2] + 20:
        return None
    if abs(((handle[1] + handle[3]) / 2) - ((target[1] + target[3]) / 2)) > image.size[1] * 0.04:
        return None
    puzzle_box, variance, gap_ratio = _puzzle_metrics(image, handle, target)
    handle_point = ((handle[0] + handle[2]) / 2 / scale_x, (handle[1] + handle[3]) / 2 / scale_y)
    target_point = ((target[0] + target[2]) / 2 / scale_x, (target[1] + target[3]) / 2 / scale_y)
    return SliderGeometry(handle=handle_point, target=target_point, scale=scale_x,
                          puzzle_box=puzzle_box, gap_ratio=gap_ratio, puzzle_variance=variance)


def _screenshot(client: WDAClient) -> tuple[Image.Image, dict]:
    import base64
    import io
    encoded = client.request("GET", client._session_path("/screenshot")).get("value", "")
    image = Image.open(io.BytesIO(base64.b64decode(encoded, validate=True))).convert("RGB")
    rect = client.request("GET", client._session_path("/window/rect")).get("value", {})
    return image, rect


def slider_visible(client: WDAClient) -> bool:
    try:
        image, rect = _screenshot(client)
        return locate_slider(image, screen_width=float(rect.get("width", 0)),
                             screen_height=float(rect.get("height", 0))) is not None
    except (WDAError, OSError, ValueError):
        return False


def _note_slider_source(client: WDAClient) -> dict:
    """Record whether the live tree exposes a puzzle image URL. Never store the URL."""
    import re
    from pathlib import Path
    try:
        source = client.source()
    except WDAError:
        return {"source_saved": False}
    from ..paths import codex_data_dir
    evidence = codex_data_dir() / "vinted-automation/evidence"
    evidence.mkdir(parents=True, exist_ok=True)
    path = evidence / "slider-source.xml"
    path.write_text(source, encoding="utf-8")
    path.chmod(0o600)
    hosts = sorted(set(re.findall(r"https?://([^/\"'\s<>]+)", source)))
    return {"source_saved": True, "source_length": len(source),
            "image_url_present": (".jpg" in source.lower() or "frag.png" in source.lower()
                                  or "captcha-delivery" in source.lower()),
            "host_count": len(hosts)}


def solve_slider(client: WDAClient, *, attempts: int = 6, on_attempt=None) -> dict:
    """Keep the existing gesture; try once plus five retries in this session."""
    last = {"cleared": False, "attempts": 0, "puzzle_seen": False, "gap_ratio": None,
            "full_slide": True}
    for attempt in range(1, attempts + 1):
        image, rect = _screenshot(client)
        geometry = locate_slider(image, screen_width=float(rect.get("width", 0)),
                                 screen_height=float(rect.get("height", 0)))
        # A refreshed WebView can expose its container before the handles render.
        deadline = time.monotonic() + 8
        while geometry is None and time.monotonic() < deadline:
            time.sleep(.5)
            image, rect = _screenshot(client)
            geometry = locate_slider(image, screen_width=float(rect.get("width", 0)),
                                     screen_height=float(rect.get("height", 0)))
        if geometry is None:
            return {**last, "cleared": False, "reason": "slider_not_visible"}
        if attempt == 1:
            last = {**last, **_note_slider_source(client)}
        # Documented plan: slide to the right target. Optional gap only shortens
        # release; missing gap means a full slide, not a reload.
        release = geometry.release
        drag_started=time.monotonic()
        client.drag(geometry.handle[0], geometry.handle[1], release[0], release[1],
                    steps=48)
        drag_elapsed_ms=round((time.monotonic()-drag_started)*1000)
        time.sleep(2.4)
        blocked = _session_blocked(client)
        still_slider = slider_visible(client)
        still_page = _challenge_page_visible(client)
        last = {"cleared": (not still_slider) and (not still_page) and not blocked,
                "attempts": attempt,
                "retries": attempt-1,"attempt_limit":attempts,
                "drag_elapsed_ms":drag_elapsed_ms,"drag_steps":48,
                "puzzle_seen": geometry.gap_ratio is not None,
                "gap_ratio": None if geometry.gap_ratio is None else round(geometry.gap_ratio, 3),
                "full_slide": geometry.gap_ratio is None,
                "session_blocked": blocked,
                "puzzle_variance": round(geometry.puzzle_variance, 1)}
        if on_attempt:on_attempt(dict(last))
        if last["cleared"]:
            return last
        if blocked:
            return {**last, "reason": "session_blocked"}
        if attempt < attempts:
            _tap_reload(client, image, rect, geometry)
            time.sleep(1.4)
    return {**last, "reason": last.get("reason") or "slider_still_visible"}


def _challenge_page_visible(client: WDAClient) -> bool:
    try:
        text = client.source().casefold()
    except WDAError:
        return False
    return any(cue in text for cue in (
        "verify you're human", "verify you are human", "slide right",
        "secure your access", "please type the numbers you hear",
    ))


def _session_blocked(client: WDAClient) -> bool:
    try:
        text = client.source().lower()
    except WDAError:
        return False
    return ("session has been blocked" in text
            or "unusual or automated activity" in text)


def _tap_reload(client: WDAClient, image: Image.Image, rect: dict, geometry: SliderGeometry) -> None:
    """Tap the captcha reload icon at the top-right of the slider card."""
    width = float(rect.get("width", 0))
    height = float(rect.get("height", 0))
    if width <= 0 or height <= 0:
        return
    if geometry.puzzle_box is None:
        # The reload control sits just above the right-hand target when the
        # picture slot has not expanded.
        client.tap_relative(geometry.target[0] / width,
                            max(0.05, (geometry.target[1] - 106) / height))
        return
    _left, top, right, _bottom = geometry.puzzle_box
    pixels = image.load()
    scale = geometry.scale or 1
    best = None
    for y in range(max(0, top - int(80 * scale)), top):
        for x in range(right - int(90 * scale), min(image.size[0] - 1, right + int(10 * scale))):
            value = _luma(pixels[x, y])
            if 90 <= value <= 170:
                if best is None or value < best[0]:
                    best = (value, x, y)
    if best is None:
        client.tap_relative(geometry.target[0] / width,
                            max(0.05, (geometry.target[1] - 106) / height))
        return
    client.tap_relative(best[1] / image.size[0], best[2] / image.size[1])
