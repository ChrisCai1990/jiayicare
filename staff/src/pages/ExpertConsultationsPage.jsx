import { useEntryView } from '../../../shared/useEntryView'
import ConsultationCreatePanel from '../components/ConsultationCreatePanel'
import './ConsultationHub.css'
import PsychologyPage from './PsychologyPage'
import { Link, useSearchParams } from 'react-router-dom'
import ExpertReplyForm from '../components/ExpertReplyForm'
import ConsultationFollowupReview from '../components/ConsultationFollowupReview'
import ConsultationCorrespondence from '../components/ConsultationCorrespondence'
import ConsultationReadStatus from '../components/ConsultationReadStatus'
import ConsultationReferralDetail from '../components/ConsultationReferralDetail'
import React, { useEffect, useState } from 'react'
import { staffAPI } from '../api'
import { useStaff } from '../App'
import PatientPicker from '../components/PatientPicker'

const id = value => String(value?._id || value || '')
const time = value => value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '待安排'
const stages = { team_assignment: '规划师首次派单', intake: '健管收集资料', advisor: '顾问审核并确认专家', planner: '健管专员安排预约', expert: '专家咨询及书面回复', reconcile: '顾问审核意见与随访', followup: '健管拟随访计划', final_review: '顾问审核随访', completed: '已完成', cancelled: '已取消' }
const input = { width: '100%', boxSizing: 'border-box' }
const textField = (label, value, onChange, rows = 3) => <label style={{ display: 'block', margin: '10px 0' }}><b>{label}</b><textarea className="form-input" style={input} rows={rows} value={value} onChange={e => onChange(e.target.value)}/></label>

function StandardExpertConsultationsPage({ embedded = false, hideCreate = false }) {
  const { staff } = useStaff()
  const self = id(staff)
  const [rows, setRows] = useState([])
  const [selectedId, setSelectedId] = useEntryView('consultation.selectedId', '')
  const [listOpen, setListOpen] = useEntryView('consultation.listOpen', true)
  const [experts, setExperts] = useState([])
  const [reports, setReports] = useState([])
  const [referrals, setReferrals] = useState([])
  const [slots, setSlots] = useState([])
  const [team, setTeam] = useState([])
  const [form, setForm] = useState({})
  const [editingRequest, setEditingRequest] = useState(false)
  const [requestDraft, setRequestDraft] = useState('')
  const [bookingMode, setBookingMode] = useState('coordinate')
  const [showReferralChange, setShowReferralChange] = useState(false)
  const [members, setMembers] = useState([{ expertId: '', slotId: '' }])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [creating, setCreating] = useState(false)
  const [draft, setDraft] = useState({ patientId: '', type: 'single', expertCount: 2, request: '' })
  const [filter, setFilter] = useEntryView('consultation.filter', '')
  const [mineOnly, setMineOnly] = useEntryView('consultation.mineOnly', false)
  const needsMe = row => {
    if (staff?.role === 'superadmin') return !['completed', 'cancelled'].includes(row.status)
    if (row.status === 'team_assignment') return id(row.plannerId) === self || (!row.plannerId && staff?.role === 'healthPlanner')
    if (['intake', 'followup'].includes(row.status)) return id(row.managerId) === self
    if (row.status === 'planner') return row.expertsConfirmedAt ? id(row.managerId) === self : id(row.advisorId) === self
    if (['advisor', 'reconcile', 'final_review'].includes(row.status)) return id(row.advisorId) === self
    if (row.status === 'expert' && id(row.advisorId) === self && row.correspondence?.some(item => !item.answers?.length)) return true
    return row.status === 'expert' && row.members?.some(member => id(member.staffId) === self && !member.repliedAt)
  }
  async function create(event) {
    event.preventDefault(); setBusy(true); setError('')
    try { await staffAPI.createExpertConsultation(draft); setCreating(false); setDraft({ patientId: '', type: 'single', expertCount: 2, request: '' }); await load() }
    catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const selected = rows.find(row => id(row) === selectedId)
  const planner = selected && (id(selected.plannerId) === self || staff?.role === 'superadmin'
    || (selected.status === 'team_assignment' && !selected.plannerId && staff?.role === 'healthPlanner'))
  const advisor = selected && (id(selected.advisorId) === self || staff?.role === 'superadmin')
  const manager = selected && (id(selected.managerId) === self || staff?.role === 'superadmin')
  const assignedExpert = selected?.members?.some(member => id(member.staffId) === self)
  const stageInfo = selected && ({
    team_assignment: ['健康规划师', selected.plannerId, '将本次服务派给客户的健管专员。'],
    intake: ['健管专员', selected.managerId, '收集资料并提交健康顾问；顾问已备好转介信时，也可审核后直接提交预约。'],
    advisor: ['健康顾问', selected.advisorId, '审核资料、转介信和专家名单，提交健管专员安排。'],
    planner: selected.expertsConfirmedAt ? ['健管专员', selected.managerId, '与客户及专家确认时间，选择空档后确认预约并推送转介信。'] : ['健康顾问', selected.advisorId, '确认转介信及专家名单后，提交健管专员安排。'],
    expert: ['参会专家', null, '按预约时间参与咨询，并提交明确的书面意见和下一步建议。'],
    reconcile: ['健康顾问', selected.advisorId, '审核专家回复及自动生成的随访草稿，确认复查日期和项目后发布。'],
    followup: ['健管专员', selected.managerId, '根据专家回复和顾问结论拟定随访计划。'],
    final_review: ['健康顾问', selected.advisorId, '审核随访计划，确认后结束本次服务。'],
    completed: ['服务已完成', null, '可在下方查看转介资料、专家回复及随访计划。'],
    cancelled: ['服务已取消', null, '可在下方查看已有资料。'],
  }[selected.status] || ['待确认', null, '请联系负责人员确认当前进度。'])


  async function load() {
    const result = await staffAPI.expertConsultationCases()
    setRows(result.data || [])
    return result.data || []
  }
  useEffect(() => {
    load().then(items => {
      const requestedId = selectedId || new URLSearchParams(window.location.search).get('caseId')
      const requested = items.find(item => id(item) === requestedId)
      if (requested) choose(requested, selectedId ? listOpen : false)
    }).catch(e => setError(e.message))
  }, [])
  async function choose(row, showList = false) {
    setListOpen(showList); setSelectedId(id(row)); setBookingMode('coordinate'); setError(''); setEditingRequest(false); setRequestDraft(row.clientRequest || ''); setShowReferralChange(false)
    setForm({ ...(row.status === 'team_assignment' && !row.plannerId ? { plannerId: self } : {}),
      ...(row.referralId ? { referralId: id(row.referralId) } : {}), reportIds: (row.materialReportIds || []).map(id) })
    setReferrals([]); setExperts([]); setSlots([])
    try { const result = await staffAPI.expertConsultationMaterials(id(row)); setReports(result.data || []) }
    catch (e) { setError(e.message); setReports([]) }
    setMembers(Array.from({ length: row.type === 'mdt' ? Number(/^([2-8])位专家/.exec(row.specificationLabel || '')?.[1] || 2) : 1 }, (_, index) => ({ expertId: id(row.confirmedExpertIds?.[index]) || id(row.plannedExpertIds?.[index]) || (index === 0 ? id(row.referralId?.medicalExpertId) : ''), slotId: '' })))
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
      const first = new Date()
      const [expertResult, slotsResult] = await Promise.all([
        staffAPI.expertConsultationCaseExperts(id(row)),
        staffAPI.teamAvailability({ start: first.toISOString(), end: new Date(+first + 30 * 86400000).toISOString() }),
      ])
      setExperts(expertResult.data || [])
      setSlots((slotsResult.data?.slots || []).filter(slot => slot.status === 'available'))
    } catch (e) { setError(e.message) }
  }
  async function action(name, payload) {
    setBusy(true); setError('')
    try { await staffAPI.expertConsultationAction(selectedId, name, payload); window.dispatchEvent(new Event('notif-refresh')); const items = await load(); const updated = items.find(row => id(row) === selectedId); if (updated) await choose(updated) }
    catch (e) { setError(e.message) }
    finally { setBusy(false) }
  }
  const set = key => value => setForm(current => ({ ...current, [key]: value }))
  const updateMember = (index, key, value) => setMembers(current => current.map((member, i) => i === index ? { ...member, [key]: value, ...(key === 'expertId' ? { slotId: '' } : {}) } : member))
  const slotOptions = staffId => slots.filter(slot => id(slot.staffId) === id(staffId) && (+new Date(slot.endAt) - +new Date(slot.startAt)) >= 15 * 60000 && (+new Date(slot.endAt) - +new Date(slot.startAt)) <= 30 * 60000)
  const referralPicker = <div style={{ padding: 12, border: '1px solid #DDE8E1', borderRadius: 8, margin: '12px 0' }}>
    <p>选择转介信，确认专家和预约安排。专家及时间已与双方确认的，可直接预约推送。</p>
    <p><Link to={`/patients/${id(selected?.patientId)}?tab=referrals&compose=referral&consultationCaseId=${id(selected)}&consultationType=${selected?.type}`}>填写转介信</Link></p>
    <label>本次转介<select className="form-input" value={form.referralId || ''} onChange={e => set('referralId')(e.target.value)}><option value="">请选择可履约的外部医疗转介</option>{referrals.map(referral => <option key={id(referral)} value={id(referral)}>{referral.reason} · {referral.medicalExpertSnapshot?.name || '专家'} · {new Date(referral.createdAt).toLocaleDateString('zh-CN')}</option>)}</select></label>
    {!referrals.length && <p>暂无可关联的转介。创建后返回这里，重新打开本咨询事项即可刷新列表。</p>}
    {form.referralId && (() => { const referral = referrals.find(item => id(item) === form.referralId); return referral && <div style={{ padding: 10, background: '#F5F8F6', whiteSpace: 'pre-wrap' }}>原因：{referral.reason}<br/>问题：{referral.questionList || '见转介说明'}<br/>{referral.content}</div> })()}
    {selected?.type === 'mdt' && members.map((member,index)=><label key={index} style={{display:'block'}}>专家 {index+1}<select className="form-input" value={member.expertId} onChange={e=>updateMember(index,'expertId',e.target.value)}><option value="">请选择专家</option>{experts.map(x=><option key={id(x)} value={id(x)}>{x.name}</option>)}</select></label>)}
    <label style={{display:'block',margin:'12px 0'}}><input type="checkbox" checked={!!form.materialsReviewed} onChange={e=>set('materialsReviewed')(e.target.checked)} /> 已审核本次资料、转介原因和会诊诉求</label>
    <p><Link to={`/patients/${id(selected?.patientId)}?tab=reports`}>查看／审核来源报告</Link></p>
    <label>预约安排<select className="form-input" value={bookingMode} onChange={e => setBookingMode(e.target.value)}><option value="coordinate">尚需协调，交健管专员安排</option><option value="direct">专家和时间均已确认，直接预约</option></select></label>
    {bookingMode === 'direct' && <>
      {selected?.type === 'single' && <div style={{ margin: '12px 0' }}><b>已确认时间（北京时间）</b><label style={{ display: 'block' }}>开始<input type="datetime-local" className="form-input" value={form.confirmedStart || ''} onChange={e => { set('confirmedStart')(e.target.value); set('partiesConfirmed')(false); setMembers(current => current.map(m => ({ ...m, slotId: '' }))) }} /></label><label style={{ display: 'block' }}>结束<input type="datetime-local" className="form-input" value={form.confirmedEnd || ''} onChange={e => { set('confirmedEnd')(e.target.value); set('partiesConfirmed')(false); setMembers(current => current.map(m => ({ ...m, slotId: '' }))) }} /></label><button className="btn btn-secondary" onClick={() => {
        const expertId = id(referrals.find(r => id(r) === form.referralId)?.medicalExpertId || selected.referralId?.medicalExpertId)
        const person = experts.find(x => id(x) === expertId)
        const start = new Date(`${form.confirmedStart}:00+08:00`), end = new Date(`${form.confirmedEnd}:00+08:00`)
        const slot = slotOptions(person?.linkedStaffId).find(s => +new Date(s.startAt) === +start && +new Date(s.endAt) === +end)
        if (!slot) { setError('该时间没有匹配的可预约排班，可能尚未排班或已被占用。请先维护岗位排班或交专员协调。'); return }
        setMembers([{ expertId, slotId: id(slot) }]); setError('')
      }}>匹配已确认时间</button></div>}
      {(selected?.type === 'mdt' ? members : [{ expertId: id(referrals.find(r => id(r) === form.referralId)?.medicalExpertId || selected?.referralId?.medicalExpertId), slotId: members[0]?.slotId || '' }]).map((member, index) => <label key={index} style={{ display: 'block', margin: '10px 0' }}>已确认专家：{experts.find(x => id(x) === member.expertId)?.name || '请先选择转介信及专家'}<select className="form-input" value={member.slotId} onChange={e => setMembers(current => current.map((m,i) => i === index ? { ...m, expertId: member.expertId, slotId: e.target.value } : m))}><option value="">选择已确认的排班时间（显示日期、开始和结束）</option>{slotOptions(experts.find(x => id(x) === member.expertId)?.linkedStaffId).map(slot => <option key={id(slot)} value={id(slot)}>{time(slot.startAt)} 至 {time(slot.endAt)}</option>)}</select></label>)}
      <p>系统将占用所选空档；如没有已确认的时间，请先在岗位排班中设置该时段，或交专员协调。</p>
      {selected?.type === 'mdt' && <label>健康顾问全程参与时间<select className="form-input" value={form.advisorSlotId || ''} onChange={e => set('advisorSlotId')(e.target.value)}><option value="">请选择覆盖全部专家的时段</option>{slots.filter(s => id(s.staffId) === id(selected.advisorId)).map(s => <option key={id(s)} value={id(s)}>{time(s.startAt)} 至 {time(s.endAt)}</option>)}</select></label>}
      <label><input type="checkbox" checked={!!form.partiesConfirmed} onChange={e => set('partiesConfirmed')(e.target.checked)} /> 已与客户及专家确认上述时间</label>
    </>}
    <button className="btn btn-primary" disabled={busy || !form.referralId || !form.materialsReviewed || (bookingMode === 'direct' && (!form.partiesConfirmed || members.some(m => !m.slotId)))} onClick={async () => {
      if (bookingMode !== 'direct') return action('referral', { referralId:form.referralId, submitToManager:true, materialsReviewed:form.materialsReviewed, ...(selected?.type === 'mdt' ? {expertIds:members.map(x=>x.expertId)} : {}) })
      setBusy(true); setError('')
      try {
        if (id(selected.referralId) !== form.referralId) await staffAPI.expertConsultationAction(selectedId, 'referral', { referralId: form.referralId })
        const selectedMembers = selected.type === 'mdt' ? members : [{ ...members[0], expertId: id(referrals.find(r => id(r) === form.referralId)?.medicalExpertId || selected.referralId?.medicalExpertId) }]
        await staffAPI.expertConsultationAction(selectedId, 'assign', { members: selectedMembers, advisorSlotId: form.advisorSlotId, directConfirmed: true, partiesConfirmed: true, materialsReviewed: true })
        window.dispatchEvent(new Event('notif-refresh'))
        const items = await load(); const updated = items.find(r => id(r) === selectedId); if (updated) await choose(updated)
      } catch (e) { setError(e.message) } finally { setBusy(false) }
    }}>{bookingMode === 'direct' ? '确认时间并直接推送专家' : '提交健管专员协调安排'}</button>

  </div>
  return <div className="page-container consultation-workspace">
    {!embedded && <h1>专家咨询与 MDT</h1>}
    <p>办理专家咨询与 MDT，查看当前负责人、预约安排及服务进度。</p>
    {error && <p role="alert" style={{ color: '#B42318' }}>{error}</p>}
    <div className="consultation-toolbar"><label><input type="checkbox" checked={mineOnly} onChange={e => setMineOnly(e.target.checked)}/> 只看待我处理</label>
      <select className="form-input" aria-label="咨询类型" value={filter} onChange={e => setFilter(e.target.value)}><option value="">全部咨询</option><option value="single">专家咨询</option><option value="mdt">MDT</option></select>
      {!hideCreate && ['healthManager', 'familyDoctor', 'healthPlanner', 'superadmin'].includes(staff?.role) && <button className="btn btn-primary" onClick={() => setCreating(!creating)}>＋ 医护端发起</button>}
    </div>
    {creating && <form className="card" style={{ padding: 20, marginBottom: 20 }} onSubmit={create}>
      <h3>发起专家咨询 / MDT</h3><PatientPicker value={draft.patientId} onChange={patientId => setDraft({ ...draft, patientId })} />
      <label>咨询类型<select className="form-input" value={draft.type} onChange={e => setDraft({ ...draft, type: e.target.value })}><option value="single">单次专家咨询</option><option value="mdt">MDT 多学科咨询</option></select></label>
      {draft.type === 'mdt' && <label>专家人数<select className="form-input" value={draft.expertCount} onChange={e => setDraft({ ...draft, expertCount: Number(e.target.value) })}><option value={2}>2 位</option><option value={3}>3 位</option></select></label>}
      {textField('本次咨询问题', draft.request, request => setDraft({ ...draft, request }))}
      <p>医护端发起直接由客户所属健管专员收集资料，不再经过首次派单；不自动产生收费订单。</p>
      <button className="btn btn-primary" disabled={busy || !draft.patientId || !draft.request.trim()}>提交发起</button>
    </form>}
    {selected && <div className="consultation-selection">
      <button type="button" className="btn btn-secondary" aria-expanded={listOpen} aria-controls="consultation-case-list" onClick={() => setListOpen(value => !value)}>{listOpen ? '收起咨询列表' : `切换咨询（${rows.length} 条）`}</button>
      <strong>{selected.patientId?.name || '客户'} · {selected.type === 'mdt' ? 'MDT 多学科咨询' : '单次专家咨询'}</strong>
    </div>}
    <div className={`consultation-layout${selected && !listOpen ? ' reading' : ''}`}>
      <div id="consultation-case-list" className="card consultation-case-list" hidden={!!selected && !listOpen}><h3>咨询事项</h3>
        {rows.length === 0 && <p>暂无待处理咨询</p>}
        {rows.filter(row => (!filter || row.type === filter) && (!mineOnly || needsMe(row))).map(row => <button key={id(row)} onClick={() => choose(row)} style={{ display: 'block', width: '100%', textAlign: 'left', padding: 10, marginBottom: 8, background: id(row) === selectedId ? '#EFF7F2' : 'white', border: '1px solid #DDE8E1', borderRadius: 8, cursor: 'pointer' }}>
          {needsMe(row) && <small style={{ color: '#176C50' }}>待我处理 · </small>}<b>{row.patientId?.name || '客户'} · {row.type === 'mdt' ? 'MDT 多学科' : '单次专家'}咨询</b> · {stages[row.status]}<br/><small>{row.initiationSource === 'staff' ? '医护端发起' : `线上订单 ${id(row.orderId).slice(-8)}`}</small>
        </button>)}
      </div>
      <div className="card consultation-detail">
        {!selected ? <p>选择一笔服务查看进度。</p> : <>
          <h3>{selected.type === 'mdt' ? 'MDT 多学科' : '单次专家'}咨询 · {stages[selected.status]}</h3>
          <section aria-label="当前办理进度" style={{ background: '#EFF7F2', padding: 16, borderRadius: 10, margin: '12px 0' }}>
            <div><b>当前处理：{stageInfo[0]}{stageInfo[1]?.name ? ` · ${stageInfo[1].name}` : ''}</b>{needsMe(selected) && <span style={{ marginLeft: 12, color: '#176C50' }}>待我处理</span>}</div>
            <p style={{ margin: '8px 0' }}>下一步：{stageInfo[2]}</p>
            {selected.status === 'planner' && selected.expertsConfirmedAt && <p style={{ margin: '8px 0', fontSize: 14 }}>待办入口：负责健管专员工作台 → 专家咨询预约 → 专家时间待预约</p>}
            {!needsMe(selected) && !['completed', 'cancelled'].includes(selected.status) && <p style={{ margin: '8px 0', color: '#60776C' }}>当前由上述人员办理，您可在此查看进度和相关资料。</p>}
          </section>

          <ConsultationReadStatus consultation={selected} referral={selected.referralId} />
          {selected.referralId && <ConsultationReferralDetail key={selectedId} caseId={selectedId} isExpert={!!assignedExpert} onViewed={() => load().catch(e => setError(e.message))} />}
          {!!selected.linkedDiseases?.length && <p>关联专病档案：{selected.linkedDiseases.map(item => item.name).join('、')}</p>}
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}><p style={{ flex: 1 }}>客户需求：{selected.clientRequest}</p>{(manager || advisor) && ['team_assignment', 'intake', 'advisor', 'planner'].includes(selected.status) && <button type="button" className="btn btn-secondary btn-sm" aria-expanded={editingRequest} aria-controls="consultation-request-editor" onClick={() => { setRequestDraft(selected.clientRequest || ''); setEditingRequest(value => !value) }}>{editingRequest ? '收起修改' : '修改需求'}</button>}</div>
          {editingRequest && <div id="consultation-request-editor" style={{ padding: 12, border: '1px solid #DDE8E1', borderRadius: 8, marginBottom: 12, background: '#F5F8F6' }}><b>修改本次咨询问题</b>{textField('本次咨询问题', requestDraft, setRequestDraft)}<button type="button" className="btn btn-primary btn-sm" disabled={busy || !requestDraft.trim()} onClick={async () => { setBusy(true); setError(''); try { await staffAPI.expertConsultationAction(selectedId, 'edit', { request: requestDraft }); setEditingRequest(false); const items = await load(); const updated = items.find(row => id(row) === selectedId); if (updated) await choose(updated) } catch (e) { setError(e.message) } finally { setBusy(false) } }}>保存修改</button></div>}
          {selected.status === 'team_assignment' && planner && <div id="consultation-team-actions"><h4>首次派单给健管专员</h4>{[['managerId', 'healthManager', '健管专员']].map(([field, role, label]) => <label key={field} style={{ display: 'block', margin: '10px 0' }}>{label}<select className="form-input" value={form[field] || id(selected[field])} onChange={e => set(field)(e.target.value)}><option value="">请选择</option>{team.filter(person => person.role === role).map(person => <option key={id(person)} value={id(person)}>{person.name}</option>)}</select></label>)}<button className="btn btn-primary" disabled={busy} onClick={() => action('team', form)}>确认派单，由专员开始收集资料</button></div>}

          {selected.status === 'intake' && manager && <div id="consultation-intake-actions"><h4>收集资料</h4>{textField('已核实资料及待补事项', form.summary || '', set('summary'))}<b>关联客户已有报告</b>{reports.map(report => <label key={id(report)} style={{ display: 'block', margin: '6px 0' }}><input type="checkbox" checked={(form.reportIds || []).includes(id(report))} onChange={e => set('reportIds')(e.target.checked ? [...(form.reportIds || []), id(report)] : (form.reportIds || []).filter(value => value !== id(report)))} /> {report.title || '未命名报告'} {report.checkDate ? time(report.checkDate) : ''}</label>)}<button className="btn btn-primary" disabled={busy} onClick={() => action('intake', { summary: form.summary, reportIds: form.reportIds || [] })}>提交给健康顾问</button></div>}
          {reports.some(report => report.shared) && <section aria-label="本次检查资料" className="consultation-shared-materials"><h4>本次检查单与报告</h4>{reports.filter(report => report.shared).map(report => <div key={id(report)}><b>{report.title || '未命名资料'}</b> · {report.documentCategory === 'prescription_order' ? '检查单' : '检查报告'}{report.automaticallyIncluded ? ' · 同检查单自动带出' : ''} · {report.audit_status === 'audited' ? '已审核' : '待审核'}{report.files?.map((url, index) => <a key={index} href={url} target="_blank" rel="noreferrer">查看原件{report.files.length > 1 ? index + 1 : ''}</a>)}</div>)}</section>}
          {['intake','advisor'].includes(selected.status) && advisor && <div id="consultation-referral-actions"><h4>审核转介并确认预约安排</h4>{referralPicker}</div>}
          {selected.status === 'planner' && advisor && <div id="consultation-referral-actions"><button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowReferralChange(value => !value)}>{showReferralChange ? '收起' : '确认时间直接推送／调整转介信'}</button>{showReferralChange && referralPicker}</div>}
          {selected.status === 'planner' && manager && selected.expertsConfirmedAt && <div id="consultation-expert-actions"><h4>安排已确认专家的时间</h4><p>每位专家本次占用约 15–20 分钟；单次咨询须安排健管专员，MDT 须安排健康顾问覆盖会诊时段。没有空档请先到“我的排班”维护。</p>
            {members.map((member, index) => { const expert = experts.find(x => id(x) === member.expertId); return <div key={index} style={{ padding: 10, border: '1px solid #E1EAE6', borderRadius: 8, marginBottom: 8 }}>
              <label>专家 {index + 1} <select className="form-input" value={member.expertId} onChange={e => updateMember(index, 'expertId', e.target.value)}><option value="">请选择专家库人员</option>{experts.filter(x => { if (!selected.confirmedExpertIds?.some(value => id(value) === id(x))) return false; const fee = x[selected.type === 'mdt' ? 'mdtFee' : 'singleConsultationFee']; return x.serviceModes?.includes(selected.type === 'mdt' ? 'mdt' : 'single_consultation') && fee != null && Number(fee) <= 200 }).map(x => <option key={id(x)} value={id(x)}>{x.name} · {x.title}</option>)}</select></label>
              <label>空档 <select className="form-input" value={member.slotId} onChange={e => updateMember(index, 'slotId', e.target.value)}><option value="">请选择</option>{slotOptions(expert?.linkedStaffId).map(slot => <option key={id(slot)} value={id(slot)}>{time(slot.startAt)} 至 {time(slot.endAt)}</option>)}</select></label>
            </div> })}
            {selected.type === 'mdt' && <label style={{ display: 'block', margin: '10px 0' }}>健康顾问空档 <select className="form-input" value={form.advisorSlotId || ''} onChange={e => set('advisorSlotId')(e.target.value)}><option value="">请选择覆盖全程的空档</option>{slots.filter(slot => id(slot.staffId) === id(selected.advisorId)).map(slot => <option key={id(slot)} value={id(slot)}>{time(slot.startAt)} 至 {time(slot.endAt)}</option>)}</select></label>}
            {selected.type === 'single' && <label style={{ display: 'block', margin: '10px 0' }}>健管专员空档 <select className="form-input" value={form.managerSlotId || ''} onChange={e => set('managerSlotId')(e.target.value)}><option value="">请选择覆盖专家时段的空档</option>{slots.filter(slot => id(slot.staffId) === id(selected.managerId)).map(slot => <option key={id(slot)} value={id(slot)}>{time(slot.startAt)} 至 {time(slot.endAt)}</option>)}</select></label>}
            <label style={{ display: 'block', margin: '10px 0' }}>会议链接（可稍后接入腾讯会议）<input className="form-input" style={input} value={form.meetingUrl || ''} onChange={e => set('meetingUrl')(e.target.value)}/></label>
            <button className="btn btn-primary" disabled={busy} onClick={() => action('assign', { ...form, members })}>确认预约并推送转介信</button>
          </div>}
          {selected.expertChangeReason && <p>预约调整反馈：{selected.expertChangeReason}</p>}
          {selected.status === 'planner' && manager && <details style={{ marginTop: 16 }}><summary style={{ cursor: 'pointer' }}>无法安排当前专家？反馈健康顾问</summary>{!selected.expertsConfirmedAt && <p>请先由健康顾问确认专家名单。</p>}{textField('调整原因及建议', form.changeReason || '', set('changeReason'))}<button className="btn btn-secondary" disabled={busy || !form.changeReason?.trim()} onClick={() => action('request-expert-change', { reason: form.changeReason })}>退回健康顾问重新确认</button></details>}
          <ConsultationCorrespondence consultation={selected} advisor={advisor} returnDrafts={form.returnReasons || {}} onReturnDraft={(key,value)=>set('returnReasons')({...form.returnReasons,[key]:value})} onReturn={(staffId,reason)=>action('return-reply',{staffId,reason})} busy={busy} drafts={form.supplementAnswers || {}} onDraft={(key, value) => set('supplementAnswers')({ ...form.supplementAnswers, [key]: value })} onReply={(requestId, content) => action('correspondence', { requestId, content })} />
          {selected.status === 'expert' && assignedExpert && selected.members?.some(member => id(member.staffId) === self && !member.repliedAt) && <div style={{ margin: '20px 0' }}><h4>会前意见／要求补充资料</h4>{textField('需要补充或确认的具体内容', form.supplementQuestion || '', set('supplementQuestion'))}<button className="btn btn-secondary" disabled={busy || !form.supplementQuestion?.trim()} onClick={() => action('correspondence', { content: form.supplementQuestion })}>提交健康顾问并留档</button><p>健康顾问收到待办，回复后可在上方查看。此处不会代替正式转介回复。</p></div>}
          {selected.status === 'expert' && assignedExpert && <ExpertReplyForm key={`${selectedId}-${selected.members.find(m=>id(m.staffId)===self)?.changeRequests?.length || 0}`} member={selected.members.find(m=>id(m.staffId)===self)} busy={busy} onSubmit={payload=>action('reply',payload)} />}
          {selected.status === 'reconcile' && advisor && <ConsultationFollowupReview key={`${selectedId}-${selected.followupDraft?.generatedAt || ''}`} consultation={selected} busy={busy} onGenerate={()=>action('generate-followup',{})} onSubmit={payload=>action('complete',payload)} />}
          {selected.status === 'followup' && manager && <div><h4>拟定随访计划</h4>{textField('管理路径和随访安排', form.plan || '', set('plan'))}<label><input type="checkbox" checked={!!form.selfManaged} onChange={e => set('selfManaged')(e.target.checked)}/> 客户自行管理</label><br/><button className="btn btn-primary" disabled={busy} onClick={() => action('followup', form)}>提交健康顾问审核</button></div>}
          {selected.status === 'final_review' && advisor && <button className="btn btn-primary" disabled={busy} onClick={() => action('complete', {})}>审核随访计划并结束服务</button>}
          <details key={`materials-${selectedId}`} style={{ marginTop: 24, borderTop: '1px solid #DDE8E1', paddingTop: 16 }}>
            <summary style={{ cursor: 'pointer', fontWeight: 600 }}>查看转介资料、预约记录与专家回复</summary>
          <p><Link to={`/patients/${id(selected.patientId)}?tab=reports`}>查看客户已上传报告</Link>　<Link to={`/patients/${id(selected.patientId)}`}>查看客户档案</Link></p>
          {selected.desiredExpertId && <p>客户指定专家编号：{id(selected.desiredExpertId)}</p>}
          {selected.materialSummary && <p>资料摘要：{selected.materialSummary}</p>}
          {selected.referralId ? <div style={{ background: '#F5F8F6', padding: 12, borderRadius: 8 }}><b>关联的转介信</b><p>原因：{selected.referralId.reason}</p><p>问题：{selected.referralId.questionList || '见转介说明'}</p><p style={{ whiteSpace: 'pre-wrap' }}>{selected.referralId.content}</p><Link to={`/patients/${id(selected.patientId)}?tab=referrals`}>查看原转介记录</Link></div> : selected.referralPurpose && <div style={{ background: '#F5F8F6', padding: 12, borderRadius: 8 }}><b>历史咨询转介内容</b><p>目的：{selected.referralPurpose}</p><p>问题：{selected.referralQuestions}</p><p>背景：{selected.referralContext}</p></div>}
          {selected.members?.map((member, index) => <div key={index} id={index === 0 ? 'consultation-assigned-experts' : undefined} style={{ borderTop: '1px solid #E1EAE6', marginTop: 12, paddingTop: 8 }}>
            <b>专家 {index + 1}</b> · {time(member.startAt)} 至 {time(member.endAt)} · {member.repliedAt ? '已回复' : '待回复'}
            {member.opinion && <p>分析：{member.opinion}<br/>下一步：{member.nextStep}{member.noBetterOption && '（暂无更好方案）'}</p>}
          </div>)}
          {selected.meetingUrl && <p>会议链接：<a href={selected.meetingUrl} target="_blank" rel="noreferrer">进入会议</a></p>}
          {['expert', 'reconcile'].includes(selected.status) && manager && <div style={{ margin: '12px 0' }}><label>会议链接（人工创建后填写）<input className="form-input" style={input} value={form.meetingUrl ?? selected.meetingUrl ?? ''} onChange={e => set('meetingUrl')(e.target.value)}/></label><button className="btn btn-secondary" disabled={busy} onClick={() => action('meeting', { meetingUrl: form.meetingUrl ?? selected.meetingUrl })}>保存会议链接</button></div>}
          {selected.reconciliation && <p>顾问协调结论：{selected.reconciliation}</p>}
          {selected.followupPlan && <p>随访计划：{selected.followupPlan}</p>}

          </details>
        </>}
      </div>
    </div>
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
    {creating && <ConsultationCreatePanel initialType={psychology ? 'psychology' : 'single'} onClose={() => setCreating(false)} onCreated={(type, record) => { setCreating(false); setParams(type === 'psychology' ? { view:'psychology', careId:record._id || record.id } : { caseId:record._id || record.id }) }} />}
    {psychology ? <PsychologyPage key={params.get('careId') || 'list'} embedded /> : <StandardExpertConsultationsPage key={params.get('caseId') || 'list'} embedded hideCreate />}
  </div>
}
