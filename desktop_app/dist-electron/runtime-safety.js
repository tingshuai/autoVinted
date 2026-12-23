export function sendRendererEvent(window, value) {
    if (!window || window.isDestroyed())
        return false;
    try {
        const contents = window.webContents;
        if (contents.isDestroyed())
            return false;
        contents.send('worker:event', value);
        return true;
    }
    catch (error) {
        // Native objects may be destroyed between the check and send.
        if (window.isDestroyed() || /object has been destroyed/i.test(String(error)))
            return false;
        throw error;
    }
}
export function sendWorkerReply(child, value) {
    if (!child.connected)
        return false;
    try {
        child.send(value, () => { });
        return true;
    }
    catch (error) {
        if (!child.connected || /channel.*closed|ERR_IPC_CHANNEL_CLOSED/i.test(String(error)))
            return false;
        throw error;
    }
}
