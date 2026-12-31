"""iOS 端 Vinted 登录流程: saved store login, optional four-digit activity mail.

Never registers, generates a password, reinstalls, rotates IP or submits a
six-digit registration email code. The original phone session stays alive
until the one login activity request has been observed and submitted once.
"""
import random
import re
import time
from datetime import datetime, timezone
from xml.etree import ElementTree as ET

from ..desktop_account import active_account
from ..session_wait import keep_session_alive
from ..wda import WDAError
from . import account_review, existing_account as controls
from .errors import HumanRequired
from .google_signup import VINTED_BUNDLE_ID
from .mailbox_verification import email_verification_visible, phone_registration_gate_visible


def _tap(client, names):
    element = controls._unique_button(client, set(names))
    if element is None:
        raise WDAError('iOS Vinted 登录控件不可用或不唯一：' + ', '.join(sorted(names)))
    controls._click(client, element, time.sleep)


def _field(client, name, kinds):
    deadline = time.monotonic() + 8
    while True:
        try:
            return controls._field(client, name, set(kinds))[0]
        except WDAError:
            if time.monotonic() >= deadline:
                raise
            time.sleep(.25)


def _source_after_loading(client, timeout=40):
    deadline = time.monotonic() + timeout
    while True:
        source = client.source()
        if 'splash_screen_view' not in source or time.monotonic() >= deadline:
            return source
        time.sleep(.5)


def _matching_activity_page(source, email):
    if 'two_factor_authentication_view' not in source or '4-digit code' not in source:
        return False
    masks = re.findall(r'[A-Za-z0-9.*_+\-]+@[A-Za-z0-9.\-]+', source)
    local, domain = email.casefold().split('@')
    return any('*' in value and value.split('@')[1].casefold() == domain
               and len(value.split('*')[0]) >= 3 and local.startswith(value.split('*')[0].casefold())
               for value in masks)


def _protected_email(client, email):
    nodes = account_review._visible(client)
    profile = account_review._button(nodes, account_review._PROFILE)
    if profile is None:
        return False
    time.sleep(random.uniform(.45, 1.1))
    account_review._tap(client, profile)
    deadline = time.monotonic() + 12
    while time.monotonic() < deadline:
        nodes = account_review._visible(client)
        if account_review._button(nodes, account_review._SETTINGS) is not None:
            settings = account_review._account_settings(client, nodes, 12, time.sleep)
            _pending, _verified, matches = account_review._contact_evidence_details(settings, email)
            return bool(matches and account_review._navigation(settings, account_review._ACCOUNT_SETTINGS))
        time.sleep(.4)
    return False


def _finish(run, binding, outcome, *, activity_accepted=False, protected=False):
    with run.step('Record iOS Vinted login outcome', target='selected existing account') as sid:
        run.record_evidence(sid, {'outcome': outcome, 'protected_email_matched': protected,
                                  'activity_verification_accepted': activity_accepted and outcome != 'account-blocked',
                                  'registration_submitted': False, 'six_digit_email_code_submitted': False})
    saved = binding.request('login-result', {'runId': run.run_id, 'stepId': sid})
    if not saved.get('saved'):
        raise WDAError('iOS Vinted 登录结果没有保存到线上账号')
    return {'login_outcome': outcome, 'login_completed': outcome == 'logged-in',
            'activity_verification_accepted': activity_accepted and outcome != 'account-blocked',
            'registration_submitted': False, 'code_submitted': activity_accepted}


def run(run, client):
    binding = active_account.get()
    if binding is None:
        raise WDAError('iOS Vinted 登录缺少已选中的线上账号')
    account = binding.read()
    email = account['email'].strip().casefold()
    password = account.get('fields', {}).get('shop_password', '')
    context = account.get('session_context')
    if account.get('fields', {}).get('registration_confirmed') != 'true' or not email or not password:
        raise WDAError('iOS Vinted 登录只使用已注册账号及已保存店铺密码')
    source = _source_after_loading(client)
    if _protected_email(client, email):
        return _finish(run, binding, 'logged-in', protected=True)
    source = client.source()
    if 'two_factor_authentication_view' in source:
        raise HumanRequired('原登录活动验证不属于本轮已记录的登录，停止串用验证码',
                            page='iOS Vinted 登录会话待核实', options=['review_original_login_attempt'])
    if 'banned_account_logout' in source:
        # The selected account has not been entered yet. Never assign this old
        # session's ban to the account that the user just selected.
        with run.step('Leave the ended previous Vinted session before selected login') as sid:
            _tap(client, {'log out'})
            time.sleep(.7)
            if controls._unique_button(client, {'log out', 'yes, log out'}) is not None:
                _tap(client, {'log out', 'yes, log out'})
            run.record_evidence(sid, {'previous_session_closed': True, 'selected_account_ban_inferred': False})
    with run.step('Open iOS Vinted existing email login'):
        source = client.source()
        if 'email_or_login_input_text_field' not in source:
            _tap(client, {'i already have an account', 'log in', 'sign in'})
            time.sleep(.7)
            if 'email_or_login_input_text_field' not in client.source():
                _tap(client, {'continue with email', 'use email', 'email'})
        if 'username_input_text_field' in client.source():
            raise WDAError('检测到注册表单，iOS Vinted 登录不会填写或提交注册')
    with run.step('Type and verify the saved iOS Vinted login credentials') as sid:
        field = _field(client, 'email_or_login_input_text_field', {'XCUIElementTypeTextField'})
        controls._type(client, field, email, time.sleep)
        field = _field(client, 'password_input_password_field', {'XCUIElementTypeSecureTextField'})
        controls._type(client, field, password, time.sleep)
        email_field = _field(client, 'email_or_login_input_text_field', {'XCUIElementTypeTextField'})
        if client.attribute(email_field, 'value').strip().casefold() != email:
            raise WDAError('iOS Vinted 登录邮箱回读不一致')
        field = _field(client, 'password_input_password_field', {'XCUIElementTypeSecureTextField'})
        if client.attribute(field, 'value') != password:
            _tap(client, {'show password'})
            try:
                field = _field(client, 'password_input_password_field', {'XCUIElementTypeTextField'})
                if client.attribute(field, 'value') != password:
                    raise WDAError('iOS Vinted 店铺密码回读不一致')
            finally:
                _tap(client, {'hide password'})
        run.record_evidence(sid, {'email_readback_verified': True, 'password_readback_verified': True,
                                  'mailbox_password_used': False, 'credential_values_recorded': False})
    with run.step('Prepare shared Xinlan for iOS Vinted login activity') as sid:
        prepared = binding.request('login-prepare', {})
        run.record_evidence(sid, prepared)
    with run.step('Submit iOS Vinted existing login once') as sid:
        button = controls._unique_button(client, {'log in', 'sign in'})
        if button is None:
            raise WDAError('iOS Vinted 登录提交按钮不可用或不唯一')
        time.sleep(random.uniform(.45, 1.1))
        attempt = binding.request('login-attempt', {'runId': run.run_id, 'stepId': sid})
        client.click(button)
        run.record_evidence(sid, {'explicit_login_submits': 1, 'registration_submits': 0,
                                  'requested_at': attempt['requestedAt'], 'mailbox_task_id': attempt['taskId']})
    activity_accepted = False
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        source = client.source()
        if _matching_activity_page(source, email):
            with run.step('Read current iOS Vinted login activity code from shared Xinlan') as sid:
                with keep_session_alive(client, run, sid) as wait:
                    wait.tick(force=True)
                    found = binding.request('login-code', {'email': email, 'requestedAfter': attempt['requestedAt']})
                    wait.tick(force=True)
                current = binding.read()
                if current.get('session_context') != context or current.get('email') != email:
                    raise WDAError('等待登录码期间账号、设备或原网络归属发生变化')
                if not _matching_activity_page(client.source(), email):
                    raise WDAError('收到登录码时已离开原账号活动验证页，未填码')
                receipt = found.get('receipt') or {}
                expires = datetime.fromisoformat(receipt.get('expiresAt', '').replace('Z', '+00:00')).timestamp()
                code = found.get('code', '')
                if not re.fullmatch(r'\d{4}', code) or expires <= time.time() + 10:
                    raise WDAError('本轮登录码格式或当前有效期不满足提交条件')
                run.record_evidence(sid, {'fresh_four_digit_code_received': True, 'original_session_verified': True,
                                          'receipt': receipt, 'code_value_recorded': False})
            # This native activity screen can advance as soon as the fourth
            # digit is entered. Fence that one entry before touching the field.
            with run.step('Record the single iOS Vinted login code entry attempt') as sid:
                binding.request('login-code-entry', {'runId': run.run_id, 'stepId': sid})
                run.record_evidence(sid, {'entry_attempt_saved_before_typing': True})
            with run.step('Type and verify the four-digit iOS Vinted login code') as sid:
                nodes = [n for n in ET.fromstring(client.source()).iter('XCUIElementTypeTextField')
                         if n.get('visible') not in {'false', '0'} and n.get('enabled') not in {'false', '0'}]
                if len(nodes) != 1:
                    raise WDAError('iOS 登录活动验证码输入框不唯一')
                field = client.find('xpath', "//XCUIElementTypeTextField[@visible!='false' and @enabled!='false']", timeout=3)
                controls._type(client, field, code, time.sleep)
                if client.attribute(field, 'value').strip() != code:
                    raise WDAError('四位登录验证码回读不一致，未提交')
                run.record_evidence(sid, {'code_readback_verified': True, 'code_length': 4})
            with run.step('Submit iOS Vinted login activity code once') as sid:
                source = client.source()
                automatic = not _matching_activity_page(source, email)
                button = None if automatic else controls._unique_button(client, {'verify'})
                if not automatic and button is None:
                    source = client.source()
                    automatic = not _matching_activity_page(source, email)
                if not automatic and button is None:
                    raise WDAError('登录码已回读，但原活动页提交按钮不可用；未重复输入或提交')
                if time.time() >= expires - 5:
                    raise WDAError('登录码已过期，停止额外提交并保留输入尝试')
                if not automatic:
                    time.sleep(random.uniform(.45, 1.1))
                binding.request('login-code-submit', {'runId': run.run_id, 'stepId': sid,
                                'mechanism': 'automatic-advance' if automatic else 'verify-button'})
                if not automatic:
                    client.click(button)
                run.record_evidence(sid, {'explicit_submit_clicks': 0 if automatic else 1, 'code_length': 4,
                                          'automatic_advance_observed': automatic,
                                          'full_code_readback_verified': True})
            activity_accepted = True
            deadline = time.monotonic() + 90
            break
        if account_review.has_visible_ban_notice(ET.fromstring(source), getattr(client, 'device_route', None)):
            return _finish(run, binding, 'account-blocked')
        if email_verification_visible(client, source):
            return _finish(run, binding, 'email-verification')
        if phone_registration_gate_visible(source):
            return _finish(run, binding, 'phone-verification')
        if _protected_email(client, email):
            return _finish(run, binding, 'logged-in', protected=True)
        if 'incorrect username or password' in source.casefold():
            raise WDAError('平台明确拒绝已保存店铺密码，未重复登录')
        time.sleep(.7)
    while activity_accepted and time.monotonic() < deadline:
        source = client.source()
        if account_review.has_visible_ban_notice(ET.fromstring(source), getattr(client, 'device_route', None)):
            return _finish(run, binding, 'account-blocked', activity_accepted=True)
        if email_verification_visible(client, source):
            return _finish(run, binding, 'email-verification', activity_accepted=True)
        if phone_registration_gate_visible(source):
            return _finish(run, binding, 'phone-verification', activity_accepted=True)
        if _protected_email(client, email):
            return _finish(run, binding, 'logged-in', activity_accepted=True, protected=True)
        if any(text in source.casefold() for text in ('incorrect code', 'code has expired', 'invalid code')):
            raise WDAError('平台拒绝本轮登录码，未重复提交')
        time.sleep(.7)
    raise WDAError('本轮 iOS 登录结果尚不明确，保留原尝试，未重复提交')
