export const importSteps = [
  { id: 'prepare', label: '准备心蓝' },
  { id: 'sourceGroup', label: '确认来源分组' },
  { id: 'archive', label: '保存文件与账号' },
  { id: 'inventory', label: '同步心蓝' },
  { id: 'membership', label: '核对账号与分组' },
  { id: 'desktopGroup', label: '刷新并核对心蓝桌面分组' },
] as const;

export type ImportStep = typeof importSteps[number]['id'];
export type ImportStepStatus = 'waiting' | 'running' | 'done' | 'failed' | 'partial' | 'skipped';
export type ImportProgress = {
  id: string;
  step: ImportStep;
  status: ImportStepStatus;
  detail?: string;
};

export type XinlanConnection = { mode: 'automatic' } | {
  mode: 'manual'; uid: string; sign: string; region: 'mainland' | 'hongkong';
};

export type ImportResult = {
  imported: number;
  skipped: number;
  resumed: number;
  importId?: number;
  groupName?: string;
  preflight?: unknown;
  verified: number;
  inventoryError?: string;
  groupVerified: number;
  groupError?: string;
  desktopVerified: number;
  desktopError?: string;
  connectionRequired?: { detail?: string; allowManual?: boolean };
};
