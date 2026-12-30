import { randomUUID } from 'node:crypto';
/** Each request binds its token to its own transaction, including pooled HTTPS connections. */
export function cleanupDatabase(db, claim) {
    return { query: async (sql, values = []) => {
            const client = await db.connect();
            try {
                await client.query('BEGIN');
                await client.query("SELECT set_config('autovinted.cleanup_token',$1,true)", [claim.token]);
                const { rows: [current] } = await client.query(`SELECT id FROM desktop_ios_jobs WHERE id=$1 AND cleanup_token=$2
        AND lower(udid)=lower($3) AND pair_key=$4 AND status<>'running' AND network_state<>'released'
        AND cleanup_lease_until>now() FOR UPDATE`, [claim.id, claim.token, claim.udid, claim.pairKey]);
                if (!current)
                    throw new Error('清理权限已失效，停止旧清理任务。');
                const result = await client.query(sql, values);
                await client.query('COMMIT');
                return result;
            }
            catch (error) {
                await client.query('ROLLBACK');
                throw error;
            }
            finally {
                client.release();
            }
        } };
}
export async function claimCleanup(db, id, udid, device, instance, force = false, expectedAttempt) {
    const token = randomUUID(), client = await db.connect();
    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(631292702)');
        await client.query("SELECT set_config('autovinted.cleanup_token',$1,true)", [token]);
        const { rows: [row] } = await client.query(`UPDATE desktop_ios_jobs j SET cleanup_token=$2,cleanup_device_id=$4,
      cleanup_instance_id=$5,cleanup_lease_until=now()+interval '2 minutes',cleanup_state='running',
      cleanup_attempts=cleanup_attempts+1,cleanup_next_retry_at=NULL,
      evidence=evidence||jsonb_build_object('cleanup_history',COALESCE(evidence->'cleanup_history','[]'::jsonb)
        ||jsonb_build_array(jsonb_build_object('archivedAt',now(),'recorderRunId',recorder_runs->'network-cleanup',
          'previousCleanup',evidence->'network_cleanup','previousState',cleanup_state)))
      WHERE j.id=$1 AND lower(j.udid)=lower($3) AND j.status<>'running' AND j.network_state<>'released'
      AND (j.retain_until IS NULL OR j.retain_until<=now())
      AND (j.cleanup_token IS NULL OR j.cleanup_lease_until<=now())
      AND (($6 AND ($7::int IS NULL OR j.cleanup_attempts=$7)) OR (COALESCE(j.cleanup_state,'')<>'needs_attention' AND (j.cleanup_next_retry_at IS NULL OR j.cleanup_next_retry_at<=now())))
      AND NOT EXISTS(SELECT 1 FROM desktop_ios_jobs active WHERE active.id<>j.id AND lower(active.udid)=lower(j.udid)
        AND (active.status='running' OR active.network_state<>'released')) RETURNING j.id,j.udid,j.pair_key`, [id, token, udid, device, instance, force, expectedAttempt ?? null]);
        await client.query('COMMIT');
        return row ? { id: row.id, udid: row.udid, pairKey: row.pair_key, token } : null;
    }
    catch (error) {
        await client.query('ROLLBACK');
        throw error;
    }
    finally {
        client.release();
    }
}
export function renewCleanup(db) {
    return db.query("UPDATE desktop_ios_jobs SET cleanup_lease_until=now()+interval '2 minutes' WHERE cleanup_token=current_setting('autovinted.cleanup_token')::uuid RETURNING id");
}
export async function finishCleanup(db, id, disconnected, detail, state = 'retry') {
    const result = await db.query(`UPDATE desktop_ios_jobs SET network_state=CASE WHEN $2 THEN 'released' ELSE 'blocked' END,
    cleanup_state=CASE WHEN $2 THEN 'released' WHEN cleanup_attempts>=5 THEN 'needs_attention' ELSE $4 END,
    cleanup_lease_until=now(),cleanup_next_retry_at=CASE WHEN $2 THEN NULL
      ELSE now()+make_interval(secs=>LEAST(900,30*power(2,LEAST(cleanup_attempts,5)))::int) END,
    evidence=evidence || jsonb_build_object('network_cleanup',COALESCE(evidence->'network_cleanup','{}'::jsonb)
      || jsonb_build_object('disconnected',$2::boolean,'detail',$3::text,'checkedAt',now()))
    WHERE id=$1 AND status<>'running' AND network_state<>'released'
      AND (NOT $2 OR (retain_until IS NULL OR retain_until<=now()) AND evidence->'network_cleanup'->>'disconnected'='true'
        AND evidence->'network_cleanup'->>'cleanupToken'=cleanup_token::text) RETURNING id`, [id, disconnected, detail.slice(0, 500), state]);
    if (!result.rowCount)
        throw new Error('清理证据或原占用已改变，未释放资源。');
}
