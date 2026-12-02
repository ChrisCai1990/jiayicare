import React, { useEffect, useState } from 'react'
import './PatientOfflineFees.css'
import { staffAPI } from '../api'

export default function PatientOfflineFees({ patientId, onTotal, staffList, roleLabels }) {
  const [rows, setRows] = useState(null)
  const [submissionId, setSubmissionId] = useState('')
  const [listPrice, setListPrice] = useState('')
  const [actual, setActual] = useState(null)
  const amount = actual ?? listPrice
  const [shares, setShares] = useState([])
  const remainingFen = Math.round(Number(amount || 0) * 100) - shares.reduce((sum, row) => sum + Math.round(Number(row.amount || 0) * 100), 0)
  function updateShare(key, patch) {
    setShares(previous => previous.map(row => row.key === key ? { ...row, ...patch } : row))
  }
  function addShare() {
    setShares(previous => [...previous, { key: crypto.randomUUID(), staffId: '', amount: remainingFen > 0 ? (remainingFen / 100).toFixed(2) : '' }])
  }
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
    fields.allocations = shares.map(row => ({ staffId: row.staffId, amountFen: Math.round(Number(row.amount) * 100) }))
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
      {rows && !submissionId && <button className="btn btn-primary btn-sm" onClick={() => { setError(''); setListPrice(''); setActual(null); setShares([]); setSubmissionId(crypto.randomUUID()) }}>登记线下收费</button>}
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
        <fieldset className="offline-fees__allocation" disabled={busy}>
          <legend>个人业绩分摊</legend>
          {shares.map(row => <div key={row.key} className="offline-fees__share">
            <label>参与员工<select className="form-input" required value={row.staffId} onChange={e => updateShare(row.key, { staffId: e.target.value })}>
              <option value="">选择岗位与员工</option>
              {staffList.map(person => <option key={person._id} value={person._id} disabled={shares.some(other => other.key !== row.key && other.staffId === person._id)}>
                {person.roleLabel || roleLabels[person.role] || person.role} · {person.name}
              </option>)}
            </select></label>
            <label>分摊金额（元）<input className="form-input" type="number" min="0.01" step="0.01" required value={row.amount} onChange={e => updateShare(row.key, { amount: e.target.value })} /></label>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShares(previous => previous.filter(other => other.key !== row.key))}>移除</button>
          </div>)}
          <div className="offline-fees__row"><button type="button" className="btn btn-secondary btn-sm" onClick={addShare}>＋ 添加参与人</button>
            {!!shares.length && <span aria-live="polite">{remainingFen === 0 ? '已全部分摊' : (remainingFen > 0 ? '待分摊 ¥' : '超出 ¥') + (Math.abs(remainingFen) / 100).toFixed(2)}</span>}
          </div>
        </fieldset>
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
