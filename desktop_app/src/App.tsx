import { useEffect, useMemo, useState } from 'react';
import './App.css';
type Row = { row: number; fields: Record<string, string | null>; refreshUrl: string; status: string; detail?: string; windowId?: string; windowSeq?: number };
declare global { interface Window { desktop: { importTxt: (text: string) => Promise<any>; start: (rows: Row[], concurrency: number) => Promise<unknown>; stop: () => Promise<unknown>; restartWorker: () => Promise<unknown>; closeWindow: (id: string) => Promise<unknown>; onEvent: (fn: (e: any) => void) => () => void } } }
const fields = ['店铺类型','AD/手机编号','国家','店铺名','注册日期','店铺密码','店铺邮箱','店铺邮箱密码','2FA','辅助邮箱','店铺接码电话','邮箱接码电话','IP','IP到期时间','店铺状态'];
export default function App() {
  const [rows, setRows] = useState<Row[]>([]), [errors, setErrors] = useState<any[]>([]), [queue, setQueue] = useState('idle');
  const [concurrency, setConcurrency] = useState(1), [tab, setTab] = useState<'queue'|'json'>('queue');
  const [notice, setNotice] = useState('导入 TXT 后为每个账号绑定独立 IP 刷新链接。');
  useEffect(() => window.desktop.onEvent(event => {
    if (event.type === 'account') setRows(current => current.map(row => row.row === event.account.row ? { ...row, ...event.account } : row));
    if (event.type === 'queue') setQueue(event.status);
    if (event.type === 'window-closed') setNotice(`窗口 ${event.windowId} 已关闭；PID 状态已复核。`);
    if (event.type === 'code-ready') setNotice(`第 ${event.row} 行收到当前邮箱匹配验证码；已关联窗口 ${event.windowId}。`);
  }), []);
  const totals = useMemo(() => rows.reduce<Record<string, number>>((a, r) => (a[r.status] = (a[r.status] ?? 0) + 1, a), {}), [rows]);
  const json = useMemo(() => rows.map(row => row.fields), [rows]);
  async function load(file?: File) { if (!file) return; const parsed = await window.desktop.importTxt(await file.text()); setRows(parsed.rows); setErrors(parsed.errors); setNotice(`读取 ${parsed.totalLines} 行：${parsed.rows.length} 行有效，${parsed.errors.length} 行错误。`); }
  function edit(rowNumber: number, value: string) { setRows(items => items.map(row => row.row === rowNumber ? { ...row, refreshUrl: value } : row)); }
  return <main className="shell">
    <aside className="rail"><img className="brand-mark" src="./auto-vinted-mark.svg" alt="AutoVinted"/><div className="rail-active">▦</div><div className="rail-icon">◷</div><div className="rail-bottom">⚙</div></aside>
    <section className="content"><header><div><div className="eyebrow">BITBROWSER DESKTOP / ACCOUNT OPERATIONS</div><h1>AutoVinted</h1><p>账号导入、窗口调度和网页会话状态</p></div><div className="worker-pill"><i className={queue === 'running' ? 'pulse' : ''}/><span>Worker {queue === 'running' ? '运行中' : '就绪'}</span><button className="quiet" disabled={queue==='running'||queue==='stopping'} onClick={async()=>{await window.desktop.restartWorker();setNotice('独立 Worker 已重启。');}}>重启 Worker</button></div></header>
      <div className="notice"><span>ⓘ</span>{notice}</div>
      <div className="toolbar"><label className="primary upload">导入 TXT<input type="file" accept=".txt,text/plain" onChange={e=>void load(e.target.files?.[0])}/></label><button className="secondary" onClick={()=>setTab(tab==='queue'?'json':'queue')}>{tab==='queue'?'查看完整 JSON 映射':'返回任务队列'}</button><div className="spacer"/><label className="concurrency">并发上限 <select value={concurrency} onChange={e=>setConcurrency(Number(e.target.value))}>{[1,2,3,4,5,6,7,8].map(n=><option key={n}>{n}</option>)}</select></label><button className="secondary" disabled={queue==='running'||queue==='stopping'||!rows.length} onClick={()=>void window.desktop.start(rows,concurrency)}>启动队列</button><button className="stop" disabled={queue!=='running'} onClick={()=>void window.desktop.stop()}>停止调度</button></div>
      <section className="metrics"><Metric label="账号总数" value={rows.length} tone="dark"/><Metric label="等待处理" value={totals['待处理']??0}/><Metric label="执行中" value={rows.filter(x=>/中$/.test(x.status)).length}/><Metric label="成功 / 暂停" value={(totals['成功']??0)+(totals['等待人工指示']??0)}/><Metric label="失败 / 解析错误" value={(totals['失败']??0)+errors.length} tone="red"/></section>
      <section className="panel"><div className="panel-head"><div><h2>{tab==='queue'?'账号任务':'结构化字段映射'}</h2><p>{tab==='queue'?'IP 刷新链接按账号单独绑定，任务详情持续更新。':'TXT 三列映射到完整 JSON 对象；未提供字段为 null。'}</p></div><span className="count">{tab==='queue'?`${rows.length} ACCOUNTS`:`${fields.length} FIELDS`}</span></div>
        {tab==='queue' ? <div className="table-wrap"><table><thead><tr><th>行</th><th>邮箱账号</th><th>IP 刷新链接</th><th>当前状态</th><th>BitBrowser 窗口</th><th>执行详情</th><th>恢复 / 回收</th></tr></thead><tbody>{rows.map(row=><tr key={row.row}><td className="row-num">{row.row}</td><td><strong>{row.fields['店铺邮箱']}</strong><small>2FA {row.fields['2FA']?'已导入':'未提供'}</small></td><td><input className="url-input" value={row.refreshUrl} onChange={e=>edit(row.row,e.target.value)} placeholder="https://…（仅本账号）"/></td><td><span className={`status ${row.status==='失败'?'failed':row.status==='等待人工指示'?'paused':row.status.includes('已')?'done':''}`}>{row.status}</span></td><td>{row.windowId?<><strong>#{row.windowSeq||'—'}</strong><small>{row.windowId}</small></>:'—'}</td><td className="detail">{row.detail??'等待调度'}</td><td>{row.status==='失败'&&<button className="link" disabled={queue==='running'||queue==='stopping'} onClick={()=>{setRows(current=>current.map(item=>item.row===row.row?{...item,status:'待处理',detail:undefined}:item));void window.desktop.start([{...row,status:'待处理',detail:undefined}],1);}}>重试</button>}{row.windowId&&<button className="link" onClick={()=>void window.desktop.closeWindow(row.windowId!)}>关闭</button>}</td></tr>)}{!rows.length&&<tr><td colSpan={7} className="empty">选择 TXT 文件，预览有效行和错误位置。</td></tr>}</tbody></table></div> : <pre className="json">{JSON.stringify(json.length?json:[Object.fromEntries(fields.map(f=>[f,null]))],null,2)}</pre>}
      </section>
      {errors.length>0&&<section className="errors"><h2>解析错误 <span>{errors.length}</span></h2>{errors.map(e=><p key={e.row}><b>第 {e.row} 行</b>　{e.message}</p>)}</section>}
      <footer><span>LOCAL WORKER · RESTRICTED IPC</span><span>TXT IMPORT　/　QUEUE CONTROL</span></footer>
    </section>
  </main>;
}
function Metric({label,value,tone=''}:{label:string;value:number;tone?:string}) { return <div className={`metric ${tone}`}><span>{label}</span><strong>{value}</strong></div> }
