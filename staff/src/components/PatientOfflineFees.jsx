import React, { useEffect, useState } from 'react'
import './PatientOfflineFees.css'
import { staffAPI } from '../api'

export default function PatientOfflineFees({ patientId, onTotal }) {
  const [rows, setRows] = useState(null)
  const [submissionId, setSubmissionId] = useState('')
  const [listPrice, setListPrice] = useState('')
  const [actual, setActual] = useState(null)
  const amount = actual ?? listPrice
  const [specificationLabel, setSpecificationLabel] = useState('')
  const [products, setProducts] = useState(null)
  const [productError, setProductError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [query, setQuery] = useState('')
  const [itemProductId, setItemProductId] = useState('')
  const matches = (products || []).filter(product => [product.name, product.subtitle, product.category]
    .some(text => text?.toLowerCase().includes(query.trim().toLowerCase())))
  const selectedProduct = products?.find(product => product.id === itemProductId)
  const selectedPrice = selectedProduct?.servicePrices?.find(row => row.label === specificationLabel)
  function chooseProduct(id) {
    const product = products?.find(row => row.id === id)
    const onlyPrice = product?.servicePrices?.length === 1 ? product.servicePrices[0] : null
    setSpecificationLabel(onlyPrice?.label || '')
    setItemProductId(id)
    setListPrice(String(onlyPrice?.price ?? product?.price ?? ''))
    setActual(null)
  }
  useEffect(() => {
    if (!submissionId) return
    let active = true
    setProductError('')
    staffAPI.getOfflineFeeCatalog(patientId).then(result => { if (active) setProducts(result.data.products) })
      .catch(err => { if (active) setProductError(err.message || '商品加载失败') })
    return () => { active = false }
  }, [patientId, submissionId, attempt])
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
    if (!selectedProduct) { setError('请选择商城产品'); return }
    fields.item = selectedProduct.name
    fields.itemProductId = selectedProduct.id
    fields.specificationLabel = specificationLabel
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
      {rows && !submissionId && <button className="btn btn-primary btn-sm" onClick={() => { setError(''); setQuery(''); setItemProductId(''); setProducts(null); setListPrice(''); setActual(null); setSpecificationLabel(''); setSubmissionId(crypto.randomUUID()) }}>登记线下收费</button>}
    </div>
    <div className="card-body">
      {error && <p role="alert">{error} {!rows && <button onClick={() => { setError(''); setReload(value => value + 1) }}>重试</button>}</p>}
      {submissionId && <form className="offline-fees__form" onSubmit={save}>
        <fieldset disabled={busy} className="offline-fees__fields">
          <label>收费项目<input className="form-input" aria-label="搜索收费项目" type="search" placeholder="搜索商城产品名称或分类" value={query} onChange={e => { setQuery(e.target.value); if (itemProductId) chooseProduct('') }} />
            <select className="form-input" aria-label="选择收费项目" value={itemProductId} required onChange={e => chooseProduct(e.target.value)}>
              <option value="">{productError ? '商城产品加载失败' : !products ? '正在加载商城产品…' : matches.length ? '请选择商城产品' : '没有匹配的商城产品'}</option>
              {matches.map(product => <option key={product.id} value={product.id}>{product.name}{product.price > 0 ? ' · ¥' + product.price : ''}</option>)}
            </select>
          </label>
          {!!selectedProduct?.servicePrices?.length && <label>收费规格<select className="form-input" required value={specificationLabel} onChange={e => {
            const price = selectedProduct.servicePrices.find(row => row.label === e.target.value)
            setSpecificationLabel(e.target.value); setListPrice(String(price?.price ?? '')); setActual(null)
          }}><option value="">请选择规格</option>{selectedProduct.servicePrices.map(row => <option key={row.label} value={row.label}>{row.label}</option>)}</select></label>}
          <label>定价（元）<input className="form-input" name="listPrice" type="number" required min="0.01" max="999999999.99" step="0.01" value={listPrice} onChange={e => setListPrice(e.target.value)} /></label>
          <label>实收金额（元）<input className="form-input" name="amount" value={amount} onChange={e => setActual(e.target.value === listPrice ? null : e.target.value)} type="number" required min="0.01" max="999999999.99" step="0.01" /></label>
          <label className="payment-field">收款方式<select className="form-input" name="method" required defaultValue=""><option value="">请选择</option><option>转账</option><option>扫码收款</option></select></label>
          <label className="payment-field">到账日期<input className="form-input" type="date" name="paidOn" required defaultValue={today} /></label>
          {amount && Number(amount) < Number(listPrice) && <label className="reason-field">折扣原因<input className="form-input" name="discountReason" required maxLength={500} /></label>}
        </fieldset>
        {productError && <div role="alert">{productError} <button type="button" onClick={() => setAttempt(n => n + 1)}>重试</button></div>}
        {selectedProduct && (!selectedProduct.servicePrices?.length || selectedPrice) && <p className="offline-fees__metadata">
          {(selectedPrice || selectedProduct).configured ? '业务归属按商城配置和本笔实收自动计算' : '商城未配置业务归属，本笔仅登记收费'}
        </p>}
        <div className="offline-fees__actions">
        <button className="btn btn-primary btn-sm" disabled={busy}>{busy ? '保存中…' : '保存收费记录'}</button>
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => { setSubmissionId(''); setError('') }}>取消</button>
        </div>
      </form>}
      {!rows && !error && '正在加载收费记录…'}
      {rows?.length === 0 && !submissionId && <p className="offline-fees__empty">暂无已登记的线下收费。</p>}
      {rows?.map(row => <div key={row._id} className="offline-fees__record">
        <div className="offline-fees__row"><strong>{[row.item, row.specificationLabel].filter(Boolean).join(' · ')}</strong><span className="offline-fees__amount">实收 ¥{(row.amountFen / 100).toFixed(2)}</span></div>
        <div className="offline-fees__metadata"><span>{row.paidOn}</span><span>{row.method}</span></div>
        {row.myVolumeFen > 0 && <div className="offline-fees__personal">我的服务业绩 <strong>¥{(row.myVolumeFen / 100).toFixed(2)}</strong></div>}
        <details className="offline-fees__detail"><summary>收费明细</summary>
          <dl><dt>定价</dt><dd>{row.listPriceFen == null ? '未记录' : '¥' + (row.listPriceFen / 100).toFixed(2)}</dd>
            <dt>经办人</dt><dd>{row.recorderName || '未记录'}</dd>
            {row.discountReason && <><dt>折扣原因</dt><dd>{row.discountReason}</dd></>}
            {row.reference && <><dt>交易流水号</dt><dd>{row.reference}</dd></>}
          </dl>
        </details>
      </div>)}
    </div>
  </section>
}
