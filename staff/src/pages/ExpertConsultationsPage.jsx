import { useEntryView } from '../../../shared/useEntryView'
import ConsultationCreatePanel from '../components/ConsultationCreatePanel'
import './ConsultationHub.css'
import PsychologyPage from './PsychologyPage'
import { Link, useSearchParams } from 'react-router-dom'
import { saveAttachments } from '../components/ConsultationAttachments'
import { LetterView } from '../components/ClinicalReferralLetter'
import ExpertReplyForm from '../components/ExpertReplyForm'
import ConsultationFollowupReview from '../components/ConsultationFollowupReview'
import ConsultationContinuity from '../components/ConsultationContinuity'
import ConsultationCorrespondence from '../components/ConsultationCorrespondence'
import ConsultationReadStatus from '../components/ConsultationReadStatus'
import ConsultationOriginals from '../components/ConsultationOriginals'
import ConsultationReferralDetail from '../components/ConsultationReferralDetail'
import { consultationMaterialLabel } from '../utils/consultationMaterialLabel'
import React, { useEffect, useState } from 'react'
import { staffAPI } from '../api'
import { useStaff } from '../App'

const id = value => String(value?._id || value || '')
const time = value => value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '待安排'
const stages = { team_assignment: '规划师首次派单', intake: '健管收集资料', advisor: '顾问审核并确认专家', planner: '转介信待推送', expert: '专家咨询及书面回复', reconcile: '顾问审核意见与随访', followup: '健管拟随访计划', final_review: '顾问审核随访', completed: '已完成', cancelled: '已取消' }
const caseNumber = row => id(row).slice(-8).toUpperCase()
const caseTitle = row => (row.patientId?.name || '客户') + ' · ' + (row.type === 'mdt' ? 'MDT 多学科咨询' : '单次专家咨询')
const issuedTime = row => row.createdAt ? time(row.createdAt) : '发起时间未记录'
const input = { width: '100%', boxSizing: 'border-box' }
const textField = (label, value, onChange, rows = 3) => <label style={{ display: 'block', margin: '10px 0' }}><b>{label}</b><textarea className="form-input" style={input} rows={rows} value={value} onChange={e => onChange(e.target.value)}/></label>

function StandardExpertConsultationsPage({ embedded = false, hideCreate = false }) {
  const { staff } = useStaff()
  const self = id(staff)
  const [rows, setRows] = useState([])
  const [selectedId, setSelectedId] = useEntryView('consultation.selectedId', '')
  const [experts, setExperts] = useState([])
  const [reports, setReports] = useState([])
  const [referrals, setReferrals] = useState([])
  const [team, setTeam] = useState([])
  const [form, setForm] = useState({})
  const [editingRequest, setEditingRequest] = useState(false)
  const [requestDraft, setRequestDraft] = useState('')
  const [showReferralChange, setShowReferralChange] = useState(false)
  const [members, setMembers] = useState([{ expertId: '' }])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [creating, setCreating] = useState(false)
  const [filter, setFilter] = useEntryView('consultation.filter', '')
  const [mineOnly, setMineOnly] = useEntryView('consultation.mineOnly', false)
  const needsMe = row => {
    if (row.status === 'completed') return (row.rechecks || []).some(r => r.repliedAt
      ? !r.acknowledgedAt && r.senderId === self : r.expertStaffId === self) ||
      (!!row.annualCycle?.nextDate && !row.annualCycle.startedAt && id(row.managerId) === self)
    if (staff?.role === 'superadmin') return !['completed', 'cancelled'].includes(row.status)
    if (row.status === 'team_assignment') return id(row.plannerId) === self || (!row.plannerId && staff?.role === 'healthPlanner')
    if (row.status === 'intake' && id(row.advisorId) === self) return true
    if (['intake', 'followup'].includes(row.status)) return id(row.managerId) === self
    if (row.status === 'planner') return row.expertsConfirmedAt ? id(row.managerId) === self : id(row.advisorId) === self
    if (['advisor', 'reconcile', 'final_review'].includes(row.status)) return id(row.advisorId) === self
    if (row.status === 'expert' && id(row.advisorId) === self && row.correspondence?.some(item => !item.supersededBy && !item.answers?.length)) return true
    return row.status === 'expert' && row.members?.some(member => id(member.staffId) === self && !member.repliedAt)
  }
  const selected = rows.find(row => id(row) === selectedId)
  const planner = selected && (id(selected.plannerId) === self || staff?.role === 'superadmin'
    || (selected.status === 'team_assignment' && !selected.plannerId && staff?.role === 'healthPlanner'))
  const advisor = selected && (id(selected.advisorId) === self || staff?.role === 'superadmin')
  const manager = selected && (id(selected.managerId) === self || staff?.role === 'superadmin')
  const editable = row => row && ['team_assignment','intake','advisor','planner'].includes(row.status)
    && (staff?.role === 'superadmin' || [row.managerId, row.advisorId].some(owner => owner && id(owner) === self)
      || (row.initiationSource === 'staff' && row.initiatedByStaff && id(row.initiatedByStaff) === self))
  const deletable = row => editable(row) && row.initiationSource === 'staff' && !row.orderId && !row.members?.length
  const canManage = editable(selected)
  const canDelete = deletable(selected)
  const visibleRows = rows.filter(row => (!filter || row.type === filter) && (!mineOnly || needsMe(row)))
  async function removeCase(row) {
    if (busy || !deletable(row)) return
    const details = [caseTitle(row), '编号 ' + caseNumber(row), issuedTime(row) + ' 发起', '当前阶段：' + stages[row.status], (row.clientRequest || '').slice(0, 100)]
    if (!window.confirm(['确认删除这条咨询？', ...details, '会员的专病档案和原始报告会保留。'].filter(Boolean).join('\n'))) return
    setBusy(true); setError('')
    try {
      await staffAPI.expertConsultationAction(id(row), 'delete', { expectedVersion:row.__v })
      setRows(current => current.filter(item => id(item) !== id(row))); setSelectedId(''); await load(); window.dispatchEvent(new Event('notif-refresh'))
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const assignedExpert = selected?.members?.some(member => id(member.staffId) === self)
  const stageInfo = selected && ({
    team_assignment: ['健康规划师', selected.plannerId, '将本次服务派给客户的健管专员。'],
    intake: ['健管专员', selected.managerId, '收集资料并提交健康顾问；顾问已备好转介信时，也可审核后直接推送给专家。'],
    advisor: ['健康顾问', selected.advisorId, '审核资料和转介信，确认专家后直接推送。'],
    planner: selected.expertsConfirmedAt ? ['健管专员', selected.managerId, '将已审核的转介信推送给已确认的专家。'] : ['健康顾问', selected.advisorId, '确认转介信和专家名单后直接推送。'],
    expert: selected.correspondence?.some(item => !item.supersededBy && !item.answers?.length)
      ? ['健康顾问', selected.advisorId, '查看专家的补件要求，选择新增资料或填写说明后回复。']
      : ['参会专家', null, '查看转介资料，并提交明确的书面意见和下一步建议。'],
    reconcile: ['健康顾问', selected.advisorId, '审核专家回复及自动生成的随访草稿，确认复查日期和项目后发布。'],
    followup: ['健管专员', selected.managerId, '根据专家回复和顾问结论拟定随访计划。'],
    final_review: ['健康顾问', selected.advisorId, '审核随访计划，确认后结束本次服务。'],
    completed: ['服务已完成', null, '可在下方查看转介资料、专家回复及随访计划。'],
    cancelled: ['服务已取消', null, '可在下方查看已有资料。'],
  }[selected.status] || ['待确认', null, '请联系负责人员确认当前进度。'])


  async function load() {
    const result = await staffAPI.expertConsultationCases()
    const items = result.data || []
    const requestedId = new URLSearchParams(window.location.search).get('caseId')
    if (requestedId && !items.some(item => id(item) === requestedId)) {
      const requested = await staffAPI.expertConsultationCases({ caseId:requestedId })
      items.push(...(requested.data || []))
    }
    setRows(items)
    return items
  }
  useEffect(() => {
    load().then(items => {
      const requestedId = new URLSearchParams(window.location.search).get('caseId') || selectedId
      const requested = items.find(item => id(item) === requestedId)
      if (requested) choose(requested)
    }).catch(e => setError(e.message))
  }, [])
  async function choose(row) {
    setSelectedId(id(row)); setError(''); setEditingRequest(false); setRequestDraft(row.clientRequest || ''); setShowReferralChange(false)
    setForm({ ...(row.status === 'team_assignment' && !row.plannerId ? { plannerId: self } : {}),
      ...(row.referralId ? { referralId: id(row.referralId) } : {}), reportIds: (row.materialReportIds || []).map(id) })
    setReferrals([]); setExperts([])
    try { const result = await staffAPI.expertConsultationMaterials(id(row)); setReports(result.data || []) }
    catch (e) { setError(e.message); setReports([]) }
    setMembers(Array.from({ length: row.type === 'mdt' ? Number(/^([2-8])位专家/.exec(row.specificationLabel || '')?.[1] || 2) : 1 }, (_, index) => ({ expertId: id(row.confirmedExpertIds?.[index]) || id(row.plannedExpertIds?.[index]) || (index === 0 ? id(row.referralId?.medicalExpertId) : '') })))
    if (row.status === 'team_assignment') {
      try { const now = new Date(); const result = await staffAPI.teamAvailability({ start: now.toISOString(), end: new Date(+now + 7 * 86400000).toISOString() }); setTeam(result.data?.staff || []) }
      catch (e) { setError(e.message) }
      return
    }
    if (['intake', 'advisor', 'planner'].includes(row.status) && (id(row.advisorId) === self || staff?.role === 'superadmin')) {
      try { const result = await staffAPI.expertConsultationReferrals(id(row)); setReferrals(result.data || []) }
      catch (e) { setError(e.message) }
    }
    if (!['intake', 'advisor', 'planner'].includes(row.status) || !([id(row.managerId), id(row.advisorId)].includes(self) || staff?.role === 'superadmin')) return
    try {
      const result = await staffAPI.expertConsultationCaseExperts(id(row))
      setExperts(result.data || [])
    } catch (e) { setError(e.message) }
  }
  async function action(name, payload) {
    setBusy(true); setError('')
    try {
      if (['correspondence','recheck'].includes(name) && payload.attachments) payload = { ...payload, attachments: await saveAttachments(selectedId,payload.attachments) }
      await staffAPI.expertConsultationAction(selectedId, name, payload); window.dispatchEvent(new Event('notif-refresh')); const items = await load(); const updated = items.find(row => id(row) === selectedId); if (updated) await choose(updated); return true }
    catch (e) { setError(e.message); return false }
    finally { setBusy(false) }
  }
  const set = key => value => setForm(current => ({ ...current, [key]: value }))
  const updateMember = (index, expertId) => setMembers(current => current.map((member, i) => i === index ? { expertId } : member))
  const referralPicker = <div style={{ padding: 12, border: '1px solid #DDE8E1', borderRadius: 8, margin: '12px 0' }}>
    <p>选择转介信，审核资料后推送给专家。</p>
    <p><Link className="btn btn-primary" to={`/patients/${id(selected?.patientId)}?tab=referrals&compose=referral&consultationCaseId=${id(selected)}&consultationType=${selected?.type}`}>选择专家并填写转介信</Link></p>
    {(referrals.length > 0 || form.referralId) && <label>本次转介<select className="form-input" value={form.referralId || ''} onChange={e => set('referralId')(e.target.value)}><option value="">请选择可履约的外部医疗转介</option>{referrals.map(referral => <option key={id(referral)} value={id(referral)}>{referral.reason} · {referral.medicalExpertSnapshot?.name || '专家'} · {new Date(referral.createdAt).toLocaleDateString('zh-CN')}</option>)}</select></label>}
    {!referrals.length && <p>暂无可关联的转介信。请先选择专家并填写转介信，保存后将返回本事项确认推送。</p>}
    {form.referralId && <>
    {(() => { const referral = referrals.find(item => id(item) === form.referralId); return referral && <div style={{ padding: 10, background: '#F5F8F6', whiteSpace: 'pre-wrap' }}>原因：{referral.reason}<br/>问题：{referral.questionList || '见转介说明'}<br/>{referral.content}</div> })()}
    {selected?.type === 'mdt' && members.map((member,index)=><label key={index} style={{display:'block'}}>专家 {index+1}<select className="form-input" value={member.expertId} onChange={e=>updateMember(index,e.target.value)}><option value="">请选择专家</option>{experts.map(x=><option key={id(x)} value={id(x)}>{x.name}</option>)}</select></label>)}
    <label style={{display:'block',margin:'12px 0'}}><input type="checkbox" checked={!!form.materialsReviewed} onChange={e=>set('materialsReviewed')(e.target.checked)} /> 已审核本次资料、转介原因和会诊诉求</label>
    <p><Link to={`/patients/${id(selected?.patientId)}?tab=reports`}>查看／审核来源报告</Link></p>
    <button className="btn btn-primary" disabled={busy || !form.materialsReviewed || (selected?.type === 'mdt' && members.some(member => !member.expertId))} onClick={async () => {
      setBusy(true); setError('')
      try {
        if (id(selected.referralId) !== form.referralId) await staffAPI.expertConsultationAction(selectedId, 'referral', { referralId: form.referralId })
        const expertId = id(referrals.find(item => id(item) === form.referralId)?.medicalExpertId || selected.referralId?.medicalExpertId)
        await action('assign', { withoutSchedule: true, materialsReviewed: true, members: selected.type === 'mdt' ? members.map(({expertId}) => ({expertId})) : [{ expertId }] })
      } catch (e) { setError(e.message) } finally { setBusy(false) }
    }}>确认并推送给专家</button>
    </>}

  </div>
  return <div className="page-container consultation-workspace">
    {!embedded && <h1>专家咨询与 MDT</h1>}

    {error && <p role="alert" style={{ color: '#B42318' }}>{error}</p>}
    {!selected && <div className="consultation-toolbar"><label><input type="checkbox" checked={mineOnly} onChange={e => setMineOnly(e.target.checked)}/> 只看待我处理</label>
      <select className="form-input" aria-label="咨询类型" value={filter} onChange={e => setFilter(e.target.value)}><option value="">全部咨询</option><option value="single">专家咨询</option><option value="mdt">MDT</option></select>
      {!hideCreate && ['healthManager', 'familyDoctor', 'healthPlanner', 'superadmin'].includes(staff?.role) && <button className="btn btn-primary" onClick={() => setCreating(!creating)}>＋ 医护端发起</button>}
    </div>}
    {creating && <ConsultationCreatePanel initialType="single" onClose={() => setCreating(false)} />}
    {!selected && <section className="card consultation-register" aria-label="咨询事项列表">
      <header><h2>咨询事项</h2><span>{filter || mineOnly ? `筛选结果 ${visibleRows.length} 条 / 当前列表 ${rows.length} 条` : `当前列表 ${rows.length} 条`}</span></header>
      {!visibleRows.length && <p>{rows.length ? '没有符合筛选条件的咨询' : '暂无咨询事项'}</p>}
      {visibleRows.map(row => <article className="consultation-register-row" key={id(row)}>
        <div className="consultation-row-main">
          <strong>{caseTitle(row)}</strong>
          <span className="consultation-row-meta">编号 {caseNumber(row)} · {issuedTime(row)} · {row.initiationSource === 'staff' ? '医护端发起' : '线上订单'}</span>
          <p>{row.clientRequest || '暂无需求说明'}</p>
        </div>
        <div className="consultation-row-stage"><span>{stages[row.status]}</span>{needsMe(row) && <small>待我处理</small>}</div>
        <div className="consultation-row-actions"><button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => choose(row)}>查看详情</button>
          {deletable(row) && <button type="button" className="consultation-delete" disabled={busy} aria-label={`删除咨询 ${caseNumber(row)}`} onClick={() => removeCase(row)}>删除</button>}</div>
      </article>)}
    </section>}
    {selected && <div key={selectedId}>
      <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setSelectedId('')}>← 返回咨询列表（{visibleRows.length} 条）</button>
      <div className="card consultation-detail consultation-record">
          <header><div><h2>{caseTitle(selected)}</h2><span className="consultation-row-meta">编号 {caseNumber(selected)} · {issuedTime(selected)} 发起 · {stages[selected.status]}</span></div>
            {canDelete && <button className="consultation-delete" disabled={busy} onClick={() => removeCase(selected)}>删除此条咨询</button>}</header>
          <section aria-label="当前办理进度" style={{ background: '#EFF7F2', padding: 16, borderRadius: 10, margin: '12px 0' }}>
            <div><b>当前处理：{stageInfo[0]}{stageInfo[1]?.name ? ` · ${stageInfo[1].name}` : ''}</b>{needsMe(selected) && <span style={{ marginLeft: 12, color: '#176C50' }}>待我处理</span>}</div>
            <p style={{ margin: '8px 0' }}>下一步：{stageInfo[2]}</p>
            {selected.status === 'planner' && selected.expertsConfirmedAt && <p style={{ margin: '8px 0', fontSize: 14 }}>待办入口：负责健管专员工作台 → 专家咨询 → 转介信待推送</p>}
            {!needsMe(selected) && !['completed', 'cancelled'].includes(selected.status) && <p style={{ margin: '8px 0', color: '#60776C' }}>当前由上述人员办理，您可在此查看进度和相关资料。</p>}
          </section>

          {selected.referralId?.clinicalLetter && <LetterView referral={selected.referralId} />}
          <ConsultationReadStatus consultation={selected} referral={selected.referralId} />
          {selected.referralId && <ConsultationReferralDetail caseId={selectedId} isExpert={!!assignedExpert} onViewed={() => load().catch(e => setError(e.message))} />}
          {!!selected.linkedDiseases?.length && <p>关联专病档案：{selected.linkedDiseases.map(item => item.name).join('、')}</p>}
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}><p style={{ flex: 1 }}>客户需求：{selected.clientRequest}</p>{canManage && <button type="button" className="btn btn-secondary btn-sm" aria-expanded={editingRequest} aria-controls="consultation-request-editor" onClick={() => { setRequestDraft(selected.clientRequest || ''); setEditingRequest(value => !value) }}>{editingRequest ? '收起修改' : canDelete && !selected.referralId ? '编辑咨询' : '修改需求'}</button>}</div>
          {editingRequest && canDelete && !selected.referralId && <ConsultationCreatePanel editingCase={selected} fixedPatient={selected.patientId} initialType={selected.type} initialRequest={selected.clientRequest} initialDiseaseIds={(selected.linkedDiseases || []).map(item => id(item.recordId))} onClose={() => setEditingRequest(false)} onCreated={async () => { setEditingRequest(false); const items = await load(); const updated = items.find(item => id(item) === selectedId); if (updated) await choose(updated) }} />}
          {editingRequest && (!canDelete || selected.referralId) && <div id="consultation-request-editor" style={{ padding: 12, border: '1px solid #DDE8E1', borderRadius: 8, marginBottom: 12, background: '#F5F8F6' }}><b>修改本次咨询问题</b>{textField('本次咨询问题', requestDraft, setRequestDraft)}<button type="button" className="btn btn-primary btn-sm" disabled={busy || !requestDraft.trim()} onClick={async () => { setBusy(true); setError(''); try { await staffAPI.expertConsultationAction(selectedId, 'edit', { request: requestDraft }); setEditingRequest(false); const items = await load(); const updated = items.find(row => id(row) === selectedId); if (updated) await choose(updated) } catch (e) { setError(e.message) } finally { setBusy(false) } }}>保存修改</button></div>}
          {selected.status === 'team_assignment' && planner && <div id="consultation-team-actions"><h4>首次派单给健管专员</h4>{[['managerId', 'healthManager', '健管专员']].map(([field, role, label]) => <label key={field} style={{ display: 'block', margin: '10px 0' }}>{label}<select className="form-input" value={form[field] || id(selected[field])} onChange={e => set(field)(e.target.value)}><option value="">请选择</option>{team.filter(person => person.role === role).map(person => <option key={id(person)} value={id(person)}>{person.name}</option>)}</select></label>)}<button className="btn btn-primary" disabled={busy} onClick={() => action('team', form)}>确认派单，由专员开始收集资料</button></div>}

          {selected.status === 'intake' && manager && <div id="consultation-intake-actions"><h4>收集资料</h4>{textField('已核实资料及待补事项', form.summary || '', set('summary'))}<b>关联客户已有报告</b>{reports.map(report => <label key={id(report)} style={{ display: 'block', margin: '6px 0' }}><input type="checkbox" checked={(form.reportIds || []).includes(id(report))} onChange={e => set('reportIds')(e.target.checked ? [...(form.reportIds || []), id(report)] : (form.reportIds || []).filter(value => value !== id(report)))} /> {report.title || '未命名报告'} {report.checkDate ? time(report.checkDate) : ''}</label>)}<button className="btn btn-primary" disabled={busy} onClick={() => action('intake', { summary: form.summary, reportIds: form.reportIds || [] })}>提交给健康顾问</button></div>}
          {reports.some(report => report.shared) && <section aria-label="本次检查资料" className="consultation-shared-materials"><h4>本次转介资料</h4>{reports.filter(report => report.shared).map(report => <div key={id(report)}><b>{report.title || '未命名资料'}</b> · {consultationMaterialLabel(report.documentCategory)}{report.automaticallyIncluded ? ' · 同检查单自动带出' : ''} · {report.audit_status === 'audited' ? '已审核' : '待审核'}<ConsultationOriginals caseId={selectedId} report={report} /></div>)}</section>}
          {['intake','advisor'].includes(selected.status) && advisor && <div id="consultation-referral-actions"><h4>审核转介并推送专家</h4>{referralPicker}</div>}
          {selected.status === 'planner' && advisor && <div id="consultation-referral-actions"><button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowReferralChange(value => !value)}>{showReferralChange ? '收起' : '审核并推送／调整转介信'}</button>{showReferralChange && referralPicker}</div>}
          {selected.status === 'planner' && manager && selected.expertsConfirmedAt && <div id="consultation-expert-actions"><h4>推送已确认的转介信</h4><button className="btn btn-primary" disabled={busy} onClick={() => action('assign', { withoutSchedule: true, members: selected.confirmedExpertIds.map(value => ({expertId: id(value)})) })}>推送给已确认专家</button></div>}
          {selected.expertChangeReason && <p>专家调整反馈：{selected.expertChangeReason}</p>}
          {selected.status === 'planner' && manager && <details style={{ marginTop: 16 }}><summary style={{ cursor: 'pointer' }}>无法安排当前专家？反馈健康顾问</summary>{!selected.expertsConfirmedAt && <p>请先由健康顾问确认专家名单。</p>}{textField('调整原因及建议', form.changeReason || '', set('changeReason'))}<button className="btn btn-secondary" disabled={busy || !form.changeReason?.trim()} onClick={() => action('request-expert-change', { reason: form.changeReason })}>退回健康顾问重新确认</button></details>}
          {['completed','reconcile','final_review'].includes(selected.status) && <ConsultationContinuity key={selectedId+'-'+(selected.rechecks?.length || 0)} row={selected} team={advisor || manager} self={self} reports={reports} busy={busy} action={action}/>}
          <ConsultationCorrespondence expertStaffId={self} onReviseQuestion={payload=>action('correspondence',payload)} attachments={form.replyAttachments || {}} onAttachments={(key,files) => set('replyAttachments')({...form.replyAttachments,[key]:files})} reports={reports} selections={form.supplementReports || {}} onSelect={(key, ids) => set('supplementReports')({ ...form.supplementReports, [key]: ids })} consultation={selected} advisor={advisor} returnDrafts={form.returnReasons || {}} onReturnDraft={(key,value)=>set('returnReasons')({...form.returnReasons,[key]:value})} onReturn={(staffId,reason)=>action('return-reply',{staffId,reason})} busy={busy} drafts={form.supplementAnswers || {}} onDraft={(key, value) => set('supplementAnswers')({ ...form.supplementAnswers, [key]: value })} onReply={(requestId, content, reportIds, attachments, revision) => action('correspondence', { requestId, content, reportIds, attachments, ...revision })} />
          {selected.status === 'expert' && assignedExpert && selected.members?.some(member => id(member.staffId) === self && !member.repliedAt) && <div style={{ margin: '20px 0' }}><h4>会前意见／要求补充资料</h4>{textField('需要补充或确认的具体内容', form.supplementQuestion || '', set('supplementQuestion'))}<button className="btn btn-secondary" disabled={busy || !form.supplementQuestion?.trim()} onClick={() => action('correspondence', { content: form.supplementQuestion })}>提交健康顾问并留档</button><p>健康顾问收到待办，回复后可在上方查看。此处不会代替正式转介回复。</p></div>}
          {['expert','reconcile'].includes(selected.status) && !selected.followupReviewedAt && assignedExpert && <ExpertReplyForm patientId={id(selected.patientId)} caseId={selectedId} referral={selected.referralId || {questionList:selected.referralQuestions}} key={`${selectedId}-${selected.referralId?.contentVersion || 0}-${selected.members.find(m=>id(m.staffId)===self)?.repliedAt || ''}-${selected.members.find(m=>id(m.staffId)===self)?.changeRequests?.length || 0}`} member={selected.members.find(m=>id(m.staffId)===self)} busy={busy} onSubmit={payload=>action('reply',payload)} />}
          {selected.status === 'reconcile' && advisor && <ConsultationFollowupReview key={`${selectedId}-${selected.lastExpertResendAt || ''}-${selected.followupDraft?.generatedAt || ''}`} consultation={selected} busy={busy} onGenerate={()=>action('generate-followup',{})} onSubmit={payload=>action('complete',{...payload,reviewedResendAt:selected.lastExpertResendAt})} />}
          {selected.status === 'followup' && manager && <div><h4>拟定随访计划</h4>{textField('管理路径和随访安排', form.plan || '', set('plan'))}<label><input type="checkbox" checked={!!form.selfManaged} onChange={e => set('selfManaged')(e.target.checked)}/> 客户自行管理</label><br/><button className="btn btn-primary" disabled={busy} onClick={() => action('followup', form)}>提交健康顾问审核</button></div>}
          {selected.status === 'final_review' && advisor && <button className="btn btn-primary" disabled={busy} onClick={() => action('complete', {})}>审核随访计划并结束服务</button>}
          <details key={`materials-${selectedId}`} style={{ marginTop: 24, borderTop: '1px solid #DDE8E1', paddingTop: 16 }}>
            <summary style={{ cursor: 'pointer', fontWeight: 600 }}>查看转介资料、预约记录与专家回复</summary>
          <p><Link to={`/patients/${id(selected.patientId)}?tab=reports`}>查看客户已上传报告</Link>　<Link to={`/patients/${id(selected.patientId)}`}>查看客户档案</Link></p>
          {!!selected.plannedExpertIds?.length && ['team_assignment','intake','advisor','planner'].includes(selected.status) && <p>发起时选择的专家：{selected.plannedExpertIds.map(expert => expert.name).filter(Boolean).join('、')}</p>}
          {selected.desiredExpertId && <p>客户指定专家编号：{id(selected.desiredExpertId)}</p>}
          {selected.materialSummary && <p>资料摘要：{selected.materialSummary}</p>}
          {selected.referralId?.clinicalLetter ? null : selected.referralId ? <div style={{ background: '#F5F8F6', padding: 12, borderRadius: 8 }}><b>关联的转介信</b><p>原因：{selected.referralId.reason}</p><p>问题：{selected.referralId.questionList || '见转介说明'}</p><p style={{ whiteSpace: 'pre-wrap' }}>{selected.referralId.content}</p><Link to={`/patients/${id(selected.patientId)}?tab=referrals`}>查看原转介记录</Link></div> : selected.referralPurpose && <div style={{ background: '#F5F8F6', padding: 12, borderRadius: 8 }}><b>历史咨询转介内容</b><p>目的：{selected.referralPurpose}</p><p>问题：{selected.referralQuestions}</p><p>背景：{selected.referralContext}</p></div>}
          {selected.members?.map((member, index) => <div key={index} id={index === 0 ? 'consultation-assigned-experts' : undefined} style={{ borderTop: '1px solid #E1EAE6', marginTop: 12, paddingTop: 8 }}>
            <b>专家 {index + 1}</b> {member.startAt && member.endAt && <> · {time(member.startAt)} 至 {time(member.endAt)}</>} · {member.repliedAt ? '已回复' : '待回复'}
            {member.opinion && <p>分析：{member.opinion}<br/>下一步：{member.nextStep}{member.noBetterOption && '（暂无更好方案）'}</p>}
          </div>)}
          {selected.meetingUrl && <p>会议链接：<a href={selected.meetingUrl} target="_blank" rel="noreferrer">进入会议</a></p>}
          {['expert', 'reconcile'].includes(selected.status) && manager && <div style={{ margin: '12px 0' }}><label>会议链接（人工创建后填写）<input className="form-input" style={input} value={form.meetingUrl ?? selected.meetingUrl ?? ''} onChange={e => set('meetingUrl')(e.target.value)}/></label><button className="btn btn-secondary" disabled={busy} onClick={() => action('meeting', { meetingUrl: form.meetingUrl ?? selected.meetingUrl })}>保存会议链接</button></div>}
          {selected.reconciliation && <p>顾问协调结论：{selected.reconciliation}</p>}
          {selected.followupPlan && <p>随访计划：{selected.followupPlan}</p>}

          </details>
      </div>
    </div>}
  </div>
}

export default function ExpertConsultationsPage({ embedded = false }) {
  const { staff } = useStaff()
  const [params, setParams] = useSearchParams()
  const [creating, setCreating] = useState(false)
  const psychologist = staff?.role === 'psychologist'
  const canPsychology = psychologist || staff?.role === 'familyDoctor'
  const psychology = canPsychology && (psychologist || params.get('view') === 'psychology')
  const canCreate = ['familyDoctor', 'healthManager', 'healthPlanner', 'superadmin'].includes(staff?.role)
  if (embedded) return <StandardExpertConsultationsPage embedded />
  return <div className="consultation-hub">
    <header className="hub-header"><div><span className="hub-eyebrow">专业协作</span><h1>专家咨询与 MDT</h1><p>发起咨询、查看进展与持续跟进，在这里完成。</p></div>{canCreate && <button className="btn btn-primary" onClick={() => setCreating(true)}>＋ 发起服务</button>}</header>
    {canPsychology && !psychologist && <div className="hub-tabs" role="tablist" aria-label="咨询服务类型"><button role="tab" aria-selected={!psychology} onClick={() => setParams({})}>专家咨询 / MDT</button><button role="tab" aria-selected={psychology} onClick={() => setParams({ view:'psychology' })}>长期心理咨询</button></div>}
    {creating && <ConsultationCreatePanel initialType={psychology ? 'psychology' : 'single'} onClose={() => setCreating(false)} />}
    {psychology ? <PsychologyPage key={params.get('careId') || 'list'} embedded /> : <StandardExpertConsultationsPage key={params.get('caseId') || 'list'} embedded hideCreate />}
  </div>
}
