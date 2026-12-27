import { useEffect, useRef, useState } from 'react';
import { actions, jobStatusLabels, publicReviewLabels } from '../src-electron/model';
import type { AccountHistoryEntry, AccountHistoryPage, Country, JobStatus, PublicReviewResult } from '../src-electron/model';

function recordTitle(entry: AccountHistoryEntry) {
  if (entry.kind === 'public') return entry.source === 'scheduled' ? '定时公开复查' : '手动公开复查';
  return entry.action ? actions[entry.action]?.label ?? '账号任务' : '账号任务';
}

function recordState(entry: AccountHistoryEntry) {
  if (entry.kind === 'public') return publicReviewLabels[entry.state as PublicReviewResult['state']] ?? '未核实';
  if (entry.kind === 'mobile') return entry.state || '已核对店铺';
  return jobStatusLabels[entry.state as JobStatus] ?? '待复核';
}

function utcTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '时间未记录';
  return `${date.toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}

export function AccountHistoryDialog({ country, firstPage, close }: {
  country: Country; firstPage: AccountHistoryPage; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [entries, setEntries] = useState(firstPage.entries);
  const [next, setNext] = useState(firstPage.next);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  useEffect(() => { dialog.current?.showModal(); }, []);

  async function run(operation: () => Promise<void>, failureMessage: string) {
    setBusy(true);
    setFailure('');
    try { await operation(); }
    catch { setFailure(failureMessage); }
    finally { setBusy(false); }
  }

  return <dialog ref={dialog} className="import-format account-history" aria-labelledby="account-history-title" onClose={close}>
    <div className="account-history-heading">
      <div><h2 id="account-history-title">账号记录</h2><p>{firstPage.account.email}</p></div>
      <form method="dialog"><button autoFocus>关闭</button></form>
    </div>
    <div className="account-history-list">
      {entries.length === 0 && <p>暂无复查或任务记录</p>}
      {entries.length > 0 && <ol>{entries.map(entry =>
        <li key={`${entry.kind}:${entry.event_id}`}>
          <div className="account-history-entry">
            <h3>{recordTitle(entry)} <span className="tag">{recordState(entry)}</span></h3>
            <time dateTime={entry.happened_at}>{utcTime(entry.happened_at)}</time>
          </div>
          {entry.username && <p>店铺 {entry.username}</p>}
          {entry.summary && <p className="record-summary">{entry.summary}</p>}
          {entry.payment_method && <p>支付方式 {entry.payment_method}</p>}
          {entry.recorder_id && <p className="run-id">Recorder {entry.recorder_id}</p>}
          {entry.has_evidence && entry.job_id && <button type="button" className="text-button" disabled={busy}
            onClick={() => void run(() => window.desktop.openJobEvidence(country, entry.job_id!), '无法打开该任务的原始截图。')}>
            查看原始截图
          </button>}
        </li>)}</ol>}
    </div>
    {(next || failure) && <div className="account-history-footer">
      {next && <button type="button" disabled={busy} onClick={() => void run(async () => {
        const page = await window.desktop.accountHistory(country, firstPage.account.id, next);
        setEntries(current => [...current, ...page.entries]);
        setNext(page.next);
      }, '未能读取更早的账号记录。')}>加载更早记录</button>}
      {failure && <p role="status">{failure}</p>}
    </div>}
  </dialog>;
}
