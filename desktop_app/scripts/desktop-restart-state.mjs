import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const desktopRoot = fileURLToPath(new URL('../', import.meta.url));
export const evidenceDir = 'D:/CodexData/CodexDownloads/vinted-test-evidence';
export const receiptPath = path.join(evidenceDir, 'production-restart.json');

export async function fileHashes(directory) {
  const files = await readdir(directory, { recursive: true, withFileTypes: true });
  const hashes = {};
  for (const file of files.filter(entry => entry.isFile())) {
    const absolute = path.join(file.parentPath, file.name);
    hashes[path.relative(directory, absolute)] = createHash('sha256').update(await readFile(absolute)).digest('hex');
  }
  return hashes;
}

export async function sourceStamp(directory) {
  const hashes = await fileHashes(path.join(desktopRoot, directory));
  return createHash('sha256').update(JSON.stringify(Object.entries(hashes).sort())).digest('hex');
}
