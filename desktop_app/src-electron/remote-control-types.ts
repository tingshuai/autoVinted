export type RemoteItem = {
  itemId: string; batchId: string; country: string; accountId: string;
  route: 'bit' | 'ios'; taskId: string; claimToken: string;
};
export type RemotePhase = 'dispatch' | 'prepare' | 'task-one' | 'task-two' | 'task-three'
  | 'registration' | 'email-verification' | 'appeal' | 'network-cleanup' | 'finished';
export type RemoteExecutionStatus = {
  enabled: boolean; registered: boolean; state: 'disabled' | 'connecting' | 'ready' | 'offline';
  deviceId: string; instanceId: string; lastConnectedAt?: string; error?: string;
  activeItems: Array<Pick<RemoteItem, 'itemId' | 'batchId' | 'country' | 'accountId' | 'route'> & {phase: string}>;
  batches?: Array<{id: string; country: string; route: string; status: string}>;
};
export type WdaMaintenanceJob = {
  requestId: string;
  udid: string;
  action: 'install' | 'recover';
  cleanupTaskId: string | null;
};

type WdaMaintenanceCode = 'updated' | 'current' | 'verified_cleanup_released' | 'verified_cleanup_pending'
  | 'cleanup_released' | 'cleanup_pending' | 'device_busy' | 'device_not_ready'
  | 'cleanup_not_eligible' | 'package_unavailable' | 'sync_failed' | 'install_failed'
  | 'install_unconfirmed' | 'executor_paused' | 'executor_error';

export type WdaMaintenanceResult = {
  code: WdaMaintenanceCode;
  teamId?: string;
  buildId?: string;
  expiresAt?: string;
  verifiedAt?: string;
};
