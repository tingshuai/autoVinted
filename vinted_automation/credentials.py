"""Read a user-authorized temporary account from the local, ignored 0600 file."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path


class CredentialError(RuntimeError):
    pass


@dataclass(frozen=True)
class TestAccount:
    email: str
    password: str
    display_name: str
    expires_at: datetime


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
