import { useEffect, useRef, useState } from 'react';
import type { Account, Batch } from '../src-electron/model';

type DateRange = { start: string; end: string };
type AccountFilters = {
  query: string; id: string; deviceNumber: string; source: string;
  status: string; payment: string; dates: DateRange | null;
};

export const emptyAccountFilters: AccountFilters = {
  query: '', id: '', deviceNumber: '', source: '', status: '', payment: '', dates: null,
};
export const accountPageSize = 20;

function localDay(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${String(date.getDate()).padStart(2, '0')}`;
}

function paymentKey(value: string | null) {
  return value?.trim() ? `value:${value.trim()}` : 'missing';
}

export function filterAccounts(accounts: Account[], filters: AccountFilters) {
  const query = filters.query.trim().toLowerCase();
  const id = filters.id.trim();
  const number = filters.deviceNumber.trim();
  return accounts.filter(row => {
    if (id && String(row.id) !== id) return false;
    if (number && row.device_number?.trim() !== number) return false;
    if (filters.source && String(row.import_id) !== filters.source) return false;
    if (filters.status && row.shop_status !== filters.status) return false;
    if (filters.payment && paymentKey(row.payment_method) !== filters.payment) return false;
    if (filters.dates) {
      const day = localDay(row.created_at);
      if (!day || day < filters.dates.start || day > filters.dates.end) return false;
    }
    return !query || [String(row.id), row.email, row.shop_name, row.device_number, row.filename]
      .some(value => value?.toLowerCase().includes(query));
  });
}

function DateRangeDialog({ selected, apply, close }: {
  selected: DateRange | null; apply: (range: DateRange | null) => void; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [start, setStart] = useState(selected?.start ?? '');
  const [end, setEnd] = useState(selected?.end ?? '');
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="import-format date-range" aria-labelledby="account-dates-title" onClose={close}>
    <h2 id="account-dates-title">导入日期范围</h2>
    <form onSubmit={event => {
      event.preventDefault();
      if (start && end && start <= end) { apply({ start, end }); dialog.current?.close(); }
    }}>
      <div className="date-range-fields">
        <label>开始日期<input type="date" required value={start} onChange={event => setStart(event.target.value)}/></label>
        <label>结束日期<input type="date" required min={start || undefined} value={end} onChange={event => setEnd(event.target.value)}/></label>
      </div>
      <div className="date-range-actions">
        {selected && <button type="button" className="text-button" onClick={() => { apply(null); dialog.current?.close(); }}>清除日期</button>}
        <button type="button" onClick={() => dialog.current?.close()}>取消</button>
        <button className="primary" disabled={!start || !end || end < start}>应用日期</button>
      </div>
    </form>
  </dialog>;
}

export function AccountFilterBar({ accounts, sources, filters, update, clear }: {
  accounts: Account[]; sources: Batch[]; filters: AccountFilters;
  update: (changes: Partial<AccountFilters>) => void; clear: () => void;
}) {
  const [dateOpen, setDateOpen] = useState(false);
  const payments = new Map(accounts.map(row => [paymentKey(row.payment_method), row.payment_method?.trim() || '未记录']));
  const sourceCounts = new Map<string, number>();
  for (const batch of sources) sourceCounts.set(batch.filename, (sourceCounts.get(batch.filename) ?? 0) + 1);

  return <div className="toolbar account-filter-bar" aria-label="账号筛选">
    <input aria-label="筛选账号" placeholder="查询邮箱、店铺名、编号或来源" value={filters.query}
      onChange={event => update({ query: event.target.value })}/>
    <input className="account-id-filter" aria-label="账号 ID" placeholder="账号 ID" inputMode="numeric"
      value={filters.id} onChange={event => update({ id: event.target.value })}/>
    <input className="device-number-filter" aria-label="AD/手机编号" placeholder="完整 AD/手机编号"
      value={filters.deviceNumber} onChange={event => update({ deviceNumber: event.target.value })}/>
    <select className="source-batch" aria-label="来源文件" value={filters.source}
      title={sources.find(item => String(item.id) === filters.source)?.filename}
      onChange={event => update({ source: event.target.value })}>
      <option value="">全部来源文件</option>
      {sources.map(batch => <option key={batch.id} value={batch.id}>
        {batch.filename} · {batch.count} 个{(sourceCounts.get(batch.filename) ?? 0) > 1 ? ` · 批次 ${batch.id}` : ''}
      </option>)}
    </select>
    <select aria-label="店铺状态" value={filters.status} onChange={event => update({ status: event.target.value })}>
      <option value="">全部状态</option>{[...new Set(accounts.map(row => row.shop_status))].map(status => <option key={status}>{status}</option>)}
    </select>
    <select aria-label="支付方式" value={filters.payment} onChange={event => update({ payment: event.target.value })}>
      <option value="">全部支付方式</option>{[...payments].map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select>
    <button type="button" aria-label="导入日期" onClick={() => setDateOpen(true)}>
      {filters.dates ? `${filters.dates.start} 至 ${filters.dates.end}` : '导入日期'}
    </button>
    <button type="button" className="text-button" disabled={Object.values(filters).every(value => !value)}
      onClick={clear}>清除筛选</button>
    {dateOpen && <DateRangeDialog selected={filters.dates} apply={dates => update({ dates })} close={() => setDateOpen(false)}/>}
  </div>;
}
