export type Account = {
  row: number; fields: Record<string, string | null>; refreshUrl: string;
  status: string; windowId?: string; windowSeq?: number; detail?: string;
};
export const JSON_FIELDS = ['店铺类型','AD/手机编号','国家','店铺名','注册日期','店铺密码','店铺邮箱','店铺邮箱密码','2FA','辅助邮箱','店铺接码电话','邮箱接码电话','IP','IP到期时间','店铺状态'] as const;

export async function runQueue<T>(items: T[], concurrency: number, execute: (item: T, index: number) => Promise<void>, isStopped: () => boolean = () => false) {
  const limit = Math.max(1, Math.min(8, Math.floor(Number(concurrency) || 1)));
  let next = 0;
  const loop = async () => { while (!isStopped()) { const index = next++; if (index >= items.length) return; await execute(items[index], index); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, loop));
}

export function parseTxt(text: string) {
  const rows: Account[] = [], errors: { row: number; message: string }[] = [];
  text.split(/\r?\n/).forEach((line, index) => {
    if (!line.trim()) return;
    const parts = line.split(/-{4,}/).map(value => value.trim());
    if (parts.length !== 3 || parts.some(value => !value)) {
      errors.push({ row: index + 1, message: `需要恰好 3 个非空字段（当前 ${parts.length} 列）` }); return;
    }
    const fields = Object.fromEntries(JSON_FIELDS.map(field => [field, null])) as Record<string, string | null>;
    [fields['店铺邮箱'], fields['店铺邮箱密码'], fields['2FA']] = parts;
    rows.push({ row: index + 1, fields, refreshUrl: '', status: '待处理' });
  });
  return { rows, errors, totalLines: text.split(/\r?\n/).filter(line => line.trim()).length };
}
