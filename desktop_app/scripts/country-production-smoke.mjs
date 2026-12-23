import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import electronPath from 'electron';

const database = new pg.Pool({ host: '127.0.0.1', port: 54329, database: 'autovinted', user: 'autovinted' });
async function snapshot(table) {
  const rows = (await database.query(`SELECT to_jsonb(row) - 'country_code' - 'source_contents' AS data FROM ${table} row ORDER BY id`)).rows;
  return { count: rows.length, digest: createHash('sha256').update(JSON.stringify(rows)).digest('hex') };
}
function powershell(script, env = {}) {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', timeout: 50000, env: { ...process.env, ...env },
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return result.stdout.trim();
}
try {
  const before = await Promise.all(['email_accounts', 'email_imports'].map(snapshot));
  let legacy = { refreshUrl: '', socks5: '' };
  try {
    const data = JSON.parse(await readFile(path.join(process.env.APPDATA, 'autovinted', 'system-config.json'), 'utf8'));
    legacy = { ...legacy, ...data };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const priorConfigTable = (await database.query("SELECT to_regclass('country_config') AS name")).rows[0].name;
  if (priorConfigTable) {
    const saved = await database.query(`SELECT refresh_url AS "refreshUrl", socks5 FROM country_config WHERE country_code='GB'`);
    legacy = saved.rows[0] ?? legacy;
  }
  const pid = Number(powershell(String.raw`
    $ErrorActionPreference='Stop'
    $workers = Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | Where-Object {
      $_.ExecutablePath -eq $env:VINTED_ACCEPT_ELECTRON -and $_.CommandLine -match 'dist-electron\\worker\.js$'
    }
    foreach ($worker in $workers) {
      $parent = Get-Process -Id $worker.ParentProcessId -ErrorAction SilentlyContinue
      if ($parent -and $parent.MainWindowHandle -ne 0) {
        [void]$parent.CloseMainWindow()
        if (!$parent.WaitForExit(10000)) { throw 'Existing AutoVinted did not close cleanly' }
      }
    }
    Remove-Item Env:VITE_DEV_SERVER_URL -ErrorAction SilentlyContinue
    Remove-Item Env:VINTED_DESKTOP_DATABASE -ErrorAction SilentlyContinue
    $app = Start-Process -FilePath $env:VINTED_ACCEPT_ELECTRON -ArgumentList '--force-renderer-accessibility','.' -WorkingDirectory $env:VINTED_ACCEPT_WORKDIR -PassThru
    Write-Output $app.Id
  `, { VINTED_ACCEPT_ELECTRON: electronPath, VINTED_ACCEPT_WORKDIR: process.cwd() }));
  assert.ok(Number.isInteger(pid) && pid > 0);
  powershell(String.raw`
    $ErrorActionPreference='Stop'
    Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
    for ($i=0; $i -lt 40; $i++) {
      $app = Get-Process -Id ([int]$env:VINTED_ACCEPT_PID)
      if ($app.MainWindowHandle -ne 0) {
        $root = [Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle)
        $condition = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, [string][char]0x56fd + [char]0x5bb6)
        $selector = $root.FindFirst([Windows.Automation.TreeScope]::Descendants,$condition)
        $worker = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($app.Id)" | Where-Object CommandLine -Match 'dist-electron\\worker\.js$'
        if ($selector -and $worker) { exit 0 }
      }
      Start-Sleep -Milliseconds 500
    }
    throw 'New AutoVinted window, country selector, or worker was not found'
  `, { VINTED_ACCEPT_PID: String(pid) });
  const after = await Promise.all(['email_accounts', 'email_imports'].map(snapshot));
  assert.deepEqual(after, before);
  assert.deepEqual((await database.query('SELECT code FROM countries ORDER BY code')).rows, [{ code: 'GB' }]);
  const config = (await database.query('SELECT refresh_url AS "refreshUrl", socks5 FROM country_config WHERE country_code=$1', ['GB'])).rows[0];
  assert.ok(config && legacy.refreshUrl === config.refreshUrl && legacy.socks5 === config.socks5, 'Existing config values do not match');
  const scoped = (await database.query(`SELECT
    (SELECT count(*)::int FROM email_accounts WHERE country_code='GB') AS accounts,
    (SELECT count(*)::int FROM email_imports WHERE country_code='GB') AS imports,
    (SELECT count(*)::int FROM email_imports WHERE country_code='GB' AND source_contents IS NULL) AS missing_originals,
    (SELECT jsonb_array_length(stages->'prepare') + jsonb_array_length(stages->'registration') FROM country_workflows WHERE country_code='GB' AND version=1) AS steps`)).rows[0];
  assert.equal(scoped.accounts, before[0].count);
  assert.equal(scoped.imports, before[1].count);
  assert.equal(scoped.steps, 13);
  const { rows: [workflow] } = await database.query(`
    SELECT stages->'launch' AS launch FROM country_workflows WHERE country_code='GB' ORDER BY version DESC LIMIT 1`);
  assert.deepEqual(workflow?.launch, ['prepare', 'registration', 'appeal_if_banned']);
  console.log('PASS production restart and migration', JSON.stringify(scoped));
} finally {
  await database.end();
}
