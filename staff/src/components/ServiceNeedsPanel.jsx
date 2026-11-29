import React, { useEffect, useState } from 'react'
import { staffAPI } from '../api'

import { ThreadModal } from '../pages/NotificationsPage'

export default function ServiceNeedsPanel({ allowShare, planner, expanded = false }) {
  const [thread, setThread] = useState(null)
  const [count, setCount] = useState(null)
  const [open, setOpen] = useState(expanded)
  const [page, setPage] = useState(1)
  const [version, reload] = useState(0)
  const [data, setData] = useState(null)
  const [shareData, setShareData] = useState(null)
  const [sharing, setSharing] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!open || !planner) return
    let current = true
    setData(null)
    setError('')
    staffAPI.serviceNeedsReplies(page).then(r => current && setData(r.data)).catch(e => current && setError(e.message))
    return () => { current = false }
  }, [open, page, version, planner])
  useEffect(() => {
    if (!planner) return
    let current = true
    const refresh = () => staffAPI.serviceNeedsPending().then(r => { if (current) setCount(r.data.count) }).catch(() => {})
    refresh()
    const timer = setInterval(refresh, 60000)
    return () => { current = false; clearInterval(timer) }
  }, [planner, version])
  async function share() {
    setSharing(true)
    setError('')
    try { setShareData((await staffAPI.serviceNeedsShare()).data) }
    catch (e) { setError(e.message) }
    finally { setSharing(false) }
  }
  async function handled(id) {
    try { await staffAPI.serviceNeedsHandled(id); reload(v => v + 1) }
    catch (e) { setError(e.message) }
  }
  if (!planner && !allowShare) return null
  return <section className="card" style={{padding:16,marginBottom:16}}>
    {expanded ? <h2 style={{margin:0,fontSize:18}}>健康服务需求问卷</h2> : <button className="btn btn-secondary" onClick={() => setOpen(!open)}>需求问卷待跟进{count != null && ' · ' + count}　{open?'收起':'查看'}</button>}
    {open && <div style={{marginTop:12}}>
      {allowShare && <button className="btn btn-primary" disabled={sharing} onClick={share}>{sharing?'生成中…':'生成微信分享入口'}</button>}
      {shareData?.url && <label style={{display:'block'}}>复制链接发给客户，或用微信打开后转发问卷卡片。<input readOnly value={shareData.url} onFocus={e=>e.target.select()} style={{width:'100%'}}/></label>}
      {shareData?.previewImage && <div><p>问卷尚未正式发布。开发成员可用微信扫码预览；正式发布后可在这里生成客户分享链接。</p><img width="180" height="180" src={shareData.previewImage} alt="健康服务需求问卷开发预览码" /></div>}
      {planner && <button className="btn btn-secondary" onClick={()=>reload(v=>v+1)}>刷新答卷</button>}
      {error && <p role="alert">{error}</p>}
      {planner && !data && !error && <p>正在读取答卷…</p>}
      {data && !data.rows.length && <p>暂无答卷</p>}
      {data?.rows.map(row=><article key={row._id} style={{borderTop:'1px solid #ddd',padding:'12px 0'}}>
        <b>{row.answers.goal} · {row.handled?'已处理':'待联系'}</b>
        <p>{row.customer?.name || '客户'} · {row.sender?'分享入口':'小程序入口'} · {new Date(row.createdAt).toLocaleString()}</p>
        {data.questions.filter(q=>row.answers[q.key]).map(q=><div key={q.key}>{q.title}　{[].concat(row.answers[q.key]).join('、')}</div>)}
        {row.customer && row.followUpRequested && <button className="btn btn-primary" onClick={()=>setThread(row.customer)}>打开规划师会话</button>}
        {!row.customer && <div>历史答卷未关联站内账号</div>}
        {row.phone && <div>联系电话　{row.phone}</div>}{row.budget && <div>单次预算上限　{row.budget} 元</div>}
        {row.annualBudget && <div>长期管理年度预算上限　{row.annualBudget} 元/年</div>}
        {row.monthlyBudget && <div>长期管理预算（原按月填写）　{row.monthlyBudget} 元/月</div>}
        {row.note && <p>{row.note}</p>}
        {!row.handled && <button className="btn btn-secondary" onClick={()=>handled(row._id)}>标记已处理</button>}
      </article>)}
      {page>1 && <button onClick={()=>setPage(p=>p-1)}>上一页</button>}
      {data?.more && <button onClick={()=>setPage(p=>p+1)}>下一页</button>}
    </div>}
    {planner && thread && <ThreadModal userId={thread._id} userName={thread.name || '客户'} roleKey="planner" onClose={()=>setThread(null)} onSent={()=>reload(v=>v+1)} />}
  </section>
}
