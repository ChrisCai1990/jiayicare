import React, { useEffect, useState } from 'react'
import teamOptions from '../../../shared/productAllocationRoles.cjs'
import percentTools from '../../../shared/offlineFeePercent.cjs'
import assignmentFields from '../../../shared/offlineFeeRoles.cjs'
import './PatientOfflineFees.css'
import { staffAPI } from '../api'

export default function PatientOfflineFees({ patientId, onTotal, patient, roleLabels }) {
  const [rows, setRows] = useState(null)
  const [submissionId, setSubmissionId] = useState('')
  const [listPrice, setListPrice] = useState('')
  const [actual, setActual] = useState(null)
  const amount = actual ?? listPrice
  const [parts, setParts] = useState([])
  const [products, setProducts] = useState(null)
  const [productError, setProductError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [query, setQuery] = useState('')
  const [itemProductId, setItemProductId] = useState('')
  const matches = (products || []).filter(product => [product.name, product.subtitle, product.category]
    .some(text => text?.toLowerCase().includes(query.trim().toLowerCase())))
  const selectedProduct = products?.find(product => product.id === itemProductId)
  function chooseProduct(id) {
    const product = products?.find(row => row.id === id)
    setItemProductId(id)
    setListPrice(product?.price > 0 ? String(product.price) : '')
    setActual(null)
  }
  useEffect(() => {
    if (!submissionId) return
    let active = true
    setProductError('')
    staffAPI.getProducts().then(result => { if (active) setProducts(result.data.products) })
      .catch(err => { if (active) setProductError(err.message || '商品加载失败') })
    return () => { active = false }
  }, [submissionId, attempt])
  const totalFen = Math.round(Number(amount || 0) * 100)
  const basisPoints = parts.map(row => row.percent == null ? 0 : Math.round(Number(row.percent) * 100))
  const percentSum = basisPoints.reduce((sum, n) => sum + n, 0)
  const calculated = percentTools.splitFeeByPercent(totalFen, basisPoints)
  const amountsFen = parts.map((row, i) => row.percent == null ? Math.round(Number(row.money || 0) * 100) : calculated[i])
  const remaining = totalFen - amountsFen.reduce((sum, n) => sum + n, 0)
  const allEntered = parts.every((row, i) => amountsFen[i] > 0 && (row.kind !== 'product' || row.productId))
  const validWeights = percentSum <= 10000 && (parts.some(row => row.percent == null) || percentSum === 10000)
  const ready = allEntered && remaining === 0 && validWeights
  const summary = remaining ? (remaining > 0 ? '待分摊 ¥' : '超出 ¥') + (Math.abs(remaining) / 100).toFixed(2)
    : ready ? '已全部分摊' : !allEntered ? '待填写' : '请核对比例合计'
  function updatePart(key, changes) {
    setParts(previous => previous.map(row => row.key === key ? { ...row, ...changes } : row))
  }
  function addPart(kind) {
    if (!kind) return
    setParts(previous => [...previous, { key: crypto.randomUUID(), kind, teamRole: 'healthManager', productId: '', percent: '' }])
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
    if (parts.length && !ready) { setError('请核对各项分摊，金额合计须等于实收，按比例分摊全部款项时比例须合计 100%'); return }
    if (!selectedProduct) { setError('请选择商城产品'); return }
    fields.item = selectedProduct.name
    fields.itemProductId = selectedProduct.id
    fields.businessAllocations = parts.map((row, index) => ({
      businessType: ['enterprise', 'product'].includes(row.kind) ? row.kind : 'service',
      teamRole: row.kind === 'product' ? row.teamRole : row.kind === 'enterprise' ? 'enterpriseResource' : row.kind,
      childProductId: row.productId, shareBps: row.percent == null ? undefined : basisPoints[index], amountFen: amountsFen[index],
    }))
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
      {rows && !submissionId && <button className="btn btn-primary btn-sm" onClick={() => { setError(''); setQuery(''); setItemProductId(''); setProducts(null); setListPrice(''); setActual(null); setParts([]); setSubmissionId(crypto.randomUUID()) }}>登记线下收费</button>}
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
          <label>定价（元）<input className="form-input" name="listPrice" type="number" required min="0.01" max="999999999.99" step="0.01" value={listPrice} onChange={e => setListPrice(e.target.value)} /></label>
          <label>实收金额（元）<input className="form-input" name="amount" value={amount} onChange={e => setActual(e.target.value === listPrice ? null : e.target.value)} type="number" required min="0.01" max="999999999.99" step="0.01" /></label>
          <label className="payment-field">收款方式<select className="form-input" name="method" required defaultValue=""><option value="">请选择</option><option>转账</option><option>扫码收款</option></select></label>
          <label className="payment-field">到账日期<input className="form-input" type="date" name="paidOn" required defaultValue={today} /></label>
          {amount && Number(amount) < Number(listPrice) && <label className="reason-field">折扣原因<input className="form-input" name="discountReason" required maxLength={500} /></label>}
        </fieldset>
        {productError && <div role="alert">{productError} <button type="button" onClick={() => setAttempt(n => n + 1)}>重试</button></div>}
        <details className="offline-fees__allocation">
          <summary>业务归属分摊<span>{parts.length ? summary : '选填'}</span></summary>
          <fieldset disabled={busy} className="offline-fees__parts">
            {parts.map((row, index) => {
              const role = row.kind === 'product' ? row.teamRole : row.kind
              const person = patient[assignmentFields[role]]?.name
              return <div key={row.key} className="offline-fees__part">
                <strong>{row.kind === 'product' ? '产品' : row.kind === 'enterprise' ? '企业资源' : roleLabels[role] + '团队'}</strong>
                {row.kind === 'product' && <>
                  <select aria-label="关联商城产品" required value={row.productId} onChange={e => updatePart(row.key, { productId: e.target.value })}>
                    <option value="">{products ? '选择商城产品' : '加载商城产品…'}</option>
                    {(products || []).map(product => <option key={product.id} value={product.id}>{product.name}</option>)}
                  </select>
                  <select aria-label="产品归属团队" value={role} onChange={e => updatePart(row.key, { teamRole: e.target.value })}>
                    {teamOptions.map(team => <option key={team.value} value={team.value}>{team.label}团队</option>)}
                  </select>
                </>}
                {role !== 'enterprise' && <small>{person || (role === 'medicalAssistant' ? '金霞组负责人' : '计入团队')}</small>}
                <label>比例 <input aria-label="分摊比例" type="number" step="0.01" min={row.percent == null ? "0" : "0.01"} max="100" placeholder="0" value={row.percent ?? (row.money && totalFen > 0 ? (100 * amountsFen[index] / totalFen).toFixed(2) : '')} onChange={e => updatePart(row.key, { percent: e.target.value, money: undefined })} /> %</label>
                <label>金额 ¥ <input aria-label="分摊金额" type="number" step="0.01" min="0.01" placeholder="0.00" value={row.percent == null ? row.money : row.percent && totalFen > 0 ? (amountsFen[index] / 100).toFixed(2) : ''} onChange={e => updatePart(row.key, { money: e.target.value, percent: null })} /></label>
                <button type="button" className="btn btn-secondary btn-sm" aria-label="移除此项归属" onClick={() => setParts(previous => previous.filter(part => part.key !== row.key))}>移除</button>
              </div>
            })}

            <select aria-label="添加归属项" value="" onChange={e => addPart(e.target.value)}>
              <option value="">＋ 选择归属项</option>
              <optgroup label="服务团队">{teamOptions.map(team => <option key={team.value} value={team.value} disabled={parts.some(row => row.kind === team.value)}>{team.label}团队</option>)}</optgroup>
              <option value="enterprise" disabled={parts.some(row => row.kind === 'enterprise')}>资源</option><option value="product">产品</option>
            </select>
          </fieldset>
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
        <div className="offline-fees__metadata"><span>{row.paidOn}</span><span>{row.method}</span></div>
        {row.myVolumeFen > 0 && <div className="offline-fees__personal">我的服务业务量 <strong>¥{(row.myVolumeFen / 100).toFixed(2)}</strong></div>}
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
