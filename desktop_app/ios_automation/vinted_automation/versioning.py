"""Identify action implementations and their shared UI dependencies."""
from hashlib import sha256
from pathlib import Path
from functools import lru_cache
import os

ROOT = Path(__file__).resolve().parent
ACTION_FILES = {
    'vinted.login': ('actions/vinted_login.py', 'actions/existing_account.py',
                     'actions/account_review.py', 'actions/mailbox_verification.py', '../run_vinted_login.py'),
    'vinted.native_appeal': ('actions/native_appeal.py', 'actions/native_appeal_support.py'),
    'network.prepare': ('actions/shadowrocket_network.py', 'native_egress.py', 'native/AVEgressProbe.inc', 'native/AVEgressRoutes.inc'),
    'network.disconnect': ('actions/shadowrocket_network.py',),
    'wlan.toggle': ('actions/wlan.py', 'localization.py', 'locales/eu_candidates.json'),
    'environment.refresh': ('actions/environment_refresh.py', 'actions/shadowrocket_network.py', 'actions/amg_controls.py', 'workflow_config.py', 'native_egress.py', 'native/AVEgressProbe.inc', 'native/AVEgressRoutes.inc',
                            'native/chrome_ip_page_status.swift', 'native/chrome_ip_page_status.ps1'),
    'vinted.reinstall': ('actions/reinstall.py', 'actions/wlan.py', 'actions/wifi_controls.py', 'device.py', 'native/app_store_sheet.swift', 'offline_ocr.py', 'localization.py', 'locales/eu_candidates.json'),
    'vinted.google_signup': ('actions/google_signup.py', 'actions/existing_account.py', 'actions/vinted_controls.py', 'actions/account_review.py', 'actions/reinstall.py', 'credentials.py', 'native/app_store_sheet.swift', 'offline_ocr.py', 'localization.py', 'locales/eu_candidates.json'),
    'vinted.google_register': ('actions/google_signup.py', 'actions/existing_account.py', 'actions/vinted_controls.py', 'actions/account_review.py', 'actions/slider_challenge.py',
                               'actions/audio_challenge.py', 'actions/human_verification.py',
                               'actions/tencent_docs.py', 'workflow_config.py', 'actions/reinstall.py',
                               'credentials.py', 'native/app_store_sheet.swift',
                               'native/google_auth_ocr.swift', 'actions/mailbox_verification.py',
                               'actions/mailbox_code_provider.py',
                               'offline_ocr.py', 'localization.py',
                               'locales/eu_candidates.json'),
    'vinted.safari_register': ('actions/safari_register.py', 'actions/vinted_controls.py', 'actions/account_review.py', 'actions/slider_challenge.py',
                               'actions/audio_challenge.py', 'actions/human_verification.py',
                               'actions/tencent_docs.py', 'actions/google_signup.py', 'actions/existing_account.py',
                               'workflow_config.py', 'actions/mailbox_verification.py',
                               'actions/mailbox_code_provider.py'),
    'vinted.password_number': ('actions/google_signup.py', 'actions/existing_account.py', 'actions/tencent_docs.py',
                               'actions/amg_backup_rename.py', 'workflow_config.py',
                               'clipboard.py', 'actions/account_review.py'),
    'vinted.account_review': ('actions/account_review.py', 'offline_ocr.py'),
    'vinted.email_verify': ('actions/email_verification_resume.py', 'actions/mailbox_verification.py',
                            'actions/mailbox_code_provider.py', 'actions/account_review.py', 'offline_ocr.py',
                            '../run_email_verification.py'),
    'vinted.appeal_receipt': ('actions/appeal_receipt.py',),
    'vinted.appeal_open': ('actions/appeal_receipt.py',),
}

@lru_cache(maxsize=1)
def _ocr_dependency_digest():
    from .offline_ocr import BINARY, FALLBACKS
    digest = sha256()
    windows_tessdata = BINARY.parent / 'tessdata'
    tessdata = (windows_tessdata if windows_tessdata.is_dir()
                else BINARY.parent.parent / 'share' / 'tessdata')
    for path in (BINARY, *(tessdata / f'{name}.traineddata' for name in sorted(set(FALLBACKS)|{'chi_sim'}))):
        digest.update(path.name.encode())
        if path.is_file():
            with path.open('rb') as stream:
                for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                    digest.update(chunk)
        else:
            digest.update(b'missing')
    return digest.digest()


def action_version(action_id: str) -> str:
    digest = sha256()
    for name in ('wda.py', 'driver_diagnostics.py', 'diagnostics.py', 'session_wait.py', '../run_task_three.py', 'wda_bootstrap.py', 'managed_wda.py',
                 'device_routes.py', 'windows_wda_host.mjs', 'backend_logging.mjs', 'windows_usb_inventory.cjs', 'ios_version_guard.py', 'paths.py',
                 'desktop_account.py', 'desktop_store.py', 'desktop_mail.py',
                 'actions/errors.py', 'actions/ios_ban_branch.py',
                 'runner.py', '../db/client.py',
                 'native/detect_ui_language.swift', *ACTION_FILES[action_id]):
        if os.name == 'nt' and name.endswith('.swift'):
            continue
        digest.update(name.encode())
        digest.update((ROOT / name).resolve().read_bytes())
    if action_id in {'environment.refresh','vinted.reinstall', 'vinted.google_signup', 'vinted.google_register', 'vinted.account_review', 'vinted.email_verify', 'vinted.native_appeal'}:
        digest.update(_ocr_dependency_digest())
    return digest.hexdigest()[:16]
