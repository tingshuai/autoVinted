import type { Page } from 'playwright';
import { verifyVintedPage, type RegistrationResult, type RegistrationStepRunner } from './registration.js';
import { collectWalletPaymentProvider } from './wallet-provider.js';

// A confirmed ban still belongs to the submitted account. Retry wallet access
// after the session settles; never infer a provider from the ban itself.
export async function enrichWalletProvider(page: Page, platformUrl: string, result: RegistrationResult,
  step: RegistrationStepRunner, save?: (result: RegistrationResult) => Promise<void>,
  collect = collectWalletPaymentProvider): Promise<RegistrationResult> {
  if (!['正常', '待验证邮箱', '待验证手机号', '待验证身份ID', '已封禁', '已申诉'].includes(result.status)) return result;
  if (save) await step('先保存已核实账号状态，再尝试采集支付方式', () => save(result));
  try {
    const paymentMethod = await step('采集钱包设置页支付方式', () => collect(page, platformUrl, step));
    return { ...result, paymentMethod };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const banned = verifyVintedPage(page.url(), platformUrl).pathname.startsWith('/main/banned') ||
      await page.getByRole('heading', { name: /^(Your account is blocked|Il tuo account è (?:stato )?bloccato)$/i }).isVisible().catch(() => false);
    return { ...result, status: banned && result.status !== '已申诉' ? '已封禁' : result.status,
      remark: [result.remark, banned && !['已封禁', '已申诉'].includes(result.status) ? '钱包复核发现封禁' : '',
        `支付方式采集未完成：${reason}`].filter(Boolean).join('；') };
  }
}
