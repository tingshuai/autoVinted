"""Bind an iOS task's existing account read/write points to its desktop account."""

from contextvars import ContextVar
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import time

from .credentials import TestAccount
from .desktop_store import DesktopReviewRequired, DesktopStore, _dpapi


@dataclass
class AccountBinding:
    store: DesktopStore
    country: str
    account_id: int
    action: str
    mailbox: dict | None = None
    vinted_sender: str | None = None
    verification_requested_at: float | None = None

    @property
    def slot(self):
        # Keep the existing action's positive workbook-row validation intact.
        return self.account_id + 2

    def read(self):
        return self.store.account(self.account_id, self.country)

    def registration_credential(self):
        row = self.read()
        fields = row["fields"]
        return TestAccount(row["email"], fields.get("shop_email_password", ""), "Desktop account",
                           datetime.max.replace(tzinfo=timezone.utc), fields.get("recovery_email", ""),
                           fields.get("two_factor_auth", ""), self.slot)

    def checkpoint_path(self, slot: int):
        self.require_slot(slot)
        return (self.store.path.parent / "checkpoints" / self.action /
                f"account-{self.account_id}.json")

    def require_slot(self, slot):
        if slot != self.slot:
            raise DesktopReviewRequired("任务账号与选中的桌面账号不一致")

    def mark_submitted(self):
        if self.verification_requested_at is None:
            self.verification_requested_at = time.time()
        with self.store.connection(write=True) as db:
            db.execute("""UPDATE accounts SET registration_state='review',shop_status='待复核'
                          WHERE id=? AND country=? AND registration_state='new'""",
                       (self.account_id, self.country))

    def record_submission(self):
        occurred = datetime.now(timezone.utc).isoformat(timespec="seconds")
        with self.store.connection(write=True) as db:
            db.execute("""UPDATE accounts SET registration_ui_submitted_at=?
                          WHERE id=? AND country=? AND registration_state='review'
                          AND registration_ui_submitted_at IS NULL""",
                       (occurred, self.account_id, self.country))

    def read_code(self, email):
        from .desktop_mail import desktop_code
        if email and email.strip().casefold() == self.read()["email"]:
            return desktop_code(self.mailbox, email, self.vinted_sender, self.verification_requested_at)
        raise DesktopReviewRequired("验证码邮箱和当前桌面账号不匹配")

    def update(self, slot, *, store_name, store_password, expected_store_password,
               device_number, expected_device_number):
        self.require_slot(slot)
        label = f"账号 {self.account_id}"
        result = {"verified": True}
        with self.store.connection(write=True) as db:
            row = db.execute("SELECT * FROM accounts WHERE id=? AND country=?",
                             (self.account_id, self.country)).fetchone()
            if row is None:
                raise DesktopReviewRequired("写回时找不到已绑定的桌面账号")
            if store_name is not None:
                if row["shop_name"] not in (None, store_name):
                    raise DesktopReviewRequired("桌面账号已记录不同的店铺名")
                db.execute("""UPDATE accounts SET shop_name=?,shop_status='已注册',
                              registration_state='confirmed' WHERE id=?""", (store_name, self.account_id))
                if row["registration_state"] != "confirmed":
                    now = int(time.time())
                    db.executemany("INSERT INTO public_reviews(account_id,username,due_at) VALUES (?,?,?)",
                                   [(self.account_id, store_name, now + minutes * 60) for minutes in (1, 5, 30, 60)])
                result["store_name_cell"] = f"{label} 店铺名"
            if store_password is not None:
                credentials = json.loads(_dpapi(row["credentials"], decrypt=True))
                if credentials.get("shop_password", "") != expected_store_password:
                    raise DesktopReviewRequired("桌面账号的店铺密码已发生变化")
                credentials["shop_password"] = store_password
                db.execute("UPDATE accounts SET credentials=? WHERE id=?",
                           (_dpapi(json.dumps(credentials).encode()), self.account_id))
                result["password_cell"] = f"{label} 店铺密码"
            if device_number is not None:
                if (row["device_number"] or "") != expected_device_number:
                    raise DesktopReviewRequired("桌面账号的 AD/手机编号已发生变化")
                if db.execute("SELECT 1 FROM accounts WHERE device_number=? AND id<>?",
                              (device_number, self.account_id)).fetchone():
                    raise DesktopReviewRequired("AD/手机编号已分配给其他账号")
                db.execute("UPDATE accounts SET device_number=? WHERE id=?", (device_number, self.account_id))
                result["device_number_cell"] = f"{label} AD/手机编号"
        return result

    def password_rows(self, resources):
        """Return the account and preceding assigned numbers through the action's row interface."""
        account = self.read()
        column = resources.tencent_device_number_column
        with self.store.connection() as db:
            previous = db.execute("""SELECT id,device_number FROM accounts WHERE country=? AND id<?
                                     AND device_number IS NOT NULL ORDER BY id DESC LIMIT 1""",
                                  (self.country, self.account_id)).fetchone()
        rows = {
            resources.tencent_first_data_row - 1: {column: resources.tencent_device_number_field},
            self.slot: {column: account["device_number"] or "",
                        resources.tencent_store_name_column: account["shop_name"] or "",
                        resources.tencent_store_password_column: account["fields"].get("shop_password", "")},
        }
        if previous:
            rows[previous["id"] + 2] = {column: previous["device_number"]}
        return rows


active_account: ContextVar[AccountBinding | None] = ContextVar("desktop_account", default=None)


def mark_registration_attempt():
    if binding := active_account.get():
        binding.mark_submitted()


def record_registration_submission():
    if binding := active_account.get():
        binding.record_submission()
