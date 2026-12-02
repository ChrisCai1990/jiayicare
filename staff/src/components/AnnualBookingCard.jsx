import { AssistanceTemplateSummary } from './AssistanceTemplateField'
import ProxyAppointmentFields from './ProxyAppointmentFields'
import React, { useState } from 'react'
import { staffAPI } from '../api'
import itemTools from '../../../shared/annualServiceItem.cjs'
import planTools from '../../../shared/annualBookingPlan.cjs'
import { bookingBrief, bookingRequirements, managerPlan } from '../../../shared/annualBookingDisplay.cjs'
import CareFlowCard from './CareFlowCard'

export function BookingSummary({ booking }) {
  if (!booking) return null
  if (!booking.entries) return <p>{booking.date} {booking.time} · {booking.hospital} · {booking.department} · {booking.expert || '未指定专家'} {booking.note}</p>
  return <div>{booking.entries.map(e => <div key={e.id} style={{ padding: '10px 0', borderBottom: '1px solid #E0D9CE' }}>
    <b>{e.type === 'exam' ? '检查' : '门诊'} · {e.title}</b>
    <div>{e.hospital || '医院待确认'}{e.campus ? ` · ${e.campus}` : ''} · {e.department || '科室待顾问确认'} · {e.expert || '未指定专家'}</div>
    <div>{e.status === 'booked' ? `已预约：${e.date} ${e.time}` : e.mode === 'onsite' ? '待就医专员现场预约（未完成）' : '无需预约'}</div>
    {e.note && <div>交接说明：{e.note}</div>}
    {e.onsiteResult?.note && <div>现场结果：{e.onsiteResult.note}</div>}
  </div>)}</div>
}

export default function AnnualBookingCard({ task, staff, onLinked }) {
  const slots = planTools.bookingSlots(task)
  const [entries, setEntries] = useState(() => slots.map(s => ({ id: s.id, mode: 'prebook', date: '', time: '', hospital: '', bookedExpertId: '', note: '' })))
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [fullFlow,setFullFlow] = useState(false)
  if(task.careFlowId || fullFlow) return <CareFlowCard task={task} staff={staff} onCompleted={flow=>onLinked?.(flow?.state?.finalized ? { ...task, careFlowId: flow._id } : null)}/>
  if (!itemTools.isAssistance(task)) return null
  const requirements = bookingRequirements(task), plan = requirements.plan, booked = task.annualBooking
  const summary = managerPlan(task), bookingRequest = task.formData?.bookingRequest || {}
  const ready = planTools.bookingReady(booked)
  const canEdit = staff?.role === 'superadmin' || (staff?.role === 'healthManager' && String(task.assignedTo?._id || task.assignedTo) === String(staff._id))
  const change = (id, key, value) => setEntries(prev => prev.map(e => e.id === id ? { ...e, [key]: value } : e))
  const valid = entries.every((e, i) => e.mode === 'prebook' ? e.date && e.time && slots[i].department && (slots[i].hospital || e.hospital.trim()) && (!slots[i].candidates?.length || e.bookedExpertId) : e.note.trim() && (e.mode !== 'onsite' || slots[i].department))
  return <section style={{ fontSize: 14, lineHeight: 1.6 }}>
    <h3 style={{ marginBottom: 4 }}>本次任务要求</h3>
    <p style={{ marginTop: 0 }}>{ready ? '预约已确认，请核对实际办理情况并记录结果。' : bookingBrief(task, slots)}</p>
    {task.deliveryMode==='single' && !planTools.bookingReady(booked) && canEdit && <button className="btn btn-primary" onClick={()=>setFullFlow(true)}>进入完整流程 / 回退顾问修订</button>}
    {ready && <><b>预约安排已确认</b><BookingSummary booking={booked} />{planTools.pendingOnsite(booked).length > 0 && <p>仍有检查需要现场预约，请查看上方交接说明。</p>}
      {task.deliveryMode === 'single' && canEdit && ['planned', 'in_progress', 'missed'].includes(task.status) && <button className="btn btn-primary" onClick={() => setFullFlow(true)}>继续就医协助办理</button>}</>}
    <div style={{ border: '1px solid #CDE3D8', borderRadius: 12, padding: 16, background: '#F7FBF8', display: 'grid', gap: 14 }}>
      <div><h3 style={{ margin: '0 0 4px' }}>顾问预约要求 <small style={{ fontWeight: 400, color: '#65776F' }}>只读</small></h3></div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
        {[['就诊医院', [bookingRequest.hospital || plan.hospital, bookingRequest.department || plan.department, plan.expert].filter(Boolean).join(' · ') || '待顾问明确'], ['预约安排日期', requirements.appointmentDate || '待确认'], ['建议就医日期', plan.suggestedDate || '待确认']].map(([label, value]) => <div key={label} style={{ background: '#FFF', border: '1px solid #E1EAE4', borderRadius: 8, padding: '9px 12px' }}><div style={{ fontSize: 12, color: '#65776F' }}>{label}</div><strong style={{ color: '#1A2B24', overflowWrap: 'anywhere' }}>{value}</strong></div>)}
      </div>
      {summary.primary && <div><strong>本次就医原因</strong><div style={{ whiteSpace: 'pre-line', lineHeight: 1.7 }}>{summary.primary.value.replace(/；(?=\S)/g, '；\n')}</div></div>}
      {summary.goal && <div><strong>管理目标</strong><div>{summary.goal.value}</div></div>}
      {summary.details.length > 0 && <details><summary>查看顾问补充说明</summary><dl>{summary.details.map(({ label, value }, i) => <React.Fragment key={i}><dt><b>{label}</b></dt><dd style={{ margin: '0 0 8px', whiteSpace: 'pre-line' }}>{value}</dd></React.Fragment>)}</dl></details>}
      <AssistanceTemplateSummary row={{ ...bookingRequest, serviceMode: task.deliveryMode, serviceType: task.deliveryType }} moduleKey={(task.sourceScheduleKey || '').split(':')[0]} patientId={task.patientId?._id || task.patientId} />
    </div>
    {!ready && (canEdit && itemTools.needsBooking(task) ? <div style={{ display: 'grid', gap: 16 }}>
      {slots.map((s, i) => { const e = entries[i]; return <details key={s.id} open={slots.length === 1 || i === 0} style={{ background: '#F6FBF8', padding: 16, border: '1px solid #DCE9E2', borderRadius: 10, display: 'grid', gap: 10 }}>
        <summary style={{ cursor: 'pointer', fontWeight: 700 }}>{i + 1}. {s.type === 'exam' ? '检查预约' : '门诊预约'} · {s.title} · {s.department || '科室待确认'}</summary><div style={{ display: 'grid', gap: 10, marginTop: 10 }}>
        <div>{s.orderDepartment && <div>开单科室：{s.orderDepartment}</div>}医院：{s.hospital || '未指定'}{s.campus ? ` · ${s.campus}` : ''}<br />{s.type === 'exam' ? '检查科室' : '就医/开单科室'}：{s.department || '待顾问确认'}<br />{s.candidates?.length ? '顾问候选专家' : s.type === 'exam' ? '检查专家' : '门诊专家'}：{s.candidates?.map(item => item.name).join('、') || s.expert || '未指定专家'}</div>
        {!s.department && <small style={{ color: '#B45309' }}>预约前需由顾问明确科室，现场办理也不能跳过。</small>}
        <label>办理方式<select className="form-input" value={e.mode} onChange={ev => change(s.id, 'mode', ev.target.value)}>
          <option value="prebook">健管专员提前预约</option>
          {s.type === 'exam' && <option value="onsite">就医专员现场预约</option>}
          <option value="not_required">无需预约（须填写依据）</option>
        </select></label>
        {e.mode === 'prebook' && <>
          {s.candidates?.length > 0 && <label>实际预约专家 *<select className="form-input" value={e.bookedExpertId} onChange={ev => change(s.id, 'bookedExpertId', ev.target.value)}><option value="">请选择最终约到的专家</option>{s.candidates.map(item => <option key={item.id} value={item.id}>{item.name}{item.title ? ` · ${item.title}` : ''}{item.campus ? ` · ${item.campus}` : ''}</option>)}</select></label>}
          {!s.department && <p role="alert" style={{ color: '#B45309' }}>顾问尚未明确科室，请先由健康顾问补充；健管专员不代定科室。</p>}
          {!s.hospital && <label>实际预约医院（顾问未指定）<input className="form-input" maxLength={200} value={e.hospital} onChange={ev => change(s.id, 'hospital', ev.target.value)} /></label>}
          <ProxyAppointmentFields fields={[['appointmentDate', '实际预约日期'], ['appointmentTime', '具体时间']]}
            row={{ appointmentDate: e.date, appointmentTime: e.time }}
            onChange={(key, value) => change(s.id, key === 'appointmentDate' ? 'date' : 'time', value)} />
        </>}
        <label>{e.mode === 'onsite' ? '现场预约前置条件及交接要求（必填，如先开单、缴费，再预约）' : e.mode === 'not_required' ? '无需预约的确认依据（必填）' : '预约备注（选填）'}<textarea className="form-input" rows={2} maxLength={2000} value={e.note} onChange={ev => change(s.id, 'note', ev.target.value)} /></label>
      </div></details> })}
      <button className="btn btn-primary" disabled={busy || !valid} onClick={async () => {
        setBusy(true); setError('')
        try { const res = await staffAPI.confirmAnnualBooking(task._id, { entries: entries.map((e, i) => ({ ...e, hospital: slots[i].hospital || e.hospital })) }); onLinked(res.data) }
        catch (e) { setError(e.message) } finally { setBusy(false) }
      }}>{busy ? '保存中…' : task.deliveryMode === 'reminder' ? '确认预约安排' : '确认预约安排，提交派单'}</button>
      <small>顾问要求不变；预约结果与现场待办分开留存。</small>
    </div> : <p>等待本事项健管专员处理预约。</p>)}
    {error && <p role="alert" style={{ color: '#B91C1C' }}>{error}</p>}
  </section>
}
