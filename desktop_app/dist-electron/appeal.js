import { randomInt } from 'node:crypto';
import { verifyVintedPage } from './registration.js';
import { scenarioScreenshot } from './registration-evidence.js';
import { clickAppealControl, enterAppealText, pressAppealCheckbox } from './human-input.js';
import { acceptVintedPrivacy } from './privacy-consent.js';
const openings = [
    'I am appealing the permanent restriction on this Vinted account.',
    'Please review the decision to permanently block my account.',
    'I would like to challenge the account ban described in your notice.',
    'Could your moderation team reconsider the permanent suspension of my account?',
    'I am writing to request a review of the decision in my account ban notice.',
    'I would appreciate a manual review of the restriction placed on my Vinted account.',
];
const requests = [
    'Please compare the decision with the registration and account activity records and let me know which particular activity prompted the ban.',
    'Could you check the account history around registration and clarify which action the moderation decision concerns?',
    'Please review the events around account creation and explain the specific basis for keeping the restriction if it is upheld.',
    'I would be grateful if a reviewer could check the registration history and identify the activity I should address in response to the notice.',
    'Please look at the activity recorded when the account was set up. If further information would help you assess the decision, please let me know what you need.',
];
export const englishAppeals = openings.flatMap(opening => requests.map(request => `${opening} ${request} If the restriction was applied in error, please restore access. Thank you for reviewing my case.`));
const appealPath = /^\/dsa\/(?:appeal_education|notice_appeal)$/;
const locales = {
    en: {
        inbox: /^(?:Inbox|Messages)$/i, notice: /^Account banned$/i, appeal: /^appeal$/i,
        eligibility: /none of the above apply to my case/i, acknowledgement: /I acknowledge and wish to continue/i,
        continue: /^Continue$/i, form: /^Appeal a decision$/i, submit: /^Submit appeal$/i,
        support: /^Vinted support$/i, templates: englishAppeals,
    },
};
export function isAppealAcknowledgement(text) {
    const value = text.replace(/\s+/g, ' ').trim();
    return /(?:our team has received your appeal|we (?:have|['’]ve) received your appeal)/i.test(value)
        || (/this is an automated response/i.test(value)
            && /our team is working on your request\. please allow up to \d+ days for us to reply/i.test(value)
            && /you don.t need to create another ticket for this issue/i.test(value)
            && /team vinted/i.test(value));
}
async function one(locator, error) {
    const visible = locator.filter({ visible: true });
    await visible.first().waitFor({ timeout: 10000 }).catch(() => { throw new Error(error); });
    if (await visible.count() !== 1)
        throw new Error(error);
    return visible;
}
export async function appealAccount(page, platformUrl, country, step, pending, persist) {
    const location = () => verifyVintedPage(page.url(), platformUrl);
    location();
    const language = (await page.locator('html').getAttribute('lang'))?.toLowerCase().split('-')[0];
    if (country !== 'GB' || (language && language !== 'en'))
        throw new Error('该国家或页面语言尚未配置申诉流程');
    const labels = locales.en;
    const consent = async () => {
        location();
        return acceptVintedPrivacy(page, step, 'appeal');
    };
    const clickNavigation = async (target) => {
        const options = { timeout: 3000 };
        try {
            await clickAppealControl(target, options, consent);
        }
        catch (error) {
            if (!(error instanceof Error) || error.name !== 'TimeoutError' || !await consent())
                throw error;
            await clickAppealControl(target, options, consent);
        }
    };
    const capture = async (key) => step('记录申诉页面场景', async () => { }, await scenarioScreenshot(page, { action: key }, key));
    const isThread = (url) => /^\/inbox\/[^/]+\/?$/.test(url.pathname);
    const appealLink = () => page.getByRole('link', { name: labels.appeal });
    const inbox = () => page.locator('header a[href="/inbox"]').or(page.getByRole('link', { name: labels.inbox }));
    const receipt = async (attempt) => {
        await page.waitForURL(isThread, { waitUntil: 'commit', timeout: 12000 });
        location();
        await consent();
        // Vinted now acknowledges appeals in the original moderation conversation.
        // Match the saved decision and exact outgoing body before accepting a receipt.
        const sameDecision = location().pathname === attempt.decision;
        if (!sameDecision)
            await page.getByText(labels.support).filter({ visible: true }).first().waitFor({ timeout: 12000 });
        const normalize = (value) => value.replace(/\s+/g, ' ').trim();
        await page.waitForFunction(body => [...document.querySelectorAll('p, div, span')].some(element => element.getClientRects().length && element.textContent?.replace(/\s+/g, ' ').trim() === body), normalize(attempt.body), { timeout: 12000 });
        const deadline = Date.now() + 12000;
        while (!isAppealAcknowledgement(await page.locator('body').innerText())) {
            if (Date.now() > deadline)
                throw new Error('未识别到对应申诉的官方客服回执');
            await new Promise(resolve => setTimeout(resolve, 200));
        }
        await capture('appeal-support-receipt');
    };
    if (pending) {
        const saved = pending;
        await step('恢复并核对已尝试提交的申诉', async () => {
            if (!isThread(location())) {
                const target = saved.decision;
                if (!/^\/inbox\/[a-z0-9-]+\/?$/i.test(target))
                    throw new Error('保存的申诉通知无效');
                await page.goto(new URL(target, platformUrl).href, { waitUntil: 'commit', timeout: 15000 });
            }
            await receipt(saved);
            await persist(saved, true);
        });
        return;
    }
    await step('打开收件箱', async () => {
        const current = location();
        if (appealPath.test(current.pathname)) {
            const conversation = current.searchParams.get('conversation_id');
            if (!conversation || !/^[a-z0-9-]+$/i.test(conversation))
                throw new Error('无法识别当前申诉对应的封禁通知');
            await page.goto(new URL(`/inbox/${conversation}`, current).href, { waitUntil: 'commit', timeout: 10000 });
            location();
            return;
        }
        if (/^\/inbox(?:\/|$)/.test(current.pathname))
            return;
        await consent();
        const banInbox = page.getByRole('button', { name: /^Go to Inbox$/i })
            .or(page.getByRole('link', { name: /^Go to Inbox$/i })).filter({ visible: true });
        const entry = await banInbox.count() === 1 ? banInbox : await one(inbox(), '找不到唯一的收件箱入口');
        await clickNavigation(entry);
        await page.waitForURL(url => /^\/inbox(?:\/|$)/.test(url.pathname), { waitUntil: 'commit', timeout: 10000 });
        location();
    });
    const decision = await step('定位官方封禁通知', async () => {
        // Inbox can auto-select the notice before its message and appeal link finish
        // rendering. The sidebar and conversation title then contain the same text.
        const deadline = Date.now() + 15000;
        let selected = false;
        while (Date.now() < deadline) {
            if (isThread(location()) && await appealLink().filter({ visible: true }).count() === 1)
                break;
            if (!isThread(location()) && !selected) {
                const notices = page.getByText(labels.notice, { exact: true }).filter({ visible: true });
                if (await notices.count() === 1) {
                    await clickNavigation(notices);
                    selected = true;
                }
            }
            await new Promise(resolve => setTimeout(resolve, 150));
        }
        await page.waitForURL(isThread, { waitUntil: 'commit', timeout: 10000 });
        const link = await one(appealLink(), '找不到唯一的官方申诉链接');
        const thread = location().pathname;
        const target = new URL(await link.getAttribute('href') ?? '', page.url());
        verifyVintedPage(target.href, platformUrl);
        if (!appealPath.test(target.pathname) ||
            target.searchParams.get('conversation_id') !== thread.split('/')[2])
            throw new Error('申诉入口与封禁通知不匹配');
        await clickNavigation(link);
        await page.waitForURL(url => url.pathname === target.pathname, { waitUntil: 'commit', timeout: 10000 });
        location();
        return thread;
    });
    const acknowledge = async (name) => {
        location();
        await consent();
        const checkbox = await one(page.getByRole('checkbox', { name }), '找不到唯一的申诉复选框');
        if (!await checkbox.isEnabled())
            throw new Error('申诉复选框不可用');
        if (!await checkbox.isChecked())
            await pressAppealCheckbox(checkbox);
        if (!await checkbox.isChecked())
            throw new Error('申诉复选框未勾选成功');
        await clickNavigation(await one(page.getByRole('button', { name: labels.continue }), '找不到唯一的继续按钮'));
    };
    await one(page.getByRole('checkbox', { name: labels.eligibility }), '找不到唯一的申诉复选框');
    await capture('appeal-eligibility');
    await step('确认申诉资格', () => acknowledge(labels.eligibility));
    await one(page.getByRole('checkbox', { name: labels.acknowledgement }), '找不到唯一的申诉复选框');
    await capture('appeal-conditions');
    await step('确认申诉条件', () => acknowledge(labels.acknowledgement));
    const template = randomInt(labels.templates.length);
    const body = labels.templates[template];
    const attempt = { decision, body, template: template + 1 };
    await step(`填写申诉模板 ${attempt.template}`, async () => {
        await one(page.getByRole('heading', { name: labels.form }), '未识别到申诉表单');
        location();
        if (location().pathname !== '/dsa/notice_appeal')
            throw new Error('当前页面不是官方申诉表单');
        const input = await one(page.locator('textarea[name="message"]'), '找不到唯一的申诉正文输入框');
        const max = Number(await input.getAttribute('maxlength'));
        if (body.length < 100 || body.length > (max > 0 ? Math.min(1900, max) : 1900) || /[\[\]{}]/.test(body)) {
            throw new Error('申诉正文长度或格式无效');
        }
        await enterAppealText(input, body, consent);
        if (await input.inputValue() !== body)
            throw new Error('申诉正文回读不一致');
    });
    await step('提交申诉', async () => {
        const submit = await one(page.getByRole('button', { name: labels.submit }), '找不到唯一的提交按钮');
        if (!await submit.isEnabled())
            throw new Error('申诉表单禁止提交');
        await capture('appeal-form');
        await consent();
        await submit.click({ trial: true, timeout: 3000 });
        await persist(attempt, false);
        await clickAppealControl(submit, { timeout: 3000 }, consent);
    });
    await step('核对客服回执', async () => {
        await receipt(attempt);
        await persist(attempt, true);
    });
}
