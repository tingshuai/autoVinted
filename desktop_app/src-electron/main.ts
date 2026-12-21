import { app, BrowserWindow, ipcMain } from 'electron';
import { fork, ChildProcess } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTxt } from './shared.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let mainWindow: BrowserWindow | null = null;
let worker: ChildProcess | null = null;
function launchWorker() {
  if (worker && !worker.killed) worker.kill();
  worker = fork(path.join(__dirname, 'worker.js'), [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  worker.on('message', message => mainWindow?.webContents.send('worker:event', message));
}
app.whenReady().then(() => {
  mainWindow = new BrowserWindow({ title: 'AutoVinted', width: 1460, height: 960, minWidth: 1100, minHeight: 740,
    webPreferences: { preload: path.join(__dirname, 'preload.mjs'), contextIsolation: true, nodeIntegration: false, sandbox: false } });
  if (process.env.VITE_DEV_SERVER_URL) void mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  else void mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  launchWorker();
});
ipcMain.handle('accounts:parse', (_event, text: string) => parseTxt(text));
ipcMain.handle('worker:restart', () => { launchWorker(); return { ok: true }; });
ipcMain.handle('queue:start', (_event, accounts, concurrency) => {
  if (!worker?.connected) throw new Error('Worker is unavailable');
  worker.send({ type: 'start', accounts, concurrency }); return { accepted: true };
});
ipcMain.handle('queue:stop', () => { worker?.send({ type: 'stop' }); return { accepted: true }; });
ipcMain.handle('bitbrowser:close', (_event, windowId: string) => new Promise((resolve, reject) => {
  worker?.send({ type: 'close', windowId }, error => error ? reject(error) : resolve({ accepted: true }));
}));
app.on('before-quit', () => worker?.kill());
