import { verifyVintedPage } from './registration.js';
import { withVintedPrivacy } from './privacy-consent.js';
import { waitForVintedPage } from './vinted-page-wait.js';
const currentProviderDisclosure = /(?:\bVinted\s+Balance\s+(?:is\s+(?:being\s+)?)?managed\s+by|\bsaldo\s+Vinted\s+[èe]\s+gestito\s+da)/i;
const providerName = /(vinted\s*pay\b|mango\s*pay\b|mongo\s*pay\b|[^,;\n]+(?=[,;]|\n|$))/;
export function paymentProviderFromDisclosure(text) {
    const statements = [...text.matchAll(new RegExp(`${currentProviderDisclosure.source}\\s+${providerName.source}`, 'gi'))];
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
    return withVintedPrivacy(page, platformUrl, step, 'registration', () => readPaymentProvider(page, platformUrl, step));
}
async function readPaymentProvider(page, platformUrl, step) {
    const target = new URL('/wallet/setup', platformUrl).href;
    const disclosure = page.getByText(currentProviderDisclosure).filter({ visible: true });
    const provider = await waitForVintedPage(page, platformUrl, async () => {
        const location = verifyVintedPage(page.url(), platformUrl);
        if (location.pathname !== '/wallet/setup')
            throw new Error('钱包设置页发生重定向，未采集支付方式');
        if (!await disclosure.count())
            return;
        // Read the rendered provider disclosure, never infer a provider from country or
        // hidden source strings. Do not fill or activate the balance form.
        return paymentProviderFromDisclosure((await disclosure.allInnerTexts()).join('\n'));
    }, { navigate: target, step, phase: 'registration' });
    await disclosure.first().scrollIntoViewIfNeeded();
    return provider;
}
