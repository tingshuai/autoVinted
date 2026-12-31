"""Apply the source-controlled extension to an existing WDA source tree on the signing Mac.

No download, signing credential handling, build, deployment or check is performed.
Usage: python3 extend-wda-egress.py /path/to/appium-webdriveragent
"""
import argparse
from pathlib import Path
import re

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("wda_source", type=Path)
parser.add_argument("--build-id", help="Unique ID supplied by the managed signing entry point")
args = parser.parse_args()
build_id = args.build_id or "unmanaged"
if args.build_id and not re.fullmatch(r"[0-9]{8}T[0-9]{12}Z-[a-f0-9]{8}", build_id):
    parser.error("Invalid managed WDA build identifier")
root = args.wda_source.expanduser().resolve()
target = root / 'WebDriverAgentLib/Commands/FBCustomCommands.m'
native = Path(__file__).resolve().parents[1] / 'ios_automation/vinted_automation/native'
text = target.read_text()
start, end = '// BEGIN AUTOVINTED EGRESS', '// END AUTOVINTED EGRESS'
while start in text:
    first = text.index(start)
    last = text.index(end, first) + len(end)
    text = text[:first] + text[last:]
helpers = native.joinpath('AVEgressProbe.inc').read_text()
methods = native.joinpath('AVEgressRoutes.inc').read_text()
if text.count('@implementation FBCustomCommands') != 1 or text.count('+ (NSArray *)routes') != 1:
    raise ValueError("Unsupported WDA source layout")
if helpers.count("AUTOVINTED_WDA_BUILD_unmanaged") != 1:
    raise ValueError("Missing unique build marker in the native extension")
helpers = helpers.replace("AUTOVINTED_WDA_BUILD_unmanaged", "AUTOVINTED_WDA_BUILD_" + build_id)
text = text.replace('@implementation FBCustomCommands', start + '\n' + helpers + '\n' + end + '\n@implementation FBCustomCommands', 1)
routes = '''
    [[FBRoute POST:@"/wda/autovinted/egress"].withoutSession respondWithTarget:self action:@selector(handleAVEgressStart:)],
    [[FBRoute GET:@"/wda/autovinted/egress/:nonce"].withoutSession respondWithTarget:self action:@selector(handleAVEgressResult:)],
    [[FBRoute DELETE:@"/wda/autovinted/egress/:nonce"].withoutSession respondWithTarget:self action:@selector(handleAVEgressCancel:)],
'''
anchor = text.index('@[', text.index('+ (NSArray *)routes')) + 2
text = text[:anchor] + '\n' + start + routes + end + text[anchor:]
anchor = text.rindex('@end')
text = text[:anchor] + start + '\n' + methods + '\n' + end + '\n' + text[anchor:]
for route in ('POST:@"/wda/autovinted/egress"', 'GET:@"/wda/autovinted/egress/:nonce"',
              'DELETE:@"/wda/autovinted/egress/:nonce"'):
    if text.count(route) != 1:
        raise ValueError("Missing or ambiguous enhanced WDA route: " + route)
target.write_text(text)
print('Applied AutoVinted native HTTPS extension to existing WDA source.')
