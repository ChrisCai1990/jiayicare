import { consultationMaterialLabel } from '../utils/consultationMaterialLabel'
import React, { useEffect, useState } from 'react'
import { staffAPI } from '../api'
import ConsultationAttachments from './ConsultationAttachments'
import ConsultationOriginals from './ConsultationOriginals'

export function ReportPicker({ caseId, selected, onChange }) {
  const [query, setQuery] = useState('')
  const [options, setOptions] = useState([])
  const [revision, refresh] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    setLoading(true)
    setError('')
    staffAPI.expertConsultationSupplementOptions(caseId)
      .then(result => { if (current) setOptions(result.data || []) })
      .catch(err => { if (current) setError(err.message || '读取资料失败') })
      .finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [caseId, revision])
  useEffect(() => {
    if (loading || error) return
    const available = new Set(options.filter(report => report.audit_status === 'audited').map(report => report._id))
    const remaining = selected.filter(id => available.has(id))
    if (remaining.length !== selected.length) onChange(remaining)
  }, [loading, error, options, selected, onChange])
  const matches = options.filter(report => [report.title, consultationMaterialLabel(report.documentCategory), report.checkDate].join(' ').includes(query.trim()))
  return <fieldset style={{border:'1px solid #DDE8E1', borderRadius:8, minWidth:0, margin:'12px 0', padding:12}}>
    <legend>选择会员资料（已选 {selected.length} 份）</legend>
    <input className="form-input" aria-label="搜索会员资料" placeholder="搜索资料名称、分类或日期" value={query} onChange={e => setQuery(e.target.value)} />
    <button type="button" className="btn btn-secondary btn-sm" disabled={loading} onClick={() => refresh(value => value + 1)}>刷新资料</button>
    <div style={{maxHeight:240,overflowY:'auto'}}>{loading ? '正在读取资料…' : error || (!matches.length ? (query ? '没有匹配的资料' : '暂无可补充的新资料。客户上传新报告后可刷新。') : matches.map(report =>
      <label key={report._id} style={{display:'block',padding:'5px 0'}}>
        <input type="checkbox" checked={selected.includes(report._id)} disabled={report.audit_status !== 'audited' || (!selected.includes(report._id) && selected.length >= 30)}
          onChange={e => onChange(e.target.checked ? [...selected, report._id] : selected.filter(id => id !== report._id))} /> {report.title || '未命名资料'} · {consultationMaterialLabel(report.documentCategory)} · {report.checkDate || new Date(report.createdAt).toLocaleDateString('zh-CN') + ' 上传'}{report.audit_status !== 'audited' && ' · 待审核'}
      </label>))}</div>
  </fieldset>
}

export function AnswerReport({ attachment, report, caseId }) {
  return <div><b>{attachment.title || '检查资料'}</b> {attachment.checkDate}
    {report && <ConsultationOriginals caseId={caseId} report={report} />}
    {!!report?.reportItems?.length && <details><summary>查看检查结果</summary>{report.reportItems.map((item, index) =>
      <p key={index}>{[item.name, item.value, item.unit, item.referenceRange && `参考范围 ${item.referenceRange}`, item.findings, item.diagnosis, item.conclusion].filter(Boolean).join(' ')}</p>)}</details>}
  </div>
}
function ReviseQuestion({ item, version, busy, hasOpinion, send }) {
  const [draft,setDraft] = useState(null)
  if (!draft) return <button type="button" className="btn btn-secondary btn-sm" disabled={busy}
    onClick={() => setDraft({text:item.question,version})}>修改补件要求并重发</button>
  return <fieldset disabled={busy}><legend>修改补件要求</legend><textarea className="form-input" aria-label="补件要求" rows={3} value={draft.text}
    onChange={e => setDraft({...draft,text:e.target.value})}/>
    <p>{hasOpinion ? '重发后，您已提交的正式意见将转为待修订，顾问补件后需再次提交意见。' : '重发后，顾问会收到新版要求的待办。'}</p>
    <button type="button" className="btn btn-primary" disabled={!draft.text.trim() || draft.text.trim() === item.question}
      onClick={async () => { if (await send({reviseQuestionId:item._id,expectedVersion:draft.version,content:draft.text})) setDraft(null) }}>重新发送给顾问</button>
    <button type="button" className="btn btn-secondary" onClick={() => setDraft(null)}>取消修改</button></fieldset>
}
function ReviseAnswer({ answer, caseId, requestId, busy, onReply }) {
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState(null)
  const change = (key,value) => setForm(prev => ({...prev,[key]:value}))
  function start() {
    setForm({ content:answer.content || '', attachments:answer.attachments || [], retained:(answer.reports || []).map(r => r.reportId),
      added:[], revision:answer.revisions?.length || 0 })
    setEditing(true)
  }
  async function resend() {
    if (await onReply(requestId,form.content,[...form.retained,...form.added],form.attachments,
      {answerId:answer._id,expectedRevision:form.revision})) setEditing(false)
  }
  if (!editing) return <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={start}>修改并重发</button>
  return <fieldset disabled={busy} style={{minWidth:0,padding:12,marginTop:12,border:'1px solid #bccfc5'}}><legend>修改这条补件回复</legend>
    {!!answer.reports?.length && <div><b>原回复中的资料</b>{answer.reports.map(r =>
      <label key={r.reportId} style={{display:'block'}}><input type="checkbox" checked={form.retained.includes(r.reportId)}
        onChange={e => change('retained',e.target.checked ? [...form.retained,r.reportId] : form.retained.filter(id => id !== r.reportId))}/> {r.title} {r.checkDate}</label>)}</div>}
    <ReportPicker caseId={caseId} selected={form.added} onChange={ids => change('added',ids)} />
    <ConsultationAttachments items={form.attachments} onChange={files => change('attachments',files)} disabled={busy}/>
    <label>补充说明<textarea className="form-input" rows={3} value={form.content} onChange={e => change('content',e.target.value)}/></label>
    <button type="button" className="btn btn-primary" disabled={form.retained.length + form.added.length > 30 || !(form.content.trim() || form.retained.length || form.added.length || form.attachments.length)} onClick={resend}>重新发送给专家</button>
    <button type="button" className="btn btn-secondary" onClick={() => setEditing(false)}>取消修改</button>
  </fieldset>
}
const time = value => value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : ''
export default function ConsultationCorrespondence({ consultation, advisor = false, expertStaffId, onReviseQuestion, reports = [], attachments = {}, onAttachments, selections = {}, onSelect, busy = false, drafts = {}, onDraft, onReply, returnDrafts = {}, onReturnDraft, onReturn }) {
  if (!consultation) return null
  return <section className="consultation-disclosures" style={{ fontSize: 16, lineHeight: 1.8, overflowWrap: 'anywhere' }}>
    {!!consultation.correspondence?.length && <h4>补充资料与沟通记录</h4>}
    {consultation.correspondence?.map(item => <div key={item._id} style={{ border: '1px solid #DDE8E1', padding: 16, borderRadius: 10, marginBottom: 12 }}>
      <b>{item.expertName || '专家'} · {item.supersededBy ? '历史要求 · 已重发' : item.answers?.length ? '已回复' : item.replacesId ? '已重发 · 待健康顾问回复' : '待健康顾问回复'}</b><small style={{ display: 'block' }}>{time(item.requestedAt)}</small>
      <p style={{ whiteSpace: 'pre-wrap' }}>{item.question}</p>
      {!item.supersededBy && onReviseQuestion && expertStaffId === String(item.expertStaffId) && !consultation.followupReviewedAt && ['expert','reconcile'].includes(consultation.status) &&
        <ReviseQuestion item={item} version={consultation.__v} busy={busy} hasOpinion={consultation.members.some(m => String(m.staffId?._id || m.staffId) === expertStaffId && m.repliedAt)} send={onReviseQuestion}/>}
      {item.answers?.map(answer => <div key={answer._id} style={{ background: '#F0F7F3', padding: 12, marginTop: 8 }}><b>{answer.actorName || '健康顾问'} · {time(answer.at)}{answer.revisions?.length ? ' · 已重新发送' : ''}</b>{answer.content && <p style={{ whiteSpace: 'pre-wrap' }}>{answer.content}</p>}<ConsultationAttachments items={answer.attachments} />{answer.reports?.map(attachment => <AnswerReport key={attachment.reportId} attachment={attachment} caseId={consultation._id} report={reports.find(report => report._id === attachment.reportId)} />)}
        {!!answer.revisions?.length && <details><summary>查看历史版本（{answer.revisions.length}）</summary>{answer.revisions.map((v,i) =>
          <div key={i}><b>第 {i+1} 版 · {v.actorName} · {time(v.at)}</b><p style={{whiteSpace:'pre-wrap'}}>{v.content}</p>
            {[...(v.reports || []).map(r => r.title), ...(v.attachments || []).map(f => f.name)].join('、')}</div>)}</details>}
        {advisor && !item.supersededBy && consultation.status === 'expert' && !consultation.members?.some(m => String(m.staffId?._id || m.staffId) === String(item.expertStaffId) && m.repliedAt) &&
          <ReviseAnswer answer={answer} caseId={consultation._id} requestId={item._id} busy={busy} onReply={onReply}/>}
      </div>)}
      {advisor && !item.supersededBy && consultation.status === 'expert' && <div>
        {item.answers?.length > 0 && <b>追加一条补充回复</b>}
        <ReportPicker key={consultation.correspondence.reduce((count, request) => count + (request.answers?.length || 0), 0)} caseId={consultation._id} selected={selections[item._id] || []} onChange={ids => onSelect(item._id, ids)} />
        <ConsultationAttachments items={attachments[item._id]} disabled={busy} onChange={files => onAttachments(item._id,files)} />
        <label>补充说明（选填）<textarea className="form-input" rows={4} style={{ width: '100%', fontSize: 16 }} value={drafts[item._id] || ''} onChange={e => onDraft(item._id, e.target.value)} placeholder="可补充说明，或告知专家资料准备进度" /></label>
        <button className="btn btn-primary" disabled={busy || (!attachments[item._id]?.length && !selections[item._id]?.length && !drafts[item._id]?.trim())} onClick={() => onReply(item._id, drafts[item._id], selections[item._id] || [], attachments[item._id] || [])}>回复专家并留档</button>
      </div>}
    </div>)}
    {consultation.members?.filter(member => member.repliedAt || member.opinion).map((member, index) => <div key={index} style={{ background: '#F0F7F3', padding: 16, marginTop: 12 }}>
      <h4>{member.repliedAt ? '正式转介回复' : '已退回，等待专家修订'} · {member.expertId?.name || `专家 ${index + 1}`}</h4><small>{time(member.repliedAt)} · 已保存至本次转介档案</small>
      <p style={{ whiteSpace: 'pre-wrap' }}><b>专家评估：</b>{member.opinion}</p>
      {!!member.questionAnswers?.length && <section><b>逐项答复</b>{member.questionAnswers.map((item,i) => <div key={i}><strong>{i+1}. {item.question}</strong><p style={{whiteSpace:'pre-wrap'}}>{item.answer}</p></div>)}</section>}
      <p style={{ whiteSpace: 'pre-wrap' }}><b>处理建议与注意事项：</b>{member.nextStep}</p>
      {member.noBetterOption && <p>暂无更合适方案</p>}
      {!!member.reviewRecommendations?.length && <div><b>复查安排</b>{member.reviewRecommendations.map((row,i)=><p key={i}>{row.time}：{row.items}</p>)}</div>}
      {member.reviewNote && <p>复查说明：{member.reviewNote}</p>}
      {member.changeRequests?.map((request,i)=><div key={i} style={{background:'#FFF4E5',padding:12,marginTop:10}}><b>{request.resolvedAt ? '退回意见（专家已重新提交）' : '健康顾问退回意见 · 待修订'}</b><small> · {time(request.at)}</small><p style={{whiteSpace:'pre-wrap'}}>{request.reason}</p></div>)}
      {advisor && onReturn && !consultation.followupReviewedAt && member.repliedAt && ['expert','reconcile'].includes(consultation.status) && <details style={{marginTop:12}}><summary>退回此回复，要求专家补充</summary><label>退回原因及需要补充的内容<textarea className="form-input" rows={3} value={returnDrafts[String(member.staffId)] || ''} onChange={e=>onReturnDraft(String(member.staffId),e.target.value)}/></label><button className="btn btn-secondary" disabled={busy || !returnDrafts[String(member.staffId)]?.trim()} onClick={()=>onReturn(String(member.staffId),returnDrafts[String(member.staffId)])}>确认退回此专家</button></details>}
      {!!member.revisions?.length && <details><summary>历史回复</summary>{member.revisions.map((revision, i) => <p key={i} style={{ whiteSpace: 'pre-wrap' }}>{time(revision.repliedAt)}：{revision.opinion}{revision.questionAnswers?.map(item => '\n' + item.question + '：' + item.answer)}；{revision.nextStep}{revision.reviewRecommendations?.map(r=>`；${r.time}：${r.items}`).join('')}{revision.reviewNote && `；${revision.reviewNote}`}</p>)}</details>}
    </div>)}
    {consultation.followupReviewedAt && consultation.status === 'completed' && <div><h4>已审核随访计划</h4><p style={{whiteSpace:'pre-wrap'}}>{consultation.followupPlan}</p>{consultation.followupItems?.map((item,i)=><p key={i}>{new Date(item.date).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'})}：{item.items}</p>)}</div>}
  </section>
}
