export async function runAccountTask(operation, cleanup, keepOpen = false) {
    let result, failure, failed = false;
    try {
        result = await operation();
    }
    catch (error) {
        failure = error;
        failed = true;
    }
    if (!keepOpen) {
        try {
            await cleanup();
        }
        catch (error) {
            if (failed)
                throw new AggregateError([failure, error], `${String(failure)}; 窗口收尾失败：${String(error)}`);
            throw error;
        }
    }
    if (failed)
        throw failure;
    return result;
}
/** Close only the supplied profile's process, retain its configuration, verify absence. */
export async function closeAccountWindow(api, id, pause = ms => new Promise(resolve => setTimeout(resolve, ms))) {
    if (!/^[a-zA-Z0-9-]+$/.test(id))
        throw new Error('窗口ID无效');
    let lastError;
    for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt)
            await pause(1000);
        try {
            if (!await api.pids(id))
                return;
            await pause(300);
            await api.close(id);
            for (let check = 0; check < 10; check++) {
                await pause(300);
                if (!await api.pids(id))
                    return;
            }
            lastError = new Error('关闭请求已返回，但绑定窗口进程仍存在');
        }
        catch (error) {
            lastError = error;
        }
    }
    throw lastError ?? new Error('无法确认绑定窗口已关闭');
}
