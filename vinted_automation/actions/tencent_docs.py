"""Fail-closed Tencent Docs sheet updates for the independent registration action."""

from __future__ import annotations

import re
import subprocess

from ..workflow_config import WorkflowResources


class TencentDocsReviewRequired(RuntimeError):
    """The target workbook/cells could not be proven safe to update."""


def _as_string(value: str) -> str:
    if any(ord(char) < 32 for char in value):
        raise ValueError("Tencent Docs field contains unsupported control characters")
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def update_store_record(*, document_name: str, account_index: int,
                        store_name: str, store_password: str) -> dict:
    """Update only E/G on the account-order row, after checking the exact workbook.

    Tencent Docs does not expose a project connector on this Mac. This adapter
    uses its already-open native app, verifies the workbook title and the target
    row's current values, and never replaces a different non-empty value.
    Values travel to osascript over stdin and are not returned or logged.
    """
    if account_index < 1:
        raise ValueError("account_index must be positive")
    if not store_name.strip() or len(store_name) > 100:
        raise ValueError("Vinted suggested username is empty or unexpectedly long")
    if not re.fullmatch(r"[A-Za-z0-9]{8}", store_password):
        raise ValueError("Vinted store password must be exactly 8 alphanumeric characters")

    resources = WorkflowResources()
    row = resources.tencent_first_data_row + account_index - 1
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
          click at {{clickX, clickY}}
          delay 0.1
          set focusedFields to every text field of front window whose focused is true
          if (count of focusedFields) is not 1 then return false
          set fieldPosition to position of item 1 of focusedFields
          set fieldSize to size of item 1 of focusedFields
          if clickX < (item 1 of fieldPosition) or clickX > ((item 1 of fieldPosition) + (item 1 of fieldSize)) then return false
          if clickY < (item 2 of fieldPosition) or clickY > ((item 2 of fieldPosition) + (item 2 of fieldSize)) then return false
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
        keystroke "a" using {{command down}}
        keystroke address
        key code 36
        delay 0.15
        keystroke "c" using {{command down}}
        delay 0.2
      end tell
    end tell
    try
        return the clipboard as text
    on error
        return ""
    end try
end readCell

on writeCell(address, newValue, clickX, clickY, processName)
    if not my focusNameBox(clickX, clickY, processName) then return false
    set the clipboard to newValue
    tell application "System Events"
      tell process processName
        keystroke "a" using {{command down}}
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
        set targetWindow to front window of appProcess
        if my normalizeTitle(name of targetWindow) is not expectedNormalized then return "wrong_document"
        set {{winX, winY}} to position of targetWindow
        set {{winW, winH}} to size of targetWindow
        if winW < 1200 or winH < 750 then return "layout_changed"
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
