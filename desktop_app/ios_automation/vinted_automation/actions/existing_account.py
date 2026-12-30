"""Handle an explicit existing-email notice in the current iOS registration."""
from __future__ import annotations

import hashlib
import random
import time
import xml.etree.ElementTree as ET

from ..localization import _xpath_literal
from ..wda import WDAError
from . import account_review
from .errors import HumanRequired


def _visible(source):
    try:
        root = ET.fromstring(source)
    except ET.ParseError as exc:
        raise WDAError('Vinted accessibility tree is unreadable') from exc
    return [node for node in root.iter() if node.get('visible') not in ('false', '0')]


def existing_email_notice(source, email):
    nodes = _visible(source)
    messages = {'this email is already registered on vinted', 'this email is already registered',
                'this email is already in use', 'email is already registered'}
    notices = [node for node in nodes if node.tag in ('XCUIElementTypeStaticText', 'XCUIElementTypeAlert',
                                                       'XCUIElementTypeOther')
               and any((node.get(key) or '').strip().rstrip('.').casefold() in messages
                       for key in ('name', 'label', 'value'))]
    fields = [node for node in nodes if node.tag == 'XCUIElementTypeTextField'
              and node.get('name') == 'email_input_text_field']
    return bool(notices) and len(fields) == 1 and (fields[0].get('value') or '').strip().casefold() == email.strip().casefold()


def _unique_button(client, names):
    nodes = [node for node in _visible(client.source())
             if node.tag in ('XCUIElementTypeButton', 'XCUIElementTypeLink')
             and node.get('enabled') not in ('false', '0')
             and any((node.get(key) or '').strip().casefold() in names for key in ('name', 'label'))]
    if len(nodes) != 1:
        return None
    node = nodes[0]
    key = 'name' if node.get('name') else 'label'
    return client.find('xpath', f"//{node.tag}[@{key}={_xpath_literal(node.get(key))} and @visible!='false' and @enabled!='false']", timeout=3)


def _field(client, name, kinds):
    nodes = [node for node in _visible(client.source()) if node.tag in kinds and node.get('name') == name
             and node.get('enabled') not in ('false', '0')]
    if len(nodes) != 1:
        raise WDAError('The Vinted login field is unavailable or ambiguous')
    node = nodes[0]
    return client.find('xpath', f"//{node.tag}[@name={_xpath_literal(name)} and @visible!='false' and @enabled!='false']", timeout=3), node.tag


def _click(client, element, sleep):
    sleep(random.uniform(.45, 1.1))
    client.click(element)


def _type(client, element, text, sleep):
    sleep(random.uniform(.45, 1.2))
    client.click(element)
    sleep(random.uniform(.35, .85))
    client.request('POST', client._session_path(f'/element/{element}/clear'), {})
    for character in text:
        client.send_keys(element, character)
        sleep(random.uniform(.10, .26))


def _profile_username(nodes):
    values = {(node.get('value') or node.get('label') or '').strip() for node in nodes
              if node.get('name') in {'profile_username', 'profile_username_value'}
              and node.tag in {'XCUIElementTypeStaticText', 'XCUIElementTypeOther'}}
    values.discard('')
    return next(iter(values)) if len(values) == 1 else None


def _verify_existing_login(run, client, email, binding, action_id, sleep):
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        nodes = _visible(client.source())
        if any('incorrect username or password' in (node.get('label') or '').casefold() for node in nodes):
            raise HumanRequired('Vinted rejected the saved store password', page='已有账号登录失败', options=['review_saved_store_password'])
        if any('your session has been blocked' in (node.get('label') or '').casefold() for node in nodes):
            raise HumanRequired('Vinted blocked this login session', page='已有账号登录会话受阻', options=['review_current_session'])
        profile = account_review._button(nodes, account_review._PROFILE)
        if profile is not None:
            sleep(random.uniform(.45, 1.1))
            account_review._tap(client, profile)
            break
        sleep(.5)
    else:
        raise HumanRequired('The signed-in profile did not appear', page='已有账号登录结果待核实', options=['review_current_session'])
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        nodes = account_review._visible(client)
        if account_review._button(nodes, account_review._SETTINGS) is not None:
            break
        sleep(.4)
    else:
        raise HumanRequired('The account profile did not expose settings', page='已有账号归属待核实', options=['review_current_session'])
    username = _profile_username(nodes)
    settings = account_review._account_settings(client, nodes, 12, sleep)
    pending, verified, matches = account_review._contact_evidence_details(settings, email)
    reached = account_review._navigation(settings, account_review._ACCOUNT_SETTINGS) is not None
    if not reached or not matches:
        raise HumanRequired('Protected settings did not confirm the selected email', page='已有账号归属待核实', options=['review_account_email'])
    notices = account_review._notices(settings) | pending
    email_verified = '待验证邮箱' in verified
    phone_verified = '待验证手机号' in verified
    status = account_review._verification_status(notices, email_verified, phone_verified)
    if status is None:
        status = '正常' if email_verified and phone_verified else '未知'
    with run.step('Confirm existing account in protected settings', target='Vinted account settings',
                  metadata={'action_id': action_id, 'email_value_recorded': False, 'username_value_recorded': False}) as sid:
        run.record_evidence(sid, {'account_settings_reached': True, 'bound_email_matches': True,
                                  'email_verified': email_verified, 'phone_verified': phone_verified,
                                  'email_pending': '待验证邮箱' in notices,
                                  'phone_pending': '待验证手机号' in notices,
                                  'identity_pending': '待验证身份ID' in notices,
                                  'status': status,
                                  **({'username_sha256': hashlib.sha256(username.encode()).hexdigest()} if username else {})})
    saved = binding.save_existing_login(run.run_id, sid, username)
    if not saved.get('saved'):
        raise WDAError('The verified existing account could not be saved')
    if status == '未知':
        raise HumanRequired('The email matches but verification status is not conclusive', page='已有账号状态待核实', options=['review_account_settings'])
    return {'action_id': action_id, 'result': 'existing_account_login_verified',
            'account_status': status, 'shop_status': status, 'document_row_updated': True}


def handle_if_existing(run, client, source, email, binding, *, action_id, sleep=time.sleep):
    if not existing_email_notice(source, email):
        return None
    if binding is None or not hasattr(binding, 'mark_existing_account'):
        raise HumanRequired('Existing account notice requires the selected desktop account',
                            page='已有账号归属待核实', options=['review_selected_account'])
    with run.step('Record existing Vinted email on registration form', target='Vinted registration form',
                  metadata={'action_id': action_id, 'email_value_recorded': False}) as sid:
        run.record_evidence(sid, {'existing_email_visible': True, 'matched_entered_email': True})
    saved = binding.mark_existing_account(run.run_id, sid)
    if not saved.get('saved'):
        raise WDAError('The existing account notice could not be saved')
    row = binding.read()
    password = (row.get('fields') or {}).get('shop_password') or ''
    if not password:
        raise HumanRequired('No saved store password is available for the existing account',
                            page='已有账号缺少店铺密码', options=['review_saved_store_password'])
    # Never use the mailbox password or the candidate generated for signup.
    login = _unique_button(client, {'log in', 'sign in', 'i already have an account'})
    if login is None:
        back = _unique_button(client, {'back', 'close'})
        if back is not None:
            _click(client, back, sleep)
            login = _unique_button(client, {'log in', 'sign in', 'i already have an account'})
    if login is None:
        raise HumanRequired('The login entry is not uniquely visible', page='已有账号登录入口待核实', options=['review_current_page'])
    _click(client, login, sleep)
    nodes = _visible(client.source())
    if not any(node.get('name') == 'email_input_text_field' for node in nodes):
        choice = _unique_button(client, {'continue with email', 'use email', 'email'})
        if choice is None:
            raise HumanRequired('The email login method is not uniquely visible', page='已有账号登录方式待核实', options=['review_current_page'])
        _click(client, choice, sleep)
    nodes = _visible(client.source())
    if any(node.get('name') == 'username_input_text_field' for node in nodes):
        raise HumanRequired('The page still shows the registration form', page='已有账号登录页面待核实', options=['review_current_page'])
    with run.step('Enter and verify existing Vinted login credentials', target='Vinted login',
                  metadata={'action_id': action_id, 'password_value_recorded': False, 'email_value_recorded': False}) as sid:
        email_field, _ = _field(client, 'email_input_text_field', {'XCUIElementTypeTextField'})
        _type(client, email_field, email, sleep)
        password_field, _ = _field(client, 'password_input_password_field', {'XCUIElementTypeSecureTextField'})
        _type(client, password_field, password, sleep)
        email_field, _ = _field(client, 'email_input_text_field', {'XCUIElementTypeTextField'})
        if client.attribute(email_field, 'value').strip().casefold() != email.strip().casefold():
            raise WDAError('The login email did not match the selected account')
        password_field, _ = _field(client, 'password_input_password_field', {'XCUIElementTypeSecureTextField'})
        if client.attribute(password_field, 'value') != password:
            show = _unique_button(client, {'show password'})
            if show is None:
                raise WDAError('The store password cannot be safely read back')
            _click(client, show, sleep)
            try:
                revealed, _ = _field(client, 'password_input_password_field', {'XCUIElementTypeTextField'})
                if client.attribute(revealed, 'value') != password:
                    raise WDAError('The store password read-back did not match')
            finally:
                hide = _unique_button(client, {'hide password'})
                if hide is not None:
                    _click(client, hide, sleep)
            if hide is None:
                raise WDAError('The password visibility could not be restored')
        run.record_evidence(sid, {'email_readback_verified': True, 'password_readback_verified': True,
                                  'password_value_recorded': False})
    submit = _unique_button(client, {'log in', 'sign in', 'continue'})
    if submit is None:
        raise HumanRequired('The login submit button is not unique', page='已有账号登录页面待核实', options=['review_current_page'])
    with run.step('Submit existing Vinted login once', target='Vinted login',
                  metadata={'action_id': action_id, 'password_value_recorded': False}) as sid:
        _click(client, submit, sleep)
        run.record_evidence(sid, {'explicit_submit_clicks': 1})
    return _verify_existing_login(run, client, email, binding, action_id, sleep)
