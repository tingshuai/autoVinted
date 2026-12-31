"""Bind an iOS task's existing account read/write points to its desktop account."""

from contextvars import ContextVar
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import hashlib
import time
import os
from pathlib import Path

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
        account = self.read()
        if email and email.strip().casefold() == account["email"]:
            return desktop_code(self.mailbox, email, self.vinted_sender, self.code_requested_at(),
                                account["fields"])
        raise DesktopReviewRequired("验证码邮箱和当前桌面账号不匹配")

    def code_requested_at(self):
        if self.verification_requested_at is not None:
            return self.verification_requested_at
        account = self.read()
        submitted = account["email_code_requested_at"] or account["registration_ui_submitted_at"]
        return datetime.fromisoformat(submitted.replace("Z", "+00:00")).timestamp() if submitted else None

    def mark_code_resent(self):
        self.verification_requested_at = time.time()
        with self.store.connection(write=True) as db:
            db.execute("""UPDATE accounts SET email_code_requested_at=?
                          WHERE id=? AND country=? AND registration_state='review'""",
                       (datetime.fromtimestamp(self.verification_requested_at, timezone.utc).isoformat(),
                        self.account_id, self.country))

    def complete_at_phone_gate(self, slot, username):
        self.require_slot(slot)
        if not username or not username.strip():
            raise DesktopReviewRequired("手机号验证页缺少已绑定的店铺名检查点")
        with self.store.connection(write=True) as db:
            row = db.execute("SELECT * FROM accounts WHERE id=? AND country=?",
                             (self.account_id, self.country)).fetchone()
            if (row is None or row["registration_state"] != "review"
                    or not row["registration_ui_submitted_at"]
                    or row["shop_name"] not in (None, username)):
                raise DesktopReviewRequired("手机号验证页的账号状态与本次注册不一致")
            if db.execute("""SELECT 1 FROM accounts WHERE country=? AND id<>? AND shop_name=?""",
                          (self.country, self.account_id, username)).fetchone():
                raise DesktopReviewRequired("店铺名已关联到其他账号")
            db.execute("""UPDATE accounts SET shop_name=?,registration_state='confirmed',
                          shop_status='待验证手机号',email_verified_at=COALESCE(email_verified_at,?)
                          WHERE id=? AND country=?""",
                       (username, datetime.now(timezone.utc).isoformat(), self.account_id, self.country))
            self.store.schedule_wallet_reviews(db, self.account_id)
        return {"verified": True, "store_name_cell": f"账号 {self.account_id} 店铺名",
                "shop_status": "待验证手机号"}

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
                self.store.schedule_wallet_reviews(db, self.account_id)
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


class RemoteAccountBinding:
    """Use the bit desktop's request pipe for every business read and write.

    This adapter deliberately never opens the standalone iOS SQLite store.
    """

    def __init__(self, account_id: int, country: str, request):
        self.account_id = account_id
        self.country = country
        self.request = request
        self.mailbox = {'provider': 'shared-xinlan'}
        self.shared_mailbox = True
        self.prepared_task_id = None
        self.fresh_code_for_current_task = False
        self.verification_requested_at = None
        self.last_code_receipt = None
        self.action = 'vinted.google_register'

    @property
    def slot(self):
        # The workbook API needs a positive marker; this is an opaque marker
        # scoped to the selected account, not a workbook row derived from it.
        return self.account_id if self.account_id >= 3 else 1_000_000_000 + self.account_id

    def require_slot(self, slot):
        if slot != self.slot:
            raise DesktopReviewRequired('任务账号与选中的桌面账号不一致')

    def read(self):
        return self.request('account', {})

    def mark_existing_account(self, run_id, step_id):
        return self.request('existing-account', {'runId': run_id, 'stepId': step_id})

    def save_existing_login(self, run_id, step_id, username=None):
        return self.request('existing-login-verified', {'runId': run_id, 'stepId': step_id, 'username': username or ''})

    def registration_credential(self):
        row = self.read()
        fields = row['fields']
        return TestAccount(row['email'], fields.get('shop_email_password', ''), 'Desktop account',
                           datetime.max.replace(tzinfo=timezone.utc), fields.get('recovery_email', ''),
                           fields.get('two_factor_auth', ''), self.slot)

    def registration_password(self):
        result = self.request('new-registration-password', {})
        password = result.get('password') if isinstance(result, dict) else None
        if not isinstance(password, str) or not password:
            raise DesktopReviewRequired('无法为本次注册生成独立密码')
        return password

    def checkpoint_path(self, slot):
        self.require_slot(slot)
        root = Path(os.environ['AUTOVINTED_IOS_CHECKPOINT_DIR'])
        return root / self.country / f'account-{self.account_id}.json'

    def mark_submitted(self):
        # The desktop prepares the shared mailbox and records the request time
        # before this call returns and before the action clicks Continue.
        result = self.request('attempt', {})
        self.verification_requested_at = result['requested_at']
        self.fresh_code_for_current_task = True

    def record_submission(self):
        result = self.request('submission', {})
        self.verification_requested_at = result['requested_at']
        self.fresh_code_for_current_task = True

    def prepare_code(self):
        prepared = self.request('prepare-code', {})
        if not isinstance(prepared, dict) or not prepared.get('taskId'):
            raise DesktopReviewRequired('共享心蓝邮箱尚未准备完成')
        if self.prepared_task_id and self.prepared_task_id != prepared['taskId']:
            self.verification_requested_at = None
            self.fresh_code_for_current_task = False
        self.prepared_task_id = prepared['taskId']
        return prepared

    def code_requested_at(self):
        # A previous process's registration/request time does not establish a
        # fresh request on this task's selected shared profile.
        return self.verification_requested_at if self.fresh_code_for_current_task else None

    def read_code(self, email):
        if email.strip().casefold() != self.read()['email'].casefold():
            raise DesktopReviewRequired('验证码邮箱和当前桌面账号不匹配')
        if not self.fresh_code_for_current_task or not self.code_requested_at():
            raise DesktopReviewRequired('本次共享心蓝任务尚未请求新的验证码')
        result = self.request('code', {'email': email, 'requested_after': self.code_requested_at()})
        self.last_code_receipt = result.get('receipt')
        return result['code']

    def mark_code_resent(self):
        result = self.request('resent', {})
        self.verification_requested_at = result['requested_at']
        self.prepared_task_id = result['taskId']
        self.fresh_code_for_current_task = True

    def accepted_email_checkpoint(self, email):
        if email.strip().casefold() != self.read()['email'].casefold():
            raise DesktopReviewRequired('邮箱验证页与当前桌面账号不匹配')
        path = self.checkpoint_path(self.slot)
        try:
            checkpoint = json.loads(path.read_text(encoding='utf-8'))
        except (OSError, ValueError) as error:
            raise DesktopReviewRequired('缺少本次账号的用户名检查点') from error
        if checkpoint.get('row') != self.slot or checkpoint.get('account_sha256') != hashlib.sha256(
                email.strip().casefold().encode()).hexdigest():
            raise DesktopReviewRequired('用户名检查点与当前账号不匹配')
        username = checkpoint.get('username')
        if not isinstance(username, str) or not username.strip():
            raise DesktopReviewRequired('本次注册缺少已核实的用户名')
        return self.request('accepted', {'username': username.strip()})

    def complete_at_phone_gate(self, slot, username, *, proof=None):
        self.require_slot(slot)
        if not username or not username.strip():
            raise DesktopReviewRequired('手机号验证页缺少已绑定的店铺名检查点')
        result = self.request('complete', {'username': username, **({'proof': proof} if proof else {})})
        if not result or result.get('verified') is not True:
            raise DesktopReviewRequired('手机号关卡尚未与本账号本次取码和填码提交证据核实关联')
        return result

    def complete_verified_email(self, review):
        row = self.read()
        username = row.get('fields', {}).get('shop_name', '')
        proof = review.get('protected_settings_evidence') if isinstance(review, dict) else None
        if not username or not isinstance(proof, dict) or not review.get('selected_email_verified'):
            raise DesktopReviewRequired('缺少当前账号的受保护邮箱设置核实证据')
        result = self.request('verified-email', {'username': username, 'proof': proof})
        if not result or result.get('verified') is not True:
            raise DesktopReviewRequired('受保护邮箱设置证据尚未通过线上读回核实')
        return result

    def update(self, slot, *, store_name, store_password, expected_store_password,
               device_number, expected_device_number):
        self.require_slot(slot)
        if not store_name or store_password is not None or device_number is not None:
            raise DesktopReviewRequired('任务三只允许从已核实的 Vinted 主页写回店铺名')
        result = self.request('complete_home', {'username': store_name})
        if not result or result.get('verified') is not True:
            raise DesktopReviewRequired('主页跳转不足以确认邮箱验证，需核实受保护账号设置')
        return result
