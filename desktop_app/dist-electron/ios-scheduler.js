/** Resource shortage waits; an individual terminal failure does not cancel peers. */
export class IosResourceUnavailable extends Error {
}
export async function waitForIosAllocation(options) {
    while (!options.stopped()) {
        try {
            return await options.start();
        }
        catch (error) {
            if (!(error instanceof IosResourceUnavailable))
                throw error;
            await options.wait();
        }
    }
    throw new Error('桌面端停止派发；尚未开始的 iOS 账号保留在待执行队列。');
}
export async function runIosQueue(options) {
    const active = new Set();
    try {
        while (!options.stopped()) {
            await options.waitForDispatch();
            if (options.stopped())
                break;
            const pending = options.pending();
            if (!pending.length)
                break;
            if (active.size >= Math.max(1, options.capacity())) {
                await Promise.race(active);
                continue;
            }
            let shortage = true;
            for (const account of pending) {
                if (options.stopped())
                    break;
                try {
                    const started = await options.start(account);
                    options.accepted(account);
                    const completion = started.completion.catch(error => options.failed(account, error))
                        .finally(() => active.delete(completion));
                    active.add(completion);
                    shortage = false;
                    break;
                }
                catch (error) {
                    if (error instanceof IosResourceUnavailable)
                        continue;
                    // An invalid account is a terminal dispatch failure; remove only it.
                    options.accepted(account);
                    options.failed(account, error);
                    shortage = false;
                    break;
                }
            }
            if (shortage)
                await (active.size ? Promise.race([Promise.race(active), options.wait()]) : options.wait());
        }
    }
    finally {
        await Promise.allSettled(active);
    }
}
