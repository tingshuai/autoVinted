import { verifyVintedPage } from './registration.js';
import { withVintedPrivacy } from './privacy-consent.js';
export function paymentProviderFromDisclosure(text) {
    const statements = [...text.matchAll(/(?:Vinted\s+Balance\s+(?:is\s+)?managed\s+by|saldo\s+Vinted\s+[èe]\s+gestito\s+da)\s+(vinted\s*pay\b|mango\s*pay\b|mongo\s*pay\b|[^,;\n]+(?=[,;]|\n|$))/gi)];
    const providers = [...new Set(statements.map(match => {
            const provider = match[1].replace(/\s+/g, ' ').trim();
            if (/^vinted\s*pay$/i.test(provider))
                return 'VintedPay';
            if (/^mango\s*pay$/i.test(provider))
                return 'MangoPay';
            if (/^mongo\s*pay$/i.test(provider))
                return 'MongoPay';
            return provider;
        }))];
    if (providers.length !== 1 || !providers[0] || providers[0].length > 100) {
        throw new Error('钱包页面未提供唯一可确认的支付服务商');
    }
    return providers[0];
}
export function collectWalletPaymentProvider(page, platformUrl, step) {
    return withVintedPrivacy(page, platformUrl, step, 'registration', () => readPaymentProvider(page, platformUrl));
}
async function readPaymentProvider(page, platformUrl) {
    const target = new URL('/wallet/setup', platformUrl).href;
    await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 30000 });
    const location = verifyVintedPage(page.url(), platformUrl);
    if (location.pathname !== '/wallet/setup')
        throw new Error('钱包设置页发生重定向，未采集支付方式');
    const disclosure = page.getByText(/(?:Vinted\s+Balance\s+is\s+managed\s+by|saldo\s+Vinted\s+[èe]\s+gestito\s+da)/i).filter({ visible: true });
    await disclosure.first().waitFor({ state: 'visible', timeout: 20000 });
    // Read the rendered provider disclosure, never infer a provider from country or
    // hidden source strings. Do not fill or activate the balance form.
    const texts = await disclosure.allTextContents();
    const provider = paymentProviderFromDisclosure(texts.join('\n'));
    await disclosure.first().scrollIntoViewIfNeeded();
    return provider;
}
