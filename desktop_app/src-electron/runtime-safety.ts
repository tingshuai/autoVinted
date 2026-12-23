type RendererWindow = {
  isDestroyed(): boolean;
  webContents: { isDestroyed(): boolean; send(channel: string, value: unknown): void };
};

export function sendRendererEvent(window: RendererWindow | null, value: unknown) {
  if (!window || window.isDestroyed()) return false;
  try {
    const contents = window.webContents;
    if (contents.isDestroyed()) return false;
    contents.send('worker:event', value);
    return true;
  } catch (error) {
    // Native objects may be destroyed between the check and send.
    if (window.isDestroyed() || /object has been destroyed/i.test(String(error))) return false;
    throw error;
  }
}

export function sendWorkerReply(child: { connected: boolean; send(value: unknown, callback: (error: Error | null) => void): unknown }, value: unknown) {
  if (!child.connected) return false;
  try { child.send(value, () => {}); return true; }
  catch (error) {
    if (!child.connected || /channel.*closed|ERR_IPC_CHANNEL_CLOSED/i.test(String(error))) return false;
    throw error;
  }
}
