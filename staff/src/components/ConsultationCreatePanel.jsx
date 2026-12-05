import { LetterDictation, ClinicalHistoryFields, ConsultationQuestions } from './ClinicalReferralLetter'
import SearchableStaffSelect from './SearchableStaffSelect'
import { consultationMaterialLabel } from '../utils/consultationMaterialLabel'
import React, { useEffect, useState } from 'react'
import { staffAPI, psychologyAPI } from '../api'
import { useStaff } from '../App'
import PatientPicker from './PatientPicker'
import { useNavigate } from 'react-router-dom'

const types = [['single', '专家咨询', '围绕具体问题，请专家提供意见'], ['mdt', 'MDT 多学科咨询', '邀请多位专家共同评估'], ['psychology', '长期心理咨询', '建立持续服务关系，逐次记录会谈']]
export function canStartPatientConsultation(staff, patient) {
  if (staff?.role === 'superadmin') return true
  const staffId = staff?._id || staff?.id
  return !!staffId && ['healthManager', 'familyDoctor', 'healthPlanner'].includes(staff.role)
    && [patient?.assignedHealthManager, patient?.assignedFamilyDoctor, patient?.assignedHealthPlanner]
      .some(owner => String(owner?._id || owner || '') === String(staffId))
}
export default function ConsultationCreatePanel({ initialType, onClose, onCreated, fixedPatient, fixedDisease, initialRequest = '', initialHistory = '', initialComplaint = '', initialDiseaseIds = [], editingCase, embedded = false, active = true, sharedSelections }) {
  const { staff } = useStaff()
  const navigate = useNavigate()
  const expertOnly = !!fixedDisease || (fixedPatient && initialType !== 'psychology')
  function openCreated(type, record) {
    if (onCreated) return onCreated(type, record)
    onClose()
    const id = record._id || record.id
    navigate(type === 'psychology' ? '/expert-consultations?view=psychology&careId=' + id : '/expert-consultations?caseId=' + id)
  }
  const [type, setType] = useState(initialType)
  const [form, setForm] = useState({ patientId:fixedPatient?._id || '', psychologistId:'', request:initialRequest, expertCount:Number(/^([2-3])位/.exec(editingCase?.specificationLabel || '')?.[1] || 2), reportIds:editingCase?.materialReportIds || [], linkedDiseaseRecordIds:fixedDisease ? [fixedDisease._id] : initialDiseaseIds })
  const [draft, setDraft] = useState(() => ({
    complaint: initialComplaint, history: initialHistory, treatment: '', effect: '', ...editingCase?.letterDraft,
    questions: editingCase?.letterDraft?.questions?.join('\n') === initialRequest && initialRequest ? editingCase.letterDraft.questions : initialRequest ? initialRequest.split(/\r?\n/) : [''],
  }))
  const updateDraft = (key, value) => setDraft(current => ({ ...current, [key]: value }))
  const request = type === 'psychology' ? form.request : draft.questions.map(q => q.trim()).filter(Boolean).join('\n')
  const [planned, setPlanned] = useState(() => (editingCase?.plannedExpertIds || []).map(expert => expert._id || expert))
  const [experts, setExperts] = useState([])
  const [expertStatus, setExpertStatus] = useState('')
  const [expertAttempt, setExpertAttempt] = useState(0)
  const slots = type === 'mdt' ? Number(form.expertCount) : 1
  useEffect(() => {
    if (type === 'psychology') return
    let active = true
    setExperts([]); setExpertStatus('loading')
    staffAPI.expertConsultationExperts(type).then(result => {
      if (active) { setExperts(result.data || []); setExpertStatus('ready') }
    }).catch(() => { if (active) setExpertStatus('error') })
    return () => { active = false }
  }, [type, expertAttempt])
  const [diseases, setDiseases] = useState([])
  const [materials, setMaterials] = useState([])
  const [materialError, setMaterialError] = useState('')
  const [materialsLoading, setMaterialsLoading] = useState(false)
  const [options, setOptions] = useState({ patients:[], psychologists:[] })
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [takeoverReason, setTakeoverReason] = useState('')
  useEffect(() => { if (expertOnly || staff?.role !== 'familyDoctor') return; let active = true; setLoading(true); psychologyAPI.get('/options').then(r => { if (active) setOptions(r.data) }).catch(e => { if (active) setError(e.message) }).finally(() => { if (active) setLoading(false) }); return () => { active = false } }, [staff?.role, expertOnly])
  useEffect(() => { const escape = e => { if (!embedded && e.key === 'Escape' && !busy) onClose() }; document.addEventListener('keydown', escape); return () => document.removeEventListener('keydown', escape) }, [busy, onClose])
  useEffect(() => {
    setDiseases([])
    if (embedded || type === 'psychology' || !form.patientId) { setMaterials([]); setMaterialError(''); setMaterialsLoading(false); return }
    let active = true
    setMaterialsLoading(true); setMaterials([])
    staffAPI.expertConsultationMaterialOptions(form.patientId).then(result => {
      if (active) { setMaterials(result.data || []); setDiseases(result.diseases || []); setMaterialError('') }
    }).catch(e => { if (active) { setMaterials([]); setMaterialError(e.message) } }).finally(() => { if (active) setMaterialsLoading(false) })
    return () => { active = false }
  }, [form.patientId, type, embedded])
  const change = key => e => setForm({ ...form, [key]: e.target.value })
  async function submit(e) {
    e.preventDefault()
    if (type !== 'psychology' && request.trim().length > 1500) { setError('本次咨询问题最多可填写1500字，请精简后提交'); return }
    setBusy(true); setError('')
    try {
      const payload = { patientId:form.patientId, type, request, plannedExpertIds:planned.slice(0,slots).filter(Boolean), letterDraft: { complaint:draft.complaint, history:draft.history, treatment:draft.treatment, effect:draft.effect, questions:draft.questions.map(q => q.trim()).filter(Boolean) }, expertCount:Number(form.expertCount), reportIds:sharedSelections?.reportIds ?? form.reportIds, linkedDiseaseRecordIds:sharedSelections?.diseases ?? form.linkedDiseaseRecordIds, attachedHealthInfo:sharedSelections?.healthInfo }
      const result = editingCase ? await staffAPI.expertConsultationAction(editingCase._id, 'edit', { ...payload, expectedVersion:editingCase.__v }) : type === 'psychology'
        ? await psychologyAPI.post('', { patientId:form.patientId, psychologistId:form.psychologistId, sharedBackground:form.request })
        : await staffAPI.createExpertConsultation(payload)
      openCreated(type, result.data)
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const fields = <form onSubmit={submit}><fieldset disabled={busy}><div className="service-type-options">{types.filter(([key]) => (expertOnly ? key !== 'psychology' : !fixedPatient || key === 'psychology') && (key !== 'psychology' || staff?.role === 'familyDoctor')).map(([key,title,description]) => <button key={key} type="button" className={type === key ? 'selected' : ''} aria-pressed={type === key} onClick={() => { if (key !== type) setPlanned([]); setType(key); if (!fixedPatient && (key === 'psychology' || type === 'psychology') && key !== type) setForm(f => ({ ...f, patientId:fixedPatient?._id || '', reportIds:[], linkedDiseaseRecordIds:[] })); setError('') }}><strong>{title}</strong><span>{description}</span></button>)}</div>
      <div className="consultation-form-grid"><div className="form-group" hidden={embedded}>{fixedPatient ? <><label className="form-label">服务客户</label><div className="form-input">{fixedPatient.name}</div></> : type === 'psychology' ? <SearchableStaffSelect inputId="consultation-patient" label="服务客户 *" people={options.patients} value={form.patientId} onChange={patientId => setForm(f => ({ ...f, patientId, reportIds:[], linkedDiseaseRecordIds:[] }))} getLabel={p => p.name} placeholder={loading ? '正在加载…' : '输入客户姓名搜索'} emptyMessage="未找到您负责的匹配客户" required disabled={busy || loading} /> : <><label className="form-label">服务客户 *</label><PatientPicker value={form.patientId} onChange={patientId => setForm(f => ({ ...f, patientId, reportIds:[], linkedDiseaseRecordIds:[] }))} /></>}</div>
      {type === 'psychology' && <div className="form-group"><SearchableStaffSelect inputId="consultation-psychologist" label="心理咨询师 *" people={options.psychologists} value={form.psychologistId} onChange={psychologistId => setForm(f => ({ ...f, psychologistId }))} getLabel={p => p.name} placeholder="输入咨询师姓名搜索" emptyMessage="未找到匹配的心理咨询师" required disabled={busy || loading} /></div>}
      {type === 'mdt' && <div className="form-group"><label className="form-label" htmlFor="consultation-expert-count">专家人数</label><select id="consultation-expert-count" className="form-input" value={form.expertCount} onChange={e => { setPlanned(current => current.slice(0,Number(e.target.value))); change('expertCount')(e) }}><option value={2}>2 位专家</option><option value={3}>3 位专家</option></select></div>}</div>
      {type !== 'psychology' && <fieldset className="form-group"><legend>选择接收专家</legend>
        <p>可在发起时选择，也可交由健康顾问在推送前确认。</p>
        {Array.from({ length: slots }, (_, i) => <SearchableStaffSelect key={i} inputId={'consultation-expert-'+i}
          label={slots === 1 ? '接收专家' : i === 0 ? '主接收专家' : '会诊专家 '+(i+1)}
          people={experts.filter(x => planned[i] === x._id || !planned.includes(x._id))} value={planned[i] || ''}
          onChange={value => setPlanned(old => { const next = [...old]; next[i] = value; return next })}
          getLabel={expert => [expert.name,expert.organizationName,expert.specialty,expert.title].filter(Boolean).join(' · ')}
          placeholder="搜索专家姓名、医院或专科" disabled={expertStatus !== 'ready' || busy} />)}
        {expertStatus === 'loading' && <small>正在加载专家…</small>}
        {expertStatus === 'error' && <p role="alert">专家名单加载失败。 <button type="button" onClick={() => setExpertAttempt(n => n+1)}>重试</button></p>}
        {expertStatus === 'ready' && !experts.length && <p>暂无可在线接收此类咨询的专家。</p>}
      </fieldset>}
      {type === 'psychology' ? <div className="form-group"><label className="form-label" htmlFor="consultation-request">咨询目标与必要背景 *</label><textarea id="consultation-request" className="form-input" required maxLength={20000} rows={5} value={form.request} onChange={change('request')} /></div> : <div className="clinical-letter">
        {active && <LetterDictation patientId={form.patientId} letter={draft} change={updateDraft} complaint={draft.complaint} onComplaint={value => updateDraft('complaint', value)} busy={busy} />}
        <ClinicalHistoryFields letter={draft} change={updateDraft} complaint={draft.complaint} onComplaint={value => updateDraft('complaint', value)} />
        <ConsultationQuestions letter={draft} change={updateDraft} />
      </div>}
      {type !== 'psychology' && !embedded && <div className="form-group consultation-material-picker">
        <b>关联专病档案（可多选）</b>
        <p>咨询问题和后续专家意见将显示在所选专病档案中。</p>
        {fixedDisease && <p><strong>当前专病：{fixedDisease.name}</strong>（已关联）</p>}
        {!form.patientId ? <p>请先选择服务客户。</p> : materialsLoading ? <p>正在加载专病档案…</p> : materialError ? <p role="alert">专病档案加载失败：{materialError}</p> : !fixedDisease && !diseases.length && <p>暂无已保存的专病档案，可在客户的「服务档案 → 专病管理」中建立。</p>}
        {diseases.filter(item => item._id !== fixedDisease?._id).map(item => <label key={item._id} className="consultation-material-option">
          <input type="checkbox" checked={form.linkedDiseaseRecordIds.includes(item._id)} onChange={event => {
            const checked = event.target.checked
            setForm(current => ({ ...current, linkedDiseaseRecordIds: checked ? [...current.linkedDiseaseRecordIds, item._id] : current.linkedDiseaseRecordIds.filter(id => id !== item._id) }))
          }} /><span>{item.name}</span>
        </label>)}
      </div>}
      {type !== 'psychology' && !embedded && <div className="form-group consultation-material-picker"><b>会员资料（可多选）</b><p>选择本次需要专家查看的客户资料；发起后可在咨询详情中查看原件。</p>{materialsLoading && <p>正在加载检查资料…</p>}{materialError && <p role="alert">检查资料加载失败：{materialError}</p>}{form.patientId && !materialsLoading && !materialError && !materials.length && <p>暂无可选的会员资料。</p>}{materials.map(item => <label key={item._id} className="consultation-material-option"><input type="checkbox" checked={form.reportIds.includes(item._id)} disabled={!form.reportIds.includes(item._id) && form.reportIds.length >= 30} onChange={e => setForm(current => ({ ...current, reportIds:e.target.checked ? [...current.reportIds, item._id] : current.reportIds.filter(id => id !== item._id) }))} /><span><strong>{item.title || '未命名资料'}</strong><small>{consultationMaterialLabel(item.documentCategory)} · {item.checkDate || new Date(item.createdAt).toLocaleDateString('zh-CN')} · {item.audit_status === 'audited' ? '已审核' : '待审核'}</small></span></label>)}</div>}
      <div className="consultation-form-note">{type === 'psychology' ? '建立后可持续记录会谈，无需重复转介。正式记录仅负责顾问与咨询师可见。' : '提交后进入现有专家咨询安排流程，可在同一页面查看服务进展。'}</div>
      {type === 'psychology' && <details className="consultation-takeover"><summary>客户已有心理咨询档案？</summary><p>若您刚接任该客户的健康顾问，可接管原档案，继续原有服务。</p><label className="form-label" htmlFor="takeover-reason">接管原因</label><input id="takeover-reason" className="form-input" maxLength={1000} value={takeoverReason} onChange={e => setTakeoverReason(e.target.value)} /><button type="button" className="btn btn-secondary" disabled={!form.patientId || !takeoverReason.trim()} onClick={async () => { setBusy(true); setError(''); try { const r = await psychologyAPI.post('/takeover', { patientId:form.patientId, reason:takeoverReason }); openCreated('psychology', r.data) } catch(e) { setError(e.message) } finally { setBusy(false) } }}>接管已有档案</button></details>}
      {error && <div className="consultation-form-error" role="alert">{error}</div>}
      <footer><button type="button" className="btn btn-secondary" onClick={onClose}>取消</button><button className="btn btn-primary" disabled={!form.patientId || !request.trim() || (type !== 'psychology' && !draft.complaint.trim()) || (type === 'psychology' && (!form.psychologistId || loading))}>{busy ? '提交中…' : editingCase ? '保存修改' : '确认发起'}</button></footer>
    </fieldset></form>
  if (embedded) return fields
  return <div className="consultation-create-backdrop"><section className="consultation-create-panel" role="dialog" aria-modal="true" aria-labelledby="consultation-create-title"><header><div><h2 id="consultation-create-title">{editingCase ? '编辑专家咨询' : fixedDisease ? '发起专家咨询' : '发起服务'}</h2><p>选择服务类型，填写本次协作需求。</p></div><button className="btn btn-secondary" type="button" disabled={busy} onClick={onClose} aria-label="关闭发起服务">关闭</button></header>{fields}</section></div>
}
