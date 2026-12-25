export const workflowStages = {
    launch: ['prepare', 'registration', 'appeal_if_banned'],
    prepare: [
        'Check BitBrowser Local API',
        'Refresh IP in the background and verify the new address',
        'Verify SOCKS5 access to Vinted before opening the window',
        'Create and read back the account BitBrowser profile',
        'Open BitBrowser and connect its CDP session',
        'Read back BitBrowser window sequence',
        'Persist AD/phone number and BitBrowser window binding',
        'Load and verify the Vinted public homepage',
    ],
    appeal: ['每次检测封禁核查申诉记录（账号独立调度）', '打开收件箱', '定位官方封禁通知', '确认申诉资格', '确认申诉条件', '填写申诉', '提交申诉（已有尝试只恢复核查）', '核对客服回执'],
    registration: [
        'Connect to the stage-one window CDP session',
        '接受隐私弹窗',
        '打开注册入口',
        '选择邮箱注册',
        '填写邮箱注册表单',
        '提交注册表单',
        '识别提交后的页面状态',
        '自动获取并提交邮箱验证码',
        '记录待验证手机号并采集钱包支付方式',
        '回写并确认邮箱账号注册结果',
    ],
};
export async function migrateCountries(client, config) {
    await client.query(`
    CREATE TABLE IF NOT EXISTS desktop_migrations (version TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS countries (code TEXT PRIMARY KEY, name TEXT NOT NULL);
    INSERT INTO countries VALUES ('GB','英国') ON CONFLICT DO NOTHING;
    CREATE TABLE IF NOT EXISTS email_import_groups (
      country_code TEXT NOT NULL REFERENCES countries(code),
      filename TEXT NOT NULL,
      group_id TEXT NOT NULL UNIQUE,
      PRIMARY KEY (country_code, filename)
    );
    CREATE TABLE IF NOT EXISTS country_config (
      country_code TEXT PRIMARY KEY REFERENCES countries(code),
      refresh_url TEXT NOT NULL, socks5 TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS country_workflows (
      country_code TEXT REFERENCES countries(code),
      version INTEGER NOT NULL,
      stages JSONB NOT NULL,
      PRIMARY KEY (country_code, version)
    );
    CREATE TABLE IF NOT EXISTS country_workflow_runs (
      id BIGSERIAL PRIMARY KEY,
      country_code TEXT NOT NULL,
      version INTEGER NOT NULL,
      stage TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      status TEXT NOT NULL DEFAULT 'dispatched',
      FOREIGN KEY (country_code, version) REFERENCES country_workflows(country_code, version)
    );
  `);
    await client.query(`
    CREATE TABLE IF NOT EXISTS country_browser_profiles (
      country_code TEXT PRIMARY KEY REFERENCES countries(code),
      platform_type TEXT NOT NULL DEFAULT 'custom' CHECK (platform_type = 'custom'),
      platform_url TEXT NOT NULL CHECK (platform_url ~ '^https://[a-zA-Z0-9.-]+/$'),
      allow_multiple_open BOOLEAN NOT NULL DEFAULT FALSE CHECK (NOT allow_multiple_open)
    );
    INSERT INTO country_browser_profiles (country_code, platform_url)
      SELECT code, 'https://www.vinted.co.uk/' FROM countries WHERE code = 'GB'
      UNION ALL
      SELECT code, 'https://www.vinted.it/' FROM countries WHERE code = 'IT'
      ON CONFLICT (country_code) DO NOTHING;
  `);
    const migration = await client.query("INSERT INTO desktop_migrations VALUES ('country-v1') ON CONFLICT DO NOTHING RETURNING version");
    if (!migration.rowCount)
        return;
    await client.query(`
    ALTER TABLE email_imports ADD COLUMN country_code TEXT REFERENCES countries(code),
      ADD COLUMN source_contents BYTEA;
    UPDATE email_imports SET country_code='GB';
    ALTER TABLE email_imports ALTER COLUMN country_code SET NOT NULL, ADD UNIQUE(country_code,id);
    ALTER TABLE email_accounts ADD COLUMN country_code TEXT;
    UPDATE email_accounts SET country_code='GB';
    ALTER TABLE email_accounts ALTER COLUMN country_code SET NOT NULL,
      ADD FOREIGN KEY(country_code,import_id) REFERENCES email_imports(country_code,id) ON DELETE CASCADE;
    CREATE INDEX ON email_accounts(country_code, id);
  `);
    await client.query("INSERT INTO country_config(country_code,refresh_url,socks5) VALUES ('GB',$1,$2)", [config.refreshUrl, config.socks5]);
    await client.query("INSERT INTO country_workflows VALUES ('GB',1,$1)", [JSON.stringify(workflowStages)]);
}
