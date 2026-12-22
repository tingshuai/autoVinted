export type RegistrationPreparation = {
  stage: 'email-form' | 'waiting-user-input';
  emailEntered: boolean;
  missingFields: string[];
};

export type RegistrationStepRunner = <T>(name: string, operation: () => Promise<T>) => Promise<T>;

const registrationHost = (page: any) => {
  const url = new URL(page.url());
  const hostname = url.hostname.toLowerCase();
  if (hostname !== 'vinted.com' && !hostname.endsWith('.vinted.com')) throw new Error('当前窗口不是 Vinted 页面');
  return url;
};

export async function prepareEmailRegistration(page: any, email: string, recordStep?: RegistrationStepRunner): Promise<RegistrationPreparation> {
  if (!email.trim()) throw new Error('当前账号缺少店铺邮箱');
  const step = recordStep ?? (async (_name, operation) => operation());
  let url = registrationHost(page);
  if (url.pathname === '/' || url.pathname.startsWith('/catalog')) {
    await step('Open the Vinted sign-up entry', async () => {
      const entry = page.getByRole('link', { name: /^Sign up \| Log in$/i });
      if (await entry.count() !== 1 || !await entry.isVisible()) throw new Error('Vinted 注册入口不唯一或不可见');
      await entry.click();
      await page.waitForURL(/\/member\/(?:register|signup)\/select_type/, { timeout: 10000 });
    });
    url = registrationHost(page);
  }
  if (/\/member\/(?:register|signup)\/select_type/.test(url.pathname)) {
    await step('Choose email registration', async () => {
      const choice = page.getByTestId('auth-select-type--register-email');
      if (await choice.count() !== 1 || !await choice.isVisible()) throw new Error('邮箱注册选项不唯一或不可见');
      await choice.click();
      await page.waitForURL(/\/member\/register\/email/, { timeout: 10000 });
    });
    url = registrationHost(page);
  }
  if (url.pathname !== '/member/register/email') throw new Error(`未知 Vinted 注册页面：${url.pathname}`);
  await step('Fill and verify the first mailbox email', async () => {
    const emailInput = page.locator('input[name="email"]');
    if (await emailInput.count() !== 1 || !await emailInput.isVisible()) throw new Error('邮箱输入框不唯一或不可见');
    await emailInput.fill(email.trim());
    if (await emailInput.inputValue() !== email.trim()) throw new Error('邮箱输入回读不一致');
  });

  const required: string[] = await step('Inspect remaining required registration fields', () => page.locator('input[name="realName"],input[name="login"],input[name="password"],input[name="zipCode"]')
    .evaluateAll((items: HTMLInputElement[]): string[] => items.filter(item => !item.disabled && !item.value.trim()).map(item => item.name)));
  return { stage: 'waiting-user-input', emailEntered: true, missingFields: [...new Set(required)] };
}
