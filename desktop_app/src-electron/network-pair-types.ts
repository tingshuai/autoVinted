import type { RefreshEvent } from './ip-refresh.js';

export type NetworkPair = { id?: string; refreshUrl: string; socks5: string; intervalMinutes: number; enabled?: boolean };

export type RefreshPair = {
  id?: string;
  key: string;
  row: number;
  complete: boolean;
  enabled: boolean;
  occupancy?: {
    row?: string;
    windowId?: string;
    windowSeq?: string;
    deviceId?: string;
    deviceName?: string;
    lastCheckedAt?: number;
    state?: 'in-use' | 'pending-verification';
  };
  refresh?: RefreshEvent;
  readyAt?: number;
};

export type NetworkAvailability = {
  total: number;
  free: number;
  occupiedAccounts: number[];
  blockedAccounts: number[];
  refreshPairs: RefreshPair[];
  refreshResultsUnavailable?: boolean;
};
