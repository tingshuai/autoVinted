import { randomInt } from 'node:crypto';
import { verifyVintedPage } from './registration.js';
import { scenarioScreenshot } from './registration-evidence.js';
import { clickAppealControl, enterAppealText, pressAppealCheckbox } from './human-input.js';
import { acceptVintedPrivacy, withVintedPrivacy } from './privacy-consent.js';
import { vintedPageLoad, waitForVintedContent, waitForVintedPage } from './vinted-page-wait.js';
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
export async function appealAccount(page, platformUrl, country, step, pending, persist) {
    const load = vintedPageLoad(page);
    try {
        return await withVintedPrivacy(page, platformUrl, step, 'appeal', () => runAppeal(page, platformUrl, country, step, pending, persist, load));
    }
    finally {
        load.dispose();
    }
}
async function runAppeal(page, platformUrl, country, step, pending, persist, load) {
    const location = () => verifyVintedPage(page.url(), platformUrl);
    location();
    const language = await waitForVintedPage(page, platformUrl, async () => {
        if (!await page.locator('html').count())
            return;
        return (await page.evaluate(() => document.documentElement.lang)).toLowerCase().split('-')[0];
    }, { step, phase: 'appeal' });
    if (country !== 'GB' || (language && language !== 'en'))
        throw new Error('该国家或页面语言尚未配置申诉流程');
    const labels = locales.en;
    const consent = async () => {
        location();
        return acceptVintedPrivacy(page, step, 'appeal');
    };
    const clickNavigation = (target) => clickAppealControl(target, { timeout: 8000, noWaitAfter: true }, consent);
    const capture = async (key) => step('记录申诉页面场景', async () => { }, await scenarioScreenshot(page, { action: key }, key));
    const isThread = (url) => /^\/inbox\/[^/]+\/?$/.test(url.pathname);
    const waitForPage = (read) => waitForVintedContent(load, async () => {
        const { pathname } = location();
        if (/^\/(?:member\/(?:login|register|signup)|users\/verification)(?:\/|$)/.test(pathname)) {
            throw new Error('申诉页面要求重新登录或验证，保留封禁及已有申诉记录');
        }
        if (await page.getByText(/^(?:This decision can.t be appealed|You have already appealed this decision)\.?$/i).first().isVisible()) {
            throw new Error('Vinted 表示此决定不可再次申诉');
        }
        await consent();
        return read();
    });
    const one = (locator, error) => waitForPage(async () => {
        const visible = locator.filter({ visible: true });
        const count = await visible.count();
        if (count > 1)
            throw new Error(error);
        return count === 1 ? visible : undefined;
    });
    const waitForPath = (match) => waitForPage(async () => match(location()) ? true : undefined);
    const appealLink = () => page.getByRole('link', { name: labels.appeal });
    const inbox = () => page.locator('header a[href="/inbox"]').or(page.getByRole('link', { name: labels.inbox }));
    const receipt = async (attempt, restoring = false) => {
        // Restoring an already attempted appeal is page loading, not a new service
        // submission. Keep its loading unbounded while retaining the existing
        // per-stage service observation budgets for the first submission.
        const waitReceipt = async (read) => {
            if (restoring)
                return waitForPage(read);
            const deadline = Date.now() + 12000;
            for (;;) {
                await load.check();
                const { pathname } = location();
                if (/^\/(?:member\/(?:login|register|signup)|users\/verification)(?:\/|$)/.test(pathname))
                    throw new Error('申诉回执要求重新登录或验证，保留已有提交记录');
                await consent();
                if (await read())
                    return true;
                if (Date.now() >= deadline)
                    throw new Error('申诉已尝试提交，观察期内未识别到对应的官方客服回执；保留记录，后续只恢复核查');
                await new Promise(resolve => setTimeout(resolve, 200));
            }
        };
        await waitReceipt(async () => isThread(location()) ? true : undefined);
        // Vinted now acknowledges appeals in the original moderation conversation.
        // Match the saved decision and exact outgoing body before accepting a receipt.
        const sameDecision = location().pathname === attempt.decision;
        if (!sameDecision)
            await waitReceipt(async () => await page.getByText(labels.support).filter({ visible: true }).first().isVisible() ? true : undefined);
        const normalize = (value) => value.replace(/\s+/g, ' ').trim();
        await waitReceipt(async () => await page.evaluate(body => [...document.querySelectorAll('p, div, span')].some(element => element.getClientRects().length && element.textContent?.replace(/\s+/g, ' ').trim() === body), normalize(attempt.body)) ? true : undefined);
        await waitReceipt(async () => isAppealAcknowledgement(await page.evaluate(() => document.body?.innerText ?? '')) ? true : undefined);
        await capture('appeal-support-receipt');
    };
    if (pending) {
        const saved = pending;
        await step('恢复并核对已尝试提交的申诉', async () => {
            if (!isThread(location())) {
                const target = saved.decision;
                if (!/^\/inbox\/[a-z0-9-]+\/?$/i.test(target))
                    throw new Error('保存的申诉通知无效');
                await waitForVintedPage(page, platformUrl, async () => isThread(location()) ? true : undefined, { navigate: new URL(target, platformUrl).href, step, phase: 'appeal' });
            }
            await receipt(saved, true);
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
            await waitForVintedPage(page, platformUrl, async () => isThread(location()) ? true : undefined, { navigate: new URL(`/inbox/${conversation}`, current).href, step, phase: 'appeal' });
            location();
            return;
        }
        if (/^\/inbox(?:\/|$)/.test(current.pathname))
            return;
        await consent();
        const banInbox = page.getByRole('button', { name: /^Go to Inbox$/i })
            .or(page.getByRole('link', { name: /^Go to Inbox$/i })).filter({ visible: true });
        const entry = await waitForPage(async () => {
            const preferred = await banInbox.count();
            const fallback = inbox().filter({ visible: true });
            const count = preferred || await fallback.count();
            if (count > 1)
                throw new Error('找不到唯一的收件箱入口');
            if (count === 1)
                return preferred ? banInbox : fallback;
        });
        await clickNavigation(entry);
        await waitForPath(url => /^\/inbox(?:\/|$)/.test(url.pathname));
        location();
    });
    const decision = await step('定位官方封禁通知', async () => {
        // The route announcer and conversation title can repeat the sidebar label.
        // Scope the click to the notice row even if they render during the delay.
        const notices = page.getByTestId('inbox-list-item-description').filter({ hasText: labels.notice, visible: true });
        let selected = false;
        await waitForPage(async () => {
            if (isThread(location()))
                return true;
            if (!selected) {
                const count = await notices.count();
                if (count > 1)
                    throw new Error('找不到唯一的封禁通知');
                if (count === 1) {
                    await clickNavigation(notices);
                    selected = true;
                }
                else if (await page.getByText(/^No messages yet\.?$/i).first().isVisible()) {
                    throw new Error('收件箱明确显示没有消息，未找到封禁通知');
                }
            }
        });
        const link = await one(appealLink(), '找不到唯一的官方申诉链接');
        const thread = location().pathname;
        const target = new URL(await link.getAttribute('href') ?? '', page.url());
        verifyVintedPage(target.href, platformUrl);
        if (!appealPath.test(target.pathname) ||
            target.searchParams.get('conversation_id') !== thread.split('/')[2])
            throw new Error('申诉入口与封禁通知不匹配');
        await clickNavigation(link);
        await waitForPath(url => url.pathname === target.pathname);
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
            await pressAppealCheckbox(checkbox, consent);
        if (!await checkbox.isChecked())
            throw new Error('申诉复选框未勾选成功');
        await clickNavigation(await one(page.getByRole('button', { name: labels.continue }), '找不到唯一的继续按钮'));
    };
    await step('确认申诉资格', async () => {
        await one(page.getByRole('checkbox', { name: labels.eligibility }), '找不到唯一的申诉复选框');
        await capture('appeal-eligibility');
        await acknowledge(labels.eligibility);
    });
    await step('确认申诉条件', async () => {
        await one(page.getByRole('checkbox', { name: labels.acknowledgement }), '找不到唯一的申诉复选框');
        await capture('appeal-conditions');
        await acknowledge(labels.acknowledgement);
    });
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
        await submit.click({ trial: true, timeout: 8000 });
        await persist(attempt, false);
        await clickAppealControl(submit, { timeout: 8000, noWaitAfter: true }, consent);
    });
    await step('核对客服回执', async () => {
        await receipt(attempt);
        await persist(attempt, true);
    });
}
