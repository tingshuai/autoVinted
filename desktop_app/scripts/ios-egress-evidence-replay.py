"""Replay saved phone responses through the geography/comparison parser only.

This sends no phone, provider, refresh, AMG, mailbox or account commands. New
Recorder entries are explicitly labelled replay; original evidence is immutable.
"""
import argparse
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'ios_automation'))
from db.client import Recorder
from vinted_automation.native_egress import normalize_result, compare_exits, VERSION
from vinted_automation.wda_bootstrap import desktop_device_key


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('receipt', type=Path)
    args = parser.parse_args()
    original = json.loads(args.receipt.read_text(encoding='utf-8'))
    replay = {'kind': 'saved-evidence-parser-replay', 'source': str(args.receipt),
              'realNetworkRequested': False, 'originalEvidenceModified': False, 'phones': []}
    for phone in original['jobs']:
        result = {'udid': phone['udid'], 'sourceRuns': phone['runs'], 'providers': []}
        with Recorder('REPLAY saved native HTTPS geography and AMG comparisons',
                      device_id=desktop_device_key(phone['udid']), flow_version=VERSION,
                      labels=['replay', 'no-phone-access', 'no-business-account']) as run:
            result['runId'] = run.run_id
            for item in phone['providerResults']:
                if item['status'] != 'passed':
                    continue
                evidence = item['evidence']
                raw = evidence['attempts'][-1]
                with run.step('REPLAY geography '+item['provider'], target='immutable saved phone JSON',
                              metadata={'source_run_id': phone['runs']['task-two'], 'replay': True}) as step:
                    parsed = normalize_result(item['provider'], raw)
                    assert parsed['ip'] == evidence['ip'] and parsed['family'] == evidence['family']
                    if item['provider'] == 'ipapi':
                        assert parsed['city'] == raw['body']['city']
                        assert parsed['country_name'] == raw['body']['country']
                        assert parsed['country'] is None
                    run.record_evidence(step, {'replay': True, 'observed_at': raw['finishedAt'],
                        'original_context': raw['context'], 'original_body': raw['body'], 'parsed': parsed})
                    result['providers'].append({'provider': item['provider'], 'parsed': parsed})
            network = phone['evidence']['phone_network']
            with run.step('REPLAY AMG comparison', target='immutable saved phone observations',
                          metadata={'replay': True}) as step:
                comparison = compare_exits(network['after'], network['final'], phase='after-amg')
                assert comparison['comparison'] == 'unchanged' and comparison['continue'] is True
                run.record_evidence(step, {'replay': True, 'original_comparison': network['final']['comparison'],
                    'comparison': comparison, 'source_run_id': phone['runs']['task-two'],
                    'actual_flow_was_already_nonblocking': phone['networkCyclePassed']})
                result['amgComparison'] = comparison
            result['passed'] = True
        replay['phones'].append(result)
        print(json.dumps({'replay': True, 'udid': phone['udid'], 'runId': result['runId'], 'passed': True}), flush=True)
    replay['passed'] = all(item['passed'] for item in replay['phones'])
    output = args.receipt.with_name(args.receipt.stem+'-parser-replay.json')
    output.write_text(json.dumps(replay, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'replay': True, 'output': str(output), 'passed': replay['passed']}), flush=True)


if __name__ == '__main__':
    main()
