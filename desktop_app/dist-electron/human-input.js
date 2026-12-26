import { randomInt } from 'node:crypto';
const wait = (minimum, maximum) => new Promise(resolve => setTimeout(resolve, randomInt(minimum, maximum + 1)));
/** Delay each real page control click, including repeated navigation attempts. */
export async function pauseBeforeRegistrationClick() {
    await wait(300, 700);
}
export async function clickRegistrationControl(target, options) {
    await pauseBeforeRegistrationClick();
    await target.click(options);
}
/** The appeal flow pauses before every actual link, button and checkbox action. */
export async function clickAppealControl(target, options, beforeClick) {
    await wait(500, 1100);
    if (beforeClick)
        await beforeClick();
    await target.click(options);
}
export async function pressAppealCheckbox(target) {
    await wait(500, 1100);
    await target.press('Space', { timeout: 10000 });
}
/** Focus after a pause, settle, then produce one keyboard event per character. */
export async function enterAppealText(input, value, beforeFocus) {
    await wait(450, 850);
    if (beforeFocus)
        await beforeFocus();
    await input.click({ timeout: 10000 });
    await wait(250, 500);
    await input.fill('');
    await input.pressSequentially(value, { delay: randomInt(90, 161), timeout: Math.max(30000, value.length * 350) });
}
/** Pause when moving to a field, then enter text through keyboard events. */
export async function enterRegistrationText(input, value, handleInterruption) {
    await wait(350, 700);
    if (handleInterruption)
        await handleInterruption();
    try {
        await input.click({ timeout: 3000 });
    }
    catch (error) {
        if (!handleInterruption || !await handleInterruption())
            throw error;
        await wait(350, 700);
        await input.click({ timeout: 3000 });
    }
    await wait(180, 360);
    await input.fill('');
    if (!handleInterruption) {
        await input.pressSequentially(value, { delay: randomInt(80, 151) });
        return;
    }
    let offset = 0;
    let stalled = 0;
    while (offset < value.length) {
        const interrupted = await handleInterruption();
        if (interrupted || !await input.evaluate(element => document.activeElement === element)) {
            await wait(350, 700);
            await input.click();
            await wait(180, 360);
        }
        const before = await input.inputValue();
        if (!value.startsWith(before))
            throw new Error('注册输入被弹窗中断后内容不一致');
        offset = before.length;
        if (offset === value.length)
            break;
        try {
            await input.press('End');
            await input.pressSequentially(value.slice(offset, offset + 3), { delay: randomInt(80, 151) });
        }
        catch (error) {
            if (!await handleInterruption())
                throw error;
        }
        const actual = await input.inputValue();
        if (!value.startsWith(actual))
            throw new Error('注册输入被弹窗中断后内容不一致');
        stalled = actual.length > offset ? 0 : stalled + 1;
        if (stalled >= 3)
            throw new Error('注册输入连续被中断');
        offset = actual.length;
    }
}
