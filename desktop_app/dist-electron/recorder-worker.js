import { randomUUID } from 'node:crypto';
const pending = new Map();
process.on('message', (message) => {
    if (message.type === 'recorder-result')
        pending.get(message.requestId)?.(message.error);
});
export function writeRecorder(method, route, payload) {
    return new Promise((resolve, reject) => {
        const requestId = randomUUID();
        const complete = (error) => {
            clearTimeout(timer);
            pending.delete(requestId);
            if (error)
                reject(new Error(error));
            else
                resolve();
        };
        const timer = setTimeout(() => complete('未收到本机 Recorder 写入确认'), 12000);
        pending.set(requestId, complete);
        if (process.connected && process.send) {
            process.send({ type: 'recorder-write', requestId, method, route, payload }, error => {
                if (error)
                    complete('无法联系主进程保存 Recorder 记录');
            });
        }
        else
            complete('无法联系主进程保存 Recorder 记录');
    });
}
