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
