import React, { useState } from 'react'
import { staffAPI } from '../api'
import nutritionService from '../../../shared/nutritionService.cjs'

export default function NutritionServiceSettings({ user, onSaved }) {
  const [draft, setDraft] = useState(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const current = user.nutritionService || {}
  function edit() {
    setDraft({ enabled: current.enabled ?? !!user.assignedNutritionist, start: current.start || '', end: current.end || '' })
    setError('')
  }
  async function save(event) {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    setError('')
    try {
      await staffAPI.updatePatient(user._id, { nutritionService: nutritionService.normalize(draft) })
      await onSaved()
      setDraft(null)
    } catch (err) { setError(err.message || '保存失败') }
    finally { setSaving(false) }
  }
  const period = current.start && current.end ? current.start + ' 至 ' + current.end
    : current.start ? current.start + ' 起' : current.end ? '至 ' + current.end : ''
  return <section aria-label="营养服务" style={{ padding: '8px 0', borderBottom: '1px solid #f5f2ec', fontSize: 14 }}>
    <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
      <span style={{ color: '#8AA89C', flexShrink: 0 }}>营养服务</span>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 8 }}>
        <span>{nutritionService.status(user)}</span>
        {period && <span>{period}</span>}
        {!draft && <button type="button" className="btn btn-secondary btn-sm" aria-label="编辑营养服务" onClick={edit}>编辑</button>}
      </div>
    </div>
    {draft && <form onSubmit={save} style={{ marginTop: 12 }}>
        <fieldset disabled={saving} style={{ display: 'flex', flexWrap: 'wrap', gap: 16, padding: 0, border: 0 }}>
          <label>营养服务状态<select className="form-input" value={draft.enabled ? 'on' : 'off'} onChange={e => setDraft({ ...draft, enabled: e.target.value === 'on' })}><option value="on">开通</option><option value="off">停用</option></select></label>
          <label>服务开始日期<input className="form-input" type="date" value={draft.start} max={draft.end || undefined} onChange={e => setDraft({ ...draft, start: e.target.value })} /></label>
          <label>服务结束日期<input className="form-input" type="date" value={draft.end} min={draft.start || undefined} onChange={e => setDraft({ ...draft, end: e.target.value })} /></label>
        </fieldset>
        {error && <p role="alert">{error}</p>}
        <div style={{ display: 'flex', gap: 8, marginTop: 12 }}><button className="btn btn-primary btn-sm" disabled={saving}>{saving ? '保存中…' : '保存营养服务设置'}</button>
          <button className="btn btn-secondary btn-sm" type="button" disabled={saving} onClick={() => setDraft(null)}>取消</button></div>
    </form>}
  </section>
}
