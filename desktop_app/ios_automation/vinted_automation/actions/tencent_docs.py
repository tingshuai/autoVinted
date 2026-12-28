"""Fail-closed local workbook access for the independent registration action."""

from __future__ import annotations

import re
import posixpath
import os
import subprocess
import tempfile
import zipfile
from pathlib import Path
from xml.etree import ElementTree

from ..workflow_config import WorkflowResources


class TencentDocsReviewRequired(RuntimeError):
    """The target workbook/cells could not be proven safe to update."""


def increment_trailing_number(value: str) -> str:
    """Increment the final digit run while preserving its width and prefix."""
    match = re.fullmatch(r"(.*?)(\d+)", (value or "").strip())
    if not match:
        raise ValueError("AD/手机编号 must end in digits before it can be incremented")
    return f"{match.group(1)}{int(match.group(2)) + 1:0{len(match.group(2))}d}"


def _is_eligible_registration_row(*, store_name: str, store_password: str,
                                  email: str, password: str) -> bool:
    """Apply the registration-row rule shared with the sheet reader."""
    return (not store_name.strip() and not store_password.strip()
            and bool(email.strip()) and bool(password.strip()))


def _read_xlsx_sheet(path: Path, sheet_name: str) -> dict[int, dict[str, str]]:
    """Read cell values from a local XLSX without loading or executing workbook code."""
    if path.suffix.lower() != ".xlsx" or not path.is_file():
        raise TencentDocsReviewRequired("Configured local workbook is not an accessible .xlsx file")
    ns = {
        "main": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
        "rel": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
        "pkg": "http://schemas.openxmlformats.org/package/2006/relationships",
    }
    try:
        with zipfile.ZipFile(path) as archive:
            if sum(info.file_size for info in archive.infolist()) > 50 * 1024 * 1024:
                raise TencentDocsReviewRequired("Configured workbook exceeds the safe read limit")
            workbook = ElementTree.fromstring(archive.read("xl/workbook.xml"))
            sheet = next((node for node in workbook.findall("main:sheets/main:sheet", ns)
                          if node.get("name") == sheet_name), None)
            if sheet is None:
                raise TencentDocsReviewRequired("Configured local workbook has no matching worksheet")
            rel_id = sheet.get(f"{{{ns['rel']}}}id")
            relationships = ElementTree.fromstring(archive.read("xl/_rels/workbook.xml.rels"))
            rel_node = next((node for node in relationships.findall("pkg:Relationship", ns)
                             if node.get("Id") == rel_id), None)
            if rel_node is None or rel_node.get("TargetMode") == "External":
                raise TencentDocsReviewRequired("Configured workbook worksheet link is invalid")
            target = rel_node.get("Target", "")
            sheet_path = (target.lstrip("/") if target.startswith("/")
                          else posixpath.normpath(posixpath.join("xl", target)))
            if not sheet_path.startswith("xl/") or ".." in Path(sheet_path).parts:
                raise TencentDocsReviewRequired("Configured workbook worksheet path is invalid")
            shared_strings = []
            if "xl/sharedStrings.xml" in archive.namelist():
                shared_root = ElementTree.fromstring(archive.read("xl/sharedStrings.xml"))
                shared_strings = ["".join(text.text or "" for text in item.findall(".//main:t", ns))
                                  for item in shared_root.findall("main:si", ns)]
            worksheet = ElementTree.fromstring(archive.read(sheet_path))
    except TencentDocsReviewRequired:
        raise
    except (OSError, KeyError, ValueError, zipfile.BadZipFile, ElementTree.ParseError) as exc:
        raise TencentDocsReviewRequired("Configured local workbook could not be parsed safely") from exc

    cells: dict[int, dict[str, str]] = {}
    for cell in worksheet.findall(".//main:sheetData/main:row/main:c", ns):
        reference = cell.get("r", "")
        match = re.fullmatch(r"([A-Z]+)([1-9][0-9]*)", reference)
        if not match:
            continue
        column, row = match.group(1), int(match.group(2))
        value_node = cell.find("main:v", ns)
        if cell.get("t") == "inlineStr":
            value = "".join(text.text or "" for text in cell.findall(".//main:t", ns))
        elif value_node is None:
            value = ""
        elif cell.get("t") == "s":
            try:
                value = shared_strings[int(value_node.text or "")]
            except (ValueError, IndexError) as exc:
                raise TencentDocsReviewRequired("Configured workbook has an invalid shared-string reference") from exc
        else:
            value = value_node.text or ""
        cells.setdefault(row, {})[column] = value
    return cells


def _read_registration_account_from_xlsx(path: Path, account_index: int,
                                         resources: WorkflowResources) -> dict:
    rows = _read_xlsx_sheet(path, resources.tencent_sheet_name)
    first = resources.tencent_first_data_row
    columns = {
        "store_name": resources.tencent_store_name_column,
        "store_password": resources.tencent_store_password_column,
        "email": resources.tencent_google_email_column,
        "password": resources.tencent_google_password_column,
        "recovery_email": resources.tencent_recovery_email_column,
        "totp_secret": resources.tencent_totp_column,
    }
    headers = {
        "store_name": resources.tencent_store_name_field,
        "store_password": resources.tencent_store_password_field,
        "email": resources.tencent_google_email_field,
        "password": resources.tencent_google_password_field,
        "recovery_email": resources.tencent_recovery_email_field,
        "totp_secret": resources.tencent_totp_field,
    }
    header_row = first - 1
    if any(rows.get(header_row, {}).get(columns[key], "").strip() != expected
           for key, expected in headers.items()):
        raise TencentDocsReviewRequired("Configured local workbook headers differ from the expected mapping")
    eligible = []
    empty_rows = 0
    for row in range(first, 31):
        values = {key: rows.get(row, {}).get(column, "") for key, column in columns.items()}
        name = values["store_name"].strip()
        shop_password = values["store_password"].strip()
        email = values["email"].strip()
        mailbox_password = values["password"].strip()
        if not any((name, shop_password, email, mailbox_password)):
            empty_rows += 1
            if empty_rows >= 5:
                break
            continue
        empty_rows = 0
        if _is_eligible_registration_row(store_name=name, store_password=shop_password,
                                         email=email, password=mailbox_password):
            eligible.append((row, values))
    if len(eligible) < account_index:
        raise TencentDocsReviewRequired("No eligible local workbook account row was found")
    row, selected = eligible[account_index - 1]
    email = selected["email"].strip()
    password = selected["password"].strip()
    if not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email) or not password:
        raise TencentDocsReviewRequired("Selected local workbook account row is incomplete")
    if any(any(ord(char) < 32 for char in value)
           for key, value in selected.items() if key not in {"store_name", "store_password"}):
        raise TencentDocsReviewRequired("Selected local workbook row contains unsupported control characters")
    return {"row": row, "email": email, "password": password,
            "recovery_email": selected["recovery_email"].strip(),
            "totp_secret": selected["totp_secret"].strip()}


def _update_registration_record_xlsx(path: Path, row: int, *, store_name: str | None = None,
                                     store_password: str | None = None,
                                     expected_store_password: str | None = None,
                                     device_number: str | None = None,
                                     expected_device_number: str | None = None,
                                     resources: WorkflowResources) -> dict:
    """Write only explicitly selected Task 3/4 fields in the local workbook."""
    rows = _read_xlsx_sheet(path, resources.tencent_sheet_name)
    columns = {
        "store_name": resources.tencent_store_name_column,
        "store_password": resources.tencent_store_password_column,
        "email": resources.tencent_google_email_column,
        "password": resources.tencent_google_password_column,
        "recovery_email": resources.tencent_recovery_email_column,
        "totp_secret": resources.tencent_totp_column,
        "device_number": resources.tencent_device_number_column,
    }
    headers = {
        "store_name": resources.tencent_store_name_field,
        "store_password": resources.tencent_store_password_field,
        "email": resources.tencent_google_email_field,
        "password": resources.tencent_google_password_field,
        "recovery_email": resources.tencent_recovery_email_field,
        "totp_secret": resources.tencent_totp_field,
        "device_number": resources.tencent_device_number_field,
    }
    header_row = resources.tencent_first_data_row - 1
    required_headers = ("store_name", "store_password", "email", "password",
                        "recovery_email", "totp_secret")
    if device_number is not None:
        required_headers += ("device_number",)
    if any(rows.get(header_row, {}).get(columns[key], "").strip() != headers[key]
           for key in required_headers):
        raise TencentDocsReviewRequired("Configured local workbook headers differ from the expected mapping")
    if row < resources.tencent_first_data_row:
        raise TencentDocsReviewRequired("Selected local workbook row is above the first data row")
    values = rows.get(row, {})
    email = values.get(columns["email"], "").strip()
    mailbox_password = values.get(columns["password"], "").strip()
    if not email or not mailbox_password:
        raise TencentDocsReviewRequired("Selected local workbook row has no mailbox credentials")
    name_column = columns["store_name"]
    password_column = columns["store_password"]
    current_name = values.get(name_column, "").strip()
    current_password = values.get(password_column, "").strip()
    number_column = columns["device_number"]
    current_device_number = values.get(number_column, "").strip()
    if store_name is not None and current_name not in {"", store_name}:
        raise TencentDocsReviewRequired("Local workbook target cells contain conflicting values")
    if store_password is not None:
        allowed_passwords = {"", store_password}
        if expected_store_password is not None:
            allowed_passwords.add(expected_store_password)
        if current_password not in allowed_passwords:
            raise TencentDocsReviewRequired("Local workbook target password changed during Task 4")
    if device_number is not None:
        if expected_device_number is None:
            raise TencentDocsReviewRequired("Task 4 number update requires the verified previous value")
        if current_device_number not in {expected_device_number, device_number}:
            raise TencentDocsReviewRequired("Local workbook device-number cell changed during Task 4")
    if ((store_name is None or current_name == store_name)
            and (store_password is None or current_password == store_password)
            and (device_number is None or current_device_number == device_number)):
        os.chmod(path, 0o600)
        return {"row": row, "name_cell": f"{name_column}{row}",
                "password_cell": f"{password_column}{row}",
                "device_number_cell": f"{number_column}{row}", "verified": True,
                "already_applied": True}

    ns = {
        "main": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
        "rel": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
        "pkg": "http://schemas.openxmlformats.org/package/2006/relationships",
    }
    sheet_path = None
    try:
        with zipfile.ZipFile(path) as source:
            workbook = ElementTree.fromstring(source.read("xl/workbook.xml"))
            sheet = next((node for node in workbook.findall("main:sheets/main:sheet", ns)
                          if node.get("name") == resources.tencent_sheet_name), None)
            if sheet is None:
                raise TencentDocsReviewRequired("Configured local workbook has no matching worksheet")
            rel_id = sheet.get(f"{{{ns['rel']}}}id")
            relationships = ElementTree.fromstring(source.read("xl/_rels/workbook.xml.rels"))
            rel_node = next((node for node in relationships.findall("pkg:Relationship", ns)
                             if node.get("Id") == rel_id), None)
            if rel_node is None or rel_node.get("TargetMode") == "External":
                raise TencentDocsReviewRequired("Configured workbook worksheet link is invalid")
            target = rel_node.get("Target", "")
            sheet_path = (target.lstrip("/") if target.startswith("/")
                          else posixpath.normpath(posixpath.join("xl", target)))
            if not sheet_path.startswith("xl/") or ".." in Path(sheet_path).parts:
                raise TencentDocsReviewRequired("Configured workbook worksheet path is invalid")
            worksheet = ElementTree.fromstring(source.read(sheet_path))

            data = worksheet.find("main:sheetData", ns)
            if data is None:
                raise TencentDocsReviewRequired("Configured local workbook has no worksheet data")
            row_node = next((node for node in data.findall("main:row", ns)
                             if node.get("r") == str(row)), None)
            if row_node is None:
                row_node = ElementTree.Element(f"{{{ns['main']}}}row", r=str(row))
                following = next((node for node in data.findall("main:row", ns)
                                  if int(node.get("r", "0")) > row), None)
                data.insert(list(data).index(following), row_node) if following is not None else data.append(row_node)

            def column_number(reference: str) -> int:
                result = 0
                for char in reference:
                    result = result * 26 + ord(char) - ord("A") + 1
                return result

            def put_inline_text(column: str, value: str):
                reference = f"{column}{row}"
                cell = next((node for node in row_node.findall("main:c", ns)
                             if node.get("r") == reference), None)
                if cell is None:
                    cell = ElementTree.Element(f"{{{ns['main']}}}c", r=reference)
                    wanted = column_number(column)
                    following = next((node for node in row_node.findall("main:c", ns)
                                      if column_number(re.fullmatch(r"([A-Z]+)[0-9]+", node.get("r", "")).group(1)) > wanted), None)
                    row_node.insert(list(row_node).index(following), cell) if following is not None else row_node.append(cell)
                if cell.find("main:f", ns) is not None:
                    raise TencentDocsReviewRequired("Local workbook target cell contains a formula")
                for child in list(cell):
                    cell.remove(child)
                cell.set("t", "inlineStr")
                inline = ElementTree.SubElement(cell, f"{{{ns['main']}}}is")
                text = ElementTree.SubElement(inline, f"{{{ns['main']}}}t")
                if value[:1].isspace() or value[-1:].isspace():
                    text.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")
                text.text = value

            if store_name is not None:
                put_inline_text(name_column, store_name)
            if store_password is not None:
                put_inline_text(password_column, store_password)
            if device_number is not None:
                put_inline_text(number_column, device_number)
            replacement = ElementTree.tostring(worksheet, encoding="utf-8", xml_declaration=True)
            archive_items = [
                (item, replacement if item.filename == sheet_path else source.read(item.filename))
                for item in source.infolist()
            ]
            # Windows does not allow replacing a file while its source ZIP is
            # still open. Close it before writing and atomically swapping in
            # the temporary workbook.

        directory = path.parent
        fd, temporary_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=directory)
        try:
            # Windows has no os.fchmod; the temporary name is private in
            # the same directory and receives the restrictive mode before
            # it is atomically moved into place.
            os.chmod(temporary_name, 0o600)
            with os.fdopen(fd, "wb") as raw:
                with zipfile.ZipFile(raw, "w") as output:
                    for item, payload in archive_items:
                        output.writestr(item, payload)
                raw.flush()
                os.fsync(raw.fileno())
            os.replace(temporary_name, path)
            os.chmod(path, 0o600)
        except Exception:
            try:
                os.unlink(temporary_name)
            except OSError:
                pass
            raise
    except TencentDocsReviewRequired:
        raise
    except (OSError, KeyError, ValueError, zipfile.BadZipFile, ElementTree.ParseError) as exc:
        raise TencentDocsReviewRequired("Configured local workbook could not be updated safely") from exc

    verified = _read_xlsx_sheet(path, resources.tencent_sheet_name)
    if ((store_name is not None and verified.get(row, {}).get(name_column, "") != store_name)
            or (store_password is not None
                and verified.get(row, {}).get(password_column, "") != store_password)
            or (device_number is not None
                and verified.get(row, {}).get(number_column, "") != device_number)):
        raise TencentDocsReviewRequired("Local workbook writeback could not be verified")
    return {"row": row, "name_cell": f"{name_column}{row}",
            "password_cell": f"{password_column}{row}",
            "device_number_cell": f"{number_column}{row}", "verified": True,
            "already_applied": False}


def read_registration_account(account_index: int = 1) -> dict:
    """Return the nth eligible local-workbook row in memory, never persisting its values.

    Eligibility requires a populated mailbox and mailbox password plus blank
    Vinted shop name/password cells. Recovery email and 2FA material are
    optional at this point and are read only for the chosen row.
    """
    if account_index < 1:
        raise ValueError("account_index must be positive")
    resources = WorkflowResources()
    if resources.tencent_local_workbook_path:
        return _read_registration_account_from_xlsx(
            Path(resources.tencent_local_workbook_path).expanduser(), account_index, resources
        )
    first = resources.tencent_first_data_row
    columns = {
        "store_name": resources.tencent_store_name_column,
        "store_password": resources.tencent_store_password_column,
        "email": resources.tencent_google_email_column,
        "password": resources.tencent_google_password_column,
        "recovery_email": resources.tencent_recovery_email_column,
        "totp_secret": resources.tencent_totp_column,
    }
    headers = {
        "store_name": resources.tencent_store_name_field,
        "store_password": resources.tencent_store_password_field,
        "email": resources.tencent_google_email_field,
        "password": resources.tencent_google_password_field,
        "recovery_email": resources.tencent_recovery_email_field,
        "totp_secret": resources.tencent_totp_field,
    }
    header_cells = {key: f"{columns[key]}{first - 1}" for key in columns}
    row_cells = {key: f"{columns[key]}{{row}}" for key in columns}
    script = '''use scripting additions
on normalizeTitle(value)
    set AppleScript's text item delimiters to " "
    set pieces to text items of value
    set AppleScript's text item delimiters to ""
    return pieces as text
end normalizeTitle
on replaceRow(template, rowNumber)
    set AppleScript's text item delimiters to "{row}"
    set parts to text items of template
    set AppleScript's text item delimiters to rowNumber as text
    set outputText to parts as text
    set AppleScript's text item delimiters to ""
    return outputText
end replaceRow
on focusNameBox(clickX, clickY, processName)
    try
    tell application "System Events"
      tell process processName
        set win to missing value
        repeat with candidate in windows
          set candidateSize to size of candidate
          if (item 1 of candidateSize) > 1700 and (item 2 of candidateSize) > 950 then
            set win to candidate
            exit repeat
          end if
        end repeat
        if win is missing value then return false
        set {winX, winY} to position of win
        set {winW, winH} to size of win
        if winW < 1700 or winH < 950 then return false
        if clickX is not (winX + 42) or clickY is not (winY + 210) then return false
        click at {clickX, clickY}
        delay 0.15
        return true
      end tell
    end tell
    on error
      return false
    end try
end focusNameBox
on readCell(address, clickX, clickY, processName)
    if not my focusNameBox(clickX, clickY, processName) then return "__locator_unavailable__"
    tell application "System Events"
      tell process processName
        keystroke "a" using {command down}
        keystroke address
        key code 36
        delay 0.35
        set the clipboard to "__vinted_clipboard_sentinel__"
        keystroke "c" using {command down}
        delay 0.35
      end tell
    end tell
    try
      set cellText to the clipboard as text
      if cellText is "__vinted_clipboard_sentinel__" then return "__copy_failed__"
      set AppleScript's text item delimiters to {return, linefeed, tab}
      set pieces to text items of cellText
      set AppleScript's text item delimiters to ""
      return pieces as text
    on error
      return ""
    end try
end readCell
set expectedTitle to __TITLE__
set expectedNormalized to my normalizeTitle(expectedTitle)
set headerAddresses to __HEADER_CELLS__
set expectedHeaders to __EXPECTED_HEADERS__
set rowAddressTemplates to __ROW_CELLS__
set requestedIndex to __INDEX__
set firstDataRow to __FIRST__
set resultText to ""
set haveClipboard to false
try
  tell application "System Events"
    set matches to every process whose bundle identifier is "com.tencent.mac.tdappdesktop"
    if (count of matches) is 0 then return "document_not_running"
    set targetWindow to missing value
    set processName to ""
    repeat with appProcess in matches
      repeat with candidate in windows of appProcess
        set candidateSize to size of candidate
        if my normalizeTitle(name of candidate) is expectedNormalized and (item 1 of candidateSize) > 1700 and (item 2 of candidateSize) > 950 then
            set targetWindow to candidate
            set processName to name of appProcess
            set frontmost of appProcess to true
            exit repeat
        end if
      end repeat
      if targetWindow is not missing value then exit repeat
    end repeat
    if targetWindow is missing value then return "wrong_document"
    if my normalizeTitle(name of targetWindow) is not expectedNormalized then return "wrong_document"
    set {winX, winY} to position of targetWindow
    set {winW, winH} to size of targetWindow
    if winW < 1700 or winH < 950 then return "layout_changed"
    set clickX to winX + 42
    set clickY to winY + 210
    try
      set savedClipboard to the clipboard
      set haveClipboard to true
    end try
    if not haveClipboard then return "clipboard_unavailable"
    tell process processName to click at {winX + 125, winY + winH - 20}
    delay 0.2
    repeat with i from 1 to count of headerAddresses
      set actualHeader to my readCell(item i of headerAddresses, clickX, clickY, processName)
      if actualHeader is "__locator_unavailable__" or actualHeader is "__copy_failed__" then
        set resultText to "locator_unavailable"
        exit repeat
      end if
      if actualHeader is not (item i of expectedHeaders) then
        set resultText to "header_mismatch_" & (i as text)
        exit repeat
      end if
    end repeat
    if resultText is "" then
      set eligibleCount to 0
      set emptyRows to 0
      repeat with rowNumber from firstDataRow to 30
        set values to {}
        repeat with template in rowAddressTemplates
          set address to my replaceRow(contents of template, rowNumber)
          set end of values to my readCell(address, clickX, clickY, processName)
        end repeat
        if (count of values) is not 6 or (item 1 of values) is "__locator_unavailable__" or (item 1 of values) is "__copy_failed__" then
          set resultText to "locator_unavailable"
          exit repeat
        end if
        set emailValue to item 3 of values
        set passwordValue to item 4 of values
        if emailValue is "" and passwordValue is "" then
          set emptyRows to emptyRows + 1
          if emptyRows >= 5 then exit repeat
        else
          set emptyRows to 0
        end if
        if emailValue is not "" and passwordValue is not "" and item 1 of values is "" and item 2 of values is "" then
          set eligibleCount to eligibleCount + 1
          if eligibleCount is requestedIndex then
            set rowData to {"selected", rowNumber} & values
            set AppleScript's text item delimiters to (character id 9)
            set resultText to rowData as text
            set AppleScript's text item delimiters to ""
            exit repeat
          end if
        end if
      end repeat
      if resultText is "" then set resultText to "eligible_row_not_found"
    end if
    if haveClipboard then set the clipboard to savedClipboard
  end tell
on error
  if haveClipboard then
    try
      set the clipboard to savedClipboard
    end try
  end if
  set resultText to "ui_error"
end try
return resultText
'''
    script = (script.replace("__TITLE__", _as_string(resources.tencent_doc_name))
              .replace("__HEADER_CELLS__", "{" + ", ".join(_as_string(header_cells[k]) for k in columns) + "}")
              .replace("__EXPECTED_HEADERS__", "{" + ", ".join(_as_string(headers[k]) for k in columns) + "}")
              .replace("__ROW_CELLS__", "{" + ", ".join(_as_string(row_cells[k]) for k in columns) + "}")
              .replace("__INDEX__", str(account_index))
              .replace("__FIRST__", str(first)))
    try:
        completed = subprocess.run(["osascript", "-"], input=script, check=False,
                                   capture_output=True, text=True, timeout=120)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise TencentDocsReviewRequired("Tencent Docs account lookup could not be completed") from exc
    if completed.returncode:
        raise TencentDocsReviewRequired("Tencent Docs account lookup returned an error")
    output = completed.stdout.rstrip("\r\n")
    if output in {"document_not_running", "document_window_missing", "wrong_document",
                  "layout_changed", "clipboard_unavailable", "locator_unavailable",
                  "header_mismatch_1", "header_mismatch_2", "header_mismatch_3",
                  "header_mismatch_4", "header_mismatch_5", "header_mismatch_6",
                  "eligible_row_not_found", "ui_error"}:
        messages = {
            "document_not_running": "Tencent Docs is not running",
            "document_window_missing": "Tencent Docs has no open workbook window",
            "wrong_document": "The open Tencent Docs workbook does not match the configured title",
            "layout_changed": "Tencent Docs window layout is outside the verified range",
            "clipboard_unavailable": "The system clipboard could not be preserved safely",
            "locator_unavailable": "The Tencent Docs cell locator could not be uniquely verified",
            "header_mismatch_1": "Tencent Docs store-name header differs from the configured mapping",
            "header_mismatch_2": "Tencent Docs store-password header differs from the configured mapping",
            "header_mismatch_3": "Tencent Docs mailbox header differs from the configured mapping",
            "header_mismatch_4": "Tencent Docs mailbox-password header differs from the configured mapping",
            "header_mismatch_5": "Tencent Docs auxiliary-email header differs from the configured mapping",
            "header_mismatch_6": "Tencent Docs 2FA header differs from the configured mapping",
            "eligible_row_not_found": "No unused account row was found in the configured sheet",
            "ui_error": "Tencent Docs accessibility automation failed",
        }
        raise TencentDocsReviewRequired(messages[output])
    parts = output.split("\t")
    if len(parts) != 8 or parts[0] != "selected":
        raise TencentDocsReviewRequired("Tencent Docs account lookup returned an unreadable result")
    try:
        row = int(parts[1])
    except ValueError as exc:
        raise TencentDocsReviewRequired("Tencent Docs account row could not be validated") from exc
    store_name, store_password, email, password, recovery_email, totp_secret = parts[2:8]
    if not _is_eligible_registration_row(
            store_name=store_name, store_password=store_password,
            email=email, password=password):
        raise TencentDocsReviewRequired("Selected Tencent Docs account row is no longer eligible")
    if not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email) or not password:
        raise TencentDocsReviewRequired("Selected Tencent Docs account row is incomplete")
    if any(any(ord(char) < 32 for char in value) for value in parts[3:8]):
        raise TencentDocsReviewRequired("Selected Tencent Docs account row contains unsupported controls")
    return {"row": row, "email": email, "password": password,
            "recovery_email": recovery_email, "totp_secret": totp_secret}


def _as_string(value: str) -> str:
    if any(ord(char) < 32 for char in value):
        raise ValueError("Tencent Docs field contains unsupported control characters")
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def update_store_record(*, document_name: str, account_index: int,
                        store_name: str | None = None, store_password: str | None = None,
                        expected_store_password: str | None = None,
                        device_number: str | None = None,
                        expected_device_number: str | None = None,
                        account_row: int | None = None) -> dict:
    """Update only selected local-workbook fields after checking the row.

    The configured XLSX file is the Task 3 target. The legacy native UI route
    remains only for callers that explicitly construct resources without a local
    workbook path. Local edits are atomic and read back before success is reported.
    """
    if account_index < 1:
        raise ValueError("account_index must be positive")
    if store_name is not None and (not store_name.strip() or len(store_name) > 100):
        raise ValueError("Vinted suggested username is empty or unexpectedly long")
    if store_password is not None and not re.fullmatch(
            r"(?=.*[A-Za-z])(?=.*[0-9])(?=.*[^A-Za-z0-9\s])[^\s]{8,64}", store_password):
        raise ValueError("Vinted store password must be 8-64 characters with letters, numbers, and a special character")
    if device_number is not None and not device_number.strip():
        raise ValueError("Vinted device-number field cannot be empty")
    if store_name is None and store_password is None and device_number is None:
        raise ValueError("At least one Vinted store field must be supplied")

    from ..desktop_account import active_account
    from ..desktop_store import DesktopReviewRequired
    if binding := active_account.get():
        try:
            return binding.update(
                account_row, store_name=store_name, store_password=store_password,
                expected_store_password=expected_store_password, device_number=device_number,
                expected_device_number=expected_device_number)
        except DesktopReviewRequired as exc:
            raise TencentDocsReviewRequired(str(exc)) from exc

    resources = WorkflowResources()
    if not resources.tencent_local_workbook_path:
        raise TencentDocsReviewRequired("Task 3 requires its configured local workbook; cloud UI fallback is disabled")
    row = account_row if account_row is not None else resources.tencent_first_data_row + account_index - 1
    if row < resources.tencent_first_data_row:
        raise ValueError("Local workbook selected account row is above the first data row")
    path = Path(resources.tencent_local_workbook_path).expanduser()
    if account_row is None:
        row = _read_registration_account_from_xlsx(path, account_index, resources)["row"]
    return _update_registration_record_xlsx(
        path, row, store_name=store_name, store_password=store_password,
        expected_store_password=expected_store_password, device_number=device_number,
        expected_device_number=expected_device_number,
        resources=resources,
    )
    name_cell = f"{resources.tencent_store_name_column}{row}"
    password_cell = f"{resources.tencent_store_password_column}{row}"
    header_row = resources.tencent_first_data_row - 1
    name_header_cell = f"{resources.tencent_store_name_column}{header_row}"
    password_header_cell = f"{resources.tencent_store_password_column}{header_row}"
    # The document title and user data are encoded in the AppleScript stdin
    # payload, never as process arguments. The script reports fixed status codes.
    script = f'''use scripting additions
on normalizeTitle(value)
    set AppleScript's text item delimiters to " "
    set pieces to text items of value
    set AppleScript's text item delimiters to ""
    set resultText to pieces as text
    set AppleScript's text item delimiters to ""
    return resultText
end normalizeTitle

on focusNameBox(clickX, clickY, processName)
    try
      tell application "System Events"
        tell process processName
          set win to missing value
          repeat with candidate in windows
            set candidateSize to size of candidate
            if (item 1 of candidateSize) > 1700 and (item 2 of candidateSize) > 950 then
              set win to candidate
              exit repeat
            end if
          end repeat
          if win is missing value then return false
          set {{winX, winY}} to position of win
          set {{winW, winH}} to size of win
          if winW < 1700 or winH < 950 then return false
          if clickX is not (winX + 42) or clickY is not (winY + 75) then return false
          click at {{clickX, clickY}}
          delay 0.2
          return true
        end tell
      end tell
    on error
      return false
    end try
end focusNameBox

on readCell(address, clickX, clickY, processName)
    if not my focusNameBox(clickX, clickY, processName) then return "__locator_unavailable__"
    tell application "System Events"
      tell process processName
        repeat 32 times
          key code 51
        end repeat
        keystroke address
        key code 36
        delay 0.15
        keystroke "c" using {{command down}}
        delay 0.2
      end tell
    end tell
    try
        set cellText to the clipboard as text
        set AppleScript's text item delimiters to {{return, linefeed, tab}}
        set pieces to text items of cellText
        set AppleScript's text item delimiters to ""
        return pieces as text
    on error
        return ""
    end try
end readCell

on writeCell(address, newValue, clickX, clickY, processName)
    if not my focusNameBox(clickX, clickY, processName) then return false
    set the clipboard to newValue
    tell application "System Events"
      tell process processName
        repeat 32 times
          key code 51
        end repeat
        keystroke address
        key code 36
        delay 0.15
        keystroke "v" using {{command down}}
        key code 36
        delay 0.35
      end tell
    end tell
    return true
end writeCell

set expectedTitle to {_as_string(document_name)}
set expectedNormalized to my normalizeTitle(expectedTitle)
set storeName to {_as_string(store_name)}
set storePassword to {_as_string(store_password)}
set nameCell to {_as_string(name_cell)}
set passwordCell to {_as_string(password_cell)}
set nameHeaderCell to {_as_string(name_header_cell)}
set passwordHeaderCell to {_as_string(password_header_cell)}
set expectedNameHeader to {_as_string(resources.tencent_store_name_field)}
set expectedPasswordHeader to {_as_string(resources.tencent_store_password_field)}
set resultToken to "failed"
set hadClipboard to false
try
    tell application "System Events"
        set matches to every process whose bundle identifier is "com.tencent.mac.tdappdesktop"
        if (count of matches) is 0 then return "document_not_running"
        set appProcess to item 1 of matches
        set processName to name of appProcess
        set frontmost of appProcess to true
        delay 0.25
        if (count of windows of appProcess) is 0 then return "document_window_missing"
        set targetWindow to missing value
        repeat with candidate in windows of appProcess
            if my normalizeTitle(name of candidate) is expectedNormalized then
                set targetWindow to candidate
                exit repeat
            end if
        end repeat
        if targetWindow is missing value then return "wrong_document"
        if my normalizeTitle(name of targetWindow) is not expectedNormalized then return "wrong_document"
        set {{winX, winY}} to position of targetWindow
        set {{winW, winH}} to size of targetWindow
        if winW < 1700 or winH < 950 then return "layout_changed"
        set clickX to winX + 42
        set clickY to winY + 210
        try
            set savedClipboard to the clipboard
            set hadClipboard to true
        on error
            set hadClipboard to false
        end try
        if not hadClipboard then return "clipboard_unavailable"
        -- The workbook's only confirmed worksheet is WorkSheet1; select its
        -- tab explicitly before addressing cells.
        tell process processName to click at {{winX + 125, winY + winH - 20}}
        delay 0.25
        set actualNameHeader to my readCell(nameHeaderCell, clickX, clickY, processName)
        set actualPasswordHeader to my readCell(passwordHeaderCell, clickX, clickY, processName)
        if actualNameHeader is "__locator_unavailable__" or actualPasswordHeader is "__locator_unavailable__" then
            set resultToken to "locator_unavailable"
        else if actualNameHeader is not expectedNameHeader or actualPasswordHeader is not expectedPasswordHeader then
            set resultToken to "header_mismatch"
        else
            set currentName to my readCell(nameCell, clickX, clickY, processName)
            set currentPassword to my readCell(passwordCell, clickX, clickY, processName)
            if currentName is "__locator_unavailable__" or currentPassword is "__locator_unavailable__" then
                set resultToken to "locator_unavailable"
            else if (currentName is not "" and currentName is not storeName) or ¬
                (currentPassword is not "" and currentPassword is not storePassword) then
                set resultToken to "cell_conflict"
            else
                set writesOK to true
                if currentName is not storeName then set writesOK to my writeCell(nameCell, storeName, clickX, clickY, processName)
                if writesOK and currentPassword is not storePassword then set writesOK to my writeCell(passwordCell, storePassword, clickX, clickY, processName)
                if writesOK then
                  set verifyName to my readCell(nameCell, clickX, clickY, processName)
                  set verifyPassword to my readCell(passwordCell, clickX, clickY, processName)
                else
                  set verifyName to "__locator_unavailable__"
                  set verifyPassword to "__locator_unavailable__"
                end if
                if verifyName is "__locator_unavailable__" or verifyPassword is "__locator_unavailable__" then
                    set resultToken to "locator_unavailable"
                else if verifyName is storeName and verifyPassword is storePassword then
                    set resultToken to "updated"
                else
                    set resultToken to "verification_failed"
                end if
            end if
        end if
        if hadClipboard then set the clipboard to savedClipboard
    end tell
on error
    if hadClipboard then
        try
            set the clipboard to savedClipboard
        end try
    end if
    set resultToken to "ui_error"
end try
return resultToken'''

    try:
        completed = subprocess.run(["osascript", "-"], input=script,
                                   check=False, capture_output=True, text=True,
                                   timeout=30)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise TencentDocsReviewRequired("Tencent Docs automation could not be completed") from exc
    if completed.returncode:
        # AppleScript diagnostics can include UI details; discard them entirely.
        raise TencentDocsReviewRequired("Tencent Docs automation returned an error")
    status = completed.stdout.strip()
    if status == "updated":
        return {"document_title_verified": True, "sheet": resources.tencent_sheet_name,
                "account_row": row, "store_name_cell": name_cell,
                "store_password_cell": password_cell,
                "values_verified_in_memory": True}
    messages = {
        "document_not_running": "Tencent Docs is not running",
        "document_window_missing": "Tencent Docs has no open workbook window",
        "wrong_document": "The open Tencent Docs workbook does not match the configured title",
        "layout_changed": "Tencent Docs window layout is outside the verified range",
        "clipboard_unavailable": "The system clipboard could not be preserved safely",
        "locator_unavailable": "The Tencent Docs name box could not be uniquely verified",
        "cell_conflict": "The mapped Tencent Docs cells already contain different values",
        "verification_failed": "Tencent Docs cell read-back did not match the intended update",
        "ui_error": "Tencent Docs accessibility automation failed",
    }
    raise TencentDocsReviewRequired(messages.get(status, "Tencent Docs returned an unknown status"))


__all__ = ["TencentDocsReviewRequired", "update_store_record"]
