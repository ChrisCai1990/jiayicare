import React, { useEffect, useState } from 'react'
import { staffAPI } from '../api'

export default function PatientOfflineFees({ patientId, onTotal }) {
  const [rows, setRows] = useState(null)
  const [formOpen, setFormOpen] = useState(false)
  const [listPrice, setListPrice] = useState('')
  const [actual, setActual] = useState(null)
  const amount = actual ?? listPrice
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
    setBusy(true)
    setError('')
    try {
      const { data } = await staffAPI.addOfflineFee(patientId, fields)
      setRows(previous => [data, ...previous.filter(row => row._id !== data._id)].sort((a, b) => b.paidOn.localeCompare(a.paidOn) || b.createdAt.localeCompare(a.createdAt)))
      setFormOpen(false)
    } catch (err) { setError(err.message) }
    finally { setBusy(false) }
  }
  const today = new Date().toLocaleDateString('sv-SE')
  return <section className="card">
    <div className="card-header"><div className="card-title">线下收费记录</div>
      {rows && !formOpen && <button className="btn btn-primary btn-sm" onClick={() => { setError(''); setListPrice(''); setActual(null); setFormOpen(true) }}>登记线下收费</button>}
    </div>
    <div className="card-body">
      {error && <p role="alert">{error} {!rows && <button onClick={() => { setError(''); setReload(value => value + 1) }}>重试</button>}</p>}
      {formOpen && <form onSubmit={save}>
        <fieldset disabled={busy} style={{ border: 0, padding: 0, display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))' }}>
          <label>收费项目<input className="form-input" name="item" required maxLength={80} defaultValue="年度服务费" /></label>
          <label>定价（元）<input className="form-input" name="listPrice" type="number" required min="0.01" max="999999999.99" step="0.01" value={listPrice} onChange={e => setListPrice(e.target.value)} /></label>
          <label>实收金额（元）<input className="form-input" name="amount" value={amount} onChange={e => setActual(e.target.value === listPrice ? null : e.target.value)} type="number" required min="0.01" max="999999999.99" step="0.01" /></label>
          <label>收款方式<select className="form-input" name="method" required defaultValue=""><option value="">请选择</option><option>转账</option><option>扫码收款</option></select></label>
          <label>到账日期<input className="form-input" type="date" name="paidOn" required defaultValue={today} /></label>
          {amount && Number(amount) < Number(listPrice) && <label>折扣原因<input className="form-input" name="discountReason" required maxLength={500} /></label>}
          <label>交易流水号<input className="form-input" name="reference" required maxLength={160} /></label>
        </fieldset>
        <button className="btn btn-primary btn-sm" disabled={busy}>{busy ? '保存中…' : '保存收费记录'}</button>
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => { setFormOpen(false); setError('') }}>取消</button>
      </form>}
      {!rows && !error && '正在加载收费记录…'}
      {rows?.length === 0 && <p>暂无已登记的线下收费。</p>}
      {rows?.map(row => <div key={row._id} style={{ borderTop: '1px solid #ddd', padding: '10px 0', overflowWrap: 'anywhere' }}>
        <strong>{row.paidOn}　{row.item}　实收 ¥{(row.amountFen / 100).toFixed(2)}</strong>
        <div>{row.method} · 经办人 {row.recorderName || '未记录'}</div>
        <div>定价 {row.listPriceFen == null ? '未记录' : '¥' + (row.listPriceFen / 100).toFixed(2)}</div>
        {row.discountReason && <div>折扣原因：{row.discountReason}</div>}
        {row.reference && <div>交易流水号：{row.reference}</div>}
      </div>)}
    </div>
  </section>
}
