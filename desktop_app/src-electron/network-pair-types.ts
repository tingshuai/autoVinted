import type { RefreshEvent } from './ip-refresh.js';

export type NetworkPair = { refreshUrl: string; socks5: string; intervalMinutes: number };

export type RefreshPair = {
  key: string;
  row: number;
  complete: boolean;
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
