import React from 'react'

const OUTCOMES = { unverified: '待核实', achieved: '已达成', partial: '部分达成', not_achieved: '未达成', not_applicable: '本期不适用' }

export default function PhaseGoalReview({ rows = [], editable = false, onChange }) {
  if (!rows.length) return null
  const change = (index, patch) => onChange?.(rows.map((row, i) => i === index ? { ...row, ...patch } : row))
  return <section style={{ marginTop: 12, padding: 12, border: '1px solid #A7D1BA', borderRadius: 9, background: '#F4FAF6' }}>
    <strong>年度管理目标 · 本期核对</strong>
    {rows.map((row, index) => <div key={index} style={{ marginTop: 8 }}>
      <strong>{row.sourceTitle || row.goal}</strong> · {row.goal} {row.dueDate && ('· ' + row.dueDate)}
      {row.metricEvidence?.latest && !row.metricEvidence.ambiguous && <span> · 实测 {row.metricEvidence.latest.value} {row.metricEvidence.latest.unit}</span>}
      <select aria-label="完成结果" disabled={!editable} value={row.outcome || 'unverified'} onChange={e => change(index, { outcome: e.target.value, nextDueDate: '' })}>
        {Object.entries(OUTCOMES).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      {['partial','not_achieved'].includes(row.outcome) && <label>继续跟进至 <input type="date" disabled={!editable} value={row.nextDueDate || ''} onChange={e => change(index, { nextDueDate: e.target.value })}/></label>}
      {row.outcomeNote && <p>{row.outcomeNote}</p>}
    </div>)}
  </section>
}
