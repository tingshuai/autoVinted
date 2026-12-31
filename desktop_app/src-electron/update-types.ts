export type UpdatePhase = 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'waiting'
  | 'deferred' | 'installing' | 'error' | 'updated';

export interface UpdateState {
  revision: number;
  currentVersion: string;
  phase: UpdatePhase;
  installStep?: 'verifying' | 'preparing' | 'handoff';
  targetVersion?: string;
  percent?: number;
  blockers?: string[];
  message?: string;
  checkError?: boolean;
}

export interface UpdateBridge {
  getUpdateState(): Promise<UpdateState>;
  checkUpdate(): Promise<UpdateState>;
  startUpdate(): Promise<UpdateState>;
  deferUpdate(): Promise<UpdateState>;
  onUpdateState(callback: (state: UpdateState) => void): () => void;
}
