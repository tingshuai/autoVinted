"""Local business data and transactional queue for the Windows iOS desktop app."""

from contextlib import contextmanager
from calendar import monthrange
from datetime import datetime, timedelta, timezone
import ctypes
from ctypes import wintypes
import hashlib
import json
from pathlib import Path
import sqlite3
from uuid import uuid4

from .actions.appeal_receipt import body_digest, inbox_conversation, parse_official_notice_time


APPEAL_ACTIONS = {"vinted.appeal_open", "vinted.appeal_receipt"}
PHONE_ACTIONS = {
    "vinted.reinstall", "environment.refresh", "vinted.google_register",
    "vinted.safari_register", "vinted.password_number", "vinted.account_review",
} | APPEAL_ACTIONS
ACCOUNT_ACTIONS = PHONE_ACTIONS - {"vinted.reinstall", "environment.refresh"}
DEVICE_SELECTION_ACTIONS = {"vinted.reinstall", "vinted.password_number", "vinted.account_review"} | APPEAL_ACTIONS
REGISTRATION_ACTIONS = {"vinted.google_register", "vinted.safari_register"}
NETWORK_ACTIONS = REGISTRATION_ACTIONS | {"environment.refresh"}
TERMINAL = {"passed", "failed", "blocked", "cancelled"}
PRIVATE_FIELDS = {"shop_email_password", "shop_password", "two_factor_auth", "login_credentials", "recovery_email"}
ACCOUNT_COPY_FIELDS = PRIVATE_FIELDS | {"shop_email", "shop_verification_phone", "email_verification_phone"}
ACCOUNT_HISTORY_PAGE = 24
PUBLIC_REVIEW_LEASE_SECONDS = 180
PUBLIC_REVIEW_RETRY_SECONDS = (900, 1800)
_REVIEW_TARGET_MATCHES = """r.username=a.shop_name AND (
    r.policy='legacy' OR (r.policy IN ('wallet-day3','wallet-month1') AND r.submitted_at=a.registration_ui_submitted_at
      AND a.registration_state='confirmed'
      AND (json_extract(a.fields,'$.payment_method')='MangoPay'
        OR (r.policy='wallet-day3' AND json_extract(a.fields,'$.payment_method')='VintedPay')))
)"""
_JOB_CAN_SHOW_EVIDENCE = """(
    j.status IN ('blocked','failed') OR (
        j.status='passed' AND j.action='vinted.google_register' AND j.detail='已到达 Vinted 邮箱验证页（初步验收）'
    ) OR (
        j.status='passed' AND j.action='vinted.account_review' AND EXISTS (
            SELECT 1 FROM mobile_reviews m WHERE m.run_id=j.recorder_id
            AND m.account_id=j.account_id AND m.account_status='已封禁'
        )
    )
)"""


def _refresh_check(result):
    status, at = result.get("status"), result.get("at")
    if status in ("pending", "verified", "not-sent", "inspected") and type(at) is int and 0 < at <= 253402300799:
        return {"status": status, "at": at}
    return None


class DesktopReviewRequired(ValueError):
    """Business data requires explicit review before another external action."""


class _DataBlob(ctypes.Structure):
    _fields_ = [("size", wintypes.DWORD), ("data", ctypes.POINTER(ctypes.c_ubyte))]


def _dpapi(data: bytes, *, decrypt: bool = False) -> bytes:
    buffer = ctypes.create_string_buffer(data)
    source = _DataBlob(len(data), ctypes.cast(buffer, ctypes.POINTER(ctypes.c_ubyte)))
    result = _DataBlob()
    crypt = ctypes.WinDLL("crypt32", use_last_error=True)
    operation = crypt.CryptUnprotectData if decrypt else crypt.CryptProtectData
    operation.argtypes = [ctypes.POINTER(_DataBlob), ctypes.c_void_p, ctypes.c_void_p,
                          ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(_DataBlob)]
    operation.restype = wintypes.BOOL
    if not operation(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(result)):
        raise OSError(ctypes.get_last_error(), "Windows could not access the iOS application's protected data")
    release = ctypes.WinDLL("kernel32").LocalFree
    release.argtypes = [ctypes.c_void_p]
    release.restype = ctypes.c_void_p
    try:
        return ctypes.string_at(result.data, result.size)
    finally:
        release(result.data)


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


SCHEMA = """
CREATE TABLE IF NOT EXISTS imports (
    id INTEGER PRIMARY KEY, country TEXT NOT NULL, filename TEXT NOT NULL,
    digest TEXT NOT NULL, original BLOB NOT NULL, created_at TEXT NOT NULL,
    UNIQUE(country, digest)
);
CREATE TABLE IF NOT EXISTS accounts (
    id INTEGER PRIMARY KEY, country TEXT NOT NULL, email TEXT NOT NULL COLLATE NOCASE,
    import_id INTEGER NOT NULL REFERENCES imports(id), source_row INTEGER NOT NULL,
    fields TEXT NOT NULL, credentials BLOB NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
    shop_name TEXT, device_number TEXT UNIQUE, registration_state TEXT NOT NULL DEFAULT 'new',
    shop_status TEXT NOT NULL DEFAULT '未注册', xinlan_group TEXT, review_result TEXT,
    registration_ui_submitted_at TEXT, email_code_requested_at TEXT, email_verified_at TEXT,
    UNIQUE(country, email)
);
CREATE TABLE IF NOT EXISTS deleted_account_ids (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), highest_id INTEGER NOT NULL
);
INSERT OR IGNORE INTO deleted_account_ids(singleton,highest_id) VALUES(1,0);
CREATE TABLE IF NOT EXISTS xinlan_receipts (
    account_id INTEGER NOT NULL REFERENCES accounts(id), scope TEXT NOT NULL,
    inventory_confirmed INTEGER NOT NULL, group_name TEXT, checked_at TEXT NOT NULL,
    PRIMARY KEY(account_id,scope)
);
CREATE TABLE IF NOT EXISTS refresh_links (
    id TEXT PRIMARY KEY, country TEXT NOT NULL, label TEXT NOT NULL,
    selector TEXT NOT NULL UNIQUE, cooldown_seconds INTEGER NOT NULL,
    ready_after INTEGER NOT NULL DEFAULT 0, result TEXT, refresh_url TEXT, socks5 TEXT, encrypted_url TEXT
);
CREATE TABLE IF NOT EXISTS refresh_status_revisions (
    scope TEXT PRIMARY KEY, revision INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS appeal_cases (
    id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id),
    country TEXT NOT NULL, conversation TEXT NOT NULL, body_digest TEXT NOT NULL,
    opened_at TEXT, handoff_device TEXT, handoff_job_id TEXT,
    official_notice_at TEXT, official_notice_shop TEXT, official_notice_recorder_id TEXT,
    verified_at TEXT, recorder_id TEXT, UNIQUE(country,conversation)
);
CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY, country TEXT NOT NULL, action TEXT NOT NULL,
    account_id INTEGER REFERENCES accounts(id), device TEXT, link_id TEXT REFERENCES refresh_links(id),
    status TEXT NOT NULL, created_at TEXT NOT NULL, started_at TEXT, ended_at TEXT,
    recorder_id TEXT, detail TEXT, execution_tracked INTEGER NOT NULL DEFAULT 0,
    appeal_case_id INTEGER REFERENCES appeal_cases(id), review_candidate TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS active_account ON jobs(account_id) WHERE status = 'running';
CREATE UNIQUE INDEX IF NOT EXISTS active_device ON jobs(device) WHERE status = 'running';
CREATE UNIQUE INDEX IF NOT EXISTS active_link ON jobs(link_id) WHERE status = 'running';
CREATE INDEX IF NOT EXISTS jobs_account_history ON jobs(country,account_id);
CREATE TABLE IF NOT EXISTS public_reviews (
    id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id),
    username TEXT NOT NULL, due_at INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'pending',
    result TEXT, policy TEXT NOT NULL DEFAULT 'legacy', submitted_at TEXT,
    lease_until INTEGER, lease_token TEXT, retry_at INTEGER, attempts INTEGER NOT NULL DEFAULT 0,
    UNIQUE(account_id,username,due_at)
);
CREATE INDEX IF NOT EXISTS public_reviews_due ON public_reviews(state,due_at);
CREATE TABLE IF NOT EXISTS public_review_checks (
    id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id),
    username TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('manual','scheduled')),
    checked_at TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('visible','not-found','unverified')), reason TEXT
);
CREATE INDEX IF NOT EXISTS public_review_checks_subject ON public_review_checks(account_id,username,id);
CREATE TABLE IF NOT EXISTS mobile_reviews (
    id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id),
    run_id TEXT NOT NULL UNIQUE, checked_at TEXT NOT NULL,
    account_status TEXT, payment_method TEXT
);
CREATE INDEX IF NOT EXISTS mobile_reviews_account ON mobile_reviews(account_id,id);
"""


class DesktopStore:
    def __init__(self, path: Path):
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True)
        with self.connection() as db:
            db.execute("PRAGMA journal_mode = WAL")
            db.executescript(SCHEMA)
        with self.connection(write=True) as db:
            fields = {row["name"] for row in db.execute("PRAGMA table_info(refresh_links)")}
            if "assigned_device" in fields:
                db.execute("ALTER TABLE refresh_links DROP COLUMN assigned_device")
            if "encrypted_url" not in fields:
                db.execute("ALTER TABLE refresh_links ADD COLUMN encrypted_url TEXT")
            if "refresh_url" not in fields:
                db.execute("ALTER TABLE refresh_links ADD COLUMN refresh_url TEXT")
            if "socks5" not in fields:
                db.execute("ALTER TABLE refresh_links ADD COLUMN socks5 TEXT")
            fields = {row["name"] for row in db.execute("PRAGMA table_info(jobs)")}
            if "execution_tracked" not in fields:
                db.execute("ALTER TABLE jobs ADD COLUMN execution_tracked INTEGER NOT NULL DEFAULT 0")
            if "appeal_case_id" not in fields:
                db.execute("ALTER TABLE jobs ADD COLUMN appeal_case_id INTEGER REFERENCES appeal_cases(id)")
            if "review_candidate" not in fields:
                db.execute("ALTER TABLE jobs ADD COLUMN review_candidate TEXT")
            fields = {row["name"] for row in db.execute("PRAGMA table_info(accounts)")}
            if "registration_ui_submitted_at" not in fields:
                db.execute("ALTER TABLE accounts ADD COLUMN registration_ui_submitted_at TEXT")
            if "email_code_requested_at" not in fields:
                db.execute("ALTER TABLE accounts ADD COLUMN email_code_requested_at TEXT")
            if "email_verified_at" not in fields:
                db.execute("ALTER TABLE accounts ADD COLUMN email_verified_at TEXT")
            fields = {row["name"] for row in db.execute("PRAGMA table_info(appeal_cases)")}
            if "opened_at" not in fields:
                db.execute("ALTER TABLE appeal_cases ADD COLUMN opened_at TEXT")
            if "handoff_device" not in fields:
                db.execute("ALTER TABLE appeal_cases ADD COLUMN handoff_device TEXT")
            if "handoff_job_id" not in fields:
                db.execute("ALTER TABLE appeal_cases ADD COLUMN handoff_job_id TEXT")
            for column in ("official_notice_at", "official_notice_shop", "official_notice_recorder_id"):
                if column not in fields:
                    db.execute(f"ALTER TABLE appeal_cases ADD COLUMN {column} TEXT")
            db.execute("CREATE UNIQUE INDEX IF NOT EXISTS active_appeal_handoff ON appeal_cases(handoff_device)")
            self._migrate_public_review_plan(db)

    @staticmethod
    def _migrate_public_review_plan(db):
        fields = {row["name"] for row in db.execute("PRAGMA table_info(public_reviews)")}
        if "policy" in fields:
            return
        for column, definition in {
            "policy": "TEXT NOT NULL DEFAULT 'legacy'", "submitted_at": "TEXT", "lease_until": "INTEGER",
            "lease_token": "TEXT", "retry_at": "INTEGER", "attempts": "INTEGER NOT NULL DEFAULT 0",
        }.items():
            db.execute(f"ALTER TABLE public_reviews ADD COLUMN {column} {definition}")
        db.execute("UPDATE public_reviews SET state='cancelled' WHERE state='pending'")
        for row in db.execute("""SELECT id FROM accounts WHERE registration_state='confirmed' AND shop_name IS NOT NULL
                                  AND registration_ui_submitted_at IS NOT NULL
                                  AND json_extract(fields,'$.payment_method') IN ('MangoPay','VintedPay')""").fetchall():
            DesktopStore.schedule_wallet_reviews(db, row["id"])

    @staticmethod
    def schedule_wallet_reviews(db, account_id):
        account = db.execute("""SELECT shop_name,registration_state,registration_ui_submitted_at,
                               json_extract(fields,'$.payment_method') AS provider FROM accounts WHERE id=?""",
                             (account_id,)).fetchone()
        shop, state, anchor, provider = account
        plan = []
        if shop and state == "confirmed" and anchor and provider in {"MangoPay", "VintedPay"}:
            try:
                submitted = datetime.fromisoformat(anchor)
                if submitted.utcoffset() is not None:
                    submitted = submitted.astimezone(timezone.utc)
                    plan.append(("wallet-day3", int((submitted + timedelta(days=3)).timestamp())))
                    if provider == "MangoPay":
                        month, year = (1, submitted.year + 1) if submitted.month == 12 else (submitted.month + 1, submitted.year)
                        day = min(submitted.day, monthrange(year, month)[1])
                        due = submitted.replace(year=year, month=month, day=day)
                        plan.append(("wallet-month1", int(due.timestamp())))
            except (ValueError, OverflowError):
                plan.clear()
        db.execute("""UPDATE public_reviews SET state='cancelled',lease_token=NULL,lease_until=NULL,retry_at=NULL
                      WHERE account_id=? AND state IN ('pending','running') AND policy<>'legacy'
                      AND (submitted_at IS NOT ? OR username IS NOT ? OR policy NOT IN
                           (SELECT value FROM json_each(?)))""",
                   (account_id, anchor, shop, json.dumps([policy for policy, _ in plan])))
        db.executemany("""INSERT INTO public_reviews(account_id,username,due_at,policy,submitted_at)
                          VALUES (?,?,?,?,?) ON CONFLICT(account_id,username,due_at) DO UPDATE
                          SET state='pending',policy=excluded.policy,submitted_at=excluded.submitted_at,
                              lease_token=NULL,lease_until=NULL,retry_at=NULL,attempts=0
                          WHERE public_reviews.state='cancelled' AND public_reviews.result IS NULL""",
                       [(account_id, shop, due, policy, anchor) for policy, due in plan])

    @contextmanager
    def connection(self, *, write=False):
        db = sqlite3.connect(self.path, timeout=10)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys = ON")
        try:
            if write:
                db.execute("BEGIN IMMEDIATE")
            yield db
            db.commit()
        except BaseException:
            db.rollback()
            raise
        finally:
            db.close()

    def archive(self, country, filename, original: bytes, rows):
        digest = hashlib.sha256(original).hexdigest()
        with self.connection(write=True) as db:
            batch = db.execute("SELECT id FROM imports WHERE country=? AND digest=?",
                               (country, digest)).fetchone()
            if batch:
                return {"importId": batch["id"], "added": 0, "skipped": len(rows), "ids": []}
            existing = {row["email"].casefold() for row in db.execute(
                "SELECT email FROM accounts WHERE country=?", (country,))}
            pending = []
            for row in rows:
                email = row["fields"]["shop_email"].strip().casefold()
                if email not in existing:
                    existing.add(email)
                    pending.append((email, row))
            if not pending:
                return {"importId": None, "added": 0, "skipped": len(rows), "ids": []}
            batch_id = db.execute(
                "INSERT INTO imports(country,filename,digest,original,created_at) VALUES (?,?,?,?,?)",
                (country, filename, digest, _dpapi(original), _now())).lastrowid
            ids = []
            highest_id, = db.execute("""SELECT MAX(COALESCE((SELECT MAX(id) FROM accounts),0),highest_id)
                                        FROM deleted_account_ids WHERE singleton=1""").fetchone()
            for account_id, (email, row) in enumerate(pending, highest_id + 1):
                values = {key: value for key, value in row["fields"].items() if value is not None}
                secrets = {key: values.pop(key) for key in PRIVATE_FIELDS if key in values}
                db.execute(
                    "INSERT INTO accounts(id,country,email,import_id,source_row,fields,credentials) VALUES (?,?,?,?,?,?,?)",
                    (account_id, country, email, batch_id, row["row"], json.dumps(values), _dpapi(json.dumps(secrets).encode())))
                ids.append(account_id)
            return {"importId": batch_id, "added": len(ids), "skipped": len(rows) - len(ids), "ids": ids}

    def account(self, account_id, country):
        with self.connection() as db:
            row = db.execute("""SELECT a.*,i.filename FROM accounts a JOIN imports i ON i.id=a.import_id
                                WHERE a.id=? AND a.country=?""", (account_id, country)).fetchone()
        if row is None:
            raise DesktopReviewRequired("找不到该国家下选中的邮箱账号")
        return self._private_account(row)

    def account_copy_options(self, country, account_id):
        account = self.account(account_id, country)
        details = {key: account[key] for key in ("id", "email", "filename", "shop_name", "device_number", "shop_status")}
        details["copy_fields"] = [key for key in sorted(ACCOUNT_COPY_FIELDS) if self._copyable_account_value(account, key)]
        return details

    def account_copy_value(self, country, account_id, field):
        if not isinstance(field, str) or field not in ACCOUNT_COPY_FIELDS:
            raise DesktopReviewRequired("此账号字段不可复制")
        value = self._copyable_account_value(self.account(account_id, country), field)
        if value is None:
            raise DesktopReviewRequired("此账号字段暂无内容")
        return value

    def account_history(self, country, account_id, before=None):
        if before is not None and (
            not isinstance(before, list) or len(before) != 3
            or type(before[0]) not in (int, float) or not 0 <= before[0] <= 6000000
            or before[1] not in ("public", "mobile", "task")
            or not isinstance(before[2], str) or len(before[2]) != 20 or not before[2].isascii() or not before[2].isdigit()
        ):
            raise DesktopReviewRequired("复查记录分页位置无效")
        with self.connection() as db:
            account = db.execute("SELECT id,email FROM accounts WHERE country=? AND id=?",
                                 (country, account_id)).fetchone()
            if account is None:
                raise DesktopReviewRequired("找不到该国家下选中的邮箱账号")
            rows = [dict(row) for row in db.execute(f"""
                WITH account_events(kind,event_id,happened_at,state,source,username,summary,
                                    action,payment_method,job_id,recorder_id,can_show_evidence) AS (
                  SELECT 'public',printf('%020d',c.id),c.checked_at,c.state,c.source,c.username,c.reason,
                         NULL,NULL,NULL,NULL,0
                    FROM public_review_checks c WHERE c.account_id=:account
                  UNION ALL
                  SELECT 'mobile',printf('%020d',m.id),m.checked_at,m.account_status,NULL,NULL,NULL,
                         'vinted.account_review',m.payment_method,j.id,m.run_id,COALESCE({_JOB_CAN_SHOW_EVIDENCE},0)
                    FROM mobile_reviews m LEFT JOIN jobs j ON j.id=(
                         SELECT candidate.id FROM jobs candidate WHERE candidate.account_id=:account
                         AND candidate.country=:country AND candidate.recorder_id=m.run_id
                         AND candidate.action='vinted.account_review' ORDER BY candidate.rowid DESC LIMIT 1)
                    WHERE m.account_id=:account
                  UNION ALL
                  SELECT 'task',printf('%020d',j.rowid),COALESCE(j.ended_at,j.started_at,j.created_at),
                         j.status,NULL,NULL,j.detail,j.action,NULL,j.id,j.recorder_id,{_JOB_CAN_SHOW_EVIDENCE}
                    FROM jobs j WHERE j.country=:country AND j.account_id=:account
                      AND j.status IN ('passed','blocked','failed','cancelled')
                      AND NOT (j.status='passed' AND j.action='vinted.account_review' AND EXISTS (
                         SELECT 1 FROM mobile_reviews m WHERE m.account_id=:account AND m.run_id=j.recorder_id))
                ), ordered AS (
                  SELECT *,COALESCE(julianday(happened_at),0) AS sort_time FROM account_events
                )
                SELECT * FROM ordered WHERE :time IS NULL OR (sort_time,kind,event_id)<(:time,:kind,:event)
                ORDER BY sort_time DESC,kind DESC,event_id DESC LIMIT :limit
            """, dict(zip(("time", "kind", "event"), before or (None, None, None)),
                      account=account_id, country=country, limit=ACCOUNT_HISTORY_PAGE + 1))]
        entries = rows[:ACCOUNT_HISTORY_PAGE]
        next_page = None
        if len(rows) > ACCOUNT_HISTORY_PAGE:
            last = entries[-1]
            next_page = [last["sort_time"], last["kind"], last["event_id"]]
        for entry in entries:
            entry.pop("sort_time")
        return {"account": dict(account), "entries": entries, "next": next_page}

    @staticmethod
    def _copyable_account_value(account, field):
        value = account["fields"].get(field)
        if field == "shop_email" and not value:
            value = account["email"]
        return value if isinstance(value, str) and value.strip() else None

    @staticmethod
    def _private_account(row):
        data = dict(row)
        data["fields"] = {**json.loads(data["fields"]),
                          **json.loads(_dpapi(data.pop("credentials"), decrypt=True))}
        return data

    def xinlan_accounts(self, country, ids):
        with self.connection() as db:
            rows = db.execute("""SELECT a.id,a.email,a.fields,a.credentials,i.filename
                                 FROM accounts a JOIN imports i ON i.id=a.import_id
                                 WHERE a.country=? AND a.enabled=1 AND a.id IN (SELECT value FROM json_each(?))
                                 ORDER BY a.id""", (country, json.dumps(ids))).fetchall()
        if len(rows) != len(set(ids)):
            raise DesktopReviewRequired("有账号在此国家下不存在或已停用")
        return [self._private_account(row) for row in rows]

    def snapshot(self, country, xinlan_scope=None):
        with self.connection() as db:
            accounts = [dict(row) for row in db.execute(
                f"""SELECT a.id,a.email,a.enabled,a.import_id,a.shop_name,a.device_number,a.registration_state,
                          a.shop_status,CASE WHEN ? IS NULL THEN a.xinlan_group ELSE x.group_name END AS xinlan_group,
                          COALESCE(x.inventory_confirmed,0) AS xinlan_inventory_confirmed,
                          a.review_result,a.fields,i.filename,i.created_at,
                          a.registration_ui_submitted_at,
                          (SELECT MAX(opened_at) FROM appeal_cases
                           WHERE account_id=a.id AND country=a.country) AS appeal_opened_at,
                          (SELECT handoff_job_id FROM appeal_cases WHERE account_id=a.id AND country=a.country
                           AND handoff_device IS NOT NULL LIMIT 1) AS appeal_handoff_job_id,
                          (SELECT verified_at FROM appeal_cases WHERE account_id=a.id AND country=a.country
                           AND verified_at IS NOT NULL ORDER BY verified_at DESC LIMIT 1) AS appeal_receipt_at,
                          (SELECT json_object('state',c.state,'checkedAt',c.checked_at,'source',c.source,'reason',c.reason)
                           FROM public_review_checks c WHERE c.account_id=a.id AND c.username=a.shop_name
                           ORDER BY c.id DESC LIMIT 1) AS latest_public_check,
                          (SELECT MIN(COALESCE(r.retry_at,r.due_at)) FROM public_reviews r
                           WHERE r.account_id=a.id AND a.enabled=1 AND r.policy<>'legacy'
                           AND r.state IN ('pending','running') AND {_REVIEW_TARGET_MATCHES}) AS next_public_review_at,
                          (SELECT checked_at FROM mobile_reviews WHERE account_id=a.id
                           ORDER BY id DESC LIMIT 1) AS mobile_reviewed_at,
                          (SELECT MIN(c.official_notice_at) FROM appeal_cases c
                           WHERE c.account_id=a.id AND c.country=a.country AND c.official_notice_shop=a.shop_name
                             AND c.official_notice_recorder_id IS NOT NULL) AS official_ban_notice_at,
                          (SELECT checked_at FROM mobile_reviews WHERE account_id=a.id AND account_status='已封禁'
                           ORDER BY id LIMIT 1) AS first_ban_detected_at
                   FROM accounts a JOIN imports i ON i.id=a.import_id
                   LEFT JOIN xinlan_receipts x ON x.account_id=a.id AND x.scope=?
                   WHERE a.country=? ORDER BY a.id DESC""",
                (xinlan_scope, xinlan_scope, country))]
            for row in accounts:
                fields = json.loads(row.pop("fields"))
                row["payment_method"] = fields.get("payment_method")
                row["xinlan_inventory_confirmed"] = bool(row["xinlan_inventory_confirmed"])
                if previous := row["review_result"]:
                    reviewed_name = json.loads(previous).get("username")
                    if reviewed_name and reviewed_name != row["shop_name"]:
                        row["review_result"] = None
                if row["latest_public_check"]:
                    row["latest_public_check"] = json.loads(row["latest_public_check"])
            jobs = [dict(row) for row in db.execute(
                f"""SELECT id,action,account_id,status,started_at,ended_at,recorder_id,detail,device,link_id,
                           {_JOB_CAN_SHOW_EVIDENCE} AS can_show_evidence
                    FROM jobs j WHERE country=? ORDER BY rowid DESC LIMIT 250""", (country,))]
            links = [dict(row) for row in db.execute(
                """SELECT l.id,l.label,l.ready_after,l.cooldown_seconds,l.result,j.device,j.id AS job_id,
                          (l.refresh_url IS NOT NULL AND l.socks5 IS NOT NULL) AS configured,
                          (j.id IS NULL AND COALESCE(json_extract(l.result,'$.status')='pending',0)) AS pending_verification
                   FROM refresh_links l LEFT JOIN jobs j ON j.link_id=l.id AND j.status='running'
                   WHERE l.country=? ORDER BY l.rowid""", (country,))]
            for link in links:
                link["configured"] = bool(link["configured"])
                link["pending_verification"] = bool(link["pending_verification"])
                if check := _refresh_check(json.loads(link["result"] or "{}")):
                    link["lastCheck"] = check
            imports = [dict(row) for row in db.execute(
                """SELECT i.id,i.filename,i.created_at,count(a.id) AS count
                   FROM imports i LEFT JOIN accounts a ON a.import_id=i.id
                   WHERE i.country=? GROUP BY i.id ORDER BY i.id DESC""", (country,))]
        return {"accounts": accounts, "jobs": jobs, "links": links, "imports": imports}

    def set_enabled(self, country, account_id, enabled):
        with self.connection(write=True) as db:
            changed = db.execute("UPDATE accounts SET enabled=? WHERE country=? AND id=?",
                                 (enabled, country, account_id)).rowcount
            if changed and enabled:
                self.schedule_wallet_reviews(db, account_id)

    def delete_account(self, country, account_id):
        with self.connection(write=True) as db:
            if db.execute("SELECT id FROM accounts WHERE id=? AND country=?", (account_id, country)).fetchone() is None:
                raise DesktopReviewRequired("找不到该国家下选中的邮箱账号")
            busy, = db.execute("""SELECT EXISTS(SELECT 1 FROM jobs WHERE account_id=? AND status='running')
                                    OR EXISTS(SELECT 1 FROM appeal_cases WHERE account_id=? AND handoff_device IS NOT NULL)
                                    OR EXISTS(SELECT 1 FROM public_reviews WHERE account_id=? AND state='running' AND lease_until>?)""",
                               (account_id, account_id, account_id, int(datetime.now(timezone.utc).timestamp()))).fetchone()
            if busy:
                raise DesktopReviewRequired("此账号仍有正在执行的任务或手动申诉，请先结束后再删除")
            db.execute("""UPDATE jobs SET status='cancelled',ended_at=?,detail=?
                          WHERE account_id=? AND status='queued'""", (_now(), "账号已删除", account_id))
            db.execute("UPDATE jobs SET account_id=NULL,appeal_case_id=NULL WHERE account_id=?", (account_id,))
            for table in ("appeal_cases", "public_reviews", "public_review_checks", "mobile_reviews", "xinlan_receipts"):
                db.execute(f"DELETE FROM {table} WHERE account_id=?", (account_id,))
            db.execute("UPDATE deleted_account_ids SET highest_id=MAX(highest_id,?) WHERE singleton=1", (account_id,))
            db.execute("DELETE FROM accounts WHERE id=? AND country=?", (account_id, country))

    def pending_xinlan_batch(self, country, import_id, scope):
        with self.connection() as db:
            rows = db.execute("""SELECT a.id FROM accounts a
                                 LEFT JOIN xinlan_receipts x ON x.account_id=a.id AND x.scope=?
                                 WHERE a.country=? AND a.import_id=? AND a.enabled=1
                                 AND (x.group_name IS NULL OR x.inventory_confirmed=0) ORDER BY a.id""",
                              (scope, country, import_id))
            return [row["id"] for row in rows]

    def record_xinlan_inventory(self, country, scope, ids, verified_ids):
        account_ids = set(ids)
        confirmed = set(verified_ids)
        if not confirmed <= account_ids:
            raise DesktopReviewRequired("心蓝读回的账号与本次范围不一致")
        with self.connection(write=True) as db:
            matching = {row["id"] for row in db.execute("""SELECT id FROM accounts WHERE country=? AND enabled=1
                                                          AND id IN (SELECT value FROM json_each(?))""",
                                                       (country, json.dumps(list(account_ids))))}
            if matching != account_ids:
                raise DesktopReviewRequired("本次心蓝同步的账号已变化")
            now = _now()
            db.executemany("""INSERT INTO xinlan_receipts(account_id,scope,inventory_confirmed,checked_at)
                              VALUES (?,?,?,?) ON CONFLICT(account_id,scope) DO UPDATE SET
                              inventory_confirmed=excluded.inventory_confirmed,group_name=NULL,
                              checked_at=excluded.checked_at""",
                           [(identity, scope, int(identity in confirmed), now) for identity in account_ids])

    def record_xinlan_group(self, country, scope, ids, group):
        account_ids = set(ids)
        with self.connection(write=True) as db:
            changed = db.execute("""UPDATE xinlan_receipts SET group_name=?,checked_at=? WHERE scope=?
                                    AND inventory_confirmed=1 AND account_id IN (
                                        SELECT id FROM accounts WHERE country=? AND enabled=1
                                        AND id IN (SELECT value FROM json_each(?))
                                    )""", (group, _now(), scope, country, json.dumps(list(account_ids)))).rowcount
            if changed != len(account_ids):
                raise DesktopReviewRequired("心蓝归组回执与本次已核实账号不一致")

    @staticmethod
    def _validate_refresh_configuration(label, cooldown):
        if not isinstance(label, str) or not label.strip() or len(label) > 80 or type(cooldown) is not int or not 0 <= cooldown <= 86400:
            raise DesktopReviewRequired("刷新链接名称或冷却时间无效")

    def add_link(self, country, label, selector, cooldown, refresh_url=None, socks5=None):
        if not isinstance(selector, str) or len(selector) != 64 or any(char not in "0123456789abcdef" for char in selector):
            raise DesktopReviewRequired("请填写有效的授权刷新链接")
        self._validate_refresh_configuration(label, cooldown)
        with self.connection(write=True) as db:
            if db.execute("SELECT 1 FROM refresh_links WHERE selector=?", (selector,)).fetchone():
                raise DesktopReviewRequired("该刷新链接已保存在系统配置")
            db.execute("""INSERT INTO refresh_links(id,country,label,selector,cooldown_seconds,refresh_url,socks5)
                          VALUES (?,?,?,?,?,?,?)""", (str(uuid4()), country, label.strip(), selector, cooldown, refresh_url, socks5))

    def saved_network_pair(self, country, link_id):
        with self.connection() as db:
            row = db.execute("SELECT refresh_url,socks5 FROM refresh_links WHERE id=? AND country=?",
                             (link_id, country)).fetchone()
        if row is None:
            raise DesktopReviewRequired("找不到该国家下选中的网络配置")
        return dict(row)

    def legacy_refresh_urls(self):
        with self.connection() as db:
            return [dict(row) for row in db.execute("""SELECT id,encrypted_url FROM refresh_links
                WHERE encrypted_url IS NOT NULL AND refresh_url IS NULL""")]

    def migrate_refresh_url(self, link_id, encrypted_url, refresh_url):
        with self.connection(write=True) as db:
            db.execute("""UPDATE refresh_links SET refresh_url=?,encrypted_url=NULL
                          WHERE id=? AND encrypted_url=? AND refresh_url IS NULL""",
                       (refresh_url, link_id, encrypted_url))

    @staticmethod
    def _link_for_configuration(db, country, link_id):
        row = db.execute("""SELECT ready_after, json_extract(result,'$.status') AS result_status,
                                   EXISTS(SELECT 1 FROM jobs WHERE link_id=l.id AND status IN ('queued','running')) AS busy
                            FROM refresh_links l WHERE id=? AND country=?""", (link_id, country)).fetchone()
        if row is None:
            raise DesktopReviewRequired("找不到该国家下选中的刷新链接")
        if row["busy"] or row["result_status"] == "pending":
            raise DesktopReviewRequired("请先结束该链接的任务并核实刷新状态")
        return row

    def update_link(self, country, link_id, label, cooldown, *, selector=None, refresh_url=None, socks5=None):
        self._validate_refresh_configuration(label, cooldown)
        with self.connection(write=True) as db:
            self._link_for_configuration(db, country, link_id)
            if selector is not None and db.execute("SELECT 1 FROM refresh_links WHERE selector=? AND id<>?",
                                                   (selector, link_id)).fetchone():
                raise DesktopReviewRequired("该刷新链接已保存在系统配置")
            db.execute("""UPDATE refresh_links SET label=?,cooldown_seconds=?,selector=COALESCE(?,selector),
                          refresh_url=COALESCE(?,refresh_url),socks5=COALESCE(?,socks5),
                          encrypted_url=CASE WHEN ? IS NULL THEN encrypted_url ELSE NULL END
                          WHERE id=? AND country=?""",
                       (label.strip(), cooldown, selector, refresh_url, socks5, refresh_url, link_id, country))

    def remove_link(self, country, link_id, now):
        with self.connection(write=True) as db:
            row = self._link_for_configuration(db, country, link_id)
            if row["ready_after"] > now:
                raise DesktopReviewRequired("此链接仍在冷却，请冷却结束后再移除")
            db.execute("UPDATE jobs SET link_id=NULL WHERE link_id=?", (link_id,))
            db.execute("DELETE FROM refresh_links WHERE id=? AND country=?", (link_id, country))

    def enqueue(self, country, action, ids, device=None, link_id=None, review_candidate=None):
        if action in APPEAL_ACTIONS:
            raise DesktopReviewRequired("请从封禁账号的申诉任务入口填写官方通知链接")
        if action not in PHONE_ACTIONS or (action in ACCOUNT_ACTIONS) != bool(ids):
            raise DesktopReviewRequired("所选任务与账号范围不匹配")
        if action == "vinted.account_review" and (country != "GB" or len(ids) != 1):
            raise DesktopReviewRequired("App 账号复查当前支持单个英国站账号")
        if review_candidate is not None:
            if (action != "vinted.account_review" or not isinstance(review_candidate, str) or
                    not 1 <= len(review_candidate.strip()) <= 100 or
                    any(char.isspace() for char in review_candidate.strip())):
                raise DesktopReviewRequired("请输入 iPhone 个人主页显示的待核实店铺名")
            review_candidate = review_candidate.strip()
        if action in DEVICE_SELECTION_ACTIONS or (action in NETWORK_ACTIONS and device is not None):
            if not isinstance(device, str) or len(device) != 24 or any(char not in "0123456789abcdef" for char in device):
                raise DesktopReviewRequired("请选择要执行本任务的 iPhone")
        elif device is not None:
            raise DesktopReviewRequired("该任务不支持指定设备")
        if link_id is not None and action not in NETWORK_ACTIONS:
            raise DesktopReviewRequired("该任务不使用刷新链接")
        added = []
        with self.connection(write=True) as db:
            if link_id is not None:
                link = db.execute("SELECT id FROM refresh_links WHERE id=? AND country=?",
                                  (link_id, country)).fetchone()
                if link is None:
                    raise DesktopReviewRequired("请选择当前国家系统配置中的刷新链接")
            for account_id in dict.fromkeys(ids or [None]):
                if account_id is not None:
                    row = db.execute("SELECT * FROM accounts WHERE id=? AND country=?",
                                     (account_id, country)).fetchone()
                    if row is None or not row["enabled"]:
                        raise DesktopReviewRequired("有账号不存在或已停用")
                    resumable = (action == "vinted.google_register"
                                 and row["registration_state"] == "review"
                                 and row["registration_ui_submitted_at"] is not None
                                 and row["shop_name"] is None)
                    if action in REGISTRATION_ACTIONS and row["registration_state"] != "new" and not resumable:
                        raise DesktopReviewRequired("有账号已登记注册或需要复核提交结果")
                    recovering_identity = (action == "vinted.account_review" and row["registration_state"] == "review"
                                           and not row["shop_name"] and bool(review_candidate))
                    if review_candidate and not recovering_identity:
                        raise DesktopReviewRequired("此账号不需要重新核实店铺名")
                    if action in {"vinted.password_number", "vinted.account_review"} and not row["shop_name"] and not recovering_identity:
                        raise DesktopReviewRequired("此任务需要已核实的店铺名")
                reinstall_device = device if action == "vinted.reinstall" else None
                if db.execute("""SELECT id FROM jobs WHERE action=? AND account_id IS ?
                                 AND (country=? OR ? IS NOT NULL) AND (? IS NULL OR device=?)
                                 AND (? IS NULL OR link_id=?) AND status IN ('queued','running')""",
                              (action, account_id, country, reinstall_device, reinstall_device,
                               reinstall_device, link_id, link_id)).fetchone():
                    continue
                job = str(uuid4())
                db.execute("""INSERT INTO jobs(id,country,action,account_id,device,link_id,status,created_at,review_candidate)
                              VALUES (?,?,?,?,?,?,'queued',?,?)""",
                           (job, country, action, account_id, device, link_id, _now(), review_candidate))
                added.append(job)
        return added

    def enqueue_appeal_receipt(self, country, account_id, device, notice_url, body):
        return self._enqueue_appeal(country, account_id, device, notice_url, "vinted.appeal_receipt", body)

    def enqueue_appeal_open(self, country, account_id, device, notice_url):
        return self._enqueue_appeal(country, account_id, device, notice_url, "vinted.appeal_open")

    def _enqueue_appeal(self, country, account_id, device, notice_url, action, body=""):
        if country != "GB":
            raise DesktopReviewRequired("官方申诉任务当前支持英国站")
        if not isinstance(device, str) or len(device) != 24 or any(char not in "0123456789abcdef" for char in device):
            raise DesktopReviewRequired("请选择要执行本任务的 iPhone")
        try:
            conversation = inbox_conversation(notice_url)
            digest = body_digest(body) if action == "vinted.appeal_receipt" else ""
        except (TypeError, ValueError) as exc:
            raise DesktopReviewRequired(str(exc)) from None
        with self.connection(write=True) as db:
            account = db.execute("""SELECT id FROM accounts a WHERE a.id=? AND a.country=? AND a.enabled=1
                                 AND a.shop_name IS NOT NULL AND a.shop_status='已封禁'
                                 AND EXISTS(SELECT 1 FROM mobile_reviews m WHERE m.account_id=a.id AND m.account_status='已封禁')""",
                                 (account_id, country)).fetchone()
            if account is None:
                raise DesktopReviewRequired("请先通过 App 账号复查确认此店铺已封禁")
            case = db.execute("SELECT * FROM appeal_cases WHERE country=? AND conversation=?",
                              (country, conversation)).fetchone()
            if case and case["account_id"] != account_id:
                raise DesktopReviewRequired("这条官方通知已绑定另一店铺")
            if case and case["verified_at"]:
                raise DesktopReviewRequired("这条官方通知的回执已经核实")
            hold = db.execute("""SELECT id,handoff_device FROM appeal_cases WHERE account_id=?
                                 AND handoff_device IS NOT NULL""", (account_id,)).fetchone()
            if hold and (action != "vinted.appeal_receipt" or case is None or hold["id"] != case["id"]
                         or hold["handoff_device"] != device):
                raise DesktopReviewRequired("该店铺正在 iPhone 上处理申诉，请先结束手动处理")
            if db.execute("""SELECT 1 FROM jobs WHERE account_id=? AND action IN ('vinted.appeal_open','vinted.appeal_receipt')
                             AND status IN ('queued','running')""", (account_id,)).fetchone():
                return []
            if case is None:
                case_id = db.execute("""INSERT INTO appeal_cases(account_id,country,conversation,body_digest)
                                       VALUES (?,?,?,?)""", (account_id, country, conversation, digest)).lastrowid
            else:
                case_id = case["id"]
                if digest:
                    db.execute("UPDATE appeal_cases SET body_digest=? WHERE id=?", (digest, case_id))
            job_id = str(uuid4())
            db.execute("""INSERT INTO jobs(id,country,action,account_id,device,status,created_at,appeal_case_id)
                          VALUES (?,?,?,?,?,'queued',?,?)""",
                       (job_id, country, action, account_id, device, _now(), case_id))
        return [job_id]

    def claim(self, devices, now, *, configured_refresh_only=False):
        with self.connection(write=True) as db:
            busy = list(db.execute("SELECT device,account_id,action FROM jobs WHERE status='running'"))
            free = [device for device in devices if not any(row["device"] == device for row in busy)]
            if not free:
                return None
            holds = list(db.execute("SELECT id,account_id,handoff_device FROM appeal_cases WHERE handoff_device IS NOT NULL"))
            for job in db.execute("SELECT * FROM jobs WHERE status='queued' ORDER BY rowid").fetchall():
                handoff = next((row for row in holds if job["action"] == "vinted.appeal_receipt"
                                and job["appeal_case_id"] == row["id"] and job["device"] == row["handoff_device"]), None)
                if handoff is None and any(row["account_id"] == job["account_id"] for row in holds):
                    continue
                available = [device for device in free if not any(
                    row["handoff_device"] == device and row != handoff for row in holds)]
                if job["action"] in DEVICE_SELECTION_ACTIONS and job["device"] is None:
                    db.execute("UPDATE jobs SET status='blocked',ended_at=?,detail=? WHERE id=?",
                               (_now(), "此任务未指定目标 iPhone，请选择设备后重新加入队列", job["id"]))
                    continue
                if not available or job["device"] is not None and job["device"] not in available:
                    continue
                if configured_refresh_only and len(devices) > 1 and job["action"] in NETWORK_ACTIONS and job["device"] is None:
                    continue
                account_id = job["account_id"]
                if account_id is not None:
                    if any(row["account_id"] == account_id for row in busy):
                        continue
                    account = db.execute("""SELECT enabled,registration_state,registration_ui_submitted_at,shop_name
                                            FROM accounts WHERE id=?""",
                                         (account_id,)).fetchone()
                    resumable = (job["action"] == "vinted.google_register"
                                 and account["registration_state"] == "review"
                                 and account["registration_ui_submitted_at"] is not None
                                 and account["shop_name"] is None)
                    if not account["enabled"] or (job["action"] in REGISTRATION_ACTIONS
                                                   and account["registration_state"] != "new" and not resumable):
                        db.execute("UPDATE jobs SET status='cancelled',ended_at=?,detail=? WHERE id=?",
                                   (_now(), "账号已停用或需要复核注册状态", job["id"]))
                        continue
                link = None
                target = job["device"] or available[0]
                if job["action"] == "vinted.password_number" and any(
                        row["action"] == "vinted.password_number" for row in busy):
                    continue
                if job["action"] in NETWORK_ACTIONS:
                    cooldown_limit = now if job["action"] == "environment.refresh" else 2**62
                    link = db.execute("""SELECT * FROM refresh_links l WHERE country=? AND ready_after<=?
                                          AND (? IS NULL OR l.id=?)
                                          AND (NOT ? OR (l.refresh_url IS NOT NULL AND l.socks5 IS NOT NULL))
                                          AND COALESCE(json_extract(l.result,'$.status'),'')<>'pending'
                                          AND NOT EXISTS (SELECT 1 FROM jobs WHERE link_id=l.id AND status='running')
                                          ORDER BY l.rowid LIMIT 1""", (job["country"], cooldown_limit,
                                                                         job["link_id"], job["link_id"], configured_refresh_only)).fetchone()
                    if link is None:
                        continue
                db.execute("""UPDATE jobs SET status='running',device=?,link_id=?,started_at=?,execution_tracked=1
                              WHERE id=?""",
                           (target, link["id"] if link else None, _now(), job["id"]))
                if handoff:
                    db.execute("UPDATE appeal_cases SET handoff_device=NULL,handoff_job_id=NULL WHERE id=?",
                               (handoff["id"],))
                return dict(job) | {"device": target, "link": dict(link) if link else None}
        return None

    def tracked_running_jobs(self):
        with self.connection() as db:
            return [row["id"] for row in db.execute("SELECT id FROM jobs WHERE status='running' AND execution_tracked=1")]

    def tracked_running_job(self, job_id):
        with self.connection() as db:
            return db.execute("""SELECT recorder_id FROM jobs WHERE id=? AND status='running' AND execution_tracked=1""",
                              (job_id,)).fetchone()

    def claimed_job(self, country, job_id):
        with self.connection() as db:
            job = db.execute("SELECT * FROM jobs WHERE id=? AND country=? AND status='running'",
                             (job_id, country)).fetchone()
            if job is None or not job["device"]:
                raise DesktopReviewRequired("该任务已无运行中的 iPhone 分配")
            link = None
            if job["action"] in NETWORK_ACTIONS:
                link = db.execute("SELECT * FROM refresh_links WHERE id=? AND country=?",
                                  (job["link_id"], country)).fetchone()
                if link is None:
                    raise DesktopReviewRequired("任务的 iPhone 与刷新链接不再匹配")
        return dict(job) | {"link": dict(link) if link else None}

    def bind_recorder(self, job_id, run_id):
        with self.connection(write=True) as db:
            db.execute("UPDATE jobs SET recorder_id=? WHERE id=? AND status='running'", (run_id, job_id))

    def appeal_receipt_subject(self, country, job_id):
        with self.connection() as db:
            row = db.execute("""SELECT c.conversation,c.body_digest,a.shop_name FROM jobs j JOIN appeal_cases c ON c.id=j.appeal_case_id
                                JOIN accounts a ON a.id=j.account_id
                                WHERE j.id=? AND j.country=? AND j.country=c.country AND j.country=a.country
                                AND c.account_id=a.id AND a.enabled=1 AND a.shop_status='已封禁' AND a.shop_name IS NOT NULL
                                AND j.action IN ('vinted.appeal_open','vinted.appeal_receipt')
                                AND j.status='running' AND c.verified_at IS NULL""",
                             (job_id, country)).fetchone()
        if row is None:
            raise DesktopReviewRequired("官方通知或店铺状态已变更")
        return dict(row)

    def record_appeal_receipt(self, country, job_id, run_id, shop_name, notice_at=None):
        return self._record_appeal_outcome(country, job_id, run_id, shop_name, "vinted.appeal_receipt", notice_at)

    def record_appeal_opened(self, country, job_id, run_id, shop_name, notice_at=None):
        return self._record_appeal_outcome(country, job_id, run_id, shop_name, "vinted.appeal_open", notice_at)

    def _record_appeal_outcome(self, country, job_id, run_id, shop_name, action, notice_at):
        timestamp = _now()
        official_time = parse_official_notice_time(notice_at)
        if action == "vinted.appeal_receipt":
            update, values = "verified_at=?,recorder_id=?", (timestamp, run_id)
        else:
            update = "opened_at=?,handoff_device=(SELECT device FROM jobs WHERE id=?),handoff_job_id=?"
            values = (timestamp, job_id, job_id)
        with self.connection(write=True) as db:
            changed = db.execute(f"""UPDATE appeal_cases SET {update}
                                    WHERE verified_at IS NULL AND country=? AND id=(
                                        SELECT j.appeal_case_id FROM jobs j JOIN accounts a ON a.id=j.account_id
                                        JOIN appeal_cases c ON c.id=j.appeal_case_id
                                        WHERE j.id=? AND j.country=? AND j.country=a.country AND j.country=c.country
                                        AND c.account_id=a.id AND a.enabled=1 AND a.shop_status='已封禁' AND a.shop_name=?
                                        AND j.action=? AND j.status='running' AND j.recorder_id=?)
                                    RETURNING id""",
                                 (*values, country, job_id, country, shop_name, action, run_id)).fetchone()
            if changed is None:
                raise DesktopReviewRequired("无法核对申诉通知所属的店铺和运行记录")
            if official_time:
                updated = db.execute("""UPDATE appeal_cases AS c
                              SET official_notice_at=:notice,official_notice_shop=:shop,official_notice_recorder_id=:run
                              WHERE id=:case AND official_notice_at IS NULL
                                AND julianday(:notice)<=julianday(:now)
                                AND EXISTS (SELECT 1 FROM accounts a WHERE a.id=c.account_id
                                  AND (a.registration_ui_submitted_at IS NULL
                                       OR julianday(a.registration_ui_submitted_at)<=julianday(:notice)))
                                AND NOT EXISTS (SELECT 1 FROM mobile_reviews m WHERE m.account_id=c.account_id
                                  AND m.account_status='已封禁' AND julianday(m.checked_at)<julianday(:notice))""",
                           {"notice": official_time, "shop": shop_name, "run": run_id,
                            "case": changed["id"], "now": timestamp}).rowcount
                return updated == 1
        return False

    def release_appeal_handoff(self, country, job_id):
        with self.connection(write=True) as db:
            changed = db.execute("""UPDATE appeal_cases SET handoff_device=NULL,handoff_job_id=NULL
                                    WHERE country=? AND handoff_job_id=?""", (country, job_id)).rowcount
            if changed != 1:
                raise DesktopReviewRequired("此申诉已结束手动处理")

    def evidence_job_run(self, country, job_id):
        with self.connection() as db:
            row = db.execute(f"""SELECT recorder_id FROM jobs j WHERE id=? AND country=?
                                 AND {_JOB_CAN_SHOW_EVIDENCE}""",
                             (job_id, country)).fetchone()
        return row["recorder_id"] if row else None

    def mobile_review_identity(self, country, job_id, device):
        with self.connection() as db:
            row = db.execute("""SELECT COALESCE(a.shop_name,j.review_candidate) AS shop_name,a.email
                                FROM jobs j JOIN accounts a ON a.id=j.account_id
                                WHERE j.id=? AND j.country=? AND a.country=j.country AND a.enabled=1
                                AND j.device=? AND j.status='running' AND j.action='vinted.account_review'
                                AND (j.review_candidate IS NULL OR (a.shop_name IS NULL AND a.registration_state='review'))""",
                             (job_id, country, device)).fetchone()
        if row is None or not row["shop_name"]:
            raise DesktopReviewRequired("选中的复查任务缺少已核实的店铺名")
        return row["shop_name"], row["email"]

    def record_mobile_review(self, country, job_id, shop_name, run_id, status, payment, *, email_verified=False):
        if status not in {None, "待验证邮箱", "待验证手机号", "待验证身份ID", "已封禁"}:
            raise ValueError("Unknown Vinted account status")
        if payment not in {None, "MangoPay", "MongoPay", "VintedPay"}:
            raise ValueError("Unknown Vinted wallet provider")
        with self.connection(write=True) as db:
            row = db.execute("""SELECT a.id,a.fields,j.review_candidate FROM jobs j JOIN accounts a ON a.id=j.account_id
                                WHERE j.id=? AND j.country=? AND j.country=a.country AND a.enabled=1
                                AND COALESCE(a.shop_name,j.review_candidate)=?
                                AND (j.review_candidate IS NULL OR (a.shop_name IS NULL AND a.registration_state='review'))
                                AND j.recorder_id=? AND j.status='running'
                                AND j.action='vinted.account_review'""", (job_id, country, shop_name, run_id)).fetchone()
            if row is None:
                raise DesktopReviewRequired("店铺或任务绑定已变化，未保存复查结果")
            fields = json.loads(row["fields"])
            if row["review_candidate"]:
                if email_verified is not True:
                    raise DesktopReviewRequired("当前店铺的已验证邮箱与所选账号不一致")
                if db.execute("SELECT 1 FROM accounts WHERE country=? AND shop_name=? COLLATE NOCASE AND id<>?",
                              (country, shop_name, row["id"])).fetchone():
                    raise DesktopReviewRequired("店铺名已绑定当前站点的其他账号")
                db.execute("""UPDATE accounts SET shop_name=?,registration_state='confirmed',shop_status='已注册'
                              WHERE id=?""", (shop_name, row["id"]))
            if payment:
                fields["payment_method"] = payment
            db.execute("UPDATE accounts SET fields=?,shop_status=COALESCE(?,shop_status) WHERE id=?",
                       (json.dumps(fields, ensure_ascii=False), status, row["id"]))
            if payment or row["review_candidate"]:
                self.schedule_wallet_reviews(db, row["id"])
            db.execute("""INSERT INTO mobile_reviews(account_id,run_id,checked_at,account_status,payment_method)
                          VALUES (?,?,?,?,?)""", (row["id"], run_id, _now(), status, payment))

    def finish(self, job_id, status, detail):
        if status not in TERMINAL:
            raise ValueError("Invalid terminal status")
        with self.connection(write=True) as db:
            db.execute("UPDATE jobs SET status=?,detail=?,ended_at=? WHERE id=? AND status='running'",
                       (status, detail, _now(), job_id))

    def record_refresh_state(self, job_id, state, now, provider_cooldown):
        if state not in {"pending", "verified", "not-sent"}:
            raise ValueError("Invalid refresh state")
        with self.connection(write=True) as db:
            link = db.execute("""SELECT l.id,l.ready_after,l.cooldown_seconds,l.result
                                 FROM refresh_links l JOIN jobs j ON j.link_id=l.id AND j.country=l.country
                                 WHERE j.id=? AND j.action='environment.refresh' AND j.status='running'""",
                              (job_id,)).fetchone()
            if link is None:
                raise DesktopReviewRequired("刷新任务已失去链接占用")
            previous = json.loads(link["result"] or "{}")
            if state == "pending" and previous.get("status") == "pending":
                raise DesktopReviewRequired("上次刷新仍待核实")
            if state != "pending" and (previous.get("status"), previous.get("job")) != ("pending", job_id):
                raise DesktopReviewRequired("刷新结果与当前任务不匹配")
            cooldown = max(provider_cooldown, link["cooldown_seconds"] if state == "verified" else 0)
            ready_after = max(link["ready_after"], now + cooldown) if cooldown else link["ready_after"]
            db.execute("UPDATE refresh_links SET ready_after=?,result=? WHERE id=?",
                       (ready_after, json.dumps({"status": state, "job": job_id, "at": now}), link["id"]))

    def refresh_status_projection(self, scope, now):
        if not isinstance(scope, str) or len(scope) != 64 or any(char not in "0123456789abcdef" for char in scope):
            raise ValueError("Invalid status publisher")
        with self.connection(write=True) as db:
            revision, = db.execute("""INSERT INTO refresh_status_revisions(scope,revision) VALUES (?,1)
                                      ON CONFLICT(scope) DO UPDATE SET revision=revision+1 RETURNING revision""",
                                   (scope,)).fetchone()
            links = []
            for row in db.execute("""SELECT l.country,l.selector,l.ready_after,l.result,j.id AS active_job
                                     FROM refresh_links l LEFT JOIN jobs j ON j.link_id=l.id AND j.status='running'
                                     ORDER BY l.rowid"""):
                remaining = max(0, min(604800, row["ready_after"] - now))
                result = json.loads(row["result"] or "{}")
                if result.get("status") == "pending":
                    state = "pending"
                elif row["active_job"] is not None:
                    state = "busy"
                else:
                    state = "cooldown" if remaining else "available"
                opaque = hashlib.sha256(("ios-refresh-status-v1:" + row["selector"]).encode()).hexdigest()
                projected = {"id": opaque, "country": row["country"], "state": state,
                             "remainingSeconds": remaining if state == "cooldown" else 0}
                if check := _refresh_check(result):
                    projected["lastCheck"] = check
                links.append(projected)
        return {"revision": revision, "links": links}

    def refresh_link_for_review(self, country, link_id):
        with self.connection() as db:
            link = db.execute("""SELECT selector,result FROM refresh_links AS l WHERE id=? AND country=?
                                  AND json_extract(result,'$.status')='pending'
                                  AND NOT EXISTS (SELECT 1 FROM jobs WHERE link_id=l.id AND status='running')""",
                              (link_id, country)).fetchone()
        if link is None:
            raise DesktopReviewRequired("该刷新链接当前不可核实")
        return dict(link)

    def confirm_refresh_availability(self, country, link_id, pending_result, now, provider_cooldown):
        with self.connection(write=True) as db:
            result = json.dumps({"status": "inspected", "at": now, "job": json.loads(pending_result)["job"]})
            changed = db.execute("""UPDATE refresh_links AS l SET ready_after=MAX(ready_after,?),result=?
                                     WHERE id=? AND country=? AND result=?
                                     AND NOT EXISTS (SELECT 1 FROM jobs WHERE link_id=l.id AND status='running')""",
                                 (now + provider_cooldown, result, link_id, country, pending_result)).rowcount
            if changed != 1:
                raise DesktopReviewRequired("刷新链接状态已变化，请重新读取")

    def cancel_queued(self, country):
        with self.connection(write=True) as db:
            db.execute("UPDATE jobs SET status='cancelled',ended_at=? WHERE country=? AND status='queued'", (_now(), country))

    @staticmethod
    def _record_public_check(db, account_id, username, source, result):
        state = result["state"]
        if state not in {"visible", "not-found", "unverified"}:
            raise ValueError("Unknown public member search result")
        reason = None
        if state == "unverified":
            reason = str(result.get("reason") or "")[:180] or None
        timestamp = _now()
        db.execute("""INSERT INTO public_review_checks(account_id,username,source,checked_at,state,reason)
                      VALUES (?,?,?,?,?,?)""", (account_id, username, source, timestamp, state, reason))
        raw = json.dumps({"state": state, "checkedAt": timestamp, "username": username}, ensure_ascii=False)
        if state != "unverified":
            db.execute("UPDATE accounts SET review_result=? WHERE id=?", (raw, account_id))
        return raw

    def save_review(self, country, account_id, username, result):
        with self.connection(write=True) as db:
            row = db.execute("SELECT shop_name FROM accounts WHERE country=? AND id=?", (country, account_id)).fetchone()
            if not username or row is None or row["shop_name"] != username:
                raise DesktopReviewRequired("账号或店铺名已变更，请重新发起公开复查")
            self._record_public_check(db, account_id, username, "manual", result)

    def next_review(self, now):
        with self.connection(write=True) as db:
            db.execute("""UPDATE public_reviews SET state='pending',lease_token=NULL,lease_until=NULL
                          WHERE state='running' AND lease_until<=?""", (now,))
            row = db.execute(f"""SELECT r.id,a.id AS account_id,a.country,r.username
                                 FROM public_reviews r JOIN accounts a ON a.id=r.account_id
                                 WHERE r.state='pending' AND a.enabled=1 AND COALESCE(r.retry_at,r.due_at)<=?
                                 AND {_REVIEW_TARGET_MATCHES}
                                 AND NOT EXISTS (SELECT 1 FROM public_reviews active WHERE active.account_id=a.id
                                                 AND active.state='running')
                                 ORDER BY COALESCE(r.retry_at,r.due_at),r.id LIMIT 1""", (now,)).fetchone()
            if row is None:
                return None
            token = str(uuid4())
            db.execute("""UPDATE public_reviews SET state='running',lease_token=?,lease_until=?,attempts=attempts+1
                          WHERE id=?""", (token, now + PUBLIC_REVIEW_LEASE_SECONDS, row["id"]))
            return dict(row) | {"lease_token": token}

    def record_scheduled_review(self, review_id, lease_token, result, now):
        with self.connection(write=True) as db:
            row = db.execute(f"""SELECT r.account_id,r.username,r.policy,r.attempts,({_REVIEW_TARGET_MATCHES}) AS target_matches,
                                        a.enabled FROM public_reviews r JOIN accounts a ON a.id=r.account_id
                                 WHERE r.id=? AND r.state='running' AND r.lease_token=? AND r.lease_until>?""",
                             (review_id, lease_token, now)).fetchone()
            if row is None:
                return
            if not row["target_matches"]:
                db.execute("UPDATE public_reviews SET state='cancelled',lease_token=NULL,lease_until=NULL WHERE id=?", (review_id,))
                return
            if not row["enabled"]:
                db.execute("UPDATE public_reviews SET state='pending',lease_token=NULL,lease_until=NULL WHERE id=?", (review_id,))
                return
            raw = self._record_public_check(db, row["account_id"], row["username"], "scheduled", result)
            retry_at = None
            if result["state"] == "unverified" and row["policy"] != "legacy" and row["attempts"] <= len(PUBLIC_REVIEW_RETRY_SECONDS):
                retry_at = now + PUBLIC_REVIEW_RETRY_SECONDS[row["attempts"] - 1]
            db.execute("""UPDATE public_reviews SET state=?,result=?,retry_at=?,lease_token=NULL,lease_until=NULL
                          WHERE id=?""", ("pending" if retry_at else "done", raw, retry_at, review_id))
