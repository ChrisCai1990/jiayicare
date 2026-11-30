import React, { useEffect, useState } from 'react'
import { staffAPI } from '../api'

import { ThreadModal } from '../pages/NotificationsPage'

const queues = { unstarted: '待联系', active: '跟进中', completed: '已完成', unneeded: '无需跟进' }

export default function ServiceNeedsPanel({ planner, customerId, workbench }) {
  const [thread, setThread] = useState(null)
  const [count, setCount] = useState(null)
  const [queue, setQueue] = useState(workbench ? null : 'unstarted')
  const open = Boolean(queue)
  function toggleQueue(next) {
    setData(null)
    setError('')
    setPage(1)
    setQueue(next)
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
    staffAPI.serviceNeedsReplies(page, customerId, queue).then(r => current && setData(r.data)).catch(e => current && setError(e.message))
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
    {workbench ? <button className="btn btn-secondary" aria-expanded={open} onClick={() => toggleQueue(open ? null : 'unstarted')}>
      健康服务需求问卷 · 待跟进{count != null && ' ' + count}　{open ? '收起' : '查看'}
    </button> : <h3>健康服务需求问卷</h3>}
    {open && <div style={{marginTop:12}}>
      <div role="group" aria-label="按跟进状态查看" style={{display:'flex', flexWrap:'wrap', gap:8, alignItems:'center'}}>
        {Object.entries(queues).map(([key, label]) => <button key={key}
          className={'btn ' + (queue === key ? 'btn-primary' : 'btn-secondary')}
          aria-pressed={queue === key} onClick={() => queue !== key && toggleQueue(key)}>{label}</button>)}
        <button className="btn btn-secondary btn-sm" style={{marginLeft:'auto'}} onClick={()=>reload(v=>v+1)}>刷新答卷</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {planner && !data && !error && <p>正在读取答卷…</p>}
      {data && !data.rows.length && <p>暂无「{queues[queue]}」问卷</p>}
      {data?.rows.map(row=>{
        const status = queue === 'unstarted' ? 'pending' : queue
        const needsHelp = queue !== 'unneeded'
        const legacyFamily = !row.submittedBy && row.answers.subject === '家人'
        const customerName = legacyFamily ? '服务对象待核实' : row.customer?.name || '客户姓名未提供'
        return <article key={row._id} style={{borderTop:'1px solid #ddd',padding:'16px 0',marginTop:12}}>
        <h4 style={{fontSize:20,margin:'0 0 6px',overflowWrap:'anywhere'}}>{customerName}</h4>
        <div>{row.answers.goal}</div>
        <p style={{color:'#52645e',fontSize:14,margin:'6px 0'}}>
          {legacyFamily && '历史家人答卷 · '}
          {row.submittedBy && String(row.submittedBy._id) !== String(row.customer?._id) && <>填写人：{row.submittedBy.name || '姓名未提供'} · </>}
          {row.submittedBy && String(row.contactUser?._id) !== String(row.customer?._id) && <>联系人：{row.contactUser?.name || '未提供'} · </>}
          {row.sender ? '分享入口' : '小程序入口'} · {new Date(row.createdAt).toLocaleString()}
        </p>
        <details style={{margin:'10px 0'}}>
          <summary style={{cursor:'pointer'}}>查看答卷详情</summary>
          <dl>{data.questions.filter(q=>row.answers[q.key]).map(q=><React.Fragment key={q.key}>
            <dt style={{color:'#52645e',marginTop:8}}>{q.title}</dt>
            <dd style={{margin:'2px 0'}}>{[].concat(row.answers[q.key]).join('、')}</dd>
          </React.Fragment>)}</dl>
        {!row.customer && <div>历史答卷未关联站内账号</div>}
        {row.phone && <div>联系电话　{row.phone}</div>}{row.budget && <div>单次预算上限　{row.budget} 元</div>}
        {row.annualBudget && <div>长期管理年度预算上限　{row.annualBudget} 元/年</div>}
        {row.monthlyBudget && <div>长期管理预算（原按月填写）　{row.monthlyBudget} 元/月</div>}
        {row.note && <p>{row.note}</p>}
        </details>
        {(row.contactUser || (!row.submittedBy && row.customer)) && row.followUpRequested && <button className="btn btn-primary" onClick={()=>setThread(row.contactUser || row.customer)}>{status === 'active' ? '继续跟进' : '查看客户与规划师对话'}</button>}
        {needsHelp && <button className="btn btn-secondary" disabled={saving} onClick={()=>transition(row,status,status === 'active' ? 'completed' : 'active')}>{status === 'active' ? '完成本次跟进' : status === 'completed' ? '恢复跟进' : '开始跟进'}</button>}
      </article>})}
      {page>1 && <button onClick={()=>setPage(p=>p-1)}>上一页</button>}
      {data?.more && <button onClick={()=>setPage(p=>p+1)}>下一页</button>}
    </div>}
    {planner && thread && <ThreadModal userId={thread._id} userName={thread.name || '客户'} roleKey="planner" onClose={()=>setThread(null)} onSent={()=>reload(v=>v+1)} />}
  </section>
}
