import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import yaml from 'js-yaml';

const [, , sourceDir, outputDir] = process.argv;
if (process.platform !== 'win32' || !sourceDir || !outputDir) {
  throw new Error('用法：在 Windows 运行 npm run stage:update -- <electron-builder输出目录> <新暂存目录>');
}
const feedManifest = path.resolve(sourceDir, 'latest.yml');
const manifestText = await readFile(feedManifest, 'utf8');
const manifest = yaml.load(manifestText);
const file = manifest?.files?.[0];
if (manifest?.files?.length !== 1 || !/^\d+\.\d+\.\d+$/.test(manifest.version)
  || file.url !== `AutoVinted-bit-${manifest.version}-Setup.exe` || !Number.isSafeInteger(file.size)) {
  throw new Error('正式更新清单须包含唯一的版本化 Windows 安装包。');
}
const target = path.resolve(outputDir);
try {
  await access(target);
  throw new Error('暂存目录已存在，请选择新目录。');
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
const stage = target + '.staging-' + process.pid;
await mkdir(path.dirname(target), { recursive: true });
await mkdir(stage);
try {
  const downloads = path.join(stage, 'downloads');
  const updates = path.join(downloads, 'updates');
  await mkdir(updates, { recursive: true });
  const installer = path.join(updates, file.url);
  await copyFile(path.resolve(sourceDir, file.url), installer);
  const hash = createHash('sha512');
  for await (const chunk of createReadStream(installer)) hash.update(chunk);
  if ((await stat(installer)).size !== file.size || hash.digest('base64') !== file.sha512) {
    throw new Error('安装包大小或 SHA-512 与正式版清单不一致。');
  }
  await copyFile(installer, path.join(downloads, 'AutoVinted-bit-Setup.exe'));
  await copyFile(path.resolve(sourceDir, file.url + '.blockmap'), installer + '.blockmap');
  await writeFile(path.join(updates, 'latest.yml'), manifestText);
  await rename(stage, target);
  console.log('已生成 v' + manifest.version + ' 官网下载和应用更新目录：' + target);
} catch (error) {
  await rm(stage, { recursive: true, force: true });
  throw error;
}
