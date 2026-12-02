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
  return <section className="card" style={{ gridColumn: '1 / -1' }}>
    <div className="card-header"><div className="card-title">营养服务设置</div>
      {!draft && <button className="btn btn-secondary btn-sm" onClick={edit}>编辑营养服务</button>}
    </div>
    <div className="card-body">
      {draft ? <form onSubmit={save}>
        <fieldset disabled={saving} style={{ display: 'flex', flexWrap: 'wrap', gap: 16, padding: 0, border: 0 }}>
          <label>营养服务状态<select className="form-input" value={draft.enabled ? 'on' : 'off'} onChange={e => setDraft({ ...draft, enabled: e.target.value === 'on' })}><option value="on">开通</option><option value="off">停用</option></select></label>
          <label>服务开始日期<input className="form-input" type="date" value={draft.start} max={draft.end || undefined} onChange={e => setDraft({ ...draft, start: e.target.value })} /></label>
          <label>服务结束日期<input className="form-input" type="date" value={draft.end} min={draft.start || undefined} onChange={e => setDraft({ ...draft, end: e.target.value })} /></label>
        </fieldset>
        {error && <p role="alert">{error}</p>}
        <div style={{ display: 'flex', gap: 8, marginTop: 12 }}><button className="btn btn-primary btn-sm" disabled={saving}>{saving ? '保存中…' : '保存营养服务设置'}</button>
          <button className="btn btn-secondary btn-sm" type="button" disabled={saving} onClick={() => setDraft(null)}>取消</button></div>
      </form> : <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20 }}><strong>{nutritionService.status(user)}</strong><span>开始日期　{current.start || '未设置'}</span><span>结束日期　{current.end || '未设置'}</span></div>}
    </div>
  </section>
}
