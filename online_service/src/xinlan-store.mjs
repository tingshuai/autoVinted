// These tables are owned by the auth role. The public business SQL role cannot read them.
export class XinlanPgStore {
  constructor(database, pooled = true) { this.database = database; this.pooled = pooled; }
  async locked(key, action) {
    if (!this.pooled) throw new Error('Nested Xinlan locks are not allowed');
    const client = await this.database.connect();
    let healthy = true;
    try {
      // A session lock permits each state write to commit before an external API call.
      // Dispatch markers therefore survive a service crash or a lost vendor response.
      await client.query('SELECT pg_advisory_lock(hashtextextended($1,0))', ['xinlan:' + key]);
      const result = await action(new XinlanPgStore(client, false));
      return result;
    } finally {
      try { await client.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', ['xinlan:' + key]); }
      catch { healthy = false; }
      client.release(!healthy);
    }
  }
  async listProfiles() {
    return (await this.database.query('SELECT * FROM online_auth_xinlan_profiles ORDER BY created_at,id')).rows;
  }
  async profile(id) {
    return (await this.database.query('SELECT * FROM online_auth_xinlan_profiles WHERE id=$1', [id])).rows[0];
  }
  async putProfile(p) {
    await this.database.query(`INSERT INTO online_auth_xinlan_profiles
      (id,name,uid_hash,secret_blob,enabled,health,region,client_timezone,revision,last_checked_at,failure_reason,used,quota_limit)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
      ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name,uid_hash=EXCLUDED.uid_hash,secret_blob=EXCLUDED.secret_blob,
      enabled=EXCLUDED.enabled,health=EXCLUDED.health,region=EXCLUDED.region,client_timezone=EXCLUDED.client_timezone,
      revision=EXCLUDED.revision,last_checked_at=EXCLUDED.last_checked_at,failure_reason=EXCLUDED.failure_reason,
      used=EXCLUDED.used,quota_limit=EXCLUDED.quota_limit,updated_at=now()`,
    [p.id,p.name,p.uid_hash,p.secret_blob,p.enabled,p.health,p.region,p.client_timezone,p.revision,
      p.last_checked_at,p.failure_reason,p.used,p.quota_limit]);
  }
  async updateHealth(id,revision,health,checkedAt,reason) {
    await this.database.query(`UPDATE online_auth_xinlan_profiles SET health=$3,last_checked_at=$4,failure_reason=$5
      WHERE id=$1 AND revision=$2 AND (last_checked_at IS NULL OR last_checked_at <= $4)`,[id,revision,health,checkedAt,reason]);
  }
  async taskByRequest(userId, requestId) {
    return (await this.database.query('SELECT * FROM online_auth_xinlan_tasks WHERE user_id=$1 AND request_id=$2', [userId,requestId])).rows[0];
  }
  async task(id) {
    return (await this.database.query('SELECT * FROM online_auth_xinlan_tasks WHERE id=$1', [id])).rows[0];
  }
  async putTask(t) {
    await this.database.query(`INSERT INTO online_auth_xinlan_tasks
      (id,user_id,request_id,account_id,country_code,profile_id,status,state_secret,created_at,expires_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      ON CONFLICT(id) DO UPDATE SET status=EXCLUDED.status,state_secret=EXCLUDED.state_secret`,
    [t.id,t.user_id,t.request_id,t.account_id,t.country_code,t.profile_id,t.status,t.state_secret,t.created_at,t.expires_at]);
  }
  async prune() {
    await this.database.query("DELETE FROM online_auth_xinlan_tasks WHERE expires_at < now() - interval '1 day'");
  }
}
