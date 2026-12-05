import React, { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import './personFeeRules.css'
import { adminAPI } from '../api'

const label = { display: 'block', fontWeight: 600, marginBottom: 6 }
const round = value => Math.round(Number(value || 0) * 100) / 100
const isSingleConsult = product => product?.fulfillmentType !== 'subscription_service' &&
  (/单次.*(咨询|会诊)|(咨询|会诊).*单次/.test(product?.name || '') ||
    (['expert_consultation','mdt_consultation'].includes(product?.serviceWorkflow?.key) && !/年度|季度|管理包|疗程/.test(product?.name || '')))
const feeOptions = product => [...(product?.servicePrices || []).filter(p=>p.label).map(p=>({key:'price:'+p.label,label:p.label,price:p.price})),
  ...(product?.skus || []).filter(p=>p.active!==false && p.code).map(p=>({key:'sku:'+p.code,label:p.label,price:p.price}))]
const periodLabels = product => [...new Set(feeOptions(product).map(o=>o.label).filter(label=>/半年|半年度|一年|年度|[0-9]+个月/.test(label)))]
const periodDraft = label => {
  const months = /半年|6个月/.test(label) ? [1,2,3,4,5,6] : /一年|年度|12个月/.test(label) ? [1,2,3,4,5,6,9,12] : [1]
  return {budget:'',nodes:months.map(m=>({label:m===1?'首评':'第'+m+'月复评',percent:''}))}
}
function ServiceFee({rule, single}) {
  if (!rule.nodePlan) return Number(rule.fulfillerRate) > 0 ? rule.fulfillerRate+'%' : '—'
  if (rule.nodePlan.periodPlans?.length) return <dl className="fee-spec-breakdown">{rule.nodePlan.periodPlans.map(p=><div key={p.label}>
    <dt>{p.label} · {p.nodes.length} 个节点</dt><dd>¥{(p.budgetCents/100).toFixed(2)}</dd></div>)}</dl>
  if (rule.nodePlan.specFees?.length) return <dl className="fee-spec-breakdown" aria-label="各规格业务服务费">
    {rule.nodePlan.specFees.map(f=><div key={f.key}><dt>{f.label}</dt><dd>¥{(f.amountCents/100).toFixed(2)}</dd></div>)}
  </dl>
  const amount = '¥'+(rule.nodePlan.budgetCents/100).toFixed(2)
  return single ? amount+'/次' : amount+' · '+rule.nodePlan.nodes.length+' 个节点'
}
function StaffRuleSummary({rule, single}) {
  return <article className="fee-rule-summary">
    <header><strong>版本 v{rule.version}</strong>
      {rule.effectiveFrom && <span>{rule.effectiveFrom.slice(0,10)}{rule.effectiveUntil ? ' 至 '+rule.effectiveUntil.slice(0,10) : ' 起生效'}</span>}
    </header>
    <div className="fee-rule-columns">
      <section><h4>业绩推广费</h4><strong>{Number(rule.referrerRate)>0 ? rule.referrerRate+'%' : '未设置'}</strong></section>
      <section><h4>业务服务费</h4><ServiceFee rule={rule} single={single}/></section>
    </div>
  </article>
}
const pageSize = 10
const lineName = { consumer365: '365会员', annualAdvisor: '年度顾问', premiumAdvisor: '高端顾问',
  weightManagement: '体重管理', chronicManagement: '慢病管理', medicalAssist: '单次就医',
  oneStopMedical: '一站式就医', assessment: '评估', psychology: '心理咨询', rehabilitation: '运动复健',
  testing: '检测', supplements: '营养素补充', medical: '就医板块', nutrition: '营养板块',
  annual: '年度管理板块', consultation: '咨询板块' }

const roleName = { specialist:'专家', psychologist:'心理咨询师', rehabSpecialist:'运动复健师', familyDoctor:'健康顾问', healthManager:'健管专员', medicalAssistant:'就医专员', nutritionist:'营养师', healthPlanner:'健康规划师', superadmin:'超级管理员' }
const isExpert = row => row.role === 'specialist' || !!row.expertNames?.length
const displayRole = row => roleName[row.role] || row.role
export default function PersonCommissionRulesPage({serviceMode = false}) {
  const [expertOnly, setExpertOnly] = useState(serviceMode)
  const [unavailable, setUnavailable] = useState([])
  const [searchParams] = useSearchParams()
  const [tab, setTab] = useState(searchParams.get('tab') === 'partner' ? 'partner' : 'staff')
  const [staff, setStaff] = useState([])
  const [partners, setPartners] = useState([])
  const [products, setProducts] = useState([])
  const [packages, setPackages] = useState([])
  const [allProducts, setAllProducts] = useState([])
  const [allPackages, setAllPackages] = useState([])
  const [staffRules, setStaffRules] = useState([])
  const [serviceThresholds, setServiceThresholds] = useState([])
  const [thresholdYuan, setThresholdYuan] = useState('0')
  const [monthlyVolume, setMonthlyVolume] = useState(null)
  const [partnerRules, setPartnerRules] = useState([])
  const [personId, setPersonId] = useState(searchParams.get('tab') === 'partner' ? searchParams.get('partnerId') || '' : '')
  const [personSearch, setPersonSearch] = useState('')
  const [category, setCategory] = useState('')
  const [selected, setSelected] = useState([])
  const [search, setSearch] = useState('')
  const [referrerRate, setReferrerRate] = useState('0')
  const [repeatRate, setRepeatRate] = useState('0')
  const [promotionEnabled,setPromotionEnabled]=useState(false), [serviceEnabled,setServiceEnabled]=useState(false)
  const [bySpec,setBySpec] = useState(false)
  const [specAmounts,setSpecAmounts] = useState({})
  const [fixed, setFixed] = useState(false)
  const [commonBudget,setCommonBudget] = useState('')
  const [commonNodes,setCommonNodes] = useState([])
  const [period,setPeriod] = useState('')
  const [periodDrafts,setPeriodDrafts] = useState({})
  const draft = period ? periodDrafts[period] || periodDraft(period) : null
  const budget = draft ? draft.budget : commonBudget
  const nodes = draft ? draft.nodes : commonNodes
  const editPeriod = change => setPeriodDrafts(prev=>({...prev,[period]:{...(prev[period] || periodDraft(period)),...change}}))
  const setBudget = value => period ? editPeriod({budget:value}) : setCommonBudget(value)
  const setNodes = value => period ? editPeriod({nodes:value}) : setCommonNodes(value)
  const [fulfillerRate, setFulfillerRate] = useState('0')
  const [kind, setKind] = useState('first')
  const [renewal2, setRenewal2] = useState('10')
  const [renewal35, setRenewal35] = useState('5')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [rowEdit, setRowEdit] = useState(null)
  const [promotionPage, setPromotionPage] = useState(1)
  const [peoplePage, setPeoplePage] = useState(1)
  const [configuredSearch, setConfiguredSearch] = useState('')
  const [loading, setLoading] = useState(true)

  const load = async () => {
    const [employees, partnerRows, productRows, packageRows, allPackageRows, employeeRules, externalRules, thresholds] = await Promise.all([
      adminAPI.feeRecipients(), adminAPI.marketPartners(), adminAPI.products(),
      adminAPI.marketPartnerEligiblePackages(), adminAPI.servicePackages(), adminAPI.staffCommissionRules(),
      adminAPI.partnerPersonCommissionRules(),
      adminAPI.staffServiceThresholds(),
    ])
    setUnavailable(employees.unavailable || [])
    setStaff((employees.data || []).filter(row => row.staffStatus === 'active'))
    setPartners((partnerRows.data || []).filter(row => row.status !== 'closed'))
    setAllProducts(productRows.data || [])
    setProducts((productRows.data || []).filter(row => row.status === 'on'))
    setPackages(packageRows.data || [])
    setAllPackages(allPackageRows.data || [])
    setStaffRules(employeeRules.data || [])
    setServiceThresholds(thresholds.data || [])
    setPartnerRules(externalRules.data || [])
  }
  useEffect(() => { load().catch(error => setMessage(error.message)).finally(() => setLoading(false)) }, [])
  useEffect(() => {
    if (tab !== 'staff' || !personId) { setMonthlyVolume(null); return }
    let cancelled = false
    adminAPI.staffServiceVolume(personId).then(response => {
      if (!cancelled) setMonthlyVolume(response.data)
    }).catch(error => { if (!cancelled) setMessage(error.message) })
    return () => { cancelled = true }
  }, [tab, personId])

  const people = tab === 'staff' ? (expertOnly ? staff.filter(isExpert) : staff) : partners
  const person = people.find(row => String(row._id) === personId)
  const matchingPeople = people.filter(row => {
    const keyword = personSearch.trim().toLowerCase()
    return !keyword || `${row.name || ''} ${row.username || ''} ${row.phone || ''} ${displayRole(row)} ${(row.expertNames || []).join(' ')} ${lineName[row.segment || row.productLine] || row.segment || row.productLine || ''}`
      .toLowerCase().includes(keyword)
  })
  const availableCategories = useMemo(() => {
    const names = [...new Set(products.map(row => row.category).filter(Boolean))].sort()
    if (packages.length) names.unshift('365会员')
    return names
  }, [products, packages])
  const [categoryFilter, setCategoryFilter] = useState('')
  const allowedCategories = availableCategories.filter(name => tab === 'staff' || person?.segment ||
    (person?.productLine === 'consumer365' ? name === '365会员' : name !== '365会员'))
  const catalog = [...products.filter(p=>p.category && p.category !== '365会员'), ...packages.map(p=>({...p,category:'365会员'}))]
  const visibleItems = catalog.filter(p => allowedCategories.includes(p.category) && (!categoryFilter || p.category === categoryFilter) &&
    (p.name+' '+p.category).toLowerCase().includes(search.trim().toLowerCase()))
  const productId = selected[0]
  const specs = feeOptions(allProducts.find(row=>String(row._id)===productId))
  const periods = periodLabels(allProducts.find(p=>String(p._id)===productId))
  const singleConsult = isSingleConsult(allProducts.find(row=>String(row._id)===productId))
  const activeStaff = staffRules.find(row => String(row.staffId) === personId && row.category === category
    && row.productIds?.some(id => String(id) === productId) && !row.effectiveUntil)
  const activePartner = partnerRules.find(row => String(row.partnerId) === personId && row.category === category
    && String(row.productId) === productId && row.status === 'active' && !row.effectiveUntil)
  const latestRulesFor = id => {
    if (!id) return []
    const now = new Date()
    const rows = tab === 'staff'
      ? staffRules.filter(rule => String(rule.staffId) === id
        && (!rule.effectiveUntil || new Date(rule.effectiveUntil) > now)
        && new Date(rule.effectiveFrom) <= now)
        .flatMap(rule => (rule.productIds || []).map(id => ({ rule, id: String(id) })))
      : partnerRules.filter(rule => String(rule.partnerId) === id && rule.status === 'active'
        && (!rule.effectiveUntil || new Date(rule.effectiveUntil) > now)
        && new Date(rule.effectiveFrom) <= now)
        .map(rule => ({ rule, id: String(rule.productId) }))
    const latest = new Map()
    for (const item of rows) {
      const previous = latest.get(item.id)
      if (!previous || new Date(item.rule.effectiveFrom) > new Date(previous.rule.effectiveFrom)
        || (item.rule.version > previous.rule.version && item.rule.effectiveFrom === previous.rule.effectiveFrom))
        latest.set(item.id, item)
    }
    return [...latest.values()]
  }
  const configuredProducts = useMemo(() => latestRulesFor(personId).filter(item => tab === 'staff' ? Number(item.rule.referrerRate) > 0 || Number(item.rule.fulfillerRate) > 0 || item.rule.nodePlan
      : !item.rule.disabled && (Number(item.rule.firstBasisPoints) > 0 || Number(item.rule.repeatBasisPoints) > 0
        || (item.rule.renewalBasisPoints || []).some(year => year.basisPoints > 0)))
      .map(item => {
      const catalog = [...allProducts, ...allPackages].find(row => String(row._id) === item.id)
      const onSale = allProducts.some(row => String(row._id) === item.id && row.status === 'on')
        || packages.some(row => String(row._id) === item.id)
      return { ...item, name: catalog?.name || `已移除产品（${item.id}）`, onSale,
        singleConsult:isSingleConsult(catalog), category: item.rule.category || catalog?.category || '未分类' }
    }).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')),
  [personId, tab, staffRules, partnerRules, allProducts, allPackages, packages])
  const configuredPeople = useMemo(() => people.map(row => {
    const latest = latestRulesFor(String(row._id))
    const promotionCount = latest.filter(item => tab === 'staff' ? Number(item.rule.referrerRate) > 0
      : !item.rule.disabled && (Number(item.rule.firstBasisPoints) > 0 || Number(item.rule.repeatBasisPoints) > 0
        || (item.rule.renewalBasisPoints || []).some(year => year.basisPoints > 0))).length
    const serviceCount = tab === 'staff' ? latest.filter(item => (Number(item.rule.fulfillerRate) > 0 || item.rule.nodePlan)).length : 0
    const hasThreshold = tab === 'staff' && serviceThresholds.some(rule => String(rule.staffId) === String(row._id)
      && !rule.effectiveUntil)
    return { ...row, promotionCount, serviceCount, hasThreshold }
  }).filter(row => row.promotionCount || row.serviceCount || row.hasThreshold)
    .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'zh-CN')),
  [people, tab, staffRules, partnerRules, serviceThresholds])
  const matchedConfiguredPeople = configuredPeople.filter(row => `${row.name || ''} ${row.username || ''} ${row.phone || ''}`
    .toLowerCase().includes(configuredSearch.trim().toLowerCase()))
  const peoplePageCount = Math.max(1, Math.ceil(matchedConfiguredPeople.length / pageSize))
  const visiblePeoplePage = Math.min(peoplePage, peoplePageCount)
  const promotionPageCount = Math.max(1, Math.ceil(configuredProducts.length / pageSize))
  const visiblePromotionPage = Math.min(promotionPage, promotionPageCount)
  const pagedPromotionRows = configuredProducts.slice((visiblePromotionPage - 1) * pageSize, visiblePromotionPage * pageSize)

  const loadExisting = (id, nextCategory, nextProductId, nextTab = tab) => {
    const row = nextTab === 'staff'
      ? staffRules.find(item => String(item.staffId) === id && item.category === nextCategory
        && item.productIds?.some(product => String(product) === nextProductId) && !item.effectiveUntil)
      : partnerRules.find(item => String(item.partnerId) === id && item.category === nextCategory
        && String(item.productId) === nextProductId && item.status === 'active' && !item.effectiveUntil)
    setSelected(nextProductId ? [nextProductId] : [])
    setReferrerRate(nextTab === 'staff' ? String(row?.referrerRate ?? 0)
      : String((row?.firstBasisPoints || 0) / 100))
    setRepeatRate(String((row?.repeatBasisPoints ?? row?.firstBasisPoints ?? 0) / 100))
    setPromotionEnabled(Number(row?.referrerRate || 0)>0);setServiceEnabled((serviceMode && !row) || !!row?.nodePlan || Number(row?.fulfillerRate || 0)>0)
    const product = allProducts.find(p=>String(p._id)===nextProductId)
    const options = feeOptions(product)
    const saved = row?.nodePlan?.specFees || []
    const savedPeriods = row?.nodePlan?.periodPlans || []
    const choices = periodLabels(product)
    setPeriod(savedPeriods[0]?.label || (!row && choices[0]) || '')
    setPeriodDrafts(Object.fromEntries(savedPeriods.map(p=>[p.label,{budget:String(p.budgetCents/100),nodes:p.nodes.map(n=>({label:n.label,percent:n.bps/100}))}])))
    setBySpec(!savedPeriods.length && (!choices.length || !!saved.length) && !!options.length && (!!saved.length || !row?.nodePlan || isSingleConsult(product)))
    setSpecAmounts(Object.fromEntries(options.map(o=>{
      const fee = saved.find(f=>f.key===o.key)
      const amount = fee?.amountCents ?? (!saved.length && isSingleConsult(product) ? row?.nodePlan?.budgetCents : undefined)
      return [o.key,amount == null ? '' : String(amount/100)]
    })))
    setFixed(Boolean(row?.nodePlan) || (!Number(row?.fulfillerRate) && (options.length>0 || serviceMode || isSingleConsult(product))))
    setCommonBudget(row?.nodePlan?.budgetCents ? String(row.nodePlan.budgetCents/100) : '')
    setCommonNodes(row?.nodePlan?.nodes?.map(n => ({label:n.label,percent:n.bps/100})) || [{label:'完成服务',percent:100}])
    setFulfillerRate(nextTab === 'staff' ? String(row?.fulfillerRate ?? 0) : '0')
    setKind(row?.kind || 'first')
    const renewal = Object.fromEntries((row?.renewalBasisPoints || []).map(item => [item.year, item.basisPoints / 100]))
    setRenewal2(String(renewal[2] ?? 10))
    setRenewal35(String(renewal[3] ?? 5))
  }
  const changePerson = id => {
    setPersonId(id); setCategoryFilter(''); setCategory(''); setSelected([]); setSearch(''); setMessage(''); setRowEdit(null)
    setPromotionPage(1)
    const current = serviceThresholds.find(row => String(row.staffId) === id && !row.effectiveUntil)
    setThresholdYuan(String((current?.thresholdCents || 0) / 100))
  }
  const changeTab = value => {
    setTab(value); setCategoryFilter(''); setPersonId(''); setPersonSearch(''); setCategory(''); setSelected([]); setSearch(''); setMessage(''); setRowEdit(null)
    setPromotionPage(1); setPeoplePage(1); setConfiguredSearch('')
    setThresholdYuan('0')
  }
  const saveThreshold = async () => {
    if (!personId || !Number.isFinite(Number(thresholdYuan)) || Number(thresholdYuan) < 0) {
      setMessage('请选择员工并填写有效的月度基础服务业务量'); return
    }
    setBusy(true); setMessage('')
    try {
      await adminAPI.saveStaffServiceThreshold({ staffId: personId, thresholdYuan: Number(thresholdYuan) })
      await load(); setMonthlyVolume((await adminAPI.staffServiceVolume(personId)).data)
      setMessage('月度门槛已保存，新完成的服务按新版规则核算')
    } catch (error) { setMessage(error.message || '保存门槛失败') }
    finally { setBusy(false) }
  }
  const chooseProduct = row => { setCategory(row.category); loadExisting(personId, row.category, String(row._id)); setMessage('') }
  const save = async () => {
    if (!personId || !category || selected.length !== 1) { setMessage('请选择人员、类别和一个产品'); return }
    if (tab==='staff' && ((promotionEnabled && Number(referrerRate)<=0) || (serviceEnabled && !fixed && Number(fulfillerRate)<=0))) {setMessage('已启用的费用项目须填写正数比例');return}
    if ([referrerRate, ...(tab === 'staff' ? [fulfillerRate] : kind === 'annual' ? [renewal2, renewal35]
      : kind === 'every' ? [repeatRate] : [])]
      .some(value => !Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > 100)) {
      setMessage('比例须为 0–100%'); return
    }
    const periodPlans = Object.entries(periodDrafts).filter(([,draft])=>draft.budget!=='' || draft.nodes.some(n=>n.percent!=='')).map(([label,draft])=>({
      label,budgetCents:Math.round(Number(draft.budget)*100),nodes:draft.nodes.map(n=>({label:n.label,bps:Math.round(Number(n.percent)*100)}))
    }))
    if (serviceEnabled && fixed && !bySpec && period && !periodPlans.length) {setMessage('请填写所选周期的服务费和节点占比');return}
    const specFees = specs.filter(o=>specAmounts[o.key]?.trim()).map(o=>({key:o.key,amountCents:Math.round(Number(specAmounts[o.key])*100)}))
    if (serviceEnabled && fixed && bySpec && (!specFees.length || specFees.some(f=>!Number.isSafeInteger(f.amountCents) || f.amountCents<1))) {
      setMessage('请至少填写一个规格的服务费，金额须大于零');return
    }
    setBusy(true); setMessage('')
    try {
      if (tab === 'staff') await adminAPI.saveStaffCommissionRule({ staffId: personId, category,
        productIds: selected, referrerRate: promotionEnabled ? Number(referrerRate) : 0, fulfillerRate: serviceEnabled && !fixed ? Number(fulfillerRate) : 0, nodePlan:serviceEnabled && fixed ? {role:expertOnly ? 'specialist' : activeStaff?.nodePlan?.role || person?.role,...(bySpec ? {specFees} : period ? {periodPlans} : {budgetCents:Math.round(Number(budget)*100), nodes:singleConsult ? [{label:'完成服务',bps:10000}] : nodes.map(n=>({label:n.label,bps:Math.round(Number(n.percent)*100)}))})} : null })
      else await adminAPI.savePartnerPersonCommissionRule({ partnerId: personId,
        productLine: person.productLine, category, productIds: selected, kind,
        firstPercent: Number(referrerRate), repeatPercent: kind === 'every' ? Number(repeatRate) : undefined,
        renewals: kind === 'annual'
          ? [{ year: 2, percent: Number(renewal2) }, ...[3, 4, 5].map(year => ({ year, percent: Number(renewal35) }))] : [] })
      await load(); setMessage('规则已保存，该产品的新订单按新版计算；其他产品设置不变')
    } catch (error) { setMessage(error.message || '保存失败') }
    finally { setBusy(false) }
  }
  const preview = round(1000 * Number(referrerRate || 0) / 100)
  const editPromotion = item => setRowEdit({ id: item.id, rate: String(tab === 'staff'
    ? item.rule.referrerRate : item.rule.firstBasisPoints / 100),
    repeatRate: String((item.rule.repeatBasisPoints ?? item.rule.firstBasisPoints ?? 0) / 100),
    serviceRate: String(item.rule.fulfillerRate ?? 0), kind: item.rule.kind || 'first',
    renewals: Object.fromEntries((item.rule.renewalBasisPoints || []).map(year =>
      [year.year, String(year.basisPoints / 100)])) })
  const savePromotionRow = async item => {
    const rate = Number(rowEdit?.rate)
    const years = Object.entries(rowEdit?.renewals || {}).map(([year, percent]) =>
      ({ year: Number(year), percent: Number(percent) }))
    if (!Number.isFinite(rate) || rate < 0 || rate > 100
      || (rowEdit?.kind === 'every' && (!Number.isFinite(Number(rowEdit.repeatRate))
        || Number(rowEdit.repeatRate) < 0 || Number(rowEdit.repeatRate) > 100))
      || years.some(year => !Number.isFinite(year.percent) || year.percent < 0 || year.percent > 100)) {
      setMessage('比例须为 0–100%'); return
    }
    setBusy(true); setMessage('')
    try {
      if (tab === 'staff') await adminAPI.saveStaffCommissionRule({ staffId: personId,
        category: item.category, productIds: [item.id], referrerRate: rate,
        fulfillerRate: item.rule.fulfillerRate, nodePlan:item.rule.nodePlan })
      else await adminAPI.savePartnerPersonCommissionRule({ partnerId: personId,
        productLine: person.productLine, category: item.category, productIds: [item.id],
         kind: rowEdit.kind, firstPercent: rate,
         repeatPercent: rowEdit.kind === 'every' ? Number(rowEdit.repeatRate) : undefined,
         renewals: rowEdit.kind === 'annual' ? years : [] })
      await load(); setRowEdit(null)
      setMessage('推广佣金已更新，新订单按新版规则计算')
    } catch (error) { setMessage(error.message || '保存失败') }
    finally { setBusy(false) }
  }
  const removePromotionRow = async item => {
    if (!window.confirm(`移除 ${item.name} 的推广佣金？历史订单仍保留原规则。`)) return
    setBusy(true); setMessage('')
    try {
      if (tab === 'staff') await adminAPI.removeStaffPromotionRule(item.rule._id, item.id)
      else await adminAPI.removePartnerPromotionRule(item.rule._id)
      await load(); setRowEdit(null)
      setMessage('推广佣金已移除，新订单不再计提；历史订单保留原规则')
    } catch (error) { setMessage(error.message || '移除失败') }
    finally { setBusy(false) }
  }

  const historyRows = (tab === 'staff' ? staffRules.filter(row => String(row.staffId) === personId && row.category === category
          && row.productIds?.some(id => String(id) === productId) && row.effectiveUntil)
          : partnerRules.filter(row => String(row.partnerId) === personId && row.category === category
            && String(row.productId) === productId && row.effectiveUntil))

  return <div className="page fee-rules-page">
    <div className="page-header"><div><div className="page-title">{serviceMode ? '服务费规则' : '佣金规则'}</div>
      <div className="page-subtitle">按人员和产品管理推广费与服务费</div></div></div>
    <div className="fee-panel"><h2>选择人员</h2>
      <div className="fee-person-tabs">
        <button className={tab === 'staff' && !expertOnly ? 'btn btn-primary' : 'btn btn-ghost'} onClick={() => {setExpertOnly(false);changeTab('staff')}}>员工</button>
        <button className={tab==='staff' && expertOnly ? 'btn btn-primary' : 'btn btn-ghost'} onClick={()=>{setExpertOnly(true);changeTab('staff')}}>专家</button>
        {!serviceMode && <button className={tab === 'partner' ? 'btn btn-primary' : 'btn btn-ghost'} onClick={() => changeTab('partner')}>市场合伙人</button>}
        {tab === 'partner' && <Link className="btn btn-ghost" to="/market-partners">合伙人档案与团队</Link>}
      </div>
      <section className="fee-picker">
        <label htmlFor="fee-person-search">{expertOnly && tab==='staff'?'搜索专家':'搜索人员'}</label>
        <input id="fee-person-search" type="search" className="form-input" value={personSearch} placeholder="输入姓名、账号或手机号" onChange={e=>setPersonSearch(e.target.value)} />
        <div className="fee-picker-results">
          {matchingPeople.map(row=><button className="fee-person" type="button" key={row._id} aria-pressed={personId===String(row._id)} onClick={()=>changePerson(String(row._id))}>
            <strong>{row.name}</strong><small>{tab==='staff' ? [displayRole(row),...(row.expertNames || []).filter(n=>n!==row.name)].join(' · ') : '市场合伙人'}</small></button>)}
          {tab==='staff' && expertOnly && unavailable.filter(r=>r.name.includes(personSearch.trim())).map(r=><button key={r._id} className="fee-person" disabled><strong>{r.name}</strong><small>待关联在职账号</small></button>)}
        </div>
        {loading ? <p>正在读取人员…</p> : !matchingPeople.length && !(tab==='staff' && expertOnly && unavailable.some(r=>r.name.includes(personSearch.trim()))) && <p>没有匹配人员，请调整搜索条件。</p>}
      </section>
      {message && !person && <p role="status">{message}</p>}
      {configuredPeople.length>0 && <details className="fee-configured"><summary>已配置规则的人员（{configuredPeople.length}）</summary>
      <input className="form-input" type="search" aria-label="搜索已设置人员" placeholder="搜索姓名、账号或手机号"
        value={configuredSearch} onChange={event => { setConfiguredSearch(event.target.value); setPeoplePage(1) }}
        style={{ maxWidth: 360, marginBottom: 12 }} />
      <div style={{ overflowX: 'auto' }}><table className="table"><thead><tr><th>人员</th><th>推广产品</th>
        {tab === 'staff' && <><th>服务费产品</th><th>月度门槛</th></>}<th>操作</th></tr></thead><tbody>
        {matchedConfiguredPeople.slice((visiblePeoplePage - 1) * pageSize, visiblePeoplePage * pageSize).map(row =>
          <tr key={row._id}><td>{row.name}{tab === 'staff' ? ` · ${displayRole(row)}` : ''}</td><td>{row.promotionCount} 项</td>
            {tab === 'staff' && <><td>{row.serviceCount} 项</td><td>{row.hasThreshold ? '已设置' : '未设置'}</td></>}
            <td><button className="btn btn-sm" onClick={() => changePerson(String(row._id))}>查看并编辑</button></td></tr>)}
      </tbody></table></div>
      {!matchedConfiguredPeople.length && <p>暂无匹配的已设置人员。</p>}
      {matchedConfiguredPeople.length > pageSize && <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 12 }}>
        <button className="btn btn-sm" disabled={visiblePeoplePage === 1} onClick={() => setPeoplePage(visiblePeoplePage - 1)}>上一页</button>
        <span>第 {visiblePeoplePage} / {peoplePageCount} 页，每页最多 10 人</span>
        <button className="btn btn-sm" disabled={visiblePeoplePage === peoplePageCount} onClick={() => setPeoplePage(visiblePeoplePage + 1)}>下一页</button>
      </div>}
      </details>}
    </div>
    {person && configuredProducts.length > 0 && <section className="fee-panel fee-products-summary"><h3>{person.name} · 已配置产品（{configuredProducts.length}）</h3>
      {person && <><div style={{ overflowX: 'auto' }}><table className="table"><thead><tr>
        <th>产品／服务包</th><th>类别</th><th>推广佣金</th>{tab === 'staff' && <th>业务服务费</th>}<th>销售状态</th><th>操作</th>
      </tr></thead><tbody>{pagedPromotionRows.map(item => <tr key={item.id}>
        <td>{item.name}</td><td>{item.category}</td>
        <td>{tab === 'staff' ? `${item.rule.referrerRate}%` : item.rule.kind === 'annual'
          ? `首年 ${item.rule.firstBasisPoints / 100}%${(item.rule.renewalBasisPoints || []).length
            ? `；${item.rule.renewalBasisPoints.map(year => `第${year.year}年 ${year.basisPoints / 100}%`).join('；')}` : ''}`
          : item.rule.kind === 'every'
            ? `首次 ${item.rule.firstBasisPoints / 100}%；再次推荐 ${(item.rule.repeatBasisPoints ?? item.rule.firstBasisPoints) / 100}% · 逐笔确认`
            : `${item.rule.firstBasisPoints / 100}% · 仅首次`}</td>
        {tab === 'staff' && <td><ServiceFee rule={item.rule} single={item.singleConsult}/></td>}
        <td>{item.onSale ? '在售' : '已下架／不可售'}</td>
        <td>{tab === 'staff' ? <button className="btn btn-sm" disabled={busy || !item.onSale} onClick={()=>{
          setCategory(item.category);loadExisting(personId,item.category,item.id)
          requestAnimationFrame(()=>document.querySelector('.fee-current-product')?.scrollIntoView({block:'start'}))
        }}>编辑规则</button> : <button className="btn btn-sm" disabled={busy || !item.onSale} onClick={() => editPromotion(item)}>直接编辑</button>}{' '}
          {(tab === 'partner' || Number(item.rule.referrerRate)>0) && <button className="btn btn-sm" disabled={busy} onClick={() => removePromotionRow(item)}>移除推广佣金</button>}</td>
      </tr>).flatMap((entry, index) => {
        const item = pagedPromotionRows[index]
        if (rowEdit?.id !== item.id) return [entry]
        return [entry, <tr key={`${item.id}:edit`}><td colSpan="5"><div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          {tab === 'partner' && <label>计佣方式 <select className="form-input" value={rowEdit.kind}
            onChange={event => setRowEdit({ ...rowEdit, kind: event.target.value,
              renewals: event.target.value === 'annual' && !Object.keys(rowEdit.renewals).length
                ? { 2: '10', 3: '5', 4: '5', 5: '5' } : rowEdit.renewals })}>
            <option value="first">仅首次</option><option value="annual">年度首续</option><option value="every">每次（本单须有推荐码）</option>
          </select></label>}
          <label>{tab === 'partner' && rowEdit.kind === 'every' ? '首次推荐比例 %' : '推广比例 %'} <input className="form-input" type="number" min="0" max="100" step="0.01"
            value={rowEdit.rate} onChange={event => setRowEdit({ ...rowEdit, rate: event.target.value,
              repeatRate: rowEdit.repeatRate === rowEdit.rate ? event.target.value : rowEdit.repeatRate })}
            style={{ maxWidth: 130 }} /></label>
          {tab === 'partner' && rowEdit.kind === 'every' && <label>再次推荐比例 % <input className="form-input"
            type="number" min="0" max="100" step="0.01" value={rowEdit.repeatRate}
            onChange={event => setRowEdit({ ...rowEdit, repeatRate: event.target.value })}
            style={{ maxWidth: 130 }} /></label>}
          {tab === 'partner' && rowEdit.kind === 'annual' && Object.entries(rowEdit.renewals)
            .sort(([a], [b]) => Number(a) - Number(b)).map(([year, percent]) =>
              <label key={year}>第 {year} 年 % <input className="form-input" type="number" min="0" max="100" step="0.01"
                value={percent} onChange={event => setRowEdit({ ...rowEdit,
                  renewals: { ...rowEdit.renewals, [year]: event.target.value } })} style={{ maxWidth: 110 }} /></label>)}
          <button className="btn btn-primary" disabled={busy} onClick={() => savePromotionRow(item)}>保存新版</button>
          <button className="btn btn-ghost" onClick={() => setRowEdit(null)}>取消</button>
        </div></td></tr>]
      })}</tbody></table></div>
        {!configuredProducts.length && <p>该人员当前没有生效且比例大于 0 的推广佣金产品。</p>}
        {configuredProducts.length > pageSize && <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 12 }}>
          <button className="btn btn-sm" disabled={visiblePromotionPage === 1} onClick={() => { setPromotionPage(visiblePromotionPage - 1); setRowEdit(null) }}>上一页</button>
          <span>第 {visiblePromotionPage} / {promotionPageCount} 页，每页最多 10 项</span>
          <button className="btn btn-sm" disabled={visiblePromotionPage === promotionPageCount} onClick={() => { setPromotionPage(visiblePromotionPage + 1); setRowEdit(null) }}>下一页</button>
        </div>}</>}
    </section>}
    {person && <div className="fee-panel" id="fee-editor"><h3>{person.name} · 产品规则设置</h3>
      {loading ? <p>加载中...</p> : <>
        <section className="fee-catalog"><h4>可选产品（{visibleItems.length}）</h4>
          <div className="fee-catalog-tools"><label>搜索产品<input className="form-input" type="search" placeholder="搜索产品、服务包或类别" value={search} onChange={e=>setSearch(e.target.value)} /></label>
            <label>筛选类别<select className="form-input" value={categoryFilter} onChange={e=>setCategoryFilter(e.target.value)}><option value="">全部类别</option>{allowedCategories.map(name=><option key={name}>{name}</option>)}</select></label></div>
          <div className="fee-catalog-list" role="group" aria-label="可选产品">{visibleItems.map(row=><button type="button" key={row._id}
            aria-pressed={productId===String(row._id)} onClick={()=>chooseProduct(row)}><span>{row.name}</span><small>{row.category}{feeOptions(row).length>0 && ` · ${feeOptions(row).length} 个收费规格`}</small></button>)}</div>
          {!visibleItems.length && <p role="status">没有匹配的在售产品，请调整关键词或类别。</p>}
        </section>
        {tab === 'staff' && !serviceMode && personId && <details className="fee-threshold"><summary>人员业务量门槛（月度 / 季度）</summary>
          <p style={{ color: '#667a6d' }}>所有产品、所有类别的已完成服务业务量合并计算，每名员工只设一个月度门槛，季度门槛为月度的 3 倍。单月超额须抵扣季度内其他月份的不足；季度最终可计提业务量不超过季度合计超额。季度结束且订单支付满 30 天后才可审核发放。设置 0 表示不设门槛。</p>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span>每月 ¥</span><input className="form-input" type="number" min="0" step="0.01"
              aria-label="员工月度基础服务业务量" value={thresholdYuan}
              onChange={event => setThresholdYuan(event.target.value)} style={{ maxWidth: 170 }} />
            <button className="btn btn-primary" disabled={busy} onClick={saveThreshold}>保存员工门槛</button>
            <span>当前 v{serviceThresholds.find(row => String(row.staffId) === personId && !row.effectiveUntil)?.version || '—'}</span>
          </div>
          {monthlyVolume && <div className="fee-volume">{[
            ['本月 '+(monthlyVolume.month || ''), monthlyVolume.volumeCents, monthlyVolume.thresholdCents, monthlyVolume.excessCents],
            ['本季度（预估）', monthlyVolume.quarterVolumeCents, monthlyVolume.quarterThresholdCents, monthlyVolume.quarterExcessCents]
          ].map(([period, volume, threshold, excess])=><section key={period}><h4>{period}</h4><dl>{[['完成业务量',volume],['门槛',threshold],['净超出',excess]].map(([name,value])=><div key={name}><dt>{name}</dt><dd>{value == null ? '—' : '¥'+(value/100).toFixed(2)}</dd></div>)}</dl></section>)}</div>}
        </details>}
        {productId && <><h4 className="fee-current-product">{catalog.find(p=>String(p._id)===productId)?.name || category} · 费用设置</h4>
          <div className="fee-options"><section className="fee-option">
            {tab === 'staff' ? <label className="fee-toggle"><input type="checkbox" checked={promotionEnabled} onChange={e=>setPromotionEnabled(e.target.checked)} />业绩推广费</label> : <h4>推广佣金</h4>}
            <div className="fee-rate-fields">
            {tab === 'partner' && <div><label style={label}>计佣方式</label><select className="form-input" value={kind} onChange={event => setKind(event.target.value)}>
              <option value="first">仅首次</option><option value="annual">年度首续</option><option value="every">每次（本单须有推荐码）</option></select></div>}

            {(tab==='partner'||promotionEnabled)&&<div><label style={label}>{tab === 'partner' && kind === 'annual' ? '首年推广比例 %'
              : tab === 'partner' && kind === 'every' ? '首次推荐比例 %' : '推广比例 %'}</label>
              <input className="form-input" type="number" min="0" max="100" step="0.01" value={referrerRate}
                onChange={event => { if (kind === 'every' && repeatRate === referrerRate) setRepeatRate(event.target.value)
                  setReferrerRate(event.target.value) }} /></div>}
            {tab === 'partner' && kind === 'every' && <div><label style={label}>再次推荐比例 %</label>
              <input className="form-input" type="number" min="0" max="100" step="0.01" value={repeatRate}
                onChange={event => setRepeatRate(event.target.value)} /></div>}
            {tab === 'partner' && kind === 'annual' && <><div><label style={label}>第 2 年推广比例 %</label>
              <input className="form-input" type="number" min="0" max="100" step="0.01" value={renewal2}
                onChange={event => setRenewal2(event.target.value)} /></div><div><label style={label}>第 3–5 年推广比例 %</label>
                <input className="form-input" type="number" min="0" max="100" step="0.01" value={renewal35}
                  onChange={event => setRenewal35(event.target.value)} /></div></>}
            </div></section>
            {tab === 'staff' && <section className="fee-option">
              <label className="fee-toggle"><input type="checkbox" checked={serviceEnabled} onChange={e=>setServiceEnabled(e.target.checked)} />业务服务费</label>
              {serviceEnabled && <label className="fee-settlement">结算方式<select className="form-input" value={fixed?(bySpec?'specs':'nodes'):'rate'} onChange={e=>{setFixed(e.target.value!=='rate');setBySpec(e.target.value==='specs')}}>
                {specs.length>0 && <option value="specs">按收费规格分别定额</option>}<option value="rate">按服务比例</option><option value="nodes">{singleConsult ? '按次固定金额' : '按固定服务节点'}</option>
              </select></label>}
              {serviceEnabled && fixed && bySpec && <div className="fee-specs"><h4>各规格业务服务费</h4><p>留空的规格不计提业务服务费。</p>
                {specs.map(o=><label key={o.key}><span><strong>{o.label}</strong><small>售价 ¥{Number(o.price||0).toFixed(2)}</small></span>
                  <input type="number" className="form-input" min="0.01" step="0.01" aria-label={o.label+'服务费（元）'} placeholder="服务费（元）" value={specAmounts[o.key] || ''} onChange={e=>setSpecAmounts({...specAmounts,[o.key]:e.target.value})}/></label>)}</div>}
            {tab === 'staff' && serviceEnabled && fixed && !bySpec && singleConsult && <label className="fee-settlement">每次服务费（元）<input className="form-input" type="number" step="0.01" min="0" value={budget} onChange={e=>setBudget(e.target.value)} /></label>}
            {tab === 'staff' && serviceEnabled && fixed && !bySpec && !singleConsult && <section className="fee-node-plan" aria-labelledby="fee-node-title">
              <header><h4 id="fee-node-title">节点服务费</h4>
                {periods.length>0 && <label>服务周期<select className="form-input" value={period} onChange={e=>setPeriod(e.target.value)}>
                  <option value="">商品通用</option>{periods.map(p=><option key={p}>{p}</option>)}</select></label>}
                {(!period || /一年|12个月|^年度/.test(period)) &&
                <button className="btn btn-secondary" type="button" onClick={()=>{setBudget('1200');setNodes([1,2,3,4,5,6,9,12].map(m=>({label:m===1?'首评':'第'+m+'月复评',percent:m===1?30:10})))}}>套用甲亢年度方案</button>}
              </header>
              {period && <p className="fee-period-help">分别填写各周期的总额和占比后统一保存。未配置的周期不计提节点服务费。</p>}
              <div className="fee-node-budget"><label>{period || '本产品'}服务费总额（元）<input type="number" min="0" step="0.01" className="form-input" value={budget} onChange={e=>setBudget(e.target.value)} /></label>
                <span>按审核完成月份结算，次月{['specialist','psychologist','rehabSpecialist'].includes(expertOnly ? 'specialist' : activeStaff?.nodePlan?.role || person?.role)?10:20}日付款。</span>
              </div>
              <div className="fee-node-rows">{nodes.map((n,i)=><div className="fee-node-row" key={i}>
                <label>服务节点<input className="form-input" value={n.label} onChange={e=>setNodes(nodes.map((v,j)=>i===j?{...v,label:e.target.value}:v))}/></label>
                <label>占比（%）<input type="number" min="0" max="100" step="0.01" className="form-input" value={n.percent} onChange={e=>setNodes(nodes.map((v,j)=>i===j?{...v,percent:e.target.value}:v))}/></label>
                <div className="fee-node-amount">预计金额<strong>{budget && n.percent !== '' ? '¥'+(Number(budget)*Number(n.percent)/100).toFixed(2) : '—'}</strong></div>
                <button type="button" className="fee-node-remove" aria-label={'移除'+(n.label || '节点'+(i+1))} onClick={()=>setNodes(nodes.filter((_,j)=>i!==j))}>移除</button>
              </div>)}</div>
              <footer><button type="button" className="btn btn-secondary" onClick={()=>setNodes([...nodes,{label:'',percent:0}])}>＋ 添加节点</button>
                <span>已分配 <strong>{Number(nodes.reduce((sum,n)=>sum+Number(n.percent),0).toFixed(2))}%</strong> / 100%</span>
              </footer>
            </section>}
            {tab === 'staff' && serviceEnabled && !fixed && <div><label style={label}>服务比例 %</label><input className="form-input" type="number"
              min="0" max="100" step="0.01" value={fulfillerRate} onChange={event => setFulfillerRate(event.target.value)} /></div>}
            </section>}
          </div>
          <div className="fee-save-bar"><p>{(promotionEnabled || tab === 'partner') && <>实收 ¥1,000 时，预计推广费 ¥{preview.toFixed(2)}。</>}
            {tab === 'staff' ? '服务费须有实际履约证据后计提。' : kind === 'annual' ? '第 6 年起为 0。' : ''}
          </p>
          <button className="btn btn-primary" disabled={busy || !productId} onClick={save}>{busy ? '保存中...' : '保存该产品规则'}</button></div>
        </>}
        {message && <p role="status" style={{ color: /^(规则已|推广佣金已)/.test(message) ? '#1E6B50' : '#b42318' }}>{message}</p>}
      </>}
    </div>}
    {person && productId && <section className="fee-panel fee-versions"><h2>当前生效规则</h2><p>修改后生成新版本，历史订单沿用原规则。</p>
      {productId && personId && <div>{tab === 'staff'
        ? activeStaff ? <StaffRuleSummary rule={activeStaff} single={singleConsult}/> : '该产品尚未设置员工规则'
        : activePartner ? `合伙人规则 v${activePartner.version} · ${activePartner.kind === 'annual' ? '年度首续' : activePartner.kind === 'every' ? '每次（逐笔推荐）' : '仅首次'} · 首次 ${activePartner.firstBasisPoints / 100}%${activePartner.kind === 'every' ? ` · 再次推荐 ${(activePartner.repeatBasisPoints ?? activePartner.firstBasisPoints) / 100}%` : ''}` : '该产品尚未设置合伙人规则'}</div>}
      {productId && personId && <details style={{ marginTop: 12 }}><summary>该产品历史版本</summary>
        {!historyRows.length && <p>暂无历史版本。</p>}
        {historyRows.map(row=>tab === 'staff'
          ? <StaffRuleSummary key={row._id} rule={row} single={singleConsult && row.nodePlan?.nodes?.length===1}/>
          : <p key={row._id}>v{row.version} · {({annual:'年度首续',every:'逐笔推荐',first:'仅首次'})[row.kind] || row.kind} · 推广 {row.firstBasisPoints/100}% · {row.effectiveFrom?.slice(0,10)} 至 {row.effectiveUntil?.slice(0,10)}</p>)}
      </details>}
    </section>}
  </div>
}
