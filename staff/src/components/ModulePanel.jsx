import assistanceTemplates from '../../../shared/annualAssistanceTemplate.cjs'
import { AssistanceCatalog, AssistanceTemplateField } from './AssistanceTemplateField'
import HealthDataPlanFields from './HealthDataPlanFields'
import AnnualLifestyleLink from './AnnualLifestyleLink'
import annualNutrition from '../../../shared/annualNutrition.cjs'
import DateField from '../../../shared/DateField.jsx'
import React, { useState, useEffect, createContext, useContext } from 'react'
import appointment from '../../../shared/annualAppointment.cjs'
import DateInput from './DateInput'
import { concretePlanText } from '../utils/annualItemLayout.mjs'
import nutritionComparisonMetrics from '../../../shared/nutritionComparisonMetrics.cjs'
import { MONITORING_METRICS, MONITORING_PERIODS } from '../utils/monitoringMetrics'
import { splitMonitoringPeriods, toggleMonitoringPeriod } from '../utils/monitoringPeriodSelection.mjs'

const { COMMON_METRICS, OBJECTIVE_METRICS, SUBJECTIVE_METRICS, MAX_METRICS } = nutritionComparisonMetrics

export function NutritionComparisonMetricPicker({ value, onChange, disabled = false }) {
  const [custom, setCustom] = useState('')
  const selected = Array.isArray(value) ? value : []
  const add = metric => {
    const name = String(metric || '').trim()
    if (!name || selected.includes(name) || selected.length >= MAX_METRICS) return
    onChange([...selected, name])
    setCustom('')
  }
  return <div style={{ paddingTop: 5 }}>
    <div style={{ fontSize: 12, color: '#62776A', marginBottom: 8 }}>研判中的营养相关指标自动带入，可按需调整；具体基线和个体目标由营养师核实。未选时仍保留骨骼肌、体脂率和内脏脂肪。</div>
    {[['客观数据', OBJECTIVE_METRICS.map(([name, unit]) => [name, unit])], ['主观感受', SUBJECTIVE_METRICS.map(name => [name, ''])]].map(([group, metrics]) => <div key={group} style={{ marginBottom: 9 }}>
      <strong style={{ display: 'block', fontSize: 13, marginBottom: 5 }}>{group}</strong>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '7px 14px' }}>
        {metrics.map(([metric, unit]) => <label key={metric} style={{ fontSize: 13, whiteSpace: 'nowrap' }}><input type="checkbox" checked={selected.includes(metric)} disabled={disabled || !selected.includes(metric) && selected.length >= MAX_METRICS} onChange={e => onChange(e.target.checked ? [...selected, metric] : selected.filter(item => item !== metric))} /> {metric}{unit ? `（${unit}）` : ''}</label>)}
      </div>
    </div>)}
    {selected.filter(metric => !COMMON_METRICS.includes(metric)).map(metric => <span key={metric} style={{ display: 'inline-flex', gap: 5, alignItems: 'center', margin: '8px 6px 0 0', padding: '3px 7px', borderRadius: 12, background: '#E8F5EF', fontSize: 12 }}>{metric}{!disabled && <button type="button" aria-label={`移除${metric}`} onClick={() => onChange(selected.filter(item => item !== metric))} style={{ border: 0, background: 'none', cursor: 'pointer' }}>×</button>}</span>)}
    {!disabled && <div style={{ display: 'flex', gap: 6, marginTop: 8 }}><input aria-label="其他对比指标名称" value={custom} maxLength={100} placeholder="其他指标名称" onChange={e => setCustom(e.target.value)} style={{ ...inputStyle, maxWidth: 220 }} /><button type="button" className="btn btn-secondary btn-sm" disabled={!custom.trim() || selected.length >= MAX_METRICS} onClick={() => add(custom)}>添加</button></div>}
    <div style={{ fontSize: 11, color: '#8A958F', marginTop: 5 }}>消化功能可在营养评估中具体填写腹胀、便秘、腹泻或其他感受。最多选 {MAX_METRICS} 项。</div>
  </div>
}

function readableValue(value) {
  if (Array.isArray(value)) return value.map(readableValue).filter(Boolean).join('\n')
  if (value && typeof value === 'object') return Object.entries(value).map(([key, val]) => `${key}：${readableValue(val)}`).join('\n')
  return value == null ? '' : String(value)
}
const reviewSnapshot = row => row ? [row.title, row.datePending ? '日期待确认' : row.date, row.timing, row.advice].filter(Boolean).join(' · ') : '无'

// 板块化方案编辑的通用UI组件，从 AnnualMgmtPlanPage.jsx 抽出（2026-07-13），
// 供年度管理方案/营养干预方案/就医协助方案共用同一套"板块折叠+多条记录行内展开+开关板块"交互，
// 保持三类AI方案呈现体验一致。

// ── 员工列表上下文：供 FieldInput 里的 staff-select 字段渲染下拉选项，避免逐层透传 props ──
export const StaffListContext = createContext([])
export const MedicalResourcesContext = createContext({ institutions: [], departments: [], experts: [] })

export function Toggle({ value, onChange }) {
  return (
    <div
      onClick={onChange ? () => onChange(!value) : undefined}
      style={{
        width: 40, height: 22, borderRadius: 11,
        background: value ? '#1E6B50' : '#ddd',
        position: 'relative', cursor: onChange ? 'pointer' : 'default',
        transition: 'background 0.2s', flexShrink: 0, display: 'inline-block',
      }}
    >
      <div style={{
        position: 'absolute', top: 3, left: value ? 21 : 3,
        width: 16, height: 16, borderRadius: '50%',
        background: '#fff', transition: 'left 0.2s',
        boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
      }} />
    </div>
  )
}

export function FieldRow({ label, internal, children }) {
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', padding: '9px 0', borderBottom: '1px solid #F5F2EC', gap: 12 }}>
      <span style={{ width: 140, flexShrink: 0, fontSize: 13, color: '#4A6558', paddingTop: 8, lineHeight: 1.4, display: 'flex', alignItems: 'flex-start', gap: 4 }}>
        {label}
        {internal && (
          <span style={{ fontSize: 10, background: '#FEF9EC', color: '#D97706', border: '1px solid #F6D860', borderRadius: 4, padding: '1px 4px', flexShrink: 0, marginTop: 1 }}>
            仅内部
          </span>
        )}
      </span>
      <div style={{ flex: 1 }}>{children}</div>
    </div>
  )
}

const inputStyle = { width: '100%', padding: '7px 10px', border: '1px solid #E0D9CE', borderRadius: 8, fontSize: 13, boxSizing: 'border-box', fontFamily: 'inherit' }

export function FieldInput({ field, value, onChange }) {
  if (field.type === 'monitoring-metrics') {
    return <select aria-label="选择日常监测项目" value={value || ''} onChange={e => onChange(e.target.value)} style={inputStyle}>
      <option value="">请选择项目；多项可新增多条</option>
      {value && !MONITORING_METRICS.some(([, label]) => label === value) && <option value={value}>{value}（原有项目）</option>}
      {MONITORING_METRICS.map(([, label]) => <option key={label} value={label}>{label}</option>)}
    </select>
  }
  if (field.type === 'monitoring-period') {
    const metric = MONITORING_METRICS.find(([, label]) => label === field.record?.items)?.[0]
    const options = MONITORING_PERIODS[metric] || []
    const selected = splitMonitoringPeriods(value)
    if (!options.length) return <input type="text" value={value || ''} onChange={e => onChange(e.target.value)} placeholder="无需标注监测时段" style={inputStyle} />
    return <div role="group" aria-label={`${field.record?.items || '日常监测'}监测时间（可多选）`} style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
      {[...options, ...selected.filter(period => !options.includes(period))].map(period => <label key={period} style={{ whiteSpace: 'nowrap', fontSize: 12 }}><input type="checkbox" checked={selected.includes(period)} onChange={() => onChange(toggleMonitoringPeriod(value, period))} /> {period}</label>)}
    </div>
  }
  if (field.type === 'medical-experts') return <MedicalExpertPicker field={field} value={value} onChange={onChange} />
  if (field.type === 'department-experts') {
    const rows = Array.isArray(value) ? value : []
    const updateRow = (index, key, nextValue) => {
      const next = rows.map((row, rowIndex) => rowIndex === index ? { ...row, [key]: nextValue } : row)
      onChange(next)
    }
    const removeRow = index => onChange(rows.filter((_, rowIndex) => rowIndex !== index))
    const addRow = () => onChange([...rows, { department: '', expert: '' }])
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {rows.map((row, index) => (
          <div key={index} style={{ display: 'grid', gridTemplateColumns: 'minmax(180px,1fr) minmax(180px,1fr) auto', gap: 8, alignItems: 'center' }}>
            <input type="text" value={row?.department || ''} onChange={e => updateRow(index, 'department', e.target.value)} placeholder={`科室 ${index + 1}`} style={inputStyle} />
            <input type="text" value={row?.expert || ''} onChange={e => updateRow(index, 'expert', e.target.value)} placeholder="建议专家（可留空）" style={inputStyle} />
            <button type="button" onClick={() => removeRow(index)} aria-label={`删除第${index + 1}组科室和专家`} style={{ border: 'none', background: 'transparent', color: '#DC3545', cursor: 'pointer', padding: '7px 4px', fontSize: 12 }}>删除</button>
          </div>
        ))}
        <button type="button" onClick={addRow} style={{ alignSelf: 'flex-start', color: '#1E6B50', background: '#E8F5EF', border: '1px solid #B2D8C7', borderRadius: 16, padding: '5px 12px', cursor: 'pointer', fontSize: 12, fontWeight: 600 }}>
          ＋ 新增科室和专家
        </button>
        <div style={{ color: '#8AA89C', fontSize: 11 }}>同一服务日期和时间只需填写一次；每个科室可分别填写对应专家。</div>
      </div>
    )
  }
  if (field.type === 'textarea') {
    return (
      <textarea
        value={readableValue(value)}
        onChange={e => onChange(e.target.value)}
        placeholder={field.placeholder || `请填写${field.label}`}
        rows={field.rows || 3}
        style={{ ...inputStyle, minHeight: field.rows ? 132 : undefined, lineHeight: 1.7, resize: 'vertical' }}
      />
    )
  }
  if (field.type === 'date' || field.type === 'time') {
    return (
      <>{field.type === 'date' && field.appointmentDate ? <DateInput value={value} onChange={onChange} label={field.label} style={inputStyle} /> : <DateField type={field.type} value={value || ''} onChange={e => onChange(e.target.value)} style={inputStyle} />}
      {field.appointmentDate && <div style={{ fontSize: 12, marginTop: 6 }}>预约安排日：{appointment.appointmentDay(value) || '待确定建议日期'}（提前7天；到期一周内完成预约安排，逾期立即处理）</div>}</>
    )
  }
  if (field.type === 'yesno') {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, paddingTop: 6 }}>
        <Toggle value={!!value} onChange={onChange} />
        <span style={{ fontSize: 13, color: value ? '#1E6B50' : '#aaa' }}>{value ? '是' : '否'}</span>
      </div>
    )
  }
  if (field.type === 'staff-select') {
    const staffList = useContext(StaffListContext)
    const availableStaff = Array.isArray(field.roles) && field.roles.length
      ? staffList.filter(s => field.roles.includes(s.role))
      : staffList
    return (
      <select value={value || ''} onChange={e => onChange(e.target.value)} disabled={!!field.disabled} style={{ ...inputStyle, background: field.disabled ? '#F5F7F6' : '#fff' }}>
        <option value="">请选择{field.label}</option>
        {availableStaff.map(s => (
          <option key={s._id} value={s._id}>{s.name} · {s.roleLabel || s.role}</option>
        ))}
      </select>
    )
  }
  if (field.type === 'select') {
    return (
      <select value={value || field.defaultValue || ''} onChange={e => onChange(e.target.value)} style={{ ...inputStyle, background: '#fff' }}>
        {value && !(field.options || []).some(option => option.value === value) && <option value={value}>{value}（原有方式）</option>}
        {(field.options || []).map(option => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    )
  }
  return (
    <input
      type="text"
      value={value || ''}
      onChange={e => onChange(e.target.value)}
      placeholder={field.placeholder || `请填写${field.label}`}
      style={inputStyle}
    />
  )
}

function MedicalExpertPicker({ field, value, onChange }) {
  const resources = useContext(MedicalResourcesContext)
  const selected = Array.isArray(value) ? value.map(String) : []
  const hospital = String(field.record?.hospital || field.record?.institution || '').trim().replace(/\s/g, '')
  const department = String(field.record?.[field.departmentKey || 'department'] || '').trim().replace(/\s/g, '')
  const normalizedDepartment = name => String(name || '').replace(/\s|医学|检查/g, '')
  const institutions = resources.institutions || []
  const departments = resources.departments || []
  const candidates = (resources.experts || []).filter(expert => {
    const institution = institutions.find(item => String(item._id) === String(expert.institutionId))
    const dept = departments.find(item => String(item._id) === String(expert.departmentId))
    const names = [institution?.name, ...(institution?.aliases || [])].filter(Boolean).map(name => String(name).replace(/\s/g, ''))
    const hospitalMatches = hospital && names.some(name => name === hospital || (Math.min(name.length, hospital.length) >= 4 && (name.includes(hospital) || hospital.includes(name))))
    const deptName = normalizedDepartment(dept?.name)
    const targetDept = normalizedDepartment(department)
    return hospitalMatches && targetDept && deptName && (deptName === targetDept || (Math.min(deptName.length, targetDept.length) >= 2 && (deptName.includes(targetDept) || targetDept.includes(deptName))))
  })
  const visible = [...candidates, ...(resources.experts || []).filter(item => selected.includes(String(item._id)) && !candidates.includes(item))]
  return <div style={{ display: 'grid', gap: 7 }}>
    {!hospital || !department ? <small>先填写医院和科室，再选择专家。</small> : !candidates.length ? <small>该医院和科室暂无可用专家；可在下方填写其他专家，或请 Admin 完善资源库。</small> : null}
    {visible.map(expert => <label key={expert._id} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
      <input type="checkbox" checked={selected.includes(String(expert._id))} onChange={event => onChange(event.target.checked ? [...selected, String(expert._id)] : selected.filter(id => id !== String(expert._id)))} />
      {expert.name}{expert.title ? ` · ${expert.title}` : ''}{expert.expertise?.length ? ` · 擅长：${expert.expertise.join('、')}` : ''}
      {!candidates.includes(expert) ? '（医院或科室已变更，请重新核对）' : ''}
    </label>)}
    {!!candidates.length && <small>可选一位或多位；方案确认后，所选专家会进入健管专员的预约随访。</small>}
  </div>
}

// ── 单条记录编辑区（多条模块用）─────────────────────────────────────
export function RecordEditor({ def, record, onChange, onDelete, index, total, executionReviewChanges = [], issues = [], visitCandidates = [], onShareVisit, onSelectVisitLeader, onFollowVisit }) {
  const [open, setOpen] = useState(index === 0 && total === 1)
  const catalog = useContext(AssistanceCatalog)
  const soleVisitLeaderKey = visitCandidates.length === 1 ? visitCandidates[0].key : ''
  const medicalVisit = visitCandidates.find(candidate => candidate.moduleKey === 'medical_treatment' && candidate.row.visitGroupId === record.visitGroupId && record.visitGroupId)
  useEffect(() => {
    if (def.visitGrouping && record.serviceMode === 'shared' && !record.visitGroupId && soleVisitLeaderKey && !record.scheduleSeparationReason?.trim() && !visitCandidates[0].row.scheduleSeparationReason?.trim()) onSelectVisitLeader?.(soleVisitLeaderKey)
  }, [def.visitGrouping, record.serviceMode, record.visitGroupId, record.scheduleSeparationReason, soleVisitLeaderKey, visitCandidates[0]?.row.scheduleSeparationReason])
  const directNutrition = def.personalizedAssignment && annualNutrition.isRow(record)
  const summary = record[def.summaryKey] || `${def.summaryLabel} ${index + 1}`
  const [supplementalKeys] = useState(() => def.reviewDriven ? def.fields.filter(field=>['basisSummary','precautions','customerAction'].includes(field.key) && !readableValue(record[field.key]).trim()).map(field=>field.key) : [])
  const optionalEmpty = field => supplementalKeys.includes(field.key)
  const renderField = field => <FieldRow key={field.key} label={def.reviewDriven ? ({notes:'备注',basisSummary:'制定依据',precautions:'客户注意事项'}[field.key] || field.label) : field.label} internal={field.internal}>
    <FieldInput field={def.reviewDriven && ['basisSummary','precautions','customerAction'].includes(field.key) ? {...field,placeholder:'研判未明确，暂无补充；可核对后修改'} : { ...field, record }} value={field.concretePlan ? concretePlanText(record[field.key], record.standardPlanName) : record[field.key]} onChange={val => onChange({ ...record, [field.key]: val, ...(field.key === 'hospital' ? { followVisitHospital: false } : {}), ...(['order_dept', 'order_expert', 'orderExpertIds'].includes(field.key) ? { followVisitOrdering: false } : {}), ...(field.type === 'monitoring-metrics' && val !== record.items ? { measurementPeriod: '' } : {}), ...(['expertIds', 'orderExpertIds'].includes(field.key) && val.length ? { bookingRequired: true } : {}), ...(field.appointmentDate ? { appointmentSchedulingVersion: 1 } : {}) })} />
  </FieldRow>
  return (
    <div style={{ border: '1px solid #E8E3DC', borderRadius: 8, marginBottom: 8, background: '#FAFAF8' }}>
      <div style={{ display: 'flex', alignItems: 'center', padding: '9px 12px', cursor: 'pointer' }} onClick={() => setOpen(v => !v)}>
        <span style={{ flex: 1, fontSize: 13, fontWeight: 600, color: '#1A2B24' }}>
          {summary}
          {executionReviewChanges.length > 0 && <span style={{ marginLeft: 8, color: '#9A5B13', fontSize: 11 }}>执行安排待核对</span>}
        </span>
        <button
          onClick={e => { e.stopPropagation(); if (window.confirm('确定删除这条记录？')) onDelete() }}
          style={{ fontSize: 11, color: '#DC3545', background: 'none', border: 'none', cursor: 'pointer', marginRight: 8, padding: '0 4px' }}
        >删除</button>
        <span style={{ color: '#aaa', fontSize: 12, transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s', display: 'inline-block' }}>▼</span>
      </div>
      {open && (
        <div style={{ padding: '0 12px 12px', borderTop: '1px solid #F0EDE7' }}>
          {issues.length > 0 && <label style={{ display: 'block', marginTop: 12, fontSize: 13, color: '#4A6558' }}>关联管理问题
            <select className="form-input" style={{ display: 'block', width: '100%', marginTop: 5 }} value={record.issueId || ''} onChange={e => onChange({ ...record, issueId: e.target.value })}>
              <option value="">待关联</option>
              <option value="fixed">年度固定服务</option>
              {issues.map(issue => <option key={issue.id} value={issue.id}>{issue.label}</option>)}
            </select>
          </label>}
          {executionReviewChanges.map((change, reviewIndex) => <details key={reviewIndex} style={{ marginTop: 10, padding: 10, background: '#FFF9ED', borderRadius: 8, fontSize: 12 }}><summary style={{ cursor: 'pointer', color: '#9A5B13' }}>查看本项修订 · {change.action}</summary><div style={{ marginTop: 6, whiteSpace: 'pre-wrap' }}>原方案：{reviewSnapshot(change.before)}</div><div style={{ marginTop: 4, whiteSpace: 'pre-wrap' }}>当前方案：{reviewSnapshot(change.after)}</div></details>)}
          {def.reviewDriven && <p style={{fontSize:12,color:'#64796E'}}>已按纳入管理的方向和现有模板生成草稿，请核对本项内容与执行安排；专项研判结论可作为补充依据。</p>}
          {def.fields.filter(field=>!optionalEmpty(field)).map(renderField)}
          {def.fields.some(optionalEmpty) && <details style={{marginTop:12}}><summary style={{cursor:'pointer'}}>其他补充（研判未明确）</summary>{def.fields.filter(optionalEmpty).map(renderField)}</details>}
          {def.templateFields?.length > 0 && <details style={{ marginTop: 16, padding: 12, background: '#F0F5F2', borderRadius: 8 }}>
            <summary style={{ cursor: 'pointer', color: '#4A6558', fontSize: 13 }}>查看模板依据</summary>
            {def.templateFields.map(field => <FieldRow key={field.key} label={field.label}>
              <div style={{ paddingTop: 7, fontSize: 13, lineHeight: 1.7, whiteSpace: 'pre-wrap' }}>{readableValue(record[field.key]) || '未填写'}</div>
            </FieldRow>)}
          </details>}
          {def.personalizedAssignment && !directNutrition && <HealthDataPlanFields value={record.healthDataPlan} onChange={val=>onChange({...record,healthDataPlan:val})}/>}
          {directNutrition && <FieldRow label="评估人员"><div style={{paddingTop:8}}>{def.nutritionName}<AnnualLifestyleLink planId={def.nutritionPlanId} index={typeof index === 'number' ? index : 0} dirty={def.planDirty}/></div></FieldRow>}
          {def.annualServiceArrangement && !directNutrition && <>
            <FieldRow label="随访人员"><div style={{ paddingTop: 8 }}>{def.managerName}</div></FieldRow>
            <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid #D7E4DD' }}><b>服务安排</b><div style={{ fontSize: 12, marginTop: 4 }}>先确定本项管理内容，再按客户需求选择服务；原健管随访持续保留。</div>
              {(def.serviceFields || []).filter(f => f.key !== 'serviceType' || record.serviceMode === 'single').map(field => <FieldRow key={field.key} label={field.label}><FieldInput field={field} value={record[field.key]} onChange={val => {
                if (field.key === 'serviceMode' && val === 'shared' && onShareVisit) { onShareVisit(); return }
                const next = { ...record, assistanceTemplateId: '', [field.key]: val, ...(field.key === 'serviceMode' ? { serviceType: '', managedServiceType: '', ...((record.serviceMode === 'shared' || val === 'reminder') ? { visitGroupId: '' } : {}) } : {}) }
                const choices = assistanceTemplates.candidates(next, catalog?.rows || [], def.moduleKey)
                if (choices.length === 1) next.assistanceTemplateId = choices[0]._id
                onChange(next)
              }} /></FieldRow>)}
              <AssistanceTemplateField row={record} moduleKey={def.moduleKey} onChange={assistanceTemplateId => onChange({ ...record, assistanceTemplateId })} />
              {def.visitGrouping && record.serviceMode === 'shared' && <FieldRow label="随同的就医协助"><div style={{ fontSize: 13, paddingTop: 5 }}>
                {visitCandidates.length === 0 ? <span style={{ color: '#9A5B13' }}>未找到同日同院的主服务，请先核对日期、医院，并设置一项门诊一站式或单项服务。</span> : <>
                  {visitCandidates.length === 1 && record.visitGroupId === visitCandidates[0].row.visitGroupId && record.visitGroupId
                    ? <span>{visitCandidates[0].date} · {visitCandidates[0].row.hospital} · {visitCandidates[0].title}</span>
                    : <select aria-label="选择随同的就医协助" value={visitCandidates.find(candidate => candidate.row.visitGroupId && candidate.row.visitGroupId === record.visitGroupId)?.key || ''} onChange={event => event.target.value && onSelectVisitLeader?.(event.target.value)} style={inputStyle}><option value="">请选择主服务</option>{visitCandidates.map(candidate => <option key={candidate.key} value={candidate.key}>{candidate.date} · {candidate.row.hospital} · {candidate.title}</option>)}</select>}
                </>}
                <div style={{ fontSize: 12, color: '#64796E', marginTop: 5 }}>同次就诊关联由系统生成，顾问核对后保存；只派一次服务，就医专员会看到全部事项。</div>
              </div></FieldRow>}
              {medicalVisit && ['checkup_completion', 'abnormal_followup'].includes(def.moduleKey) && <FieldRow label="沿用主就医安排"><div style={{ display: 'grid', gap: 6, paddingTop: 5, fontSize: 13 }}>
                <label><input type="checkbox" checked={!!record.followVisitHospital} onChange={event => onFollowVisit?.('followVisitHospital', event.target.checked)} /> 医院跟就医一致：{medicalVisit.row.hospital || '待明确'}</label>
                <label><input type="checkbox" checked={!!record.followVisitOrdering} disabled={!medicalVisit.row.department} onChange={event => onFollowVisit?.('followVisitOrdering', event.target.checked)} /> 先就诊／开单科室和专家跟就医一致：{medicalVisit.row.department || '科室待明确'}{medicalVisit.row.expert ? ` · ${medicalVisit.row.expert}` : ' · 专家未指定'}</label>
                <small style={{ color: '#64796E' }}>实际检查科室、检查医生仍可单独填写；主就医安排变更时，所选字段会在保存时同步。</small>
              </div></FieldRow>}
              {def.visitGrouping && ['single', 'managed'].includes(record.serviceMode) && record.visitGroupId && <div style={{ fontSize: 12, color: '#64796E', marginTop: 6 }}>本项为同次就诊的主服务，其他事项会随同办理。</div>}
              {record.serviceMode === 'managed' && <FieldRow label="一站式服务类型"><FieldInput field={{ type: 'select', options: [{ value: '', label: '请选择' }, { value: 'outpatient', label: '门诊一站式' }, { value: 'checkup', label: '体检一站式' }] }} value={record.managedServiceType} onChange={val => onChange({ ...record, assistanceTemplateId: '', managedServiceType: val })} /></FieldRow>}
            </div>
          </>}
        </div>
      )}
    </div>
  )
}

// ── 板块折叠面板 ───────────────────────────────────────────────────────
export function ModulePanel({ moduleKey, def, data, onChange, showPlanSummary = false, executionReviewChanges = [], issues = [] }) {
  const [open, setOpen] = useState(moduleKey === 'annual_checkup' && data.enabled === true)
  const enabled = data.enabled !== false

  const set = (fieldKey, val) => onChange(moduleKey, fieldKey, val)
  const directNutrition = def.personalizedAssignment && annualNutrition.isRow(data)

  // 判断是否有已填写的字段（用于显示小圆点提示）
  const hasContent = def.multi
    ? (data.records || []).length > 0
    : def.fields.some(f => {
        const value = data[f.key]
        return f.key !== 'notes' && value !== undefined && value !== '' && value !== false && (!Array.isArray(value) || value.length > 0)
      })

  // 多条模块：records 数组操作
  const records = data.records || []
  const planSummaryRows = (def.multi ? records : [data]).map((record, index) => ({
    title: readableValue(record.items || record.name || record.reason || record.focus || record[def.summaryKey] || record.standardPlanName || `${def.name} ${index + 1}`).trim(),
    date: record.executionDate || record.visit_time || record.plan_time || record.time || record.date || '',
    reviewChanges: executionReviewChanges.filter(change => change.after?.title && change.after.title === (record.items || record.name || record.department || record.standardPlanName)),
  }))
  const unmatchedReviewChanges = executionReviewChanges.filter(change => !planSummaryRows.some(row => row.reviewChanges.includes(change)))
  const setRecords = (newRecords) => onChange(moduleKey, 'records', newRecords)
  const addRecord = () => {
    setRecords([...records, {}])
    if (!open) setOpen(true)
  }
  const updateRecord = (i, rec) => {
    const next = [...records]; next[i] = rec; setRecords(next)
  }
  const deleteRecord = (i) => {
    setRecords(records.filter((_, idx) => idx !== i))
  }

  return (
    <div style={{ border: '1px solid #E0D9CE', borderRadius: 12, marginBottom: 12, background: '#fff', overflow: 'hidden' }}>
      {/* 模块头 */}
      <div
        style={{
          display: 'flex', alignItems: 'center', padding: '14px 18px',
          cursor: 'pointer', userSelect: 'none',
          background: open ? '#F9F6F0' : '#fff',
        }}
        onClick={() => setOpen(v => !v)}
      >
        <span style={{ fontSize: 20, marginRight: 10 }}>{def.icon}</span>
        <span style={{ flex: 1, fontWeight: 600, fontSize: 15, color: '#1A2B24', display: 'flex', alignItems: 'center', gap: 8 }}>
          {def.name}
          {executionReviewChanges.length > 0 && <span style={{ color: '#9A5B13', fontSize: 11, fontWeight: 500 }}>执行待核对 {executionReviewChanges.length}</span>}
          {hasContent && <span style={{ width: 7, height: 7, borderRadius: '50%', background: '#1E6B50', flexShrink: 0 }} title="已有内容" />}
          {def.multi && records.length > 0 && (
            <span style={{ fontSize: 11, color: '#8AA89C', fontWeight: 400 }}>{records.length} 条{records.some(row => row.reviewAmendmentSource) && ` · 含研判补录 ${records.filter(row => row.reviewAmendmentSource).length} 项`}</span>
          )}
        </span>
        {def.multi && (
          <button
            onClick={e => { e.stopPropagation(); addRecord() }}
            style={{ fontSize: 12, color: '#1E6B50', background: '#E8F5EF', border: '1px solid #B2D8C7', borderRadius: 20, padding: '3px 10px', cursor: 'pointer', marginRight: 10, fontWeight: 600 }}
          >＋ 新增</button>
        )}
        {!def.multi && (
          <div style={{ marginRight: 14 }} onClick={e => { e.stopPropagation(); set('enabled', !enabled) }}>
            <Toggle value={enabled} onChange={() => set('enabled', !enabled)} />
          </div>
        )}
        <span style={{ color: '#aaa', fontSize: 13, transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s', display: 'inline-block' }}>▼</span>
      </div>

      {showPlanSummary && !open && (hasContent || executionReviewChanges.length > 0) && (
        <div style={{ padding: '0 18px 13px 48px', color: '#4A6558', fontSize: 13, lineHeight: 1.55 }}>
          {hasContent && planSummaryRows.slice(0, 3).map((row, index) => <div key={index} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>• {row.title}{row.date ? ` · ${row.date}` : ''}{row.reviewChanges.length > 0 && <span style={{ marginLeft: 6, color: '#9A5B13' }}>待核对执行</span>}</div>)}
          {planSummaryRows.length > 3 && <div style={{ color: '#8AA89C' }}>另有 {planSummaryRows.length - 3} 项，展开查看</div>}
          {unmatchedReviewChanges.map((change, index) => <div key={`review-${index}`} style={{ color: '#9A5B13' }}>• {change.action}：{change.title} · 执行待核对</div>)}
        </div>
      )}

      {/* 板块内容 */}
      {open && (
        <div style={{ padding: '4px 18px 18px', borderTop: '1px solid #F0EDE7' }}>
          {unmatchedReviewChanges.map((change, index) => <details key={`review-${index}`} style={{ padding: '8px 0', color: '#9A5B13', fontSize: 13 }}><summary style={{ cursor: 'pointer' }}>{change.action}：{change.title} · 执行待核对</summary>{change.deletionReason && <div>移除原因：{change.deletionReason}</div>}<div style={{ whiteSpace: 'pre-wrap' }}>原方案：{reviewSnapshot(change.before)}</div><div style={{ whiteSpace: 'pre-wrap' }}>当前方案：{reviewSnapshot(change.after)}</div></details>)}
          {def.description && <div style={{ padding: '10px 0 2px', color: '#789087', fontSize: 12 }}>{def.description}</div>}
          {def.multi ? (
            records.length === 0 ? (
              <div style={{ padding: '16px 0', color: '#aaa', fontSize: 13, textAlign: 'center' }}>
                暂无记录，点击「新增」添加
              </div>
            ) : (
              <div style={{ paddingTop: 8 }}>
                {records.map((rec, i) => (
                  <RecordEditor
                    key={i}
                    def={def}
                    record={rec}
                    index={i}
                    total={records.length}
                    executionReviewChanges={planSummaryRows[i]?.reviewChanges || []}
                    issues={issues}
                    onChange={newRec => updateRecord(i, newRec)}
                    onDelete={() => deleteRecord(i)}
                  />
                ))}
                <button
                  onClick={addRecord}
                  style={{ width: '100%', padding: '8px', background: 'none', border: '1px dashed #B2D8C7', borderRadius: 8, color: '#1E6B50', fontSize: 13, cursor: 'pointer', marginTop: 4 }}
                >＋ 继续新增</button>
              </div>
            )
          ) : !enabled ? (
            <div style={{ padding: '14px 0', color: '#aaa', fontSize: 13, textAlign: 'center' }}>此板块已停用，点击开关启用</div>
          ) : (
            <>{def.fields.map(field => (
              <FieldRow key={field.key} label={field.label} internal={field.internal}>
                <FieldInput field={field} value={data[field.key]} onChange={val => { set(field.key, val); if (field.appointmentDate) set('appointmentSchedulingVersion', 1) }} />
              </FieldRow>
            ))}
            {directNutrition && <FieldRow label="评估人员"><div style={{paddingTop:8}}>{def.nutritionName}<AnnualLifestyleLink planId={def.nutritionPlanId} index={typeof index === 'number' ? index : 0} dirty={def.planDirty}/></div></FieldRow>}
          {def.annualServiceArrangement && !directNutrition && <>
              <FieldRow label="随访人员">{def.managerName}</FieldRow>
              <h4>服务安排</h4>
              {(def.serviceFields || []).filter(f => f.key !== 'serviceType' || data.serviceMode === 'single').map(field => <FieldRow key={field.key} label={field.label}><FieldInput field={field} value={data[field.key]} onChange={val => { set('assistanceTemplateId', ''); set(field.key, val); if (field.key === 'serviceMode') { set('serviceType', def.annualCheckupScheduling && val === 'single' ? 'proxy_booking' : ''); set('managedServiceType', def.annualCheckupScheduling && val === 'managed' ? 'checkup' : '') } }} /></FieldRow>)}
              <AssistanceTemplateField row={data} moduleKey={moduleKey} onChange={id => set('assistanceTemplateId', id)} />
              {data.serviceMode === 'managed' && !def.annualCheckupScheduling && <FieldRow label="一站式服务类型"><FieldInput field={{ type: 'select', options: [{ value: '', label: '请选择' }, { value: 'outpatient', label: '门诊一站式' }, { value: 'checkup', label: '体检一站式' }] }} value={data.managedServiceType} onChange={val => set('managedServiceType', val)} /></FieldRow>}
            </>}
            </>
          )}
        </div>
      )}
    </div>
  )
}
