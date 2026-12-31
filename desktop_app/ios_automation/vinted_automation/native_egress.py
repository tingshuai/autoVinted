"""Phone-process HTTPS observations via the device's existing USB WDA lease.

No browser, AX, OCR, host proxy lookup, or explicit proxy is used. Provider
fallback is only for failed observations, never to obtain a preferred address.
"""
from datetime import datetime, timezone
import ipaddress
import json
import re
import time
from email.utils import parsedate_to_datetime
from uuid import uuid4

from .wda import WDAError
from .paths import codex_data_dir

VERSION = 'autovinted-native-https-v1'
ENDPOINTS = {'ipinfo4': 'https://ipinfo.io/json', 'ipinfo6': 'https://v6.ipinfo.io/json',
             'ipwhois': 'https://ipwho.is/', 'ipapi': 'https://api.ipapi.is/'}


def rate_limit_path(udid, provider):
    # Separate files prevent concurrent phones from overwriting each other's backoff.
    import hashlib
    return codex_data_dir() / 'vinted-automation/native-egress-limits' / (hashlib.sha256((udid.casefold()+provider).encode()).hexdigest()+'.json')


def backoff_until(udid, provider, reply=None):
    path = rate_limit_path(udid, provider)
    if reply is None:
        try: return float(json.loads(path.read_text())['until'])
        except (OSError, ValueError, KeyError, TypeError): return 0
    retry_after = str(reply.get('retryAfter') or '')
    try: until = time.time()+max(1, int(retry_after))
    except ValueError:
        try: until = parsedate_to_datetime(retry_after).timestamp()
        except (TypeError, ValueError): until = time.time()+86400
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({'until': until, 'provider': provider, 'reason': reply.get('errorCategory')}))
    return until


class NativeProbeError(WDAError):
    def __init__(self, reason, evidence):
        super().__init__(reason)
        self.evidence = evidence


def require_extension(client):
    """Read-only capability request before changing the phone's network."""
    try:
        result = client.device_request('GET', '/wda/autovinted/egress/'+uuid4().hex, timeout=5).get('value', {})
    except WDAError as error:
        raise WDAError('当前签名 WDA 没有可用的原生 HTTPS 探测接口；停止，不使用 Safari 代替',
                       diagnostics=getattr(error, 'diagnostics', {})) from error
    if result.get('version') != VERSION or result.get('state') != 'unknown_probe':
        raise WDAError('WDA 原生 HTTPS 接口版本或能力回执不符，停止网络任务')
    return {'version': VERSION, 'capability_only': True, 'https_request_sent': False}


def normalize_result(provider, reply):
    """Schema errors may fail over. Geography differences never select a new site."""
    value = reply.get('body')
    if not isinstance(value, dict):
        raise ValueError('invalid_json_object')
    if provider == 'ipwhois' and value.get('success') is not True:
        raise ValueError('provider_rejected: ' + str(value.get('message', 'unknown')))
    if value.get('error') or value.get('error_code'):
        raise ValueError('provider_rejected: ' + str(value.get('error_code') or value['error']))
    address = ipaddress.ip_address(value.get('ip', '').strip())
    if not address.is_global:
        raise ValueError('non_public_ip')
    # The anonymous ipapi tier is flat; keyed responses use location.*.
    # Its flat country is a full name, not an ISO code. Preserve it verbatim.
    location = value.get('location', value) if provider == 'ipapi' else value
    if not isinstance(location, dict):
        location = {}
    country = location.get('country_code' if provider in {'ipwhois', 'ipapi'} else 'country')
    country_name = location.get('country') if provider in {'ipwhois', 'ipapi'} else None
    if not isinstance(country_name, str) or not country_name.strip():
        country_name = None
    city = location.get('city')
    anomalies = []
    if not isinstance(country, str) or not re.fullmatch('[A-Z]{2}', country):
        anomalies.append('country_missing_or_invalid'); country = None
    if not isinstance(city, str) or not city.strip():
        anomalies.append('city_unknown'); city = None
    return {'ip': str(address), 'family': address.version, 'country': country,
            'country_name': country_name, 'city': city,
            'anomalies': anomalies}


def compare_exits(before, after, *, phase='after-refresh'):
    first, second = ipaddress.ip_address(before['ip']), ipaddress.ip_address(after['ip'])
    if first.version != second.version:
        result = {'comparison': 'cross-family', 'ip_changed_confirmed': False,
                  'continue': True, 'detail': '跨地址族，无法比较'}
    else:
        changed = first != second
        result = {'comparison': 'changed' if changed else 'unchanged',
                  'ip_changed_confirmed': changed, 'continue': changed,
                  'detail': '同地址族，IP 已改变' if changed else '同地址族，IP 未改变'}
    if phase == 'after-amg':
        result.update({'continue': True, 'phase_policy': 'amg-observation-only',
                       'detail': 'AMG 后' + result['detail'] + '；仅记录，不新增阻断'})
    return result


def probe(run, client, assignment, phase, *, previous=None, family_hint=None, timeout=55,
          providers=None):
    """One bounded round; optional provider list is for labelled standalone validation only."""
    task_id = str(assignment.get('taskId') or '')
    udid = str(getattr(client, 'udid', '') or assignment.get('udid') or '')
    if not task_id or not udid or not assignment.get('pairKey'):
        raise WDAError('Native exit probe requires the current phone/task/network assignment')
    if assignment.get('udid', udid).casefold() != udid.casefold():
        raise WDAError('Native exit probe device does not match the assigned USB lease')
    selected = providers or ['ipinfo6' if family_hint == 6 else 'ipinfo4', 'ipwhois', 'ipapi']
    if providers and not assignment.get('standaloneValidation'):
        raise WDAError('Provider overrides are limited to explicit standalone network validation')
    deadline = time.monotonic() + timeout
    attempts = []
    with run.step('Read actual phone proxy exit ' + phase, target='phone native HTTPS via USB WDA',
                  metadata={'pair_key': assignment['pairKey'], 'task_id': task_id, 'udid': udid,
                            'phase': phase, 'round_timeout_seconds': timeout,
                            'standalone_validation': bool(providers)}) as sid:
        try:
            for provider in selected:
                if time.monotonic() >= deadline:
                    raise NativeProbeError('Native phone exit round timed out', {'category': 'round_timeout'})
                nonce = uuid4().hex
                context = {'nonce': nonce, 'udid': udid, 'pairKey': assignment['pairKey'],
                           'taskId': task_id, 'runId': run.run_id, 'phase': phase,
                           'requestedAt': datetime.now(timezone.utc).isoformat()}
                attempt = {'provider': provider, 'context': context, 'endpoint': ENDPOINTS[provider]}
                attempts.append(attempt)
                until = backoff_until(udid, provider)
                if until > time.time():
                    attempt.update(errorCategory='rate_limit_backoff', retryAt=datetime.fromtimestamp(until, timezone.utc).isoformat(), requestSent=False)
                    continue
                path = '/wda/autovinted/egress/' + nonce
                active = False
                try:
                    reply = client.device_request('POST', '/wda/autovinted/egress',
                        {'context': context, 'provider': provider}, timeout=min(5, deadline-time.monotonic())).get('value', {})
                    if reply.get('version') != VERSION:
                        raise NativeProbeError('Signed WDA native HTTPS extension is unavailable', {'category': 'extension_unavailable'})
                    if reply.get('state') != 'accepted' or reply.get('context') != context:
                        raise NativeProbeError('WDA native probe is busy or context mismatched; no commands queued',
                                               {'category': 'busy_or_context_mismatch', 'reply': reply})
                    active = True
                    site_deadline = min(deadline, time.monotonic() + 17)
                    while time.monotonic() < site_deadline:
                        reply = client.device_request('GET', path, timeout=min(4, site_deadline-time.monotonic())).get('value', {})
                        if reply.get('context') != context or reply.get('version') != VERSION:
                            raise NativeProbeError('Native phone exit correlation mismatch', {'category': 'context_mismatch'})
                        if reply.get('state') == 'done':
                            active = False
                            break
                        if reply.get('state') != 'running':
                            raise NativeProbeError('Native phone probe returned an unknown state', {'category': 'unknown_state'})
                        time.sleep(min(.5, max(0, site_deadline-time.monotonic())))
                    else:
                        raise NativeProbeError('Native phone exit polling timed out; round stopped to avoid overlapping commands',
                                               {'category': 'round_timeout' if time.monotonic() >= deadline else 'control_timeout'})
                    attempt.update(reply)
                    if reply.get('endpoint') != ENDPOINTS[provider] or reply.get('transport') != 'phone-NSURLSession-system-network':
                        raise NativeProbeError('Native HTTPS endpoint/transport mismatch', {'category': 'transport_mismatch'})
                    if reply.get('errorCategory'):
                        if reply.get('httpStatus') in {429, 403}:
                            attempt['backoffUntil'] = backoff_until(udid, provider, reply)
                        continue
                    if isinstance(reply.get('body'), dict) and reply['body'].get('error_code') in {'ERR_QUOTA_EXCEEDED', 'ERR_FREE_TIER_EXHAUSTED'}:
                        attempt['errorCategory'] = 'rate_limited'
                        attempt['backoffUntil'] = backoff_until(udid, provider, attempt)
                        continue
                    device = reply.get('device') or {}
                    if (getattr(client, 'product_type', None) and device.get('productType') != client.product_type or
                        getattr(client, 'platform_version', None) and device.get('systemVersion') != client.platform_version):
                        raise NativeProbeError('Native phone hardware/OS does not match the USB lease', {'category': 'device_mismatch'})
                    try:
                        result = normalize_result(provider, reply)
                    except (ValueError, TypeError, AttributeError) as error:
                        attempt.update(errorCategory='invalid_provider_result', schemaError=str(error))
                        continue
                    if time.monotonic() >= deadline:
                        raise NativeProbeError('Native phone exit round timed out', {'category': 'round_timeout'})
                    result.update(observed_at=reply['finishedAt'], source='phone-native-https', provider=provider,
                                  endpoint=ENDPOINTS[provider], nonce=nonce, context=context,
                                  native_version=VERSION, transport=reply['transport'])
                    if result['country'] is None:
                        result['anomalies'].append('country_comparison_unavailable')
                    elif result['country'] != assignment['country']:
                        result['anomalies'].append('country_differs_from_assignment')
                    comparison = compare_exits(previous, result, phase=phase) if previous else None
                    result['comparison'] = comparison
                    run.record_evidence(sid, {**result, 'pair_key': assignment['pairKey'], 'attempts': attempts})
                    # Stop after the first valid result, including unchanged IP or geography anomalies.
                    return result
                finally:
                    if active:
                        try: client.device_request('DELETE', path, timeout=3)
                        except WDAError: pass
            raise NativeProbeError(f'All {len(selected)} requested native phone HTTPS egress services failed', {'category': 'all_services_failed'})
        except Exception as error:
            run.record_evidence(sid, {'pair_key': assignment['pairKey'], 'task_id': task_id,
                'udid': udid, 'phase': phase, 'attempts': attempts,
                'failure': getattr(error, 'evidence', {'category': 'control_error', 'detail': str(error)}),
                'driver_diagnostics': getattr(error, 'diagnostics', {}),
                'later_stages': 'not_observed_by_this_probe'})
            raise
