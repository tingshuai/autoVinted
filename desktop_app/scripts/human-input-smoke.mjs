import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import { clickRegistrationControl, enterRegistrationText } from '../dist-electron/human-input.js';

const profile = await mkdtemp('D:/CodexData/CodexDownloads/human-input-fixture-');
const app = await electron.launch({ executablePath: electronPath, args: [`--user-data-dir=${profile}`, 'scripts/browser-fixture.cjs'] });
try {
  const page = await app.firstWindow();
  await page.setContent(`<input id="first"><input id="second"><button id="action">Continue</button><script>
    window.events=[];
    for(const input of document.querySelectorAll('input')) {
      input.addEventListener('focus',()=>events.push({field:input.id,type:'focus',at:performance.now()}));
      input.addEventListener('input',()=>events.push({field:input.id,type:'input',at:performance.now(),value:input.value}));
    }
    document.querySelector('#action').addEventListener('click',()=>events.push({field:'action',type:'click',at:performance.now()}));
  </script>`);
  await enterRegistrationText(page.locator('#first'), 'abc');
  await enterRegistrationText(page.locator('#second'), 'xyz');
  assert.equal(await page.locator('#first').inputValue(), 'abc');
  assert.equal(await page.locator('#second').inputValue(), 'xyz');
  const events = await page.evaluate(() => window.events);
  for (const field of ['first', 'second']) {
    const keystrokes = events.filter(event => event.field === field && event.type === 'input' && event.value);
    assert.deepEqual(keystrokes.map(event => event.value), field === 'first' ? ['a','ab','abc'] : ['x','xy','xyz']);
    assert.ok(keystrokes[1].at - keystrokes[0].at >= 70, `${field}: typing delay missing`);
  }
  const firstEnd = events.findLast(event => event.field === 'first' && event.type === 'input').at;
  const secondFocus = events.find(event => event.field === 'second' && event.type === 'focus').at;
  const secondInput = events.find(event => event.field === 'second' && event.type === 'input' && event.value).at;
  assert.ok(secondFocus - firstEnd >= 300, 'Field switching delay missing');
  assert.ok(secondInput - secondFocus >= 150, 'Post-focus delay missing');
  for (let attempt = 0; attempt < 2; attempt++) {
    const started = await page.evaluate(() => performance.now());
    await clickRegistrationControl(page.locator('#action'));
    const click = (await page.evaluate(() => window.events)).filter(event => event.type === 'click').at(-1);
    assert.ok(click.at - started >= 270, `Button click ${attempt + 1} missed its random delay`);
  }
  await page.evaluate(() => {
    window.consentClicks = 0;
    const input = document.querySelector('#first');
    input.value = '';
    input.addEventListener('input', () => {
      if (input.value.length !== 4 || document.querySelector('#consent')) return;
      const cover = document.createElement('div');
      cover.id = 'consent';
      cover.style = 'position:fixed;inset:0;background:white;z-index:9999';
      cover.innerHTML = '<button id="accept">Accept all</button>';
      window.consentShownAt = performance.now();
      document.body.append(cover);
      cover.querySelector('button').addEventListener('click', () => { window.consentClicks++; window.consentClickedAt = performance.now(); cover.remove(); });
      cover.querySelector('button').focus();
    });
  });
  const acceptConsent = async () => {
    const button = page.locator('#accept');
    if (!await button.isVisible().catch(() => false)) return false;
    await clickRegistrationControl(button);
    return true;
  };
  await enterRegistrationText(page.locator('#first'), 'abcdefghi', acceptConsent);
  assert.equal(await page.locator('#first').inputValue(), 'abcdefghi');
  assert.equal(await page.evaluate(() => window.consentClicks), 1);
  assert.ok(await page.evaluate(() => window.consentClickedAt - window.consentShownAt >= 270));
  console.log('PASS registration typing, field switching and button click delays');
  console.log('PASS interrupted typing resumes after delayed consent click and value verification');
} finally {
  await app.close();
}
