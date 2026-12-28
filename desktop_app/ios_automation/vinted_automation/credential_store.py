"""Small Windows Credential Manager wrapper for task-scoped Apple Store auth."""

from __future__ import annotations

import ctypes
import os
from ctypes import wintypes

TARGET = "autoVinted/iphone11/app-store"
USERNAME = os.environ.get("VINTED_APP_STORE_ACCOUNT", "")
CRED_TYPE_GENERIC = 1
CRED_PERSIST_LOCAL_MACHINE = 2


class _FileTime(ctypes.Structure):
    _fields_ = [("dwLowDateTime", wintypes.DWORD), ("dwHighDateTime", wintypes.DWORD)]


class _Credential(ctypes.Structure):
    _fields_ = [
        ("Flags", wintypes.DWORD),
        ("Type", wintypes.DWORD),
        ("TargetName", wintypes.LPWSTR),
        ("Comment", wintypes.LPWSTR),
        ("LastWritten", _FileTime),
        ("CredentialBlobSize", wintypes.DWORD),
        ("CredentialBlob", ctypes.POINTER(ctypes.c_ubyte)),
        ("Persist", wintypes.DWORD),
        ("AttributeCount", wintypes.DWORD),
        ("Attributes", ctypes.c_void_p),
        ("TargetAlias", wintypes.LPWSTR),
        ("UserName", wintypes.LPWSTR),
    ]


def _api():
    if os.name != "nt":
        raise OSError("Windows Credential Manager is only available on Windows")
    advapi = ctypes.WinDLL("Advapi32.dll", use_last_error=True)
    advapi.CredWriteW.argtypes = [ctypes.POINTER(_Credential), wintypes.DWORD]
    advapi.CredWriteW.restype = wintypes.BOOL
    advapi.CredReadW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD,
                                 ctypes.POINTER(ctypes.POINTER(_Credential))]
    advapi.CredReadW.restype = wintypes.BOOL
    advapi.CredFree.argtypes = [ctypes.c_void_p]
    advapi.CredFree.restype = None
    return advapi


def store(secret: str) -> None:
    """Persist the secret in the current Windows user's protected vault."""
    advapi = _api()
    blob = ctypes.create_string_buffer(secret.encode("utf-16-le"))
    credential = _Credential(
        Flags=0,
        Type=CRED_TYPE_GENERIC,
        TargetName=TARGET,
        Comment="Authorized App Store sign-in for the test iPhone 11",
        LastWritten=_FileTime(),
        CredentialBlobSize=len(secret.encode("utf-16-le")),
        CredentialBlob=ctypes.cast(blob, ctypes.POINTER(ctypes.c_ubyte)),
        Persist=CRED_PERSIST_LOCAL_MACHINE,
        AttributeCount=0,
        Attributes=None,
        TargetAlias=None,
        UserName=USERNAME,
    )
    if not advapi.CredWriteW(ctypes.byref(credential), 0):
        raise OSError(ctypes.get_last_error(), "Windows Credential Manager write failed")


def read() -> str:
    """Read the task credential without printing or persisting it in project files."""
    advapi = _api()
    result = ctypes.POINTER(_Credential)()
    if not advapi.CredReadW(TARGET, CRED_TYPE_GENERIC, 0, ctypes.byref(result)):
        raise OSError(ctypes.get_last_error(), "Windows Credential Manager item is unavailable")
    try:
        credential = result.contents
        raw = ctypes.string_at(credential.CredentialBlob, credential.CredentialBlobSize)
        return raw.decode("utf-16-le")
    finally:
        advapi.CredFree(result)


def account_name() -> str:
    """Read the account label from the same protected credential."""
    try:
        advapi = _api()
        result = ctypes.POINTER(_Credential)()
        if not advapi.CredReadW(TARGET, CRED_TYPE_GENERIC, 0, ctypes.byref(result)):
            return ""
        try:
            return result.contents.UserName or ""
        finally:
            advapi.CredFree(result)
    except OSError:
        return ""
