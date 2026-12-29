const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const runtime = path.resolve(__dirname, '../runtime/python');
const receipt = path.resolve(runtime, '../verified-python.sha256');

async function digest(directory) {
  const hash = createHash('sha256');
  async function visit(relative) {
    const entries = await fs.readdir(path.join(directory, relative), { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      if (entry.isDirectory() && entry.name === '__pycache__') continue;
      const name = path.posix.join(relative, entry.name);
      if (entry.isDirectory()) await visit(name);
      else {
        if (!entry.isFile()) throw new Error('Unexpected Python runtime entry: ' + name);
        const data = await fs.readFile(path.join(directory, name));
        hash.update(name + '\0' + createHash('sha256').update(data).digest('hex') + '\n');
      }
    }
  }
  await visit('');
  return hash.digest('hex');
}
module.exports = { runtime, receipt, digest };
