import { randomInt } from 'node:crypto';
import type { Locator } from 'playwright';

const wait = (minimum: number, maximum: number) =>
  new Promise<void>(resolve => setTimeout(resolve, randomInt(minimum, maximum + 1)));

/** Delay each real page control click, including repeated navigation attempts. */
export async function pauseBeforeRegistrationClick() {
  await wait(300, 700);
}

export async function clickRegistrationControl(target: Locator, options?: Parameters<Locator['click']>[0]) {
  await pauseBeforeRegistrationClick();
  await target.click(options);
}

/** The appeal flow pauses before every actual link, button and checkbox action. */
export async function clickAppealControl(target: Locator, options?: Parameters<Locator['click']>[0], beforeClick?: () => Promise<boolean>) {
  await wait(500, 1100);
  if (beforeClick) await beforeClick();
  await target.click(options);
}

export async function pressAppealCheckbox(target: Locator, beforePress?: () => Promise<boolean>) {
  await wait(500, 1100);
  await beforePress?.();
  await target.press('Space', { timeout: 10000 });
}

const appealTyping = { beforeFocus: [450, 850], afterFocus: [250, 500], character: [90, 160], clickTimeout: 10000, endKey: 'Control+End' } as const;
const registrationTyping = { beforeFocus: [350, 700], afterFocus: [180, 360], character: [80, 150], clickTimeout: 8000, endKey: 'End' } as const;

/** Focus after a pause, settle, then produce one keyboard event per character. */
export function enterAppealText(input: Locator, value: string, handleInterruption?: () => Promise<boolean>) {
  return enterText(input, value, appealTyping, handleInterruption);
}

/** Pause when moving to a field, then enter text through keyboard events. */
export function enterRegistrationText(input: Locator, value: string, handleInterruption?: () => Promise<boolean>) {
  return enterText(input, value, registrationTyping, handleInterruption);
}

async function enterText(input: Locator, value: string, timing: typeof appealTyping | typeof registrationTyping,
  handleInterruption?: () => Promise<boolean>) {
  const focus = async () => {
    await wait(timing.beforeFocus[0], timing.beforeFocus[1]);
    await handleInterruption?.();
    await input.click({ timeout: timing.clickTimeout });
    await wait(timing.afterFocus[0], timing.afterFocus[1]);
  };
  await focus();
  await input.fill('');
  const delay = () => randomInt(timing.character[0], timing.character[1] + 1);
  if (!handleInterruption) {
    await input.pressSequentially(value, { delay: delay(), timeout: Math.max(30000, value.length * 350) });
    return;
  }
  let offset = 0;
  let stalled = 0;
  while (offset < value.length) {
    const interrupted = await handleInterruption();
    const needsFocus = interrupted || !await input.evaluate(element => document.activeElement === element);
    if (needsFocus) await focus();
    const before = await input.inputValue();
    if (!value.startsWith(before)) throw new Error('输入被弹窗中断后内容不一致');
    if (needsFocus || before.length !== offset) await input.press(timing.endKey);
    offset = before.length;
    const character = value.codePointAt(offset);
    if (character === undefined) break;
    try {
      // Recheck between keystrokes so a space cannot activate a newly focused consent button.
      await input.pressSequentially(String.fromCodePoint(character), { delay: delay() });
    } catch (error) {
      if (!await handleInterruption()) throw error;
    }
    const actual = await input.inputValue();
    if (!value.startsWith(actual)) throw new Error('输入被弹窗中断后内容不一致');
    stalled = actual.length > offset ? 0 : stalled + 1;
    if (stalled >= 3) throw new Error('输入连续被中断');
    offset = actual.length;
  }
}
