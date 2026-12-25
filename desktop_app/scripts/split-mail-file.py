"""Split an authorized mailbox text file without printing its credentials."""
import argparse
import hashlib
import json
import re
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument('source', type=Path)
parser.add_argument('--parts', type=int, default=5)
args = parser.parse_args()
if args.parts < 1:
    raise ValueError('parts must be positive')
source = args.source.resolve(strict=True)
original = source.read_bytes()
try:
    text = original.decode('utf-8-sig')
    encoding = 'utf-8-sig'
except UnicodeDecodeError:
    text = original.decode('gb18030')
    encoding = 'gb18030'
records = [line for line in text.splitlines() if re.match(r'^[A-Za-z0-9.!#$%&\x27*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}----', line.strip())]
ignored = [i + 1 for i, line in enumerate(text.splitlines()) if line.strip() and line not in records]
if len(records) < args.parts:
    raise ValueError('not enough nonblank records')
addresses = [line.split('----', 1)[0].strip().lower() for line in records]
if len(set(addresses)) != len(addresses) or any('@' not in email for email in addresses):
    raise ValueError('invalid or duplicate mailbox records')
destination = source.parent / (source.stem + f'_拆分{args.parts}份')
destination.mkdir(exist_ok=True)
files = []
offset = 0
for index in range(args.parts):
    count = len(records) // args.parts + (index < len(records) % args.parts)
    payload = ('\r\n'.join(records[offset:offset+count]) + '\r\n').encode('utf-8')
    path = destination / f'邮箱批次{index+1:02d}_{count}条.txt'
    if path.exists():
        if path.read_bytes() != payload:
            raise ValueError('existing destination differs; refusing overwrite')
    else:
        with path.open('xb') as stream:
            stream.write(payload)
    files.append({'path': str(path), 'count': count, 'sha256': hashlib.sha256(payload).hexdigest()})
    offset += count
restored = [line for item in files for line in Path(item['path']).read_text(encoding='utf-8').splitlines()]
assert restored == records
assert source.read_bytes() == original
print('EVIDENCE ' + json.dumps({'action': 'Verify lossless mailbox batches and unchanged source', 'source': str(source), 'sourceEncoding':encoding, 'ignoredNonAccountLines':ignored, 'total': len(records), 'files': files}, ensure_ascii=False))
