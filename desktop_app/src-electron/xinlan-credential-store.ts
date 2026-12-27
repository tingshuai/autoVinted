import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import type { BhMailerConfig } from './bhmailer-api.js';
import { nativeScripts, nativeUiPython } from './windows-clients.js';

export const xinlanRegions = {
  mainland: 'https://bsh.bhdata.com:30015/bhmailer',
  hongkong: 'https://authhk.bhdata.com:30015/bhmailer',
} as const;
export type XinlanRegion = keyof typeof xinlanRegions;

export function xinlanCredentialTarget() {
  return `AutoVinted/Xinlan/pending/${randomUUID()}`;
}

function profileTarget() {
  const directory = process.env.AUTOVINTED_APP_DATA;
  if (directory) {
    const profile = createHash('sha256').update(path.resolve(directory).toLowerCase()).digest('hex');
    return `AutoVinted/Xinlan/profile/${profile}`;
  }
}

function credentialHelper(action: 'read' | 'write' | 'delete', target: string, config?: BhMailerConfig) {
  const python = nativeUiPython();
  if (!python || process.platform !== 'win32') throw new Error('心蓝本机凭据存储不可用。');
  try {
    return execFileSync(python, [path.join(nativeScripts, 'xinlan_credentials.py'), action, target], {
      input: config ? JSON.stringify(config) : undefined,
      encoding: 'utf8', windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], timeout: 5000, maxBuffer: 8000,
    });
  } catch {
    throw new Error('无法访问 Windows 凭据管理器，请重新连接心蓝。');
  }
}

type XinlanAuthorization = { uid: string; sign: string; region?: XinlanRegion };

export function xinlanAuthorization(value: unknown): XinlanAuthorization | null {
  if (!value || typeof value !== 'object') return null;
  const { uid, sign, region } = value as Partial<XinlanAuthorization>;
  if (typeof uid !== 'string' || !/^\d{1,32}$/.test(uid.trim()) || typeof sign !== 'string' || !/^[\x21-\x7e]{6,256}$/.test(sign.trim())) return null;
  return { uid: uid.trim(), sign: sign.trim(), region: region === 'mainland' || region === 'hongkong' ? region : undefined };
}

export function readPendingXinlanCredentials(target: string) {
  return xinlanAuthorization(JSON.parse(credentialHelper('read', target)));
}

export function discardPendingXinlanCredentials(target: string) {
  credentialHelper('delete', target);
}

let loadedTarget: string | undefined;
let savedConfig: BhMailerConfig | null = null;

export function readSavedXinlanCredentials(): BhMailerConfig | null {
  const target = profileTarget();
  if (process.platform !== 'win32' || !target || !nativeUiPython()) return null;
  if (loadedTarget !== target) {
    savedConfig = null;
    loadedTarget = target;
    try {
      const raw = JSON.parse(credentialHelper('read', target)) as Partial<BhMailerConfig> | null;
      const auth = xinlanAuthorization(raw);
      if (auth && (raw?.base === xinlanRegions.mainland || raw?.base === xinlanRegions.hongkong)) {
        savedConfig = { uid: auth.uid, sign: auth.sign, base: raw.base };
      }
    } catch { /* A missing or unreadable local credential can be connected again. */ }
  }
  return savedConfig;
}

export function saveXinlanCredentials(config: BhMailerConfig) {
  const target = profileTarget();
  if (!target) throw new Error('无法确认 AutoVinted 本机用户目录。');
  credentialHelper('write', target, config);
  loadedTarget = target;
  savedConfig = config;
}
