import { randomBytes } from 'node:crypto';
import { readFile, writeFile, chmod } from 'node:fs/promises';

// Run as the deployment owner. Never emit key material to stdout or process arguments.
const file=process.argv[2];
if (!file) throw new Error('Usage: node scripts/create-xinlan-key.mjs /protected/service.env');
const contents=await readFile(file,'utf8');
if (/^ONLINE_XINLAN_ENCRYPTION_KEY=/m.test(contents)) {
  process.stdout.write('Existing Xinlan storage key preserved\n');
} else {
  await writeFile(file,contents.replace(/\s*$/,'')+'\nONLINE_XINLAN_ENCRYPTION_KEY='+randomBytes(32).toString('base64')+'\n',{mode:0o600});
  await chmod(file,0o600);
  process.stdout.write('Xinlan storage key configured\n');
}
