import ConsultationDictation from './ConsultationDictation'
import React, { useEffect, useState } from 'react'
import { staffAPI } from '../api'
import ConsultationAttachments from './ConsultationAttachments'
import './ClinicalReferralLetter.css'

const sections = [
  ['history', '现病史与当前情况', '起病时间、病程变化及目前情况', ['情况不详']],
  ['treatment', '治疗经过', '已采取的治疗、调整时间和目前用药', ['尚未治疗', '情况不详']],
  ['effect', '治疗效果与不良反应', '症状和指标变化，以及疑似不良反应', ['疗效暂无法评估', '情况不详']],
]
export function LetterDictation({patientId, caseId, letter, change, complaint, onComplaint, busy}) {
  const fields = [
    ['complaint', '主诉', complaint, onComplaint, 500],
    ...sections.map(([key,label]) => [key,label,letter[key],value => change(key,value),5000]),
    ...letter.questions.map((q,i) => ['q'+i,'会诊诉求 '+(i+1),q,value => change('questions',letter.questions.map((old,j) => i === j ? value : old)),2000]),
  ]
  return <ConsultationDictation key={patientId} {...{patientId,caseId,fields}} disabled={busy} />
}
export function ClinicalHistoryFields({letter, change, complaint, clientRequest, onComplaint}) {
  return <>
    <fieldset><legend>主诉 *</legend><textarea aria-label="主诉" className="form-input" rows={2} maxLength={500} value={complaint} onChange={e => onComplaint(e.target.value)} placeholder="主要问题及持续时间" />{clientRequest && clientRequest.length <= 500 && <button className="btn btn-secondary btn-sm" type="button" onClick={() => onComplaint(clientRequest)}>带入会员原始需求</button>}</fieldset>
    {sections.map(([key, label, hint, shortcuts]) => <fieldset key={key}><legend>{label}</legend>
      <textarea aria-label={label} className="form-input" rows={3} maxLength={5000} value={letter[key]} onChange={e => change(key, e.target.value)} placeholder={hint} />
      {shortcuts.map(value => <button type="button" key={value} className="btn btn-secondary btn-sm" onClick={() => change(key, value)}>{value}</button>)}
    </fieldset>)}
  </>
}
export function ConsultationQuestions({letter, change}) {
  return <>
    <fieldset><legend>会诊诉求 *</legend>{letter.questions.map((q, i) => <div key={i} className="letter-question"><label>问题 {i+1}<textarea className="form-input" maxLength={2000} rows={2} value={q} onChange={e => change('questions', letter.questions.map((v,j) => i === j ? e.target.value : v))} /></label>
      {letter.questions.length > 1 && <button type="button" className="btn btn-secondary btn-sm" onClick={() => change('questions', letter.questions.filter((_,j) => i !== j))}>移除问题 {i+1}</button>}</div>)}
      <button type="button" className="btn btn-secondary btn-sm" disabled={letter.questions.length >= 30} onClick={() => change('questions', [...letter.questions, ''])}>添加问题</button>
    </fieldset>
  </>
}
export function LetterEditor({ patientId, caseId, letter, change, complaint, clientRequest, onComplaint, busy, carried = [] }) {
  const [options, setOptions] = useState([])
  const [error, setError] = useState('')
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let active = true
    setError('')
    staffAPI.expertConsultationMaterialOptions(patientId).then(result => { if (active) setOptions(result.data || []) })
      .catch(err => { if (active) setError(err.message) })
    return () => { active = false }
  }, [patientId, attempt])
  const carriedIds = new Set(carried.map(r => r._id))
  return <div className="clinical-letter">
    <LetterDictation {...{patientId, caseId, letter, change, complaint, onComplaint, busy}} />
    <ClinicalHistoryFields {...{letter, change, complaint, clientRequest, onComplaint}} />
    <fieldset><legend>相关检查与资料</legend>
      {carried.map(r => <div key={r._id}>已随咨询带入 · {r.title} {r.checkDate}</div>)}
      <details><summary>从会员资料库选择（已加选 {letter.reportIds.length} 份）</summary>
        {error && <p role="alert">{error} <button type="button" onClick={() => retry(attempt + 1)}>重新读取</button></p>}
        <div className="letter-options">{options.filter(r => !carriedIds.has(r._id)).map(r => <label key={r._id}><input type="checkbox" checked={letter.reportIds.includes(r._id)} disabled={r.audit_status !== 'audited' || (letter.reportIds.length >= 30 && !letter.reportIds.includes(r._id))}
          onChange={e => change('reportIds', e.target.checked ? [...letter.reportIds, r._id] : letter.reportIds.filter(id => id !== r._id))} /> {r.title || '会员资料'} {r.checkDate} {r.audit_status !== 'audited' && '· 待审核'}</label>)}</div>
        {!error && !options.some(r => !carriedIds.has(r._id)) && <small>暂无其他可选资料</small>}
      </details><ConsultationAttachments items={letter.attachments} onChange={value => change('attachments',value)} disabled={busy} /><textarea aria-label="资料关注点" className="form-input" rows={2} maxLength={5000} placeholder="希望专家重点查看的项目（选填）" value={letter.focus} onChange={e => change('focus', e.target.value)} />
    </fieldset>
    <ConsultationQuestions {...{letter, change}} />
  </div>
}
export function LetterView({ referral }) {
  const letter = referral.clinicalLetter
  return <div className="clinical-letter letter-read">
    <section><b>主诉</b><p>{referral.reason}</p></section>
    <section><b>会诊诉求</b><ol>{letter.questions.map((q,i) => <li key={i}>{q}</li>)}</ol></section>
    {sections.filter(([key]) => letter[key]).map(([key,label]) => <section key={key}><b>{label}</b><p>{letter[key]}</p></section>)}
    <ConsultationAttachments items={letter.attachments} />
    {(letter.focus || letter.reports?.length > 0) && <section><b>相关检查与资料</b>{letter.reports?.map(r => <p key={r.reportId}>{r.title} {r.checkDate}</p>)}{letter.focus && <p>{letter.focus}</p>}</section>}
  </div>
}
