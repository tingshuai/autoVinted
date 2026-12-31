import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface WdaPackageInfo {
  teamId: string;
  buildId: string;
  expiresAt: string;
}

type Release = WdaPackageInfo & { ipa: string; sha256: string; udids: string[] };
type Catalog = { schemaVersion: number; devices: Record<string, string>; packages: Release[] };

function parseCatalog(data: string): Catalog {
  if (Buffer.byteLength(data) > 4 * 1024 * 1024) throw new Error('WDA 签名清单过大。');
  const value = JSON.parse(data) as Catalog;
  if (value.schemaVersion !== 1 || !value.devices || typeof value.devices !== 'object' ||
      Array.isArray(value.devices) || !Array.isArray(value.packages)) throw new Error('WDA 签名清单格式错误。');
  const teams = new Set<string>();
  for (const item of value.packages) {
    if (!/^[A-Z0-9]{10}$/.test(item.teamId) || teams.has(item.teamId) ||
        !/^[0-9]{8}T[0-9]{12}Z-[0-9a-f]{8}$/.test(item.buildId) ||
        item.ipa !== item.buildId + '.ipa' || !/^[0-9a-f]{64}$/i.test(item.sha256) ||
        !Number.isFinite(Date.parse(item.expiresAt)) || !Array.isArray(item.udids) ||
        item.udids.some(udid => typeof udid !== 'string')) throw new Error('WDA 签名包条目无效或团队重复。');
    teams.add(item.teamId);
  }
  return value;
}

export function packageInfo(directory: string): Record<string, WdaPackageInfo> {
  if (!directory) return {};
  const catalog = parseCatalog(fs.readFileSync(path.join(directory, 'catalog.json'), 'utf8'));
  const result: Record<string, WdaPackageInfo> = {};
  for (const [udid, team] of Object.entries(catalog.devices)) {
    const release = catalog.packages.find(item => item.teamId === team &&
      item.udids.some(allowed => allowed.toLowerCase() === udid.toLowerCase()));
    if (release) result[udid.toLowerCase()] = {
      teamId: release.teamId, buildId: release.buildId, expiresAt: release.expiresAt,
    };
  }
  return result;
}

export function distributionCache() {
  return process.platform === 'win32' ? 'D:\\CodexData\\CodexDownloads\\wda-renewal\\distribution' :
    path.join(os.homedir(), 'CodexData', 'wda-renewal', 'windows-distribution');
}

async function digest(file: string) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

// Read only the selected distribution. IPA names are immutable; publish the catalog last.
export async function syncDistribution(source: string, destination: string) {
  if (path.resolve(source).toLowerCase() === path.resolve(destination).toLowerCase()) {
    throw new Error('请选择公司 Mac 的共享分发目录，不能选择本机同步缓存目录。');
  }
  const data = await fs.promises.readFile(path.join(source, 'catalog.json'), 'utf8');
  const catalog = parseCatalog(data);
  await fs.promises.mkdir(destination, { recursive: true });
  for (const release of catalog.packages) {
    const target = path.join(destination, release.ipa);
    try {
      if (await digest(target) === release.sha256.toLowerCase()) continue;
      throw new Error('本机已有同名 WDA 包，但摘要与来源清单不符；已停止同步并保留原文件。');
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const temporary = target + '.' + randomUUID() + '.tmp';
    try {
      await fs.promises.copyFile(path.join(source, release.ipa), temporary);
      if (await digest(temporary) !== release.sha256.toLowerCase()) throw new Error('WDA 签名包复制不完整，已保留上批清单。');
      await fs.promises.rename(temporary, target);
    } finally { await fs.promises.rm(temporary, { force: true }); }
  }
  const temporary = path.join(destination, 'catalog.' + randomUUID() + '.tmp');
  try {
    await fs.promises.writeFile(temporary, data, { flag: 'wx' });
    await fs.promises.rename(temporary, path.join(destination, 'catalog.json'));
  } finally { await fs.promises.rm(temporary, { force: true }); }
}
