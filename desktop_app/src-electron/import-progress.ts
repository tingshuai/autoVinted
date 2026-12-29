export const importSteps = [
  { id: 'prepare', label: '校验与国家查重' },
  { id: 'archive', label: '保存文件与账号' },
  { id: 'readback', label: '读回线上数据' },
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
};
