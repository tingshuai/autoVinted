import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
// Only the checkpoint ID lives on this device. Account IDs and queue order are business data.
export class UpdateQueueCheckpoint {
    marker;
    staged = false;
    constructor(directory) {
        this.marker = path.join(directory, 'update-queue-checkpoint.json');
    }
    async save(database, device, queues) {
        const pending = [...queues].filter(([, ids]) => ids.length);
        if (!pending.length)
            return;
        const checkpoint = randomUUID();
        const client = await database.connect();
        try {
            await client.query('BEGIN');
            for (const [country, ids] of pending) {
                await client.query(`INSERT INTO desktop_update_queues(device_id,country_code,checkpoint,account_ids)
          VALUES ($1,$2,$3,$4::jsonb) ON CONFLICT (device_id,country_code)
          DO UPDATE SET checkpoint=EXCLUDED.checkpoint, account_ids=EXCLUDED.account_ids`, [device, country, checkpoint, JSON.stringify(ids)]);
            }
            const { rows } = await client.query('SELECT country_code,account_ids FROM desktop_update_queues WHERE device_id=$1 AND checkpoint=$2', [device, checkpoint]);
            if (rows.length !== pending.length || rows.some(row => JSON.stringify(row.account_ids) !== JSON.stringify(queues.get(row.country_code)))) {
                throw new Error('待执行队列读回不一致');
            }
            await client.query('COMMIT');
        }
        catch (error) {
            await client.query('ROLLBACK').catch(() => { });
            throw new Error('待执行队列保存失败：' + (error instanceof Error ? error.message : String(error)));
        }
        finally {
            client.release();
        }
        const staged = this.marker + '.' + checkpoint;
        try {
            fs.writeFileSync(staged, JSON.stringify({ checkpoint, countries: pending.length }), { flag: 'wx' });
            fs.renameSync(staged, this.marker);
            this.staged = true;
        }
        finally {
            fs.rmSync(staged, { force: true });
        }
    }
    async restore(database, device) {
        if (!fs.existsSync(this.marker))
            return [];
        const { checkpoint, countries } = JSON.parse(fs.readFileSync(this.marker, 'utf8'));
        const { rows } = await database.query('SELECT country_code,account_ids FROM desktop_update_queues WHERE device_id=$1 AND checkpoint=$2', [device, checkpoint]);
        if (rows.length !== countries || !rows.length || rows.some(row => !Array.isArray(row.account_ids) ||
            row.account_ids.some(id => typeof id !== 'string' || !/^[1-9]\d*$/.test(id))))
            throw new Error('升级前的待执行队列未能完整读回');
        fs.unlinkSync(this.marker);
        return rows;
    }
    cancel() {
        if (this.staged)
            fs.rmSync(this.marker, { force: true });
        this.staged = false;
    }
}
