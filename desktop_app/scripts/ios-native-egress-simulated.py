"""Explicitly simulated native-egress decisions; never accesses a phone or mailbox.

Only the local Recorder API is contacted. Synthetic WDA envelopes and a logical
clock exercise the production parser/probe. These results are not real network,
real device, refresh, AMG or business-account acceptance evidence.
"""
import argparse
from contextlib import contextmanager
from copy import deepcopy
from datetime import datetime, timezone
import json
from pathlib import Path
import sys
import time as wall_time
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'ios_automation'))
from db.client import Recorder
from vinted_automation import native_egress as egress
from vinted_automation.wda import WDAError
from vinted_automation.wda_bootstrap import desktop_device_key


PHONES = (
    ('00008030-00192D4402D9802E', 'iPhone12,1', '18.5'),
    ('00008101-000A4D4C116A001E', 'iPhone13,2', '16.6'),
)


class LogicalClock:
    def __init__(self):
        self.elapsed = 0.0
        self.epoch = wall_time.time()

    def monotonic(self):
        return self.elapsed

    def time(self):
        return self.epoch + self.elapsed

    def sleep(self, seconds):
        self.elapsed += max(0, seconds)


def body(provider, ip='8.8.8.8', country='GB', city='Bristol'):
    if provider == 'ipapi':
        return {'ip': ip, 'location': {'country_code': country, 'city': city}}
    if provider == 'ipwhois':
        return {'ip': ip, 'success': True, 'country_code': country, 'city': city}
    return {'ip': ip, 'country': country, 'city': city}


class FakePhone:
    """No transport is implemented: every response is an in-memory fixture."""
    def __init__(self, phone, clock, plans=None, *, corrupt=None):
        self.udid, self.product_type, self.platform_version = phone
        self.clock = clock
        self.plans = plans or {}
        self.corrupt = corrupt
        self.calls = []
        self.pending = {}

    def device_request(self, method, path, payload=None, *, timeout=None):
        self.clock.sleep(.01)
        self.calls.append({'method': method, 'path': path, 'timeout': timeout,
                           'provider': payload.get('provider') if payload else None,
                           'simulated': True})
        if method == 'POST' and path == '/wda/autovinted/egress':
            context = deepcopy(payload['context'])
            self.pending[context['nonce']] = (payload['provider'], context)
            return {'value': {'state': 'accepted', 'version': egress.VERSION, 'context': context}}
        nonce = path.rsplit('/', 1)[-1]
        if method == 'DELETE':
            self.pending.pop(nonce, None)
            return {'value': {'cancelled': True, 'version': egress.VERSION}}
        if method != 'GET' or nonce not in self.pending:
            raise AssertionError('Unexpected synthetic transport command')
        provider, context = self.pending[nonce]
        plan = deepcopy(self.plans.get(provider, {}))
        value = {'state': 'done', 'version': egress.VERSION, 'context': deepcopy(context),
                 'endpoint': egress.ENDPOINTS[provider],
                 'transport': 'phone-NSURLSession-system-network',
                 'device': {'productType': self.product_type, 'systemVersion': self.platform_version,
                            'processName': 'SIMULATED-WDA-NO-PHONE', 'pid': 0},
                 'startedAt': context['requestedAt'],
                 'finishedAt': datetime.fromtimestamp(self.clock.time(), timezone.utc).isoformat(),
                 'httpStatus': 200, 'body': body(provider), 'networkError': None,
                 'errorCategory': None, 'simulated': True}
        value.update(plan)
        if plan.get('state') == 'running':
            self.clock.sleep(.51)
        if self.corrupt == 'nonce':
            value['context']['nonce'] = 'simulated-wrong-nonce'
        elif self.corrupt == 'other-phone-context':
            value['context']['udid'] = 'SIMULATED-OTHER-UDID'
        elif self.corrupt == 'other-phone-hardware':
            value['device']['productType'] = 'SIMULATED-OTHER-PRODUCT-TYPE'
        return {'value': value}

    def providers_called(self):
        return [call['provider'] for call in self.calls if call['method'] == 'POST']


@contextmanager
def fixture_environment(root):
    original_time, original_path = egress.time, egress.rate_limit_path
    clock = LogicalClock()
    egress.time = clock
    # Never touch live per-phone provider backoff files.
    egress.rate_limit_path = lambda udid, provider: root / (udid+'-'+provider+'.json')
    try:
        yield clock
    finally:
        egress.time, egress.rate_limit_path = original_time, original_path


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def run_phone(phone, output, cycle, only=None):
    udid, product_type, version = phone
    receipt = {'udid': udid, 'productType': product_type, 'systemVersion': version,
               'simulated': True, 'realDeviceAccess': False, 'businessAccountUsed': False,
               'refreshRequested': False, 'amgRequested': False, 'mailRequested': False,
               'cases': [], 'cycle': cycle}
    with Recorder('SIMULATED iOS native HTTPS egress decisions', device_id=desktop_device_key(udid),
                  app_name='SIMULATED-WDA-NO-PHONE', flow_version=egress.VERSION,
                  labels=['simulated', 'no-real-phone', 'no-business-account', 'cycle:'+cycle]) as run:
        receipt['runId'] = run.run_id
        run.update_context(metadata={'simulated': True, 'real_phone_connected': False,
                                     'fixture_product_type': product_type, 'fixture_ios_version': version})

        def case(name, operation):
            if only and name not in only:
                return
            with run.step('SIMULATED '+name, target='in-memory native HTTPS fixtures',
                          metadata={'simulated': True, 'real_network_fault': False}) as step:
                with fixture_environment(output / 'fixtures' / cycle / udid / name) as clock:
                    value = operation(clock)
                evidence = {'name': name, 'passed': True, 'simulated': True,
                            'real_network_fault': False, **(value or {})}
                run.record_evidence(step, evidence)
                receipt['cases'].append(evidence)

        assignment = {'taskId': 'SIMULATED-'+cycle, 'pairKey': 'SIMULATED-NETWORK-'+udid,
                      'udid': udid, 'country': 'GB', 'standaloneValidation': True}

        def compare_case(before, after, comparison, proceed, changed):
            value = egress.compare_exits({'ip': before}, {'ip': after})
            require(value['comparison'] == comparison and value['continue'] is proceed and
                    value['ip_changed_confirmed'] is changed, 'Unexpected refresh comparison decision')
            return {'before': before, 'after': after, 'decision': value}

        case('same-family-changed', lambda clock: compare_case('8.8.8.8', '1.1.1.1', 'changed', True, True))
        case('same-family-unchanged', lambda clock: compare_case('8.8.8.8', '8.8.8.8', 'unchanged', False, False))
        case('ipv6-spelling-is-not-change', lambda clock: compare_case(
            '2606:4700:4700::1111', '2606:4700:4700:0000:0000:0000:0000:1111', 'unchanged', False, False))
        case('cross-family-continues-without-confirmed-change', lambda clock: compare_case(
            '8.8.8.8', '2606:4700:4700::1111', 'cross-family', True, False))

        def normalization(clock):
            normalized = {}
            for provider in ('ipinfo4', 'ipwhois', 'ipapi'):
                value = egress.normalize_result(provider, {'body': body(provider, '2606:4700:4700:0000:0000:0000:0000:1111')})
                require(value['ip'] == '2606:4700:4700::1111' and value['family'] == 6,
                        'Provider schema did not normalize IPv6')
                normalized[provider] = value
            return {'normalized': normalized}
        case('all-provider-schemas-normalize-ipv6', normalization)

        def fallback(clock):
            client = FakePhone(phone, clock, {
                'ipinfo4': {'httpStatus': None, 'errorCategory': 'tls_failed',
                            'networkError': {'domain': 'NSURLErrorDomain', 'code': -1200,
                                             'description': 'SIMULATED TLS failure'}, 'body': None},
                'ipwhois': {'body': {'success': True, 'ip': 'SIMULATED-INVALID-IP'}},
                'ipapi': {'body': body('ipapi', '1.1.1.1')},
            })
            result = egress.probe(run, client, assignment, 'simulated-fallback')
            require(client.providers_called() == ['ipinfo4', 'ipwhois', 'ipapi'], 'Fallback order changed')
            require(result['provider'] == 'ipapi', 'Third provider was not accepted')
            return {'providers': client.providers_called(), 'result': result}
        case('fixed-order-fallback', fallback)

        def first_valid(clock, *, geography=False, missing=False):
            client = FakePhone(phone, clock, {'ipinfo4': {'body': body('ipinfo4', '8.8.8.8',
                None if missing else 'US' if geography else 'GB',
                None if missing else 'SIMULATED-OTHER-CITY' if geography else 'Bristol')}})
            result = egress.probe(run, client, assignment, 'simulated-after-refresh', previous={'ip': '8.8.8.8'})
            require(client.providers_called() == ['ipinfo4'], 'Valid first result must stop provider selection')
            require(result['comparison']['comparison'] == 'unchanged' and
                    result['comparison']['continue'] is False, 'Unchanged must retain its terminal refresh decision')
            if geography:
                require('country_differs_from_assignment' in result['anomalies'], 'Geography anomaly was lost')
            if missing:
                require(result['city'] is None and 'city_unknown' in result['anomalies'], 'Unknown city was fabricated')
                require('country_comparison_unavailable' in result['anomalies'] and
                        'country_differs_from_assignment' not in result['anomalies'], 'Unknown country was reported as different')
            return {'providers': client.providers_called(), 'result': result}
        case('first-valid-unchanged-stops-no-site-shopping', lambda clock: first_valid(clock))
        case('first-valid-geography-difference-stops-no-site-shopping', lambda clock: first_valid(clock, geography=True))
        case('unknown-geography-is-recorded-without-new-blocker', lambda clock: first_valid(clock, missing=True))

        def amg_change(clock, cross=False, unchanged=False):
            address = '2606:4700:4700::1111' if cross else '8.8.8.8' if unchanged else '1.1.1.1'
            client = FakePhone(phone, clock, {'ipinfo4': {'body': body('ipinfo4', address)}})
            result = egress.probe(run, client, assignment, 'after-amg', previous={'ip': '8.8.8.8'})
            require(result['ip'] == address and client.providers_called() == ['ipinfo4'],
                    'AMG observation introduced a new blocker or retried a valid observation')
            require(result['comparison']['comparison'] == ('cross-family' if cross else 'unchanged' if unchanged else 'changed'),
                    'AMG observation did not record its actual change')
            require(result['comparison']['continue'] is True and
                    result['comparison']['phase_policy'] == 'amg-observation-only', 'AMG comparison was recorded as blocking')
            return {'result': result, 'phase_policy': 'AMG changes are observations, not new blocking conditions',
                    'amg_executed': False}
        case('amg-ip-change-is-observation-only', amg_change)
        case('amg-family-change-is-observation-only', lambda clock: amg_change(clock, True))
        case('amg-unchanged-is-observation-only', lambda clock: amg_change(clock, unchanged=True))

        def expect_failure(clock, plans=None, *, corrupt=None, assignment_override=None,
                           category=None, timeout=55):
            client = FakePhone(phone, clock, plans, corrupt=corrupt)
            try:
                egress.probe(run, client, assignment_override or assignment, 'simulated-failure', timeout=timeout)
            except WDAError as error:
                detail = getattr(error, 'evidence', {'category': 'assignment_rejected', 'detail': str(error)})
                require(detail.get('category') == category, 'Wrong failure classification: '+str(detail))
                if category == 'round_timeout':
                    require(len(client.providers_called()) == 1, 'Timed-out round queued another provider')
                    require(any(call['method'] == 'DELETE' for call in client.calls), 'Timed-out native request was not cancelled')
                return {'expected_failure': detail, 'providers': client.providers_called(), 'commands': client.calls,
                        'failure_injected': True, 'real_network_fault': False}
            raise AssertionError('Expected simulated failure was accepted')

        case('all-three-services-failed', lambda clock: expect_failure(clock, {
            'ipinfo4': {'httpStatus': None, 'errorCategory': 'dns_failed', 'body': None,
                        'networkError': {'domain': 'NSURLErrorDomain', 'code': -1003, 'description': 'SIMULATED DNS failure'}},
            'ipwhois': {'httpStatus': 503, 'errorCategory': 'http_error', 'body': {'message': 'SIMULATED unavailable'}},
            'ipapi': {'httpStatus': 429, 'errorCategory': 'rate_limited', 'retryAfter': '60', 'body': {'error': 'SIMULATED rate limit'}},
        }, category='all_services_failed'))
        case('round-timeout-cancels-without-queued-commands', lambda clock: expect_failure(
            clock, {'ipinfo4': {'state': 'running'}}, category='round_timeout', timeout=1))
        case('nonce-reuse-rejected', lambda clock: expect_failure(clock, corrupt='nonce', category='context_mismatch'))
        case('other-phone-context-rejected', lambda clock: expect_failure(
            clock, corrupt='other-phone-context', category='context_mismatch'))
        case('other-phone-hardware-rejected', lambda clock: expect_failure(
            clock, corrupt='other-phone-hardware', category='device_mismatch'))
        case('wrong-assignment-udid-rejected-before-transport', lambda clock: expect_failure(
            clock, assignment_override={**assignment, 'udid': 'SIMULATED-OTHER-UDID'}, category='assignment_rejected'))
        def rate_limit(clock):
            client = FakePhone(phone, clock, {'ipinfo4': {'httpStatus': 429, 'errorCategory': 'rate_limited',
                'retryAfter': '60', 'body': {'error': 'SIMULATED limit'}}})
            first = egress.probe(run, client, assignment, 'simulated-limit-first')
            calls = len(client.calls)
            second = egress.probe(run, client, assignment, 'simulated-limit-second')
            repeated = [item for item in client.calls[calls:] if item['method'] == 'POST']
            require(first['provider'] == second['provider'] == 'ipwhois', 'Rate limit did not use the next service')
            require([item['provider'] for item in repeated] == ['ipwhois'], 'Limited service was called before Retry-After')
            return {'retry_after_seconds': 60, 'limited_service_repeated': False, 'first': first, 'second': second}
        case('rate-limit-persists-and-skips-until-retry-after', rate_limit)
        def explicit_quota(clock):
            client = FakePhone(phone, clock, {'ipapi': {'body': {'error_code': 'ERR_FREE_TIER_EXHAUSTED',
                'error': 'SIMULATED quota exhausted'}, 'retryAfter': '120'}})
            try:
                egress.probe(run, client, assignment, 'simulated-explicit-quota', providers=['ipapi'])
            except egress.NativeProbeError as error:
                require(error.evidence['category'] == 'all_services_failed', 'Quota response was not classified as failed observation')
                require(egress.backoff_until(udid, 'ipapi') > clock.time(), 'Explicit quota response did not persist backoff')
                return {'expected_failure': error.evidence, 'backoff_persisted': True, 'provider_requests': client.providers_called()}
            raise AssertionError('Explicit quota response unexpectedly passed')
        case('explicit-provider-quota-error-persists-backoff', explicit_quota)
        receipt['passed'] = True
    return receipt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path,
                        default=Path('D:/CodexData/CodexDownloads/ios-network-evidence'))
    parser.add_argument('--only', help='Comma-separated targeted simulation cases')
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    cycle = str(uuid4())
    receipt = {'simulated': True, 'cycle': cycle, 'phones': []}
    try:
        for phone in PHONES:
            result = run_phone(phone, args.output, cycle, set(args.only.split(',')) if args.only else None)
            receipt['phones'].append(result)
            print(json.dumps({'simulated': True, 'udid': phone[0], 'runId': result['runId'],
                              'cases': len(result['cases']), 'passed': result['passed']}), flush=True)
        receipt['passed'] = all(phone['passed'] for phone in receipt['phones'])
    except Exception as error:
        receipt['passed'] = False
        receipt['error'] = {'type': type(error).__name__, 'detail': str(error)}
        raise
    finally:
        path = args.output / ('native-egress-simulated-'+cycle+'.json')
        path.write_text(json.dumps(receipt, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps({'simulated': True, 'passed': receipt['passed'], 'output': str(path)}), flush=True)


if __name__ == '__main__':
    main()
