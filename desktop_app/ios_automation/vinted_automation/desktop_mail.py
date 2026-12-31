"""Read the selected mailbox's Vinted code using the desktop BHMailer connection."""

import json
import re
import time
from datetime import datetime
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, build_opener

from .actions.errors import HumanRequired
from .wda import WDAError

class MailboxQuotaExhausted(WDAError):
    """The authenticated service returned an explicit vendor quota failure."""
    def __init__(self,message,scope='unknown'):
        super().__init__(message)
        self.scope=scope if scope in {'ms_helper','http_api'} else 'unknown'


class NoFreshMailboxCode(HumanRequired):
    """The mailbox was queried, but no matching code arrived in the retry window."""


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
    if payload.get("code") != 0:
        return None
    parts = (data.get("result") or "").split("||", 5)
    if len(parts) != 6:
        return None
    mailbox, source, recipients, received_text, title, body = parts
    if isinstance(stamp, (int, float)):
        received = stamp / 1000 if stamp > 10_000_000_000 else stamp
    else:
        try:
            received = datetime.fromisoformat(received_text.strip()).timestamp()
        except ValueError:
            return None
    if not since < received <= time.time() + 60:
        return None
    if mailbox.strip().casefold() != email or set(re.findall(MAIL_ADDRESS, source.casefold())) != {sender}:
        return None
    if email not in re.findall(MAIL_ADDRESS, recipients.casefold()):
        return None
    if not re.search(r"verify your email|verification code|confirmation code|security code|email verification", title, re.I):
        return None
    body = re.sub(r"[\u200b-\u200f\ufeff]", "", body)
    found = set(CODE.findall(body))
    if not found and re.search(r"the code expires in \d+ minutes.*can only be used once", body, re.I | re.S):
        found = set(re.findall(r"(?<!\d)\d{6}(?!\d)", body))
    return next(iter(found)) if len(found) == 1 else None


def desktop_code(config, email, sender, since, fields=None):
    from .session_wait import wait_seconds
    if not config or config.get("base") not in ENDPOINTS or not since:
        raise HumanRequired("Desktop mailbox connection or current verification request is unconfirmed",
                            page="Vinted email verification", options=["provide_fresh_mailbox_code"])
    opener = build_opener(_NoRedirect)
    account = email.strip().casefold()
    base = config["base"]
    fields = fields or {}
    oauth = (fields.get("login_credentials") or "").strip()
    client_id = re.search(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", oauth, re.I)
    credentials = {"pass": fields.get("shop_email_password"),
                   "tfakey": fields.get("two_factor_auth"),
                   "proofemail": fields.get("recovery_email")}
    if oauth.startswith("M.C") or len(oauth) >= 120:
        credentials["refreshtoken"] = re.sub(r"----+$", "", re.sub(
            r"----+" + re.escape(client_id.group()) + r"$", "", oauth)) if client_id else oauth
        if client_id:
            credentials["clientid"] = client_id.group()
    # checkMail searches BHMailer's indexed messages. Outlook may have delivered
    # the code while that index is still stale, so request a mailbox sync first.
    def call(operation, args):
        params = {"uid": config["uid"], "sign": config["sign"],
                  "t": int(time.time() * 1000), **args}
        with opener.open(f"{base}/{operation}?{urlencode(params)}", timeout=12) as response:
            return json.load(response)

    def sync_mailbox():
        try:
            receive = call("mailReceive", {"email": account})
            if receive.get("code") == 5 and receive.get("msg"):
                receive_id = receive["msg"]
                for _ in range(4):
                    wait_seconds(2)
                    receive = call("getResult", {"id": receive_id})
                    if receive.get("code") != 5:
                        break
        except (OSError, ValueError):
            # An existing indexed message can still be read after a sync timeout.
            pass

    job_id = None
    for wait in (0, 10, 20, 40, 80, 120):
        wait_seconds(wait)
        since_ms = int(max(since, time.time() - 600) * 1000)
        args = {}
        if job_id is None:
            sync_mailbox()
            operation = "checkMail"
            args.update(email=account, **{"from": sender}, sent=str(since_ms), fields=FIELDS,
                        exmode="1", **{key: value for key, value in credentials.items() if value})
        else:
            operation = "getResult"
            args["id"] = job_id
        try:
            payload = call(operation, args)
            if payload.get("code") == 5:
                if job_id is None and isinstance(payload.get("msg"), str) and payload["msg"]:
                    job_id = payload["msg"]
                continue
            if payload.get("code") not in (0, 7):
                raise HumanRequired("BHMailer could not read the selected Outlook mailbox",
                                    page="Vinted email verification",
                                    options=["review_bhmailer_account_status"])
            job_id = None
            result = _message_code(payload, account, sender, since_ms / 1000)
            if result:
                return result
        except (OSError, ValueError):
            continue
    raise NoFreshMailboxCode("No fresh, uniquely matching Vinted email code was available",
                             page="Vinted email verification", options=["provide_fresh_mailbox_code"])
