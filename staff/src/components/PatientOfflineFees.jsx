import React, { useEffect, useState } from 'react'
import assignmentFields from '../../../shared/offlineFeeRoles.cjs'
import './PatientOfflineFees.css'
import { staffAPI } from '../api'

export default function PatientOfflineFees({ patientId, onTotal, patient, roleLabels }) {
  const [rows, setRows] = useState(null)
  const [submissionId, setSubmissionId] = useState('')
  const [listPrice, setListPrice] = useState('')
  const [actual, setActual] = useState(null)
  const amount = actual ?? listPrice
  const [amounts, setAmounts] = useState({})
  const members = new Map()
  for (const [role, field] of Object.entries(assignmentFields)) {
    const person = patient[field]
    if (!person?._id) continue
    const existing = members.get(person._id)
    if (existing) existing.roles.push(roleLabels[role])
    else members.set(person._id, { staffId: person._id, name: person.name, roles: [roleLabels[role]] })
  }
  const shares = [...members.values()].filter(member => Number(amounts[member.staffId]) > 0)
  const remainingFen = Math.round(Number(amount || 0) * 100) - shares.reduce((sum, member) => sum + Math.round(Number(amounts[member.staffId]) * 100), 0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let active = true
    staffAPI.getOfflineFees(patientId).then(result => {
      if (active) setRows(result.data)
    }).catch(err => { if (active) setError(err.message) })
    return () => { active = false }
  }, [patientId, reload])
  useEffect(() => {
    const year = String(new Date().getFullYear())
    if (rows) onTotal({ patientId, amount: rows.filter(row => row.paidOn.startsWith(year)).reduce((sum, row) => sum + row.amountFen, 0) / 100 })
  }, [rows, patientId, onTotal])

  async function save(event) {
    event.preventDefault()
    if (busy) return
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    if (shares.length && remainingFen !== 0) { setError('分摊合计须等于本笔实收金额'); return }
    fields.allocations = shares.map(row => ({ staffId: row.staffId, amountFen: Math.round(Number(amounts[row.staffId]) * 100) }))
    setBusy(true)
    setError('')
    try {
      const { data } = await staffAPI.addOfflineFee(patientId, { ...fields, submissionId })
      setRows(previous => [data, ...previous.filter(row => row._id !== data._id)].sort((a, b) => b.paidOn.localeCompare(a.paidOn) || b.createdAt.localeCompare(a.createdAt)))
      setSubmissionId('')
    } catch (err) { setError(err.message) }
    finally { setBusy(false) }
  }
  const today = new Date().toLocaleDateString('sv-SE')
  return <section className="card offline-fees">
    <div className="card-header"><div className="card-title">线下收费记录</div>
      {rows && !submissionId && <button className="btn btn-primary btn-sm" onClick={() => { setError(''); setListPrice(''); setActual(null); setAmounts({}); setSubmissionId(crypto.randomUUID()) }}>登记线下收费</button>}
    </div>
    <div className="card-body">
      {error && <p role="alert">{error} {!rows && <button onClick={() => { setError(''); setReload(value => value + 1) }}>重试</button>}</p>}
      {submissionId && <form className="offline-fees__form" onSubmit={save}>
        <fieldset disabled={busy} className="offline-fees__fields">
          <label>收费项目<input className="form-input" name="item" required maxLength={80} defaultValue="年度服务费" /></label>
          <label>定价（元）<input className="form-input" name="listPrice" type="number" required min="0.01" max="999999999.99" step="0.01" value={listPrice} onChange={e => setListPrice(e.target.value)} /></label>
          <label>实收金额（元）<input className="form-input" name="amount" value={amount} onChange={e => setActual(e.target.value === listPrice ? null : e.target.value)} type="number" required min="0.01" max="999999999.99" step="0.01" /></label>
          <label className="payment-field">收款方式<select className="form-input" name="method" required defaultValue=""><option value="">请选择</option><option>转账</option><option>扫码收款</option></select></label>
          <label className="payment-field">到账日期<input className="form-input" type="date" name="paidOn" required defaultValue={today} /></label>
          {amount && Number(amount) < Number(listPrice) && <label className="reason-field">折扣原因<input className="form-input" name="discountReason" required maxLength={500} /></label>}
        </fieldset>
        <details className="offline-fees__allocation">
          <summary>岗位业绩分摊<span>{shares.length ? (remainingFen === 0 ? '已全部分摊' : (remainingFen > 0 ? '待分摊 ¥' : '超出 ¥') + (Math.abs(remainingFen) / 100).toFixed(2)) : '选填'}</span></summary>
          {members.size ? <fieldset disabled={busy} className="offline-fees__roles">
            {[...members.values()].map(member => <label key={member.staffId}>
              <span>{member.roles.join(' / ')}<small>{member.name}</small></span>
              <span className="offline-fees__money">¥<input type="number" step="0.01" min="0" placeholder="0.00" aria-label={member.roles.join(' / ') + '分摊金额'} value={amounts[member.staffId] || ''} onChange={e => setAmounts({ ...amounts, [member.staffId]: e.target.value })} /></span>
            </label>)}
          </fieldset> : <p>该客户尚未分配服务人员。</p>}
        </details>
        <div className="offline-fees__actions">
        <button className="btn btn-primary btn-sm" disabled={busy}>{busy ? '保存中…' : '保存收费记录'}</button>
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => { setSubmissionId(''); setError('') }}>取消</button>
        </div>
      </form>}
      {!rows && !error && '正在加载收费记录…'}
      {rows?.length === 0 && !submissionId && <p className="offline-fees__empty">暂无已登记的线下收费。</p>}
      {rows?.map(row => <div key={row._id} className="offline-fees__record">
        <div className="offline-fees__row"><strong>{row.item}</strong><span className="offline-fees__amount">实收 ¥{(row.amountFen / 100).toFixed(2)}</span></div>
        <div className="offline-fees__metadata"><span>{row.paidOn}</span><span>{row.method}</span><span>经办人 {row.recorderName || '未记录'}</span>
          <span>定价 {row.listPriceFen == null ? '未记录' : '¥' + (row.listPriceFen / 100).toFixed(2)}</span></div>
        {!!row.allocations?.length && <div className="offline-fees__metadata"><b>业绩分摊</b>{row.allocations.map(share => <span key={share.staffId}>{roleLabels[share.role] || share.role} · {share.staffName}　¥{(share.amountFen / 100).toFixed(2)}</span>)}</div>}
        {row.discountReason && <div>折扣原因：{row.discountReason}</div>}
        {row.reference && <div>交易流水号：{row.reference}</div>}
      </div>)}
    </div>
  </section>
}
