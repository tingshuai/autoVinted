"""Conservative, auditable catalog optimization using Apple simulator resources.

Only four Apple-provided store/media labels may be added. All existing candidates remain intact;
unknown-language text is never harvested from a user's screen.
"""
from __future__ import annotations

import copy
import json
import os
import plistlib
import subprocess
import tempfile
import hashlib
import re
from pathlib import Path
from .paths import codex_downloads_dir

from .localization import CATALOG, EXTRAS, catalog, normalize

RESOURCE_SUFFIXES = {'store': Path('System/Library/PrivateFrameworks/MobileStoreUI.framework'),
                     'media': Path('System/Library/PrivateFrameworks/AppleMediaServicesUI.framework')}
KEYS_BY_KIND = {'store': {'get': 'ITEM_OFFER_BUTTON_GRATIS', 'install': 'ITEM_OFFER_BUTTON_INSTALL'},
                'media': {'always_require': 'ALWAYS_REQUIRE_OPTION', 'apple_sign_in': 'SIGN_IN_BUTTON_TITLE'}}

def discover_store_resources(ios_version: str, *, kind: str = 'store') -> Path | None:
    if kind not in RESOURCE_SUFFIXES:
        raise ValueError('Unknown iOS resource kind')
    try:
        result = subprocess.run(['xcrun', 'simctl', 'list', 'runtimes', '-j'],
                                capture_output=True, timeout=15, check=True)
        runtimes = json.loads(result.stdout).get('runtimes', [])
        # Simulator resources are usable for automatic updates only when the
        # precise OS version matches the physical test environment.
        available = [r for r in runtimes if r.get('isAvailable') and r.get('platform') == 'iOS'
                     and r.get('version') == ios_version]
        available.sort(key=lambda r: tuple(int(n) for n in r.get('version', '0').split('.') if n.isdigit()), reverse=True)
        for runtime in available:
            root = Path(runtime['runtimeRoot']) / RESOURCE_SUFFIXES[kind]
            if root.is_dir():
                return root
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError):
        pass
    # Read-only cache extracted from an Apple simulator runtime image. Version
    # and each cached resource must still match its recorded digest.
    if not re.fullmatch(r'\d+\.\d+(?:\.\d+)?', ios_version):
        return None
    cache = codex_downloads_dir() / 'vinted-ios' / f'runtime-{ios_version}' / f'{kind}-resources'
    try:
        manifest = json.loads((cache / 'manifest.json').read_text())
        files = manifest['files']
        if manifest.get('ios_version') != ios_version or not isinstance(files, dict) or not files:
            return None
        for locale, expected in files.items():
            if not re.fullmatch(r'[a-z]{2}(?:_[A-Z]{2})?', locale) or not re.fullmatch(r'[0-9a-f]{64}', expected):
                return None
            data = (cache / (locale + '.lproj') / 'Localizable.strings').read_bytes()
            if hashlib.sha256(data).hexdigest() != expected:
                return None
        return cache
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return None

def _labelset(document: dict, key: str) -> set[str]:
    idx = document['keys'].index(key)
    values = {normalize(row[idx]) for row in document['locales'].values()}
    values.update(normalize(s) for s in EXTRAS.get(key, []))
    for v in document.get('variants', {}).values():
        values.update(normalize(s) for s in v.get(key, []))
    return values

def _resources(root: Path, locales, apple_keys) -> list[tuple[str, str, str]]:
    rows = []
    for language in sorted(locales):
        folder = 'pt_PT' if language == 'pt' else language
        source = root / (folder + '.lproj') / 'Localizable.strings'
        try:
            with source.open('rb') as f:
                strings = plistlib.load(f)
            for key, apple_key in apple_keys.items():
                value = strings.get(apple_key)
                if isinstance(value, str) and value.strip() and len(value) <= 80:
                    rows.append((language, key, value.strip()))
        except (OSError, ValueError, plistlib.InvalidFileException):
            continue
    return rows

def optimize_store_labels(resource_root: Path, *, catalog_path: Path = CATALOG, kind: str = 'store') -> dict:
    """Add verified missing Apple labels after coverage and safety checks.

    The score is resource coverage, not a claim of real-device success. A
    candidate with no coverage gain, a conflict, or a concurrent edit is not
    applied. Password contents, consent, legal, and other categories are never changed.
    """
    original_bytes = catalog_path.read_bytes()
    original = json.loads(original_bytes)
    if kind not in KEYS_BY_KIND:
        raise ValueError('Unknown iOS resource kind')
    apple_keys = KEYS_BY_KIND[kind]
    resources = _resources(resource_root, original['locales'], apple_keys)
    if not resources:
        return {'status': 'no_resources', 'source_entries': 0}
    old_sets = {key: _labelset(original, key) for key in apple_keys}
    candidate = copy.deepcopy(original)
    missing = [(lang, key, value) for lang, key, value in resources if normalize(value) not in old_sets[key]]
    for lang, key, value in missing:
        variant_list = candidate.setdefault('variants', {}).setdefault(lang, {}).setdefault(key, [])
        if normalize(value) not in {normalize(x) for x in variant_list}:
            variant_list.append(value)
    new_sets = {key: _labelset(candidate, key) for key in apple_keys}
    before = sum(normalize(v) in old_sets[key] for _, key, v in resources)
    after = sum(normalize(v) in new_sets[key] for _, key, v in resources)
    semantic_aliases = {'apple_sign_in': {'sign_in', 'existing_account'}}
    safe = (all(old_sets[k] <= new_sets[k] for k in apple_keys)
            and not (new_sets[list(apple_keys)[0]] & new_sets[list(apple_keys)[1]])
            and all(not (new_sets[key] & set().union(*(_labelset(original, other)
                    for other in original['keys'] if other not in apple_keys
                    and other not in semantic_aliases.get(key, set())))) for key in apple_keys)
            and candidate['keys'] == original['keys']
            and candidate['locales'] == original['locales'])
    if not safe:
        return {'status': 'rejected_safety', 'before': before, 'after': after, 'source_entries': len(resources)}
    if after <= before:
        return {'status': 'no_improvement', 'before': before, 'after': after, 'source_entries': len(resources)}
    if after != len(resources) or catalog_path.read_bytes() != original_bytes:
        return {'status': 'rejected_validation_or_concurrent_edit', 'before': before, 'after': after,
                'source_entries': len(resources)}
    # Atomic replacement only after candidate validation; never commit it.
    data = (json.dumps(candidate, ensure_ascii=False, indent=2) + '\n').encode()
    temp_name = None
    try:
        with tempfile.NamedTemporaryFile(dir=catalog_path.parent, prefix='.locale-candidate-', delete=False) as f:
            temp_name = f.name
            f.write(data)
        os.chmod(temp_name, catalog_path.stat().st_mode & 0o777)
        if catalog_path.read_bytes() != original_bytes:
            return {'status': 'concurrent_edit', 'before': before, 'after': after, 'source_entries': len(resources)}
        os.replace(temp_name, catalog_path)
        temp_name = None
        catalog.cache_clear()
    finally:
        if temp_name is not None:
            os.unlink(temp_name)
    return {'status': 'updated', 'before': before, 'after': after,
            'source_entries': len(resources), 'added_candidates': len(missing)}
