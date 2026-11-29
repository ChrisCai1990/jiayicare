import React, { useEffect, useState } from 'react'
import { staffAPI } from '../api'

import { ThreadModal } from '../pages/NotificationsPage'

export default function ServiceNeedsPanel({ planner, customerId, workbench }) {
  const [thread, setThread] = useState(null)
  const [count, setCount] = useState(null)
  const [queue, setQueue] = useState(workbench ? null : 'all')
  const open = Boolean(queue)
  function toggleQueue(next) {
    setData(null)
    setError('')
    setPage(1)
    setQueue(queue === next ? null : next)
  }
  const [page, setPage] = useState(1)
  const [version, reload] = useState(0)
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!open || !planner) return
    let current = true
    setData(null)
    setError('')
    staffAPI.serviceNeedsReplies(page, customerId, workbench ? queue : undefined).then(r => current && setData(r.data)).catch(e => current && setError(e.message))
    return () => { current = false }
  }, [open, queue, page, version, planner, customerId, count, workbench])
  useEffect(() => {
    if (!planner || customerId) return
    let current = true
    const refresh = () => staffAPI.serviceNeedsPending().then(r => { if (current) setCount(r.data.count) }).catch(() => {})
    refresh()
    const timer = setInterval(refresh, 60000)
    return () => { current = false; clearInterval(timer) }
  }, [planner, version, customerId])
  const [saving, setSaving] = useState(false)
  async function transition(row, previous, next) {
    if (saving) return
    setSaving(true)
    try {
      await staffAPI.serviceNeedsTransition(row._id, previous, next)
      setPage(1)
      window.dispatchEvent(new Event('notif-refresh'))
      reload(v => v + 1)
      if (next === 'active' && row.followUpRequested) setThread(row.contactUser || (!row.submittedBy && row.customer) || null)
    }
    catch (e) { setError(e.message) }
    finally { setSaving(false) }
  }
  if (!planner) return null
  return <section className="card" style={{padding:16,marginBottom:16}}>
    {!workbench ? <h3>健康服务需求问卷</h3> : <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:12,flexWrap:'wrap'}}>
      <button className="btn btn-secondary" aria-expanded={queue === 'pending'} onClick={() => toggleQueue('pending')}>
        健康服务需求问卷 · 待跟进{count != null && ' ' + count}　{queue === 'pending' ? '收起' : '查看'}
      </button>
      <button className="btn btn-secondary btn-sm" aria-expanded={queue === 'processed'} onClick={() => toggleQueue('processed')}>
        {queue === 'processed' ? '收起已处理问卷' : '查看已处理问卷'}
      </button>
    </div>}
    {open && <div style={{marginTop:12}}>
      {planner && <button className="btn btn-secondary" onClick={()=>reload(v=>v+1)}>刷新答卷</button>}
      {error && <p role="alert">{error}</p>}
      {planner && !data && !error && <p>正在读取答卷…</p>}
      {data && !data.rows.length && <p>{customerId ? '这位客户尚未提交健康服务需求问卷' : !workbench ? '暂无答卷' : queue === 'processed' ? '暂无已处理问卷' : '暂无待跟进问卷'}</p>}
      {data?.rows.map(row=>{
        const needsHelp = row.followUpRequested !== false && row.answers.goal !== '暂时没有需要'
        const status = row.handled ? 'completed' : row.followUpStartedAt ? 'active' : 'pending'
        return <article key={row._id} style={{borderTop:'1px solid #ddd',padding:'12px 0'}}>
        <b>{row.answers.goal} · {!needsHelp ? '无需跟进' : {pending:'待联系', active:'跟进中', completed:'已完成'}[status]}</b>
        <p>{row.submittedBy ? '服务对象：' + (row.customer?.name || '客户') + ' · 填写人：' + (row.submittedBy.name || '客户') + ' · 联系人：' + (row.contactUser?.name || '未提供') : row.answers.subject === '家人' ? '历史家人答卷 · 服务对象待核实' : row.customer?.name || '客户'} · {row.sender?'分享入口':'小程序入口'} · {new Date(row.createdAt).toLocaleString()}</p>
        {data.questions.filter(q=>row.answers[q.key]).map(q=><div key={q.key}>{q.title}　{[].concat(row.answers[q.key]).join('、')}</div>)}
        {(row.contactUser || (!row.submittedBy && row.customer)) && row.followUpRequested && <button className="btn btn-primary" onClick={()=>setThread(row.contactUser || row.customer)}>{status === 'active' ? '继续跟进' : '查看客户与规划师对话'}</button>}
        {!row.customer && <div>历史答卷未关联站内账号</div>}
        {row.phone && <div>联系电话　{row.phone}</div>}{row.budget && <div>单次预算上限　{row.budget} 元</div>}
        {row.annualBudget && <div>长期管理年度预算上限　{row.annualBudget} 元/年</div>}
        {row.monthlyBudget && <div>长期管理预算（原按月填写）　{row.monthlyBudget} 元/月</div>}
        {row.note && <p>{row.note}</p>}
        {needsHelp && <button className="btn btn-secondary" disabled={saving} onClick={()=>transition(row,status,status === 'active' ? 'completed' : 'active')}>{status === 'active' ? '完成本次跟进' : status === 'completed' ? '恢复跟进' : '开始跟进'}</button>}
      </article>})}
      {page>1 && <button onClick={()=>setPage(p=>p-1)}>上一页</button>}
      {data?.more && <button onClick={()=>setPage(p=>p+1)}>下一页</button>}
    </div>}
    {planner && thread && <ThreadModal userId={thread._id} userName={thread.name || '客户'} roleKey="planner" onClose={()=>setThread(null)} onSent={()=>reload(v=>v+1)} />}
  </section>
}
