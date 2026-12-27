"""Use the current Windows user's Credential Manager for the BHMailer connection."""
import json
import re
import sys

import pywintypes
import win32cred


def validate_target(target):
    if not re.fullmatch(r'AutoVinted/Xinlan/(?:profile/[a-f0-9]{64}|pending/[a-f0-9-]{36})', target):
        raise ValueError('Invalid credential target')


def write_credentials(target, config):
    validate_target(target)
    win32cred.CredWrite({
        'Type': win32cred.CRED_TYPE_GENERIC,
        'TargetName': target,
        'CredentialBlob': json.dumps(config, ensure_ascii=True),
        'Persist': win32cred.CRED_PERSIST_SESSION if '/pending/' in target else win32cred.CRED_PERSIST_LOCAL_MACHINE,
    }, 0)


def main():
    action, target = sys.argv[1:]
    validate_target(target)
    if action == 'write' and '/profile/' in target:
        write_credentials(target, json.load(sys.stdin))
    elif action == 'read':
        try:
            entry = win32cred.CredRead(target, win32cred.CRED_TYPE_GENERIC, 0)
        except pywintypes.error as error:
            if error.winerror != 1168:  # ERROR_NOT_FOUND
                raise
            sys.stdout.write('null')
        else:
            sys.stdout.write(entry['CredentialBlob'].decode('utf-16le'))
    elif action == 'delete' and '/pending/' in target:
        try:
            win32cred.CredDelete(target, win32cred.CRED_TYPE_GENERIC, 0)
        except pywintypes.error as error:
            if error.winerror != 1168:
                raise
    else:
        raise ValueError('Invalid credential action')


if __name__ == '__main__':
    try:
        main()
    except Exception:
        # Never surface a credential, its JSON, or host-library diagnostics.
        sys.exit(1)
