"""Apply the source-controlled extension to an existing WDA source tree on the signing Mac.

No download, signing credential handling, build, deployment or check is performed.
Usage: python3 extend-wda-egress.py /path/to/appium-webdriveragent
"""
from pathlib import Path
import sys

root = Path(sys.argv[1]).expanduser().resolve()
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
target.write_text(text)
print('Applied AutoVinted native HTTPS extension to existing WDA source.')
