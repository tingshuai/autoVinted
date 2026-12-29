import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import type { SharedXinlanProfile, SharedXinlanService } from './shared-xinlan-types.js';

type CapturedAuthorization = { uid: string; sign: string; region?: 'mainland' | 'hongkong' };

/** This runs only on the Windows machine on which the user clicks connect. */
export async function captureLocalXinlanAuthorization(): Promise<CapturedAuthorization> {
  const { shell } = await import('electron');
  const { verifyXinlanLiveSettings } = await import('./xinlan-settings-ui.js');
  const { beginXinlanInputNotice } = await import('./xinlan-input-notice.js');
  const { requireWindowsClient } = await import('./windows-clients.js');
  const { xinlanCredentialTarget, readPendingXinlanCredentials, discardPendingXinlanCredentials } = await import('./xinlan-credential-store.js');
  const target = xinlanCredentialTarget();
  let endNotice: (() => void) | undefined;
  try {
    if (process.platform !== 'win32') throw new Error('请在已登录心蓝的 Windows 电脑上连接并共享。');
    const client = await requireWindowsClient('xinlan');
    endNotice = await beginXinlanInputNotice();
    if (!client.running && await shell.openPath(client.path)) throw new Error('无法打开心蓝，请先在本机启动并登录心蓝。');
    const receipt = await verifyXinlanLiveSettings(client.path, { credentialTarget: target, enableMsHelper: true });
    if (!receipt.credentialCaptured) throw new Error('未能自动读取心蓝授权，请确认本机已登录心蓝并启用 HTTP API 插件后重试。');
    const authorization = readPendingXinlanCredentials(target);
    if (!authorization) throw new Error('未能读取心蓝授权，请确认当前 Windows 用户可访问心蓝插件后重试。');
    return authorization;
  } catch (error) {
    if (error instanceof Error) throw new Error(error.message.replace(/。未执行导入。?$/, '。'));
    throw new Error('无法自动读取心蓝授权，请确认本机心蓝已登录后重试。');
  } finally {
    endNotice?.();
    try { discardPendingXinlanCredentials(target); } catch { /* Never expose the credential or replace the primary error. */ }
  }
}

function profileId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z0-9-]{1,100}$/i.test(value)) throw new Error('心蓝共享配置无效。');
  return value;
}

export function registerXinlanShareHandlers(options: {
  ipcMain: Pick<IpcMain, 'handle'>;
  service: () => SharedXinlanService | null;
  assertAllowed: (event: IpcMainInvokeEvent) => void;
  track: <T>(label: string, operation: () => Promise<T>) => Promise<T>;
  capture?: () => Promise<CapturedAuthorization>;
}) {
  let connecting = false;
  const service = () => {
    const current = options.service();
    if (!current) throw new Error('共享心蓝需要连接线上数据服务。');
    return current;
  };
  options.ipcMain.handle('xinlan-shared:list', event => {
    options.assertAllowed(event);
    return service().xinlanRequest<{ profiles: SharedXinlanProfile[] }>('/xinlan/profiles');
  });
  options.ipcMain.handle('xinlan-shared:connect', async (event, value: unknown = {}) => {
    options.assertAllowed(event);
    const input = value && typeof value === 'object' ? value as { profileId?: unknown; name?: unknown } : {};
    const id = input.profileId === undefined ? undefined : profileId(input.profileId);
    if (input.name !== undefined && (typeof input.name !== 'string' || input.name.length > 100)) throw new Error('名称请填写100字以内。');
    const current = service();
    if (connecting) throw new Error('正在读取本机心蓝授权，请等待完成。');
    connecting = true;
    try {
      return await options.track('连接并共享心蓝', async () => {
        const authorization = await (options.capture ?? captureLocalXinlanAuthorization)();
        return await current.xinlanRequest<{ profile: SharedXinlanProfile }>(
          id ? `/xinlan/profiles/${id}` : '/xinlan/profiles', id ? 'PATCH' : 'POST', {
            ...authorization,
            ...(input.name === undefined ? {} : { name: input.name }),
            clientTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          });
      });
    } finally { connecting = false; }
  });
  options.ipcMain.handle('xinlan-shared:update', (event, id: unknown, value: unknown) => {
    options.assertAllowed(event);
    const validId = profileId(id);
    const input = value && typeof value === 'object' ? value as { enabled?: unknown; name?: unknown } : {};
    if (input.enabled !== undefined && typeof input.enabled !== 'boolean') throw new Error('启用状态无效。');
    if (input.name !== undefined && (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 100)) throw new Error('名称请填写1至100字。');
    if (input.enabled === undefined && input.name === undefined) throw new Error('请选择需要修改的共享配置。');
    return options.track('更新共享心蓝', () => service().xinlanRequest<{ profile: SharedXinlanProfile }>(`/xinlan/profiles/${validId}`, 'PATCH', {
      ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
      ...(input.name === undefined ? {} : { name: input.name }),
    }));
  });
  options.ipcMain.handle('xinlan-shared:check', (event, id: unknown) => {
    options.assertAllowed(event);
    const validId = profileId(id);
    return options.track('核实共享心蓝', () => service().xinlanRequest<{ profile: SharedXinlanProfile }>(`/xinlan/profiles/${validId}/check`, 'POST', {}));
  });
}
