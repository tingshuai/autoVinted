// Generate only the runtime modules used by this task's standalone validation.
// This is transpilation for execution; it performs no typecheck, lint or build validation.
import {stripTypeScriptTypes} from 'node:module';
import {readFile,writeFile} from 'node:fs/promises';
for(const name of ['ip-refresh','ios-refresh-attempt','ios-network','ios-account-bridge']) {
  const file='src-electron/'+name+'.ts';
  const output=stripTypeScriptTypes(await readFile(file,'utf8'),{mode:'transform',sourceUrl:file});
  await writeFile('dist-electron/'+name+'.js',output);
}
console.log('Generated standalone iOS network runtime modules (no checks).');
