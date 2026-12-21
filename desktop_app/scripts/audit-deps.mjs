import { spawnSync } from 'node:child_process';
const result = spawnSync('npm.cmd', ['audit', ...process.argv.slice(2), '--json'], { encoding: 'utf8', windowsHide: true, shell: true });
let report;
try { report = JSON.parse(result.stdout); } catch { console.error('npm audit did not return valid JSON'); process.exit(1); }
const packages = Object.entries(report.vulnerabilities ?? {}).map(([name, item]) => ({ name, severity: item.severity, direct: item.isDirect, fixAvailable: item.fixAvailable }));
console.log(JSON.stringify({ totals: report.metadata?.vulnerabilities ?? {}, packages }));
