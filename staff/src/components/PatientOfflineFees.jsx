import React, { useEffect, useState } from 'react'
import SearchableStaffSelect, { personLabel } from './SearchableStaffSelect'
import './PatientOfflineFees.css'
import { staffAPI } from '../api'

function PromoterField({ patientId, previousId }) {
  const [selected, setSelected] = useState(previousId ? '' : 'self')
  const [people, setPeople] = useState(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let current = true
    setError('')
    staffAPI.getFeePromoters(patientId).then(result => { if (current) setPeople(result.data) })
      .catch(err => { if (current) setError(err.message) })
    return () => { current = false }
  }, [patientId, attempt])
  const candidates = previousId ? people || [] : [{ _id: 'self', name: '本人（录入人）' }, ...(people || [])]
  return <div className="offline-fees__search">
    <SearchableStaffSelect label="实际推广人" people={candidates} value={selected} onChange={setSelected}
      getLabel={person => personLabel(person) + (person._id === previousId ? '（当前）' : '')} placeholder="输入推广人姓名搜索"
      emptyMessage={people === null && !error ? '正在加载人员…' : '未找到匹配的推广人'} required />
    <input type="hidden" name="promoterId" value={selected} />
    {error && <span role="alert">{error} <button type="button" onClick={() => setAttempt(n => n + 1)}>重试</button></span>}
  </div>
}

function CorrectPromoter({ patientId, fee, onSaved, onCancel }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit(e) {
    e.preventDefault()
    if (busy) return
    const fields = Object.fromEntries(new FormData(e.currentTarget))
    if (!fields.promoterId || fields.promoterId === fee.promoterId) { setError('请选择与当前归属不同的推广人'); return }
    setBusy(true)
    try {
      const result = await staffAPI.correctFeePromoter(patientId, fee._id, { ...fields, previousId: fee.promoterId })
      onSaved(result.data)
    } catch (err) { setError(err.message) } finally { setBusy(false) }
  }
  return <form className="offline-fees__form" onSubmit={submit}><fieldset disabled={busy} className="offline-fees__fields">
    <PromoterField patientId={patientId} previousId={fee.promoterId} />
    <label>更正原因<input className="form-input" name="reason" required maxLength={300} /></label>
  </fieldset>{error && <p role="alert">{error}</p>}<div className="offline-fees__actions">
    <button className="btn btn-primary btn-sm" disabled={busy}>保存推广归属</button>
    <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={onCancel}>取消</button>
  </div></form>
}

function FeeAmounts({ patientId, fee, onSaved, onCancel }) {
  const [values, setValues] = useState(() => fee.recorderShares.map(row => (row.amountFen / 100).toFixed(2)))
  const [additions, setAdditions] = useState([])
  const [options, setOptions] = useState(null)
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const needsOptions = additions.length > 0
  useEffect(() => {
    if (!needsOptions || options) return
    let active = true
    setLoadError('')
    staffAPI.getFeeAllocationOptions(patientId).then(res => { if (active) setOptions(res.data) })
      .catch(err => { if (active) setLoadError(err.message) })
    return () => { active = false }
  }, [needsOptions, options, patientId, attempt])
  function add(type) {
    setAdditions(previous => [...previous, { key: crypto.randomUUID(), type, id: '', amount: '', quantity: '1', collaboration: '' }])
  }
  function update(key, fields) {
    setAdditions(previous => previous.map(row => row.key === key ? { ...row, ...fields } : row))
  }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const amounts = [...values, ...additions.map(row => row.amount)].map(value => Math.round(Number(value) * 100))
  const difference = fee.amountFen - amounts.reduce((sum, n) => sum + n, 0)
  const changed = additions.length > 0 || amounts.some((n, i) => n !== fee.recorderShares[i].amountFen)
  async function save(event) {
    event.preventDefault()
    if (busy || difference || !changed) return
    const reason = new FormData(event.currentTarget).get('reason')
    setBusy(true)
    try {
      const result = await staffAPI.adjustFeeAmounts(patientId, fee._id, { amounts, reason, revision: fee.handoffRevision,
        additions: additions.map(({ type, id, quantity, collaboration }) => type === 'productUse'
          ? { type, id, quantity: Number(quantity) } : { type, id, collaboration }) })
      onSaved(result.data)
    } catch (err) { setError(err.message) } finally { setBusy(false) }
  }
  return <form onSubmit={save} className="offline-fees__form"><h3>调整分摊金额</h3>
    <fieldset disabled={busy} className="offline-fees__fields">{fee.recorderShares.map((share, i) =>
      <label key={i}>{share.label} · {share.recipient}（元）<input className="form-input" type="number" step="0.01" min="0" max={fee.amountFen / 100} required
        value={values[i]} onChange={e => setValues(values.map((value, j) => j === i ? e.target.value : value))} /></label>)}
    </fieldset>
    <div className="offline-fees__actions"><button type="button" disabled={busy} className="btn btn-secondary btn-sm" onClick={() => add('productUse')}>＋ 产品使用</button>
      <button type="button" disabled={busy} className="btn btn-secondary btn-sm" onClick={() => add('expertCollaboration')}>＋ 专家协同</button></div>
    {needsOptions && !options && (loadError ? <p role="alert">{loadError} <button type="button" onClick={() => setAttempt(n => n + 1)}>重试</button></p> : <p role="status">正在加载产品和专家…</p>)}
    {additions.map(row => {
      const product = row.type === 'productUse'
      return <fieldset key={row.key} disabled={busy} className="offline-fees__fields offline-fees__new-share">
        <legend>{product ? '产品使用' : '专家协同'}</legend>
        <SearchableStaffSelect label={product ? '使用产品' : '协同专家'} required disabled={busy || !options}
          people={(product ? options?.products : options?.experts) || []} value={row.id} onChange={id => update(row.key, { id })}
          getLabel={item => [item.name, product ? item.subtitle : item.title, item.organizationName].filter(Boolean).join(' · ')}
          placeholder={product ? '搜索产品名称' : '搜索专家姓名或机构'} emptyMessage={product ? '暂无匹配产品' : '暂无匹配专家'} />
        {product ? <label>数量<input className="form-input" type="number" min="1" step="1" required value={row.quantity} onChange={e => update(row.key, { quantity: e.target.value })} /></label> :
          <label>协同事项<input className="form-input" maxLength={160} required value={row.collaboration} onChange={e => update(row.key, { collaboration: e.target.value })} /></label>}
        <label>分摊金额（元）<input className="form-input" type="number" min="0.01" step="0.01" max={fee.amountFen / 100} required value={row.amount} onChange={e => update(row.key, { amount: e.target.value })} /></label>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAdditions(previous => previous.filter(item => item.key !== row.key))}>移除此项</button>
      </fieldset>
    })}
    <fieldset disabled={busy} className="offline-fees__fields"><label className="reason-field">调整原因<input className="form-input" name="reason" required maxLength={300} /></label>
    </fieldset>
    <p aria-live="polite">实收 ¥{(fee.amountFen / 100).toFixed(2)} · {difference === 0 ? '已全部分摊' : (difference > 0 ? '待分摊 ¥' : '超出 ¥') + (Math.abs(difference) / 100).toFixed(2)}</p>
    {error && <p role="alert">{error}</p>}
    <div className="offline-fees__actions"><button className="btn btn-primary btn-sm" disabled={busy || difference !== 0 || !changed || additions.some(row => !row.id)}>保存金额调整</button>
      <button className="btn btn-secondary btn-sm" type="button" disabled={busy} onClick={onCancel}>取消</button></div>
  </form>
}

function FeeHandoff({ patientId, fee, index, onCancel, onSaved }) {
  const [people, setPeople] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const share = fee.recorderShares[index]
  useEffect(() => {
    let active = true
    staffAPI.getFeeHandoffCandidates(patientId, fee._id, index)
      .then(result => { if (active) setPeople(result.data) })
      .catch(err => { if (active) setError(err.message) })
    return () => { active = false }
  }, [patientId, fee._id, index])
  async function save(event) {
    event.preventDefault()
    if (busy) return
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    setBusy(true)
    setError('')
    try {
      const result = await staffAPI.handoffOfflineFee(patientId, fee._id, index, {
        toId: fields.toId, reason: fields.reason, amountFen: Math.round(Number(fields.amount) * 100), revision: fee.handoffRevision,
      })
      onSaved(result.data)
    } catch (err) { setError(err.message) } finally { setBusy(false) }
  }
  return <form className="offline-fees__form" onSubmit={save}>
    <p><b>{share.label} · {share.recipient}</b>　可转交 ¥{(share.amountFen / 100).toFixed(2)}</p>
    <fieldset disabled={busy} className="offline-fees__fields">
      <label>接手人<select className="form-input" name="toId" required defaultValue="">
        <option value="">{people === null ? '正在加载…' : people.length ? '请选择接手人' : '暂无其他在岗同岗位员工'}</option>
        {(people || []).map(person => <option key={person._id} value={person._id}>{person.name}</option>)}
      </select></label>
      <label>转交金额（元）<input className="form-input" name="amount" type="number" required step="0.01" min={share.amountFen ? 0.01 : 0} readOnly={share.amountFen === 0} max={share.amountFen / 100} defaultValue={(share.amountFen / 100).toFixed(2)} /></label>
      <label>调整原因<input className="form-input" name="reason" required maxLength={300} /></label>
    </fieldset>
    <p className="offline-fees__metadata">转交部分金额时，余额保留在原归属项。</p>
    {error && <p role="alert">{error}</p>}
    <div className="offline-fees__actions"><button className="btn btn-primary btn-sm" disabled={busy || !people?.length}>保存调整</button>
      <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={onCancel}>取消</button></div>
  </form>
}

function FeeAdjustmentPanel({ patientId, fee, initialMode, onCancel, onSaved }) {
  const [mode, setMode] = useState(initialMode)
  const shares = fee.recorderShares || []
  const [index, setIndex] = useState(() => shares.findIndex(row => row.adjustable))
  const props = { patientId, fee, onCancel, onSaved }
  return <section className="offline-fees__adjust-panel" aria-label="收费归属调整">
    <div className="offline-fees__adjust-tabs" role="group" aria-label="调整项目">
      {[['promotion', '市场推广', true], ['amounts', '分摊金额', Array.isArray(fee.recorderShares)], ['people', '业务归属人员', index >= 0]].map(([key, label, available]) =>
        available && <button key={key} type="button" aria-pressed={key === mode} onClick={() => setMode(key)}>{label}</button>)}
    </div>
    {mode === 'promotion' && <CorrectPromoter {...props} />}
    {mode === 'amounts' && <FeeAmounts {...props} />}
    {mode === 'people' && <>
      <label className="offline-fees__share-picker">选择归属项<select className="form-input" value={index} onChange={e => setIndex(Number(e.target.value))}>
        {shares.map((row, i) => row.adjustable && <option value={i} key={i}>{row.label} · {row.recipient} · ¥{(row.amountFen / 100).toFixed(2)}</option>)}
      </select></label>
      <FeeHandoff key={index} index={index} {...props} />
    </>}
  </section>
}

export default function PatientOfflineFees({ patientId, onTotal }) {
  const [editing, setEditing] = useState(null)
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
  const [searchOpen, setSearchOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const resultsId = 'fee-products-' + submissionId
  const [itemProductId, setItemProductId] = useState('')
  const keywords = query.trim().toLowerCase().split(/\s+/)
  const matches = (products || []).flatMap(product => {
    if (itemProductId && product.id !== itemProductId) return []
    const variants = product.servicePrices?.length ? product.servicePrices : [{ label: '', price: product.price }]
    return variants.map(variant => ({
      product, label: variant.label, price: variant.price,
      title: [product.name, variant.label].filter(Boolean).join(' · '),
    })).filter(option => {
      const text = [option.title, product.subtitle, product.category].join(' ').toLowerCase()
      return itemProductId || keywords.every(word => text.includes(word))
    })
  })
  const selectedProduct = products?.find(product => product.id === itemProductId)
  const selectedPrice = selectedProduct?.servicePrices?.find(row => row.label === specificationLabel)
  function chooseProduct(option) {
    setSpecificationLabel(option?.label || '')
    setItemProductId(option?.product.id || '')
    setListPrice(String(option?.price ?? ''))
    setActual(null)
    if (option) {
      setQuery(option.title)
      setSearchOpen(false)
      setError('')
    }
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
    if (!fields.promoterId) { setError('请从搜索结果中选择推广人'); return }
    if (fields.promoterId === 'self') delete fields.promoterId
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
      {rows && !submissionId && <button className="btn btn-primary btn-sm" onClick={() => { setError(''); setSearchOpen(false); setActiveIndex(0); setQuery(''); setItemProductId(''); setProducts(null); setListPrice(''); setActual(null); setSpecificationLabel(''); setSubmissionId(crypto.randomUUID()) }}>登记线下收费</button>}
    </div>
    <div className="card-body">
      {error && <p role="alert">{error} {!rows && <button onClick={() => { setError(''); setReload(value => value + 1) }}>重试</button>}</p>}
      {submissionId && <form className="offline-fees__form" onSubmit={save}>
        <fieldset disabled={busy} className="offline-fees__fields">
          <div className="offline-fees__search">
            <label>收费项目<input className="form-input" aria-label="搜索收费项目" role="combobox" aria-autocomplete="list"
              aria-expanded={searchOpen} aria-controls={searchOpen ? resultsId : undefined}
              aria-activedescendant={searchOpen && matches[activeIndex] ? resultsId + '-' + activeIndex : undefined}
              type="search" autoComplete="off" required placeholder="搜索商品名称或收费规格" value={query}
              onFocus={() => { setSearchOpen(true); setActiveIndex(0) }} onBlur={() => setSearchOpen(false)}
              onChange={e => {
                if (itemProductId) chooseProduct(null)
                setQuery(e.target.value); setActiveIndex(0); setSearchOpen(true)
              }}
              onKeyDown={e => {
                if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
                if (e.key === 'Escape') { setSearchOpen(false); return }
                if (e.key === 'Enter' && searchOpen) {
                  e.preventDefault()
                  if (matches[activeIndex]) chooseProduct(matches[activeIndex])
                }
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault()
                  const index = searchOpen ? Math.max(0, Math.min(matches.length - 1, activeIndex + (e.key === 'ArrowDown' ? 1 : -1))) : 0
                  setSearchOpen(true); setActiveIndex(index)
                  document.getElementById(resultsId + '-' + index)?.scrollIntoView({ block: 'nearest' })
                }
              }} /></label>
            {searchOpen && <div id={resultsId} className="offline-fees__results" role="listbox" aria-label="匹配商品">
              {matches.map((option, index) => <button type="button" role="option" tabIndex={-1} key={option.product.id + ':' + option.label}
                id={resultsId + '-' + index} aria-selected={index === activeIndex} onMouseDown={e => e.preventDefault()}
                onClick={() => chooseProduct(option)}>{option.title}{option.price != null && <span>¥{option.price}</span>}</button>)}
              {!matches.length && <span role="status">{productError ? '商品加载失败' : !products ? '正在加载商城产品…' : '没有匹配的商城产品'}</span>}
            </div>}
          </div>
          <label>定价（元）<input className="form-input" name="listPrice" type="number" required min="0.01" max="999999999.99" step="0.01" value={listPrice} onChange={e => setListPrice(e.target.value)} /></label>
          <label>实收金额（元）<input className="form-input" name="amount" value={amount} onChange={e => setActual(e.target.value === listPrice ? null : e.target.value)} type="number" required min="0.01" max="999999999.99" step="0.01" /></label>
          <PromoterField patientId={patientId} />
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
        <div className="offline-fees__attribution"><b>推广金额归属</b><span>{personLabel({ name: row.promoterName || row.recorderName || '姓名未记录', role: row.promoterRole })}</span><strong>¥{(row.amountFen / 100).toFixed(2)}</strong>
          {row.promoterId && <button type="button" className="btn btn-secondary btn-sm" aria-expanded={editing?.id === row._id}
            onClick={() => setEditing({ id: row._id, mode: 'promotion' })}>调整收费归属</button>}
        </div>
        {row.recorderShares?.length > 0 ? <div className="offline-fees__split-table"><table>
          <caption><span className="offline-fees__caption-actions">整笔收费归属明细
            <button type="button" className="btn btn-secondary btn-sm" aria-expanded={editing?.id === row._id}
              onClick={() => setEditing({ id: row._id, mode: 'amounts' })}>编辑业务归属</button>
          </span></caption><thead><tr><th>业务归属</th><th>归属人／单位</th><th>比例</th><th>分摊金额</th></tr></thead>
          <tbody>{row.recorderShares.map((share, index) => <tr key={index}><td>{share.label}</td><td>{share.recipient}</td>
            <td>{share.percent.toFixed(2)}%</td><td>¥{(share.amountFen / 100).toFixed(2)}</td></tr>)}</tbody>
        </table></div> : <div className="offline-fees__attribution"><b>业务归属</b>
          {row.attributionLabels?.length ? row.attributionLabels.map(label => <span key={label}>{label}</span>) : '暂无归属记录'}
        </div>}
        {editing?.id === row._id && <FeeAdjustmentPanel key={editing.mode} initialMode={editing.mode} patientId={patientId} fee={row} onCancel={() => setEditing(null)} onSaved={updated => {
          setRows(previous => previous.map(old => old._id === updated._id ? updated : old))
          setEditing(null)
        }} />}
        {!!row.promotionHistory?.length && <details className="offline-fees__detail"><summary>推广更正记录（{row.promotionHistory.length}）</summary>
          {[...row.promotionHistory].reverse().map((log, index) => <p key={index}>{new Date(log.at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })} · {personLabel({ name: log.fromName || '姓名未记录', role: log.fromRole })} → {personLabel({ name: log.toName || '姓名未记录', role: log.toRole })}<br />{log.reason} · 操作人 {log.actorName || '姓名未记录'}</p>)}
        </details>}
        {!!row.handoffs?.length && <details className="offline-fees__detail"><summary>归属调整记录（{row.handoffs.length}）</summary>
          {row.handoffs.map((log, index) => <p key={index}>{new Date(log.at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })} · {log.label} · {log.previousFen != null ? log.toName + ' · ¥' + (log.previousFen / 100).toFixed(2) + ' → ' : log.fromName + ' → ' + log.toName + ' · '}¥{(log.amountFen / 100).toFixed(2)}<br />{log.reason} · 经办人 {log.actorName}</p>)}
        </details>}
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
