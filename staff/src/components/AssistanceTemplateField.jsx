import { staffAPI } from '../api'
import React, { createContext, useContext, useEffect, useState } from 'react'
import templates from '../../../shared/annualAssistanceTemplate.cjs'

export const AssistanceCatalog = createContext(null)

export function AssistanceTemplateField({ row, moduleKey, onChange }) {
  const catalog = useContext(AssistanceCatalog)
  if (!['single', 'managed'].includes(row.serviceMode) || row.serviceType === 'nutrition_assessment') return null
  const type = row.serviceMode === 'single' ? row.serviceType : row.managedServiceType
  if (!type) return null
  const choices = templates.candidates(row, catalog?.rows || [], moduleKey)
  const match = templates.selected(row, choices)
  return <label style={{ display: 'grid', gap: 4, margin: '10px 0' }}>
    <strong>就医协助模板</strong>
    {!catalog?.rows ? <span>{catalog?.error || '正在读取适用模板…'}</span>
      : choices.length > 1 || (choices.length && row.assistanceTemplateId && !match)
        ? <select value={match?._id || ''} onChange={event => onChange(event.target.value)}><option value="">请选择本次办理模板</option>{choices.map(t => <option key={t._id} value={t._id}>{t.name}</option>)}</select>
        : <span>{match?.name || '当前服务没有对应的启用模板'}</span>}
  </label>
}

export function AssistanceTemplateSummary({ row, moduleKey, patientId }) {
  const [catalog, setCatalog] = useState(null)
  useEffect(() => {
    if (!patientId) return
    let current = true
    staffAPI.getPlanTemplates('medical_assist', patientId)
      .then(res => { if (current) setCatalog({ patientId, rows: res.data || [] }) })
      .catch(() => { if (current) setCatalog({ patientId, error: true }) })
    return () => { current = false }
  }, [patientId])
  if (!patientId || !row || !['managed', 'single'].includes(row.serviceMode)) return null
  if (catalog?.patientId !== patientId) return null
  if (catalog.error) return <small>服务模板加载失败，请刷新重试</small>
  const choices = templates.candidates(row, catalog.rows, moduleKey)
  const match = templates.selected(row, choices)
  if (!match) return <small>{choices.length ? '具体服务模板待顾问确认' : '本项暂无对应的启用模板'}</small>
  return <details><summary>办理模板 · {match.name}</summary>
    {[['所需资料', match.content?.requiredMaterials], ['办理步骤', match.content?.standardSteps], ['完成标准', match.content?.completionStandard]].filter(([, value]) => typeof value === 'string' && value.trim()).map(([label, value]) =>
      <div key={label} style={{ marginTop: 8 }}><strong>{label}</strong><div style={{ whiteSpace: 'pre-line' }}>{value}</div></div>)}
  </details>
}
