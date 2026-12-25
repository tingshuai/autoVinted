import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import { clickRegistrationControl, enterRegistrationText, clickAppealControl, enterAppealText, pressAppealCheckbox } from '../dist-electron/human-input.js';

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
  await page.setContent(`<textarea id="appeal"></textarea><label><input id="agreement" type="checkbox">Agree</label><button id="continue">Continue</button><script>
    window.appealEvents=[];
    for (const id of ['appeal', 'agreement', 'continue']) {
      const control=document.getElementById(id);
      for (const type of ['focus', 'input', 'click', 'change']) control.addEventListener(type,()=>appealEvents.push({id,type,value:control.value,at:performance.now()}));
    }
  </script>`);
  const appealStart = await page.evaluate(() => performance.now());
  await enterAppealText(page.locator('#appeal'), 'Appeal');
  const appealEvents = await page.evaluate(() => window.appealEvents);
  const appealFocus = appealEvents.find(event => event.id === 'appeal' && event.type === 'focus');
  const appealInput = appealEvents.filter(event => event.id === 'appeal' && event.type === 'input' && event.value);
  assert.ok(appealFocus.at - appealStart >= 400, 'Appeal focus delay missing');
  assert.ok(appealInput[0].at - appealFocus.at >= 220, 'Appeal post-focus delay missing');
  assert.deepEqual(appealInput.map(event => event.value), ['A', 'Ap', 'App', 'Appe', 'Appea', 'Appeal']);
  assert.ok(appealInput.every((event, index) => index === 0 || event.at - appealInput[index - 1].at >= 80), 'Appeal keystroke delay missing');
  assert.equal(await page.locator('#appeal').inputValue(), 'Appeal');
  const checkboxStart = await page.evaluate(() => performance.now());
  await pressAppealCheckbox(page.locator('#agreement'));
  const checkboxChange = (await page.evaluate(() => window.appealEvents)).find(event => event.id === 'agreement' && event.type === 'change');
  assert.ok(checkboxChange.at - checkboxStart >= 450, 'Appeal checkbox delay missing');
  assert.equal(await page.locator('#agreement').isChecked(), true);
  const buttonStart = await page.evaluate(() => performance.now());
  await clickAppealControl(page.locator('#continue'));
  const buttonClick = (await page.evaluate(() => window.appealEvents)).find(event => event.id === 'continue' && event.type === 'click');
  assert.ok(buttonClick.at - buttonStart >= 450, 'Appeal button delay missing');
  console.log('PASS registration typing, field switching and button click delays');
  console.log('PASS interrupted typing resumes after delayed consent click and value verification');
  console.log('PASS appeal focus, keystrokes, checkbox and button delays');
} finally {
  await app.close();
}
