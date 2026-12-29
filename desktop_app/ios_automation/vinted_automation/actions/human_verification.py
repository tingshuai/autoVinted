"""Orchestrate Vinted human verification: slider first, then audio."""

from __future__ import annotations

import os

from .audio_challenge import audio_challenge_visible, solve_audio, switch_to_audio
from .slider_challenge import slider_visible, solve_slider
from ..wda import WDAClient, WDAError


def challenge_visible(client: WDAClient, source: str | None = None) -> bool:
    text = (source or client.source()).casefold()
    cues = (
        "verify you're human", "verify you are human", "slide right",
        "secure your access", "please type the numbers you hear",
        "retry the verification", "reload the verification",
        "switch to the audio verification",
    )
    if any(cue in text for cue in cues):
        return True
    return slider_visible(client) or audio_challenge_visible(client)


MAX_CHALLENGE_ATTEMPTS=6

def resolve_human_verification(client: WDAClient, *, on_attempt=None) -> dict:
    """Run the existing device slider on both hosts; audio requires Mac tooling."""
    if not challenge_visible(client):
        return {"cleared": True, "mode": "absent"}
    if os.name != "nt" and audio_challenge_visible(client) and not slider_visible(client):
        result = solve_audio(client,attempts=MAX_CHALLENGE_ATTEMPTS,on_attempt=on_attempt)
        return {**result, "mode": "audio"}

    slider = solve_slider(client, attempts=MAX_CHALLENGE_ATTEMPTS,on_attempt=on_attempt)
    if slider.get("cleared"):
        return {**slider, "mode": "slider"}
    if slider.get("reason") == "session_blocked":
        return {**slider, "mode": "slider"}

    if os.name == "nt":
        return {**slider, "mode": "slider", "reason": slider.get('reason') or 'verification_failed',
                "slider_reason": slider.get("reason"), "audio_available": False}

    used=int(slider.get('attempts',0))
    if used>=MAX_CHALLENGE_ATTEMPTS:return {**slider,'mode':'slider'}

    # Slider still visible: fall back to audio per docs/Vinted验证.md.
    try:
        switch_to_audio(client)
    except WDAError as exc:
        return {**slider, "mode": "slider", "audio_switch_failed": str(exc),
                "cleared": False, "reason": "audio_switch_failed"}
    def report_audio(value):
        total=used+int(value.get('attempts',0))
        if on_attempt:on_attempt({**value,'attempts':total,'retries':max(0,total-1)})
    audio = solve_audio(client,attempts=MAX_CHALLENGE_ATTEMPTS-used,on_attempt=report_audio)
    total=used+int(audio.get('attempts',0))
    return {**audio, "mode": "audio", "slider_attempts":used,'attempts':total,'retries':max(0,total-1)}
