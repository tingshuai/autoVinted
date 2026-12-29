export async function launchAccount(steps) {
    if (!await steps.prepare())
        return;
    const result = await steps.register();
    if (result === '已封禁')
        await steps.appeal();
    if (result === '注册失败' || result === '未知' || result === 'session blocked' || result === '未注册')
        steps.registrationFailed(result);
}
