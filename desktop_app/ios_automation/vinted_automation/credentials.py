"""Read a user-authorized temporary account from the local, ignored 0600 file."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
import subprocess


class CredentialError(RuntimeError):
    pass


@dataclass(frozen=True)
class TestAccount:
    email: str
    password: str
    display_name: str
    expires_at: datetime
    recovery_email: str = ""
    totp_secret: str = ""
    sheet_row: int | None = None


def _cells(line: str) -> list[str]:
    return [cell.strip() for cell in line.strip().strip("|").split("|")]


def load_temporary_account(index: int = 1, path: Path | None = None) -> TestAccount:
    path = path or Path(__file__).resolve().parents[1] / "docs/temporary-google-test-accounts.md"
    try:
        mode = os.stat(path).st_mode & 0o777
        if mode != 0o600:
            raise CredentialError("Temporary account file must have mode 0600")
        modified = datetime.fromtimestamp(path.stat().st_mtime, tz=timezone.utc)
        expires_at = modified + timedelta(hours=24)
        if datetime.now(timezone.utc) >= expires_at:
            raise CredentialError("Temporary account file has passed its 24-hour validity window")
        lines = path.read_text().splitlines()
    except OSError as exc:
        raise CredentialError("Temporary account file is unavailable") from exc
    table = [_cells(line) for line in lines if line.lstrip().startswith("|")]
    table = [row for row in table if not all(set(cell) <= {"-", ":"} for cell in row)]
    if len(table) < 2:
        raise CredentialError("Temporary account table is missing")
    headers = [cell.lower() for cell in table[0]]

    def column(*terms):
        return next((i for i, header in enumerate(headers) if any(term in header for term in terms)), None)

    email_col = column("email", "邮箱", "账号", "账户")
    password_col = column("password", "密码")
    name_col = column("name", "姓名", "名称")
    if None in (email_col, password_col, name_col):
        raise CredentialError("Temporary account table must label email, password, and name columns")
    rows = table[1:]
    if index < 1 or index > len(rows):
        raise CredentialError("Requested temporary account index does not exist")
    row = rows[index - 1]
    if max(email_col, password_col, name_col) >= len(row):
        raise CredentialError("Temporary account row is incomplete")
    values = [row[email_col], row[password_col], row[name_col]]
    if any(not value for value in values):
        raise CredentialError("Temporary account row contains an empty field")
    return TestAccount(*values, expires_at=expires_at)


def load_preliminary_google_account() -> TestAccount:
    """Load the documented preliminary-test credential without exposing it."""
    email = os.environ.get("VINTED_PRELIMINARY_GOOGLE_EMAIL", "")
    service = "初步测试Google账号"
    try:
        result = subprocess.run(
            ["security", "find-generic-password", "-s", service, "-w"],
            capture_output=True, text=True, timeout=15, check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CredentialError("Preliminary Google credential could not be read from Keychain") from exc
    if result.returncode != 0 or not result.stdout.strip():
        raise CredentialError("Preliminary Google credential is unavailable in Keychain")
    password = result.stdout.rstrip("\r\n")
    return TestAccount(email=email, password=password,
                       display_name="Preliminary test account",
                       expires_at=datetime.max.replace(tzinfo=timezone.utc))


def load_registration_account_from_local_workbook(index: int = 1) -> TestAccount:
    """Read the nth eligible mailbox row (blank shop name and password) in memory."""
    from .actions.tencent_docs import read_registration_account

    record = read_registration_account(index)
    return TestAccount(email=record["email"], password=record["password"],
                       display_name="Local workbook registration row",
                       expires_at=datetime.max.replace(tzinfo=timezone.utc),
                       recovery_email=record["recovery_email"],
                       totp_secret=record["totp_secret"], sheet_row=record["row"])


def load_registration_account_from_local_workbook_row(row: int) -> TestAccount:
    """Load one explicit Task 3 row for resuming after its shop name was written."""
    from .actions.tencent_docs import _read_xlsx_sheet
    from .workflow_config import WorkflowResources

    resources = WorkflowResources()
    if row < resources.tencent_first_data_row:
        raise CredentialError("Explicit Task 3 workbook row is above the first data row")
    rows = _read_xlsx_sheet(Path(resources.tencent_local_workbook_path).expanduser(),
                            resources.tencent_sheet_name)
    columns = {
        "店铺名": resources.tencent_store_name_column,
        "店铺密码": resources.tencent_store_password_column,
        "店铺邮箱": resources.tencent_google_email_column,
        "店铺邮箱密码": resources.tencent_google_password_column,
        "辅助邮箱": resources.tencent_recovery_email_column,
        "2FA": resources.tencent_totp_column,
    }
    header_row = resources.tencent_first_data_row - 1
    if any(rows.get(header_row, {}).get(column, "").strip() != label
           for label, column in columns.items()):
        raise CredentialError("Configured local workbook headers differ from the expected mapping")
    values = rows.get(row, {})
    email = values.get(resources.tencent_google_email_column, "").strip()
    password = values.get(resources.tencent_google_password_column, "").strip()
    if not email or not password or "@" not in email:
        raise CredentialError("Explicit Task 3 workbook row has no usable Google account")
    if any(any(ord(char) < 32 for char in value) for value in (email, password)):
        raise CredentialError("Explicit Task 3 workbook row contains unsupported controls")
    return TestAccount(email=email, password=password, display_name="Local workbook registration row",
                       expires_at=datetime.max.replace(tzinfo=timezone.utc),
                       recovery_email=values.get(resources.tencent_recovery_email_column, "").strip(),
                       totp_secret=values.get(resources.tencent_totp_column, "").strip(), sheet_row=row)


def load_registration_account_from_tencent_docs(index: int = 1) -> TestAccount:
    """Backward-compatible alias; Task 3 reads only its configured local workbook."""
    return load_registration_account_from_local_workbook(index)
