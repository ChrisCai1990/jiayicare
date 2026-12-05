import React, { useState } from 'react'
import { ReportPicker, AnswerReport } from './ConsultationCorrespondence'
import ConsultationAttachments from './ConsultationAttachments'

export default function ConsultationContinuity({ row, team, self, reports, busy, action }) {
  const [ids, select] = useState([]), [files, attach] = useState([]), [expert, pick] = useState('')
  const [note, write] = useState(''), [reply, setReply] = useState({}), [expires, setExpires] = useState('')
  const members = row.members.filter(m => m.repliedAt)
  const recipient = expert || (members.length === 1 ? members[0].staffId : '')
  const cycle = row.annualCycle
  return <>
    {team && row.type === 'single' && <details open={!!cycle}><summary>年度专家会诊计划</summary>
      {!cycle ? <><label>年度合同到期日<input type="date" value={expires} onChange={e=>setExpires(e.target.value)} /></label>
        <button className="btn btn-secondary" disabled={busy || !expires} onClick={()=>action('annual-cycle',{expires})}>将本次设为首期并启用年度计划</button></>
      : <p>第 {cycle.number} / 8 次　{cycle.nextDate && <>下次计划 {cycle.nextDate}　{cycle.startedAt ? <a href={'?caseId='+cycle.nextCaseId}>打开下次会诊</a> :
        <button className="btn btn-primary" disabled={busy} onClick={()=>{
          const outside = cycle.nextDate > cycle.expires
          if (!outside || window.confirm('计划已超出合同服务期，已核实可继续服务？')) action('annual-cycle',{start:true,confirmExpiry:outside})
        }}>发起下次正式会诊</button>}</>}</p>}</details>}
    {row.status === 'completed' && team && members.length > 0 && <details><summary>提交复查结果给原专家</summary>
      <label>接收专家<select className="form-input" value={recipient} onChange={e=>pick(e.target.value)}><option value="">选择原参会专家</option>
        {members.map(m=><option key={m.staffId} value={m.staffId}>{m.expertId?.name || '原参会专家'}</option>)}</select></label>
      <ReportPicker caseId={row._id} selected={ids} onChange={select}/>
      <ConsultationAttachments items={files} onChange={attach} disabled={busy}/>
      <label>补充说明（选填）<textarea className="form-input" value={note} onChange={e=>write(e.target.value)}/></label>
      <button className="btn btn-primary" disabled={busy || !recipient || !(ids.length || files.length)} onClick={async()=>{
        if(await action('recheck',{expertStaffId:recipient,reportIds:ids,attachments:files,note})){select([]);attach([]);write('')}
      }}>发送复查资料</button></details>}
    {(row.rechecks || []).map(r=><section key={r._id}><h4>复查记录 · {new Date(r.sentAt).toLocaleDateString('zh-CN')} · {r.repliedAt?'专家已回复':'待专家回复'}</h4>
      <p>{r.note}</p>{r.reports.map(a=><AnswerReport key={a.reportId} caseId={row._id} attachment={a} report={reports.find(x=>x._id===a.reportId)}/>)}
      <ConsultationAttachments items={r.attachments}/>
      {r.repliedAt && <p style={{whiteSpace:'pre-wrap'}}>{r.reply}</p>}
      {!r.repliedAt && r.expertStaffId===self && <><label>复查意见<textarea className="form-input" value={reply[r._id] || ''} onChange={e=>setReply({...reply,[r._id]:e.target.value})}/></label>
        <button className="btn btn-primary" disabled={busy || !reply[r._id]?.trim()} onClick={()=>action('recheck',{roundId:r._id,reply:reply[r._id]})}>回复提交人</button></>}
      {r.repliedAt && !r.acknowledgedAt && r.senderId===self && <button disabled={busy} onClick={()=>action('recheck',{roundId:r._id,acknowledge:true})}>确认收到意见</button>}</section>)}
  </>
}
