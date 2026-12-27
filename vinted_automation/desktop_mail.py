"""Read the selected mailbox's Vinted code using the desktop BHMailer connection."""

import json
import re
import time
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, build_opener

from .actions.errors import HumanRequired


FIELDS = "$EMAIL$||$FROMEMAIL$||$TO$||$RECEIVED$||$TITLE$||$BODYTEXT$"
ENDPOINTS = {"https://bsh.bhdata.com:30015/bhmailer", "https://authhk.bhdata.com:30015/bhmailer"}
MAIL_ADDRESS = r"[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}"
CODE = re.compile(
    r"(?:Use this code to verify your email address on Vinted\s*:\s*|"
    r"(?:verification|security|confirmation) code\s*[:：]\s*)(\d{6})(?!\d)", re.I)


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _message_code(payload, email, sender, since):
    data = payload.get("data") or {}
    stamp = data.get("time")
    if payload.get("code") != 0 or not isinstance(stamp, (int, float)):
        return None
    received = stamp / 1000 if stamp > 10_000_000_000 else stamp
    if not since < received <= time.time() + 60:
        return None
    parts = (data.get("result") or "").split("||", 5)
    if len(parts) != 6:
        return None
    mailbox, source, recipients, _, title, body = parts
    if mailbox.strip().casefold() != email or set(re.findall(MAIL_ADDRESS, source.casefold())) != {sender}:
        return None
    if email not in re.findall(MAIL_ADDRESS, recipients.casefold()):
        return None
    if not re.search(r"verify your email|verification code|confirmation code|security code|email verification", title, re.I):
        return None
    found = set(CODE.findall(re.sub(r"[\u200b-\u200f\ufeff]", "", body)))
    return next(iter(found)) if len(found) == 1 else None


def desktop_code(config, email, sender, since):
    if not config or config.get("base") not in ENDPOINTS or not since:
        raise HumanRequired("Desktop mailbox connection or current verification request is unconfirmed",
                            page="Vinted email verification", options=["provide_fresh_mailbox_code"])
    opener = build_opener(_NoRedirect)
    account = email.strip().casefold()
    base = config["base"]
    job_id = None
    for wait in (0, 3, 6, 12, 20):
        time.sleep(wait)
        since_ms = int(max(since, time.time() - 600) * 1000)
        args = {"uid": config["uid"], "sign": config["sign"], "t": int(time.time() * 1000)}
        if job_id is None:
            operation = "checkMail"
            args.update(email=account, **{"from": sender}, sent=str(since_ms), fields=FIELDS, exmode="1")
        else:
            operation = "getResult"
            args["id"] = job_id
        try:
            with opener.open(f"{base}/{operation}?{urlencode(args)}", timeout=12) as response:
                payload = json.load(response)
                if payload.get("code") == 5:
                    if job_id is None and isinstance(payload.get("msg"), str) and payload["msg"]:
                        job_id = payload["msg"]
                    continue
                job_id = None
                result = _message_code(payload, account, sender, since_ms / 1000)
                if result:
                    return result
        except (OSError, ValueError):
            continue
    raise HumanRequired("No fresh, uniquely matching Vinted email code was available",
                        page="Vinted email verification", options=["provide_fresh_mailbox_code"])
