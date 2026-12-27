import type { Pool } from 'pg';
import type { RefreshPair } from './network-pair-types.js';

type Database = Pick<Pool, 'query'>;

export type WindowLease = {
  country_code: string;
  account_id: string;
  window_id: string | null;
  window_seq?: string | null;
  device_id: string;
  run_token: string;
  owner_pid: number;
  keep_open: boolean;
  retain_until: Date | null;
  window_observation: {
    runToken: string;
    windowId: string | null;
    deviceName: string;
    state: 'in-use' | 'pending-verification';
    reportedAt: number;
    lastCheckedAt: number | null;
  } | null;
};

const observationFreshMilliseconds = 25_000;

export function windowOccupancy(row: WindowLease, serverTime: number): NonNullable<RefreshPair['occupancy']> {
  const observed = row.window_observation;
  const current = observed?.runToken === row.run_token && observed.windowId === row.window_id ? observed : null;
  return {
    row: String(row.account_id),
    windowId: row.window_id ?? undefined,
    windowSeq: row.window_seq ?? undefined,
    deviceId: row.device_id,
    deviceName: current?.deviceName,
    lastCheckedAt: current?.lastCheckedAt ?? undefined,
    state: current?.state === 'in-use' && serverTime - current.reportedAt < observationFreshMilliseconds
      ? 'in-use' : 'pending-verification',
  };
}

// A late observation cannot update or release a replacement reservation.
const sameLease = `country_code=$1 AND account_id=$2 AND device_id=$3 AND run_token=$4
  AND window_id IS NOT DISTINCT FROM $5::text AND owner_pid=$6`;

type Observer = {
  deviceId: string;
  deviceName: string;
  active: (token: string) => boolean;
  otherOwnerRunning: (pid: number) => boolean;
  windowRunning: (windowId: string) => Promise<boolean | null>;
  closeWindow: (windowId: string) => Promise<void>;
};

export async function reconcileWindowLeases(db: Database, observer: Observer) {
  const { rows } = await db.query<WindowLease & { observations_supported: boolean }>(
    `SELECT n.country_code,n.account_id,n.window_id,n.device_id,n.run_token,n.owner_pid,n.keep_open,n.retain_until,
      to_jsonb(n)->'window_observation' AS window_observation, to_jsonb(n) ? 'window_observation' AS observations_supported
     FROM desktop_network_windows n WHERE device_id=$1`, [observer.deviceId],
  );
  for (const row of rows) {
    const values = [row.country_code, row.account_id, row.device_id, row.run_token, row.window_id, row.owner_pid];
    const report = async (state: 'in-use' | 'pending-verification', parked = false) => {
      if (!row.observations_supported) {
        if (parked && row.owner_pid) {
          await db.query(`UPDATE desktop_network_windows SET owner_pid=0 WHERE ${sameLease}`, values);
        }
        return;
      }
      await db.query(`UPDATE desktop_network_windows SET
        owner_pid=CASE WHEN $9 THEN 0 ELSE owner_pid END,
        window_observation=jsonb_build_object(
          'runToken', $4::uuid, 'windowId', $5::text, 'deviceName', $7::text, 'state', $8::text,
          'reportedAt', (EXTRACT(EPOCH FROM statement_timestamp())*1000)::bigint,
          'lastCheckedAt', CASE WHEN $8='in-use'
            THEN to_jsonb((EXTRACT(EPOCH FROM statement_timestamp())*1000)::bigint)
            WHEN window_observation->>'runToken'=$4::text
              AND window_observation->>'windowId' IS NOT DISTINCT FROM $5::text
            THEN window_observation->'lastCheckedAt' END
        )
        WHERE ${sameLease}`, [...values, observer.deviceName, state, parked]);
    };
    if (observer.active(row.run_token)) {
      await report('in-use');
      continue;
    }
    const otherOwner = !!row.owner_pid && observer.otherOwnerRunning(row.owner_pid);
    let running = row.window_id ? await observer.windowRunning(row.window_id) : false;
    if (row.window_id && running === true && !otherOwner && !row.keep_open
      && (!row.retain_until || row.retain_until.getTime() <= Date.now())) {
      try {
        await observer.closeWindow(row.window_id);
        running = await observer.windowRunning(row.window_id);
      } catch {
        running = null;
      }
    }
    if (running === false && !otherOwner && !observer.active(row.run_token)) {
      await db.query(`DELETE FROM desktop_network_windows WHERE ${sameLease}`, values);
    } else {
      await report(running === true ? 'in-use' : 'pending-verification', running === true && row.keep_open && !otherOwner);
    }
  }
}
