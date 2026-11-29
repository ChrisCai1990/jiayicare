import React, { useEffect, useState } from 'react'
import { staffAPI } from '../api'

export default function ServiceNeedsPanel({ allowShare }) {
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState(1)
  const [version, reload] = useState(0)
  const [data, setData] = useState(null)
  const [url, setUrl] = useState('')
  const [sharing, setSharing] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!open) return
    let current = true
    setData(null)
    setError('')
    staffAPI.serviceNeedsReplies(page).then(r => current && setData(r.data)).catch(e => current && setError(e.message))
    return () => { current = false }
  }, [open, page, version])
  async function share() {
    setSharing(true)
    setError('')
    try { setUrl((await staffAPI.serviceNeedsShare()).data.url) }
    catch (e) { setError(e.message) }
    finally { setSharing(false) }
  }
  async function handled(id) {
    try { await staffAPI.serviceNeedsHandled(id); reload(v => v + 1) }
    catch (e) { setError(e.message) }
  }
  return <section className="card" style={{padding:16,marginBottom:16}}>
    <button className="btn btn-secondary" onClick={() => setOpen(!open)}>健康服务需求问卷 · {open?'收起':'分享与查看答卷'}</button>
    {open && <div style={{marginTop:12}}>
      {allowShare && <button className="btn btn-primary" disabled={sharing} onClick={share}>{sharing?'生成中…':'生成我的微信分享链接'}</button>}
      {url && <label style={{display:'block'}}>复制链接发给客户，或用微信打开后转发问卷卡片。<input readOnly value={url} onFocus={e=>e.target.select()} style={{width:'100%'}}/></label>}
      <button className="btn btn-secondary" onClick={()=>reload(v=>v+1)}>刷新答卷</button>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p>正在读取答卷…</p>}
      {data && !data.rows.length && <p>暂无答卷</p>}
      {data?.rows.map(row=><article key={row._id} style={{borderTop:'1px solid #ddd',padding:'12px 0'}}>
        <b>{row.answers.goal} · {row.handled?'已处理':'待联系'}</b>
        <p>{row.sender?'我的分享':'小程序首页'} · {new Date(row.createdAt).toLocaleString()}</p>
        {data.questions.filter(q=>row.answers[q.key]).map(q=><div key={q.key}>{q.title}　{[].concat(row.answers[q.key]).join('、')}</div>)}
        {row.phone && <div>联系电话　{row.phone}</div>}{row.budget && <div>单次预算上限　{row.budget} 元</div>}
        {row.annualBudget && <div>长期管理年度预算上限　{row.annualBudget} 元/年</div>}
        {row.monthlyBudget && <div>长期管理预算（原按月填写）　{row.monthlyBudget} 元/月</div>}
        {row.note && <p>{row.note}</p>}
        {!row.handled && <button className="btn btn-secondary" onClick={()=>handled(row._id)}>标记已处理</button>}
      </article>)}
      {page>1 && <button onClick={()=>setPage(p=>p-1)}>上一页</button>}
      {data?.more && <button onClick={()=>setPage(p=>p+1)}>下一页</button>}
    </div>}
  </section>
}
