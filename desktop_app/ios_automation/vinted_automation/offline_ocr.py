"""Offline Tesseract fallback; screenshot bytes and recognized text remain in memory."""
from __future__ import annotations

import csv
import io
import os
from pathlib import Path
import sys
import subprocess
import time
import unicodedata

from .paths import codex_downloads_dir

try:
    from PIL import Image
except ModuleNotFoundError as exc:
    # The standalone Windows console may use the system Python. The desktop
    # ships a different Python version with its own matching Pillow wheel.
    windows_dependencies = codex_downloads_dir() / 'vinted-python-testdeps'
    if os.name != 'nt' or exc.name != 'PIL' or not windows_dependencies.is_dir():
        raise
    sys.path.append(str(windows_dependencies))
    from PIL import Image
from .localization import labels, normalize

_default_tesseract = (codex_downloads_dir() / 'vinted-ocr' / 'env' /
                      ('tesseract.exe' if os.name == 'nt' else Path('bin') / 'tesseract'))
BINARY = Path(os.environ.get('VINTED_TESSERACT', str(_default_tesseract)))
# Each official EU language has an installed model. Explicit subsets bound the
# time/memory of a single invocation; absence is an unknown result, never a tap.
GROUPS = (
    'eng+fra+deu+ita+spa+por+nld+dan+swe+fin',
    'eng+pol+ces+slk+slv+hrv+hun+ron+est+lav+lit',
    'eng+bul+ell+gle+mlt',
)
# Mixed-language inference can drop diacritics. These single-language models
# recovered the affected synthetic fixtures and are tried only after the groups.
FALLBACKS = ('hun', 'gle', 'lav', 'lit', 'ron', 'bul', 'hrv', 'ces', 'dan',
             'nld', 'eng', 'est', 'fin', 'fra', 'deu', 'ell', 'ita', 'mlt',
             'pol', 'por', 'slk', 'slv', 'spa', 'swe')
from .credential_store import account_name
APPLE_ACCOUNT = account_name()

def _ocr_fold(text: str) -> str:
    value = normalize(text).translate(str.maketrans({'ł': 'l', 'đ': 'd'}))
    return ''.join(char for char in unicodedata.normalize('NFKD', value)
                   if not unicodedata.combining(char))

def _ocr_labels(key: str) -> set[str]:
    values = {_ocr_fold(value) for value in labels(key)}
    # One observed synthetic Bulgarian OCR substitution of the conjunction.
    if key == 'wifi_mobile':
        values.add(_ocr_fold('Wi-Fi wv мобилни данни'))
    return values
PASSWORD_WORDS = (
    'password', '密码', 'mot de passe', 'passwort', 'contraseña', 'senha', 'hasło',
    'heslo', 'parola', 'wachtwoord', 'salasana', 'lösenord', 'adgangskode',
    'κωδικός', 'парола', 'jelszó', 'slaptažodis', 'parole', 'geslo', 'lozinka', 'focal faire',
)

def _classify_tsv(tsv: str, modes=('install',), *, account_verified_by_vision=False) -> dict:
    rows = list(csv.DictReader(io.StringIO(tsv), delimiter='\t'))
    if not rows:
        return {'state': 'unknown'}
    try:
        width, height = int(rows[0]['width']), int(rows[0]['height'])
        words = [r for r in rows if r.get('text', '').strip() and float(r.get('conf', '-1')) >= 25]
        word_text = [normalize(r['text']) for r in words]
        combined = ' '.join(word_text)
        folded_combined = _ocr_fold(combined)
        if width <= 0 or height <= 0:
            return {'state': 'unknown'}
        lines = {}
        for row in words:
            key = tuple(row.get(k, '') for k in ('page_num', 'block_num', 'par_num', 'line_num'))
            lines.setdefault(key, []).append(row)

        def find_line(key):
            candidates = []
            for line in lines.values():
                scores = [float(word['conf']) for word in line]
                if min(scores) < 45 or sum(scores) / len(scores) < 82:
                    continue
                if _ocr_fold(' '.join(word['text'] for word in line)) not in _ocr_labels(key):
                    continue
                x = min(int(word['left']) for word in line)
                y = min(int(word['top']) for word in line)
                right = max(int(word['left']) + int(word['width']) for word in line)
                bottom = max(int(word['top']) + int(word['height']) for word in line)
                candidates.append(((x + right) / 2 / width, (y + bottom) / 2 / height))
            return candidates

        if 'wireless_permission' in modes and 'vinted' in combined and any(
                word in folded_combined for word in _ocr_labels('wireless_data')):
            found = find_line('wifi_mobile')
            if len(found) == 1:
                return {'state': 'wireless_permission', 'x': found[0][0], 'y': found[0][1], 'engine': 'tesseract'}
        is_store = 'app store' in combined or 'appstore' in combined
        if ('always_require' in modes and is_store and
                (account_verified_by_vision or (APPLE_ACCOUNT and APPLE_ACCOUNT in combined))):
            found = find_line('always_require')
            if len(found) == 1:
                return {'state': 'always_require', 'x': found[0][0], 'y': found[0][1],
                        'engine': 'tesseract'}
        apple_account_password_prompt = (
            'sign in to apple account' in folded_combined
            and 'authorize this transaction' in folded_combined
            and any(_ocr_fold(term) in folded_combined
                    for term in (*PASSWORD_WORDS, *labels('password')))
        )
        if 'apple_sign_in' in modes and is_store and (
                apple_account_password_prompt or
                ((APPLE_ACCOUNT and APPLE_ACCOUNT in combined) and 'authorize this transaction' in folded_combined)):
            found = find_line('apple_sign_in')
            if len(found) == 1:
                return {'state': 'apple_sign_in', 'x': found[0][0], 'y': found[0][1],
                        'engine': 'tesseract'}
        if ('authorized_password' in modes and is_store and
                (account_verified_by_vision or (APPLE_ACCOUNT and APPLE_ACCOUNT in combined) or
                 apple_account_password_prompt) and any(
                    term in folded_combined for term in _ocr_labels('apple_sign_in'))):
            found = find_line('password')
            if len(found) == 1:
                return {'state': 'authorized_password', 'x': found[0][0], 'y': found[0][1], 'engine': 'tesseract'}
            if apple_account_password_prompt:
                # iOS often renders the secure field placeholder too faintly
                # for OCR. The exact Apple transaction sheet has a stable
                # centered password field; this target is used only after the
                # title, transaction text, App Store label, and Sign In action
                # have all been recognized.
                return {'state': 'authorized_password', 'x': 0.5, 'y': 0.49,
                        'engine': 'tesseract-known-apple-sheet-layout'}
        if 'install' not in modes or 'vinted' not in combined or not is_store:
            return {'state': 'unknown'}
        if any(_ocr_fold(term) in folded_combined for term in (*PASSWORD_WORDS, *labels('password'))):
            return {'state': 'unknown'}
        candidates = []
        install = _ocr_labels('install')
        for row in words:
            if _ocr_fold(row['text']) not in install or float(row['conf']) < 85:
                continue
            x, y, w, h = (int(row[k]) for k in ('left', 'top', 'width', 'height'))
            if (y + h / 2) / height >= .75:
                candidates.append(((x + w / 2) / width, (y + h / 2) / height))
        if len(candidates) != 1:
            return {'state': 'unknown'}
        x, y = candidates[0]
        return {'state': 'install', 'x': x, 'y': y, 'engine': 'tesseract'}
    except (KeyError, ValueError, TypeError, ZeroDivisionError):
        return {'state': 'unknown'}

def _sign_in_button_state(image_bytes: bytes, decision: dict) -> dict:
    with Image.open(io.BytesIO(image_bytes)) as screenshot:
        width, height = screenshot.size
        x, y = decision['x'], decision['y']
        left, right = round(width * (x - .085)), round(width * (x + .085))
        top, bottom = round(height * (y - .012)), round(height * (y + .012))
        button = screenshot.crop((left, top, right, bottom)).convert('RGB')
    pixels = list(button.getdata())
    # iOS renders the enabled transaction button blue and the empty-field
    # button gray. Ignore the white label and require a substantial fill.
    if sum(b - r >= 65 and g - r >= 30 for r, g, b in pixels) > len(pixels) / 4:
        return decision
    if sum(max(r, g, b) - min(r, g, b) <= 18 and 80 <= r <= 180
           for r, g, b in pixels) > len(pixels) / 4:
        return {'state': 'apple_sign_in_disabled', 'engine': decision['engine']}
    return {'state': 'unknown', 'engine': decision['engine']}


def recognize_sheet(image_bytes: bytes, *, modes=('install',), account_verified_by_vision=False,
                    require_enabled_sign_in=False) -> dict:
    if not BINARY.is_file():
        return {'state': 'unknown', 'engine': 'unavailable'}
    deadline = time.monotonic() + 60
    # iOS App Store's Apple Account sheet is an English system overlay even
    # when the storefront uses another language. Check it first so Windows
    # can classify the authorized-password stop before expensive multilingual
    # OCR retries (which can otherwise consume the whole install timeout).
    candidates = []
    if 'authorized_password' in modes:
        candidates.extend([('eng', '11'), ('eng', '6')])
    candidates.extend((group, '11') for group in GROUPS)
    # Greek all-caps iOS labels require a single-block layout for reliable OCR.
    candidates += [('eng+ell', '6'), ('pol', '11')]
    candidates += [(f'eng+{model}' if model != 'eng' else 'eng', '11') for model in FALLBACKS]
    if modes == ('apple_sign_in',):
        candidates = [('eng', '11'), ('eng', '6')]
    saw_store = False
    saw_vinted = False
    saw_password = False
    for group, psm in candidates:
        try:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            p = subprocess.run([str(BINARY), 'stdin', 'stdout', '-l', group, '--psm', psm, 'tsv'],
                               input=image_bytes, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                               timeout=min(15, remaining))
            if p.returncode:
                continue
            tsv = p.stdout.decode('utf-8', errors='replace')
            rows = list(csv.DictReader(io.StringIO(tsv), delimiter='\t'))
            words = [row['text'] for row in rows
                     if row.get('text', '').strip() and float(row.get('conf', '-1')) >= 25]
            folded = _ocr_fold(' '.join(words))
            if ('apple_sign_in' in modes and 'app store' in folded
                    and 'sign in to apple account' in folded
                    and 'authorize this transaction' in folded):
                with Image.open(io.BytesIO(image_bytes)) as screenshot:
                    width, height = screenshot.size
                    left, top = round(width * .39), round(height * .54)
                    right, bottom = round(width * .61), round(height * .58)
                    encoded = io.BytesIO()
                    screenshot.crop((left, top, right, bottom)).save(encoded, format='PNG')
                button = subprocess.run([str(BINARY), 'stdin', 'stdout', '-l', 'eng', '--psm', '7'],
                                        input=encoded.getvalue(), stdout=subprocess.PIPE,
                                        stderr=subprocess.DEVNULL, timeout=10)
                if button.returncode == 0 and _ocr_fold(button.stdout.decode().strip()) in _ocr_labels('apple_sign_in'):
                    decision = {'state': 'apple_sign_in', 'x': (left + right) / (2 * width),
                                'y': (top + bottom) / (2 * height), 'engine': 'tesseract-transaction-button'}
                    if not require_enabled_sign_in:
                        return decision
                    decision = _sign_in_button_state(image_bytes, decision)
                    if decision['state'] != 'unknown':
                        return decision
            saw_store = saw_store or 'app store' in folded or 'appstore' in folded
            saw_vinted = saw_vinted or 'vinted' in folded
            saw_password = saw_password or any(
                _ocr_fold(term) in folded for term in (*PASSWORD_WORDS, *labels('password')))
            result = _classify_tsv(tsv, modes=modes,
                                   account_verified_by_vision=account_verified_by_vision)
            if require_enabled_sign_in and result['state'] == 'apple_sign_in':
                result = _sign_in_button_state(image_bytes, result)
            if result['state'] != 'unknown':
                return result
        except (OSError, subprocess.TimeoutExpired):
            continue
    if 'install' in modes and saw_store and saw_vinted and not saw_password:
        # The App Store bottom sheet dims the page enough that full-page OCR
        # can miss its single Install label. Read just the known bottom-center
        # button region, then map that unique high-confidence word back to the
        # original screenshot. The page-level store/publisher checks above are
        # still required before this positional fallback is allowed.
        try:
            with Image.open(io.BytesIO(image_bytes)) as screenshot:
                width, height = screenshot.size
                left, top = round(width * .302), round(height * .882)
                right, bottom = round(width * .701), round(height * .972)
                crop = screenshot.crop((left, top, right, bottom))
                encoded = io.BytesIO()
                crop.save(encoded, format='PNG')
            p = subprocess.run([str(BINARY), 'stdin', 'stdout', '-l', 'eng', '--psm', '7', 'tsv'],
                               input=encoded.getvalue(), stdout=subprocess.PIPE,
                               stderr=subprocess.DEVNULL, timeout=15)
            if p.returncode == 0:
                rows = list(csv.DictReader(io.StringIO(p.stdout.decode('utf-8', errors='replace')),
                                           delimiter='\t'))
                install_labels = _ocr_labels('install')
                matches = [row for row in rows
                           if row.get('text', '').strip()
                           and _ocr_fold(row['text']) in install_labels
                           and float(row.get('conf', '-1')) >= 90]
                if len(matches) == 1:
                    row = matches[0]
                    x = left + int(row['left']) + int(row['width']) / 2
                    y = top + int(row['top']) + int(row['height']) / 2
                    return {'state': 'install', 'x': x / width, 'y': y / height,
                            'engine': 'tesseract-bottom-sheet'}
        except (OSError, ValueError, TypeError, subprocess.TimeoutExpired):
            pass
    return {'state': 'unknown', 'engine': 'tesseract'}

def recognize_install(image_bytes: bytes) -> dict:
    return recognize_sheet(image_bytes, modes=('install',))
