import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectXinlanSettings, xinlanImportSettings } from '../dist-electron/xinlan-settings.js';

const fixture = '<Settings>' + xinlanImportSettings.map(([key,,value]) => `<${key}>${value}</${key}>`).join('') + '</Settings>';
test('only the three requested active options; inactive keep-forward does not block', () => {
  assert.equal(inspectXinlanSettings(fixture.replace('</Settings>', '<Custom3KeepForward>True</Custom3KeepForward></Settings>')).valid, true);
});
test('every missing, duplicate or wrong required setting blocks import', () => {
  for (const [key,,value] of xinlanImportSettings) {
    const tag = `<${key}>${value}</${key}>`;
    assert.equal(inspectXinlanSettings(fixture.replace(tag, '')).valid, false, key);
    assert.equal(inspectXinlanSettings(fixture.replace(tag, tag + tag)).valid, false, key);
    assert.equal(inspectXinlanSettings(fixture.replace(tag, `<${key}>unknown</${key}>`)).valid, false, key);
  }
});
