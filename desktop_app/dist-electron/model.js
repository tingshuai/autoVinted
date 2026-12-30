export const countries = {
    GB: ['英国', 'www.vinted.co.uk'], US: ['美国', 'www.vinted.com'], FR: ['法国', 'www.vinted.fr'],
    DE: ['德国', 'www.vinted.de'], IT: ['意大利', 'www.vinted.it'], ES: ['西班牙', 'www.vinted.es'],
    NL: ['荷兰', 'www.vinted.nl'], BE: ['比利时', 'www.vinted.be'], PL: ['波兰', 'www.vinted.pl'], PT: ['葡萄牙', 'www.vinted.pt'],
};
export const actions = {
    'vinted.reinstall': { label: '官方重装', hint: '从 App Store 重装 Vinted', account: false, requiresDevice: true },
    'environment.refresh': { label: '更新环境', hint: '核对代理、刷新链接和 AMG 备份', account: false, requiresDevice: false },
    'vinted.google_register': { label: 'App 注册', hint: '在 Vinted App 注册所选账号', account: true, requiresDevice: false },
    'vinted.safari_register': { label: 'Safari 注册', hint: '在 Safari 隐身模式注册所选账号', account: true, requiresDevice: false },
    'vinted.password_number': { label: '密码与编号', hint: '维护所选账号及 AMG 当前备份', account: true, requiresDevice: true },
    'vinted.account_review': { label: 'App 账号复查', hint: '核对指定 iPhone 当前登录的店铺、验证状态和支付服务商', account: true, requiresDevice: true },
    'vinted.appeal_receipt': { label: '申诉回执复查', hint: '在指定 iPhone 核对官方通知中的已有申诉回执', account: true, requiresDevice: true },
    'vinted.appeal_open': { label: '打开官方申诉', hint: '核对原通知并在指定 iPhone 打开对应的官方申诉页', account: true, requiresDevice: true },
};
export const jobStatusLabels = {
    queued: '待运行', running: '运行中', passed: '已完成', failed: '失败', blocked: '待处理', cancelled: '已取消',
};
export const publicReviewLabels = { visible: '公开可见', 'not-found': '公开未找到', unverified: '未核实' };
export const accountCopyFields = {
    shop_email: '店铺邮箱', shop_email_password: '邮箱密码', shop_password: '店铺密码',
    two_factor_auth: '2FA', login_credentials: 'OAuth2 令牌', recovery_email: '辅助邮箱',
    shop_verification_phone: '店铺接码电话', email_verification_phone: '邮箱接码电话',
};
export const refreshCheckLabels = {
    pending: '刷新待核实', verified: '刷新已确认', 'not-sent': '未发送刷新请求', inspected: '链接状态已核实',
};
