"""Retrieve a fresh Vinted email code from an explicitly configured BHMailer API."""
from __future__ import annotations

import json
import os
import re
import time
from urllib.error import URLError
from urllib.parse import urlencode
from urllib.request import urlopen

from .errors import HumanRequired


def fetch_code(email: str, *, now: float | None = None) -> str:
    """Fetch one recent matching code without logging the API key or code.

    The BHMailer HTTP API plugin must already be enabled. No mailbox is selected
    implicitly: the caller supplies the workbook row's email address.
    """
    base = os.environ.get("VINTED_BHMAILER_BASE_URL", "").rstrip("/")
    uid, sign = os.environ.get("VINTED_BHMAILER_UID", ""), os.environ.get("VINTED_BHMAILER_SIGN", "")
    if not base or not uid or not sign or not email:
        raise HumanRequired("BHMailer API is not configured for this workbook account",
                            page="Vinted email verification",
                            options=["provide_mailbox_code_and_resume_registration"])
    age_minutes = int(os.environ.get("VINTED_BHMAILER_MAX_AGE_MINUTES", "10"))
    if not 1 <= age_minutes <= 60:
        raise ValueError("VINTED_BHMAILER_MAX_AGE_MINUTES must be between 1 and 60")
    params = {
        "email": email,
        "rule": os.environ.get("VINTED_BHMAILER_RULE", ""),
        "title": os.environ.get("VINTED_BHMAILER_TITLE", "Vinted"),
        "from": os.environ.get("VINTED_BHMAILER_FROM", ""),
        "to": "", "cc": "", "sent": f"-{age_minutes}", "tempkeys": "",
        "fields": os.environ.get("VINTED_BHMAILER_FIELDS", "$BODYTEXT-R|\\d{6}$"),
        "uid": uid, "sign": sign,
    }
    try:
        request_url = f"{base}/bhmailer/mailFind?{urlencode(params)}"
        with urlopen(request_url, timeout=15) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except (OSError, URLError, TimeoutError, ValueError) as exc:
        raise HumanRequired("BHMailer did not return a usable Vinted verification message",
                            page="Vinted email verification",
                            options=["review_mailbox_api_and_provide_code_manually"]) from exc
    data = payload.get("data") if isinstance(payload, dict) else None
    raw_code = data.get("result") if isinstance(data, dict) else None
    timestamp = data.get("time") if isinstance(data, dict) else None
    if not isinstance(raw_code, str) or not isinstance(timestamp, (int, float)):
        raise HumanRequired("No fresh matching Vinted verification email was found",
                            page="Vinted email verification",
                            options=["wait_for_mailbox_delivery_or_provide_code_manually"])
    current = time.time() if now is None else now
    received = float(timestamp) / 1000 if float(timestamp) > 10_000_000_000 else float(timestamp)
    if received < current - age_minutes * 60 or received > current + 60:
        raise HumanRequired("The matching Vinted email code is outside the fresh-message window",
                            page="Vinted email verification",
                            options=["wait_for_a_fresh_mailbox_code_or_provide_it_manually"])
    code = re.sub(r"[^A-Za-z0-9]", "", raw_code)
    if not 4 <= len(code) <= 16:
        raise HumanRequired("BHMailer did not extract a valid verification code",
                            page="Vinted email verification",
                            options=["adjust_mailbox_extraction_rule_or_provide_code_manually"])
    return code
