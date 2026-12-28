"""Exact, provisional UI labels; unknown labels always fail closed."""
from __future__ import annotations

import json
import unicodedata
import xml.etree.ElementTree as ET
import re
import subprocess
from functools import lru_cache
from pathlib import Path
from .wda import WDAError

CATALOG = Path(__file__).parent / 'locales/eu_candidates.json'
LANGUAGE_DETECTOR = Path(__file__).parent / 'native/detect_ui_language.swift'
EXTRAS = {
    'search': ['搜索', '搜尋'], 'get': ['获取', '取得'], 'install': ['安装', '安裝'],
    'sign_in': ['登录', '登入', 'Log in', 'I already have an account'],
    'sign_up': ['注册', '立即加入', 'Sign up', 'Create account', 'Join now'],
    'next': ['下一步'], 'continue': ['继续', '繼續'],
    'show_password': ['显示密码', '顯示密碼'],
    'try_another_way': ['试试其他方式', '尝试其他方式', '試試其他方式'],
    'password': ['密码', '密碼'], 'always_require': ['始终要求', '始終要求'],
    'another_account': ['使用其他账号', '使用其他帳號'],
    'existing_account': ['我已有账号', '我已有帳號'],
    'apple_sign_in': ['登录', '登入', 'Sign In'],
    'not_connected': ['未连接', '无网络', '未接入', 'no network'],
    'wireless_data': ['无线数据', '無線數據'],
    'wifi_mobile': ['无线局域网与移动数据', '無線區域網路與行動數據', 'WLAN & Mobile'],
    'verify_identity': ['验证您的身份', '验证是您本人', '证明您是本人'],
    'wrong_password': ['密码错误', '密码有误'],
    'recovery_email': ['辅助邮箱', '辅助电子邮箱', '辅助邮箱地址'],
    'terms_of_service': ['服务条款', 'Terms and Conditions'],
}

def normalize(text: str) -> str:
    return ' '.join(unicodedata.normalize('NFKC', text).casefold().split())

@lru_cache(maxsize=1)
def catalog():
    data = json.loads(CATALOG.read_text(encoding='utf-8'))
    if data.get('schema') != 1:
        raise ValueError('Unsupported localization catalog schema')
    keys = data['keys']
    if len(keys) != len(set(keys)) or any(len(row) != len(keys) for row in data['locales'].values()):
        raise ValueError('Invalid localization catalog shape')
    return data

def labels(key: str) -> set[str]:
    data = catalog()
    if key in data['keys']:
        position = data['keys'].index(key)
        result = {normalize(row[position]) for row in data['locales'].values()}
    elif key in EXTRAS:
        result = set()
    else:
        raise KeyError(f'Unknown localization key: {key}')
    result.update(normalize(x) for x in EXTRAS.get(key, []))
    for extra in data.get('variants', {}).values():
        result.update(normalize(value) for value in extra.get(key, []))
    if key == 'sign_in':
        result |= labels('existing_account')
    return result

def has_localized(source: str, key: str, element_types=None) -> bool:
    try:
        root = ET.fromstring(source)
    except ET.ParseError:
        return False
    choices = labels(key)
    return any(normalize(node.get(attr, '')) in choices
               for node in root.iter() if element_types is None or node.tag in element_types
               for attr in ('name', 'label'))

def _xpath_literal(value: str) -> str:
    if "'" not in value:
        return "'" + value + "'"
    if '"' not in value:
        return '"' + value + '"'
    return 'concat(' + ', "\'", '.join("'" + part + "'" for part in value.split("'")) + ')'

def infer_ui_language(source: str) -> dict:
    """Best-effort on-device language guess; never persist or print UI text."""
    try:
        root = ET.fromstring(source)
        fragments = []
        for node in root.iter():
            if node.tag not in ('XCUIElementTypeStaticText', 'XCUIElementTypeButton'):
                continue
            value = node.get('label', '').strip()
            # Text fields and values are excluded entirely. Skip labels likely to
            # contain addresses, URLs, codes or account details.
            if not value or len(value) > 120 or re.search(r'@|https?://|\d', value, re.I):
                continue
            if value not in fragments:
                fragments.append(value)
        text = '\n'.join(fragments)[:4000]
        if len(text) < 60:
            return {'language': 'unknown'}
        result = subprocess.run(['xcrun', 'swift', str(LANGUAGE_DETECTOR)],
                                input=text.encode('utf-8'), stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, timeout=15)
        output = json.loads(result.stdout)
        code = output.get('language', '')
        confidence = output.get('confidence', 0)
        if result.returncode or not isinstance(code, str) or not re.fullmatch(r'[a-z]{2,3}', code):
            return {'language': 'unknown'}
        if not isinstance(confidence, (float, int)) or confidence < .90:
            return {'language': 'unknown'}
        # NLLanguageRecognizer may map an unsupported language to a different
        # supported one even at high confidence. This is only a search hint.
        return {'language': code, 'confidence': round(float(confidence), 3),
                'authoritative': False}
    except (ET.ParseError, OSError, subprocess.TimeoutExpired, ValueError, TypeError):
        return {'language': 'unknown'}

def find_localized(client, key: str, *, timeout: float = 10, element_types=('XCUIElementTypeButton',)):
    """Find a unique exact label only, within the already verified page context."""
    import time
    deadline = time.monotonic() + timeout
    choices = labels(key)
    while time.monotonic() < deadline:
        try:
            root = ET.fromstring(client.source())
            matches = []
            for node in root.iter():
                if node.tag not in element_types:
                    continue
                # Google/iOS can expose a disabled duplicate of the same CTA
                # (for example, a stale WebView button plus the active button).
                # It must not make a valid enabled control ambiguous.
                if node.get('visible') in ('false', '0') or node.get('enabled') in ('false', '0'):
                    continue
                node_matches = [node.get(attr, '') for attr in ('name', 'label')
                                if normalize(node.get(attr, '')) in choices]
                if node_matches:
                    matches.append((node.tag, node_matches[0], node.get('visible'), node.get('enabled')))
            if len(matches) == 1 and matches[0][2] not in ('false', '0') and matches[0][3] not in ('false', '0'):
                kind, value, _, _ = matches[0]
                literal = _xpath_literal(value)
                return client.find('xpath', f'//{kind}[@label={literal} or @name={literal}]', timeout=2)
            if len(matches) > 1:
                raise WDAError('Ambiguous localized UI controls')
        except ET.ParseError as exc:
            raise WDAError('Invalid WDA UI source') from exc
        time.sleep(0.3)
    raise WDAError('No unique known localized UI control')
