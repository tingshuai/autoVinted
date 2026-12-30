import { PNG } from 'pngjs';
import { mkdir, writeFile } from 'node:fs/promises';
import { scenarioScreenshot } from './registration-evidence.js';
import { withSessionBlockedDetail } from './session-blocked.js';
export class EmailVerificationBlockedError extends Error {
    constructor(message) {
        super(withSessionBlockedDetail('邮箱验证页显示 Your session has been blocked，站点暂时阻断本次会话；停止重试', message));
        this.name = 'EmailVerificationBlockedError';
    }
}
export async function emailVerificationBlockError(page) {
    for (const frame of page.frames()) {
        const body = await frame.locator('body').innerText({ timeout: 1000 }).catch(() => '');
        const heading = /your session has been blocked/i.exec(body);
        if (heading)
            return new EmailVerificationBlockedError(body.slice(heading.index, heading.index + 700));
    }
    return null;
}
export async function emailVerificationSessionBlocked(page) {
    return Boolean(await emailVerificationBlockError(page));
}
export async function throwIfSessionBlocked(page, step) {
    const blocked = await emailVerificationBlockError(page);
    if (!blocked)
        return;
    await step('记录邮箱验证会话被站点阻断', async () => { }, await scenarioScreenshot(page, { action: 'email-verification-session-blocked' }, 'email-verification-session-blocked'));
    throw blocked;
}
// The iOS route identifies the dark left handle and light right target in a
// screenshot, then moves the handle along a 48-step path. Use the same cues in
// the bound desktop window when the visible challenge has that layout.
export async function resolveVisibleSlider(page, step) {
    await throwIfSessionBlocked(page, step);
    const challenge = page.locator('iframe[title*="captcha" i], iframe[title*="Verification system" i], iframe[src*="captcha-delivery.com/"]').filter({ visible: true });
    if (!await challenge.count())
        return;
    await step('记录邮箱验证滑块现场', async () => { }, await scenarioScreenshot(page, { action: 'email-slider-before' }, 'email-slider-before'));
    let renderDeadline = Date.now() + 30000;
    for (let attempt = 1; attempt <= 2; attempt++) {
        await throwIfSessionBlocked(page, step);
        if (!await challenge.count())
            return;
        const screenshot = await page.screenshot();
        const { width, height, data: pixels } = PNG.sync.read(screenshot);
        const css = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
        const scaleX = width / css.width;
        const scaleY = height / css.height;
        if (Math.abs(scaleX - scaleY) > 0.2)
            throw new Error('滑块截图与窗口尺寸不一致');
        const luma = (x, y) => {
            const index = (y * width + x) * 4;
            return (pixels[index] + pixels[index + 1] + pixels[index + 2]) / 3;
        };
        const findHandle = (low, high, leftRatio, rightRatio) => {
            const minWidth = 40;
            const maxWidth = Math.max(minWidth + 10, Math.floor(width * 0.15));
            for (let y = Math.floor(height * 0.28); y < height * 0.82; y++) {
                let left = -1;
                for (let x = Math.floor(width * leftRatio); x < width * rightRatio; x++) {
                    const match = luma(x, y) >= low && luma(x, y) <= high;
                    if (match && left < 0)
                        left = x;
                    if (match || left < 0)
                        continue;
                    const runWidth = x - left;
                    if (runWidth >= minWidth && runWidth <= maxWidth) {
                        for (let bottom = y + 36; bottom < Math.min(height, y + height * 0.12); bottom++) {
                            const border = [left, left + 1, x - 2, x - 1].filter(column => luma(column, bottom) >= low && luma(column, bottom) <= high).length;
                            if (border < 3)
                                continue;
                            let light = 0;
                            let samples = 0;
                            for (let row = y + 7; row < bottom - 6; row += 2) {
                                for (let column = left + 7; column < x - 6; column += 2) {
                                    samples++;
                                    if (luma(column, row) >= 220)
                                        light++;
                                }
                            }
                            if (samples && light / samples >= 0.55)
                                return { x: (left + x) / 2, y: (y + bottom) / 2 };
                        }
                    }
                    left = -1;
                }
            }
            return null;
        };
        const handle = findHandle(0, 90, 0.04, 0.62);
        const target = findHandle(145, 210, 0.45, 0.96);
        if (!handle || !target || target.x <= handle.x + 20 || Math.abs(target.y - handle.y) > height * 0.04) {
            if (Date.now() < renderDeadline) {
                await page.waitForTimeout(500);
                attempt--;
                continue;
            }
            await step('记录滑块未渲染的现场', async () => { }, await scenarioScreenshot(page, { action: 'email-slider-unrendered' }, 'email-slider-unrendered'));
            const directory = 'D:/CodexData/CodexDownloads/vinted-test-evidence/slider-diagnostics';
            await mkdir(directory, { recursive: true });
            const imagePath = `${directory}/unrecognized-${Date.now()}.png`;
            await writeFile(imagePath, screenshot);
            throw new Error(`滑块把手或目标无法按已知图像特征唯一核实；现场 ${imagePath}`);
        }
        const start = { x: handle.x / scaleX, y: handle.y / scaleY };
        const end = { x: target.x / scaleX, y: handle.y / scaleY };
        await page.mouse.move(start.x, start.y);
        await page.mouse.down();
        await page.mouse.move(end.x, end.y, { steps: 48 });
        await page.mouse.up();
        await page.waitForTimeout(2400);
        await throwIfSessionBlocked(page, step);
        if (!await challenge.count()) {
            await step('记录滑块通过后的页面', async () => { }, await scenarioScreenshot(page, { action: 'email-slider-cleared', attempt }, 'email-slider-cleared'));
            return;
        }
        renderDeadline = Date.now() + 30000;
    }
    await step('记录滑块仍未通过的页面', async () => { }, await scenarioScreenshot(page, { action: 'email-slider-failed' }, 'email-slider-failed'));
    throw new Error('滑块验证后页面仍显示安全挑战');
}
