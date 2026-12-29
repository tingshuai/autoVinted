import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { desktopRoot, evidenceDir, receiptPath, sourceStamp } from './desktop-restart-state.mjs';

async function readJson(file) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function isLive(receipt) {
  if (!receipt || receipt.root !== desktopRoot || !Number.isSafeInteger(receipt.pid) ||
      !Number.isSafeInteger(receipt.workerPid) || !/^\d+$/.test(receipt.started)) return false;
  const check = `
    $app = Get-Process -Id ${receipt.pid} -ErrorAction SilentlyContinue
    $worker = Get-CimInstance Win32_Process -Filter 'ProcessId=${receipt.workerPid}'
    if ($app -and $app.StartTime.ToUniversalTime().Ticks.ToString() -eq '${receipt.started}' -and
        $app.MainWindowTitle -eq 'AutoVinted Local' -and $worker.ParentProcessId -eq $app.Id) { 'live' }
  `;
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', check],
    { encoding: 'utf8', windowsHide: true, timeout: 10000 }).trim() === 'live';
}

async function check(event) {
  if (process.platform !== 'win32') return {};
  const key = createHash('sha256').update(JSON.stringify([desktopRoot, event.session_id, event.turn_id])).digest('hex');
  const file = path.join(evidenceDir, 'turns', key + '.json');
  const before = await readJson(file);
  if (event.hook_event_name === 'UserPromptSubmit') {
    if (!before) {
      const compiledWindow = isLive(await readJson(receiptPath));
      const snapshot = { electron: await sourceStamp('src-electron'),
        renderer: compiledWindow ? await sourceStamp('src') : null };
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify(snapshot));
    }
    return {};
  }
  if (!before) return {}; // The hook may have been enabled in the middle of a turn.
  const electron = await sourceStamp('src-electron');
  const renderer = before.renderer && await sourceStamp('src');
  if (before.electron !== electron || before.renderer !== renderer) {
    const receipt = await readJson(receiptPath);
    if (receipt?.sources?.electron !== electron || (renderer && receipt.sources.renderer !== renderer) || !isLive(receipt)) {
      return { decision: 'block', reason: '本轮桌面源码有变更，当前实例缺少对应的生效回执。请在 desktop_app 执行 npm run deliver:desktop，核对运行中的功能后再交付。如用户明确取消重启或存在已核实的外部阻塞，请如实报告。' };
    }
  }
  await rm(file, { force: true });
  return {};
}

let input = '';
for await (const chunk of process.stdin) input += chunk;
try { console.log(JSON.stringify(await check(JSON.parse(input)))); }
catch (error) {
  console.error('桌面重启验收读取失败。', error.message);
  process.exitCode = 2;
}
