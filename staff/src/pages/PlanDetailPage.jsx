import { returnToEntry } from '../../../shared/returnNavigation.mjs'
import DateField from '../../../shared/DateField.jsx'
import React, { useEffect, useState, useRef } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { HospitalMailHandoff } from '../components/HospitalMail'
import { staffAPI, API_ORIGIN } from '../api'
import { useToast, useStaff } from '../App'
import AiRuleHint from '../components/AiRuleHint'
import CheckupPreparationAddons from '../components/CheckupPreparationAddons'

// 方案类型 → AI 规则说明场景
const PLAN_AI_SCENE = {
  nutrition: 'nutrition_plan',
  checkup: 'checkup_plan', annual_checkup: 'checkup_plan',
  annual_mgmt: 'annual_plan', health: 'annual_plan',
}

// 部分方案类型只归特定角色编辑（跟后端 PLAN_TYPE_OWNER_ROLE 对齐）：
// 年度体检/年度管理方案只有健康顾问，营养干预方案只有营养师
const PLAN_TYPE_OWNER_ROLE = { annual_checkup: 'familyDoctor', annual_mgmt: 'familyDoctor', nutrition: 'nutritionist', medical_assist: 'healthPlanner' }
function canEditPlanType(plan, staffRole) {
  const planType = plan.type
  if (staffRole === 'familyDoctor' && planType === 'medical_assist' && (plan.content?.serviceScene === 'inpatient_one_stop' || /住院一站式/.test(plan.content?.templateName || ''))) return true
  const requiredRole = PLAN_TYPE_OWNER_ROLE[planType]
  if (!requiredRole) return true
  return staffRole === 'superadmin' || staffRole === requiredRole
}

const TYPE_LABEL = { checkup:'体检方案', health:'健康管理方案', followup:'随访计划', nutrition:'营养干预方案', rehab:'运动康复方案', tcm:'中医方案', annual_checkup:'年度体检方案', annual_mgmt:'年度管理方案', medical_assist:'就医协助方案', psychology:'心理咨询方案' }
const STATUS_LABEL = { draft:'草稿', active:'已推送', completed:'已完成', cancelled:'已取消' }

// 就医协助模板 → 图标/颜色，用于详情页顶部醒目展示"当前是哪种标准化服务"
// （跟年度管理方案顶部 activePlanType 徽章同一视觉语言，2026-07-13反馈"模版就是为了标准化"，
// 只用小字提示不够，专员和客户都要能一眼看出这是哪个模板/SOP）
const MEDICAL_ASSIST_TEMPLATE_META = [
  { match: /代配药|代取药/,       icon: '💊', color: '#0077B6', bg: '#E3F2FB' },
  { match: /代约检/,             icon: '📋', color: '#0077B6', bg: '#E3F2FB' },
  { match: /医疗代诊/,           icon: '🩺', color: '#7C3AED', bg: '#F2EEFF' },
  { match: /陪同就医|陪同治疗/,   icon: '🤝', color: '#1E6B50', bg: '#E8F5EF' },
  { match: /陪同检查|陪同体检/,   icon: '🔬', color: '#1E6B50', bg: '#E8F5EF' },
  { match: /健康体检/,           icon: '📅', color: '#0077B6', bg: '#E3F2FB' },
  { match: /一站式|住院/,        icon: '⭐', color: '#D97706', bg: '#FEF3E2' },
  { match: /咨询/,               icon: '💬', color: '#9D174D', bg: '#FCE7F3' },
]
const DEFAULT_ASSIST_META = { icon: '🏥', color: '#7C3AED', bg: '#F2EEFF' }
function getAssistTemplateMeta(templateName) {
  if (!templateName) return DEFAULT_ASSIST_META
  return MEDICAL_ASSIST_TEMPLATE_META.find(m => m.match.test(templateName)) || DEFAULT_ASSIST_META
}
const ITEM_STATUS = { pending:'待完成', completed:'已完成', skipped:'本次未做' }
const ITEM_STATUS_COLOR = { pending:'#D97706', completed:'#22A06B', skipped:'#aaa' }
const IMPORTANT_CHECKUP_RE = /(碳|尿素)?\s*13\s*[cC]?\s*(尿素)?呼气|[cC]\s*13\s*呼气|胃肠镜|胃镜|肠镜|冠(状动脉|脉).*(CTA|CT血管)|冠脉\s*CTA/i
function isImportantCheckupItem(item) { return !!item?.isImportantPrecaution || IMPORTANT_CHECKUP_RE.test(item?.name || '') }

const ITEM_CATEGORIES = ['检验检查', '影像检查', '功能医学检测', '体格检查', '问诊咨询', '营养干预', '运动康复', '心理评估', '中医调理', '生活方式', '其他']

// getRequisitionItems 返回的 item.type 取值(labTestOrder/specialExam/functionalTest/labTestPackage) → 分类名+itemType映射
const REQUISITION_TYPE_META = {
  labTestOrder:    { label: '检验', category: '检验检查', itemType: 'labTest' },
  specialExam:     { label: '检查', category: '影像检查', itemType: 'specialExam' },
  functionalTest:  { label: '功能医学', category: '功能医学检测', itemType: 'functionalTest' },
  labTestPackage:  { label: '套餐', category: '检验检查', itemType: 'labTest' },
}
function requisitionTypeMeta(t) { return REQUISITION_TYPE_META[t] || REQUISITION_TYPE_META.specialExam }
function AddItemPanel({ plan, onAdded, onCancel }) {
  const toast = useToast()
  const [searchQ, setSearchQ]     = useState('')
  const [results, setResults]     = useState([])
  const [searching, setSearching] = useState(false)
  const [selected, setSelected]   = useState(null)  // { name, itemId, itemType, category }
  const [showDropdown, setShowDropdown] = useState(false)
  const [form, setForm] = useState({ name: '', category: '', scheduledDate: '', notes: '' })
  const [saving, setSaving] = useState(false)
  const searchTimer = useRef(null)
  const dropRef = useRef(null)

  // 点击外部关闭下拉
  useEffect(() => {
    const handler = (e) => { if (dropRef.current && !dropRef.current.contains(e.target)) setShowDropdown(false) }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  // 搜索检验库
  const handleSearch = (q) => {
    setSearchQ(q)
    setSelected(null)
    setForm(f => ({ ...f, name: q, category: /(?:超声|彩超|B超)\s*$/i.test(q.trim()) ? '影像检查' : '' }))
    clearTimeout(searchTimer.current)
    if (!q.trim()) { setResults([]); setShowDropdown(false); return }
    searchTimer.current = setTimeout(async () => {
      setSearching(true)
      try {
        const r = await staffAPI.searchPlanCatalogItems(q)
        setResults(r.data || [])
        setShowDropdown(true)
      } catch { }
      finally { setSearching(false) }
    }, 300)
  }

  const selectItem = (item) => {
    setSelected(item)
    setSearchQ(item.name)
    setForm(f => ({
      ...f,
      name:     item.name,
      category: requisitionTypeMeta(item.type).category,
    }))
    setShowDropdown(false)
  }

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }))

  const handleAdd = async () => {
    if (!form.name) { toast('项目名称不能为空'); return }
    if (plan.type === 'annual_checkup' && !form.category) { toast('请选择项目分类'); return }
    const dup = (plan.items || []).some(it => it.name.trim() === form.name.trim())
    if (dup && !window.confirm(`「${form.name}」已在方案中，确认仍要重复添加？`)) return
    setSaving(true)
    try {
      const newItem = {
        name:          form.name,
        category:      form.category,
        scheduledDate: form.scheduledDate || null,
        notes:         form.notes,
        itemId:        selected?._id || selected?.id || null,
        itemType:      selected ? requisitionTypeMeta(selected.type).itemType :
          ({ '检验检查': 'labTest', '影像检查': 'specialExam', '功能医学检测': 'functionalTest' }[form.category] || ''),
        ...(plan.type === 'annual_checkup' ? { itemGroup: 'addon' } : {}),
      }
      await staffAPI.updatePlan(plan._id, { items: [...(plan.items || []), newItem] })
      toast('已添加')
      onAdded()
    } catch (err) { toast(err.message) }
    finally { setSaving(false) }
  }

  return (
    <div style={{ padding: '16px 20px', borderBottom: '1px solid #f0ece4', background: '#f9f7f3' }}>
      <div style={{ display: 'grid', gridTemplateColumns: plan.type === 'annual_checkup' ? '1.5fr 1fr 1.2fr auto' : '1.5fr 1fr 1fr 1.2fr auto', gap: 10, alignItems: 'flex-end' }}>

        {/* 项目名称（搜索+手填） */}
        <div ref={dropRef} style={{ position: 'relative' }}>
          <label className="form-label" style={{ fontSize: 11 }}>项目名称 *</label>
          <input
            className="form-input"
            placeholder="搜索检验/检查库或手动填写"
            value={searchQ}
            onChange={e => handleSearch(e.target.value)}
            onFocus={() => results.length && setShowDropdown(true)}
            autoComplete="off"
          />
          {searching && <div style={{ position: 'absolute', right: 8, top: 32, fontSize: 11, color: '#aaa' }}>搜索中...</div>}
          {showDropdown && results.length > 0 && (
            <div style={{
              position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 100,
              background: '#fff', border: '1px solid #e0d9ce', borderRadius: 8,
              boxShadow: '0 4px 12px rgba(0,0,0,0.12)', maxHeight: 200, overflowY: 'auto',
            }}>
              {results.map(item => (
                <div key={item.id} onMouseDown={() => selectItem(item)}
                  style={{ padding: '8px 12px', cursor: 'pointer', fontSize: 13, borderBottom: '1px solid #f5f2ec' }}
                  onMouseEnter={e => e.currentTarget.style.background = '#f5f2ec'}
                  onMouseLeave={e => e.currentTarget.style.background = ''}
                >
                  <span style={{ fontWeight: 500 }}>{item.name}</span>
                  <span style={{ marginLeft: 8, fontSize: 11, color: '#8AA89C', background: '#f0ece4', padding: '1px 5px', borderRadius: 3 }}>
                    {requisitionTypeMeta(item.type).label}
                  </span>
                  {item.category && <span style={{ marginLeft: 4, fontSize: 11, color: '#aaa' }}>{item.category}</span>}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 分类 */}
        <div>
          <label className="form-label" style={{ fontSize: 11 }}>任务分类</label>
          <select className="form-input" value={form.category} disabled={!!selected} onChange={e => set('category', e.target.value)}>
            <option value="">请选择</option>
            {ITEM_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>

        {/* 年度体检使用方案级统一时间，其余方案仍可逐项安排 */}
        {plan.type !== 'annual_checkup' && <div>
          <label className="form-label" style={{ fontSize: 11 }}>计划日期</label>
          <DateField className="form-input" type="date" value={form.scheduledDate} onChange={e => set('scheduledDate', e.target.value)} />
        </div>}

        {/* 注意事项 */}
        <div>
          <label className="form-label" style={{ fontSize: 11 }}>注意事项</label>
          <input className="form-input" placeholder="可选" value={form.notes} onChange={e => set('notes', e.target.value)} />
        </div>

        <button className="btn btn-primary btn-sm" onClick={handleAdd} disabled={saving} style={{ height: 38 }}>
          {saving ? '...' : '添加'}
        </button>
      </div>

      {selected && (
        <div style={{ marginTop: 6, fontSize: 11, color: '#1E6B50' }}>
          ✓ 已关联检验库：{selected.name}（{requisitionTypeMeta(selected.type).label}）
        </div>
      )}

      <div style={{ marginTop: 8, textAlign: 'right' }}>
        <button className="btn btn-ghost btn-sm" onClick={onCancel}>取消</button>
      </div>
    </div>
  )
}

export default function PlanDetailPage() {
  const { id } = useParams()
  const nav = useNavigate()
  const toast = useToast()
  const { staff } = useStaff()
  const [plan, setPlan] = useState(null)
  const [loading, setLoading] = useState(true)
  const [showAddItem, setShowAddItem] = useState(false)
  const [editMode, setEditMode] = useState(false)
  const [editForm, setEditForm] = useState({})
  const [saving, setSaving] = useState(false)
  const [planDrafting, setPlanDrafting] = useState(false)  // 场景七：AI润色方案描述
  const [editingItemId, setEditingItemId] = useState(null)
  const [editingItemForm, setEditingItemForm] = useState({})
  const [checkupTemplates, setCheckupTemplates] = useState([])
  const [syncTemplateId, setSyncTemplateId] = useState('')
  const [syncingTemplate, setSyncingTemplate] = useState(false)
  const [screeningEvidence, setScreeningEvidence] = useState(null)
  const [selectedReportIds, setSelectedReportIds] = useState({})
  const [screeningBusy, setScreeningBusy] = useState(false)
  const canReviewCheckup = plan?.type === 'annual_checkup' && (
    (staff?.role === 'healthManager' && String(plan.patientId?.assignedHealthManager?._id || plan.patientId?.assignedHealthManager || '') === String(staff?._id || ''))
    || (canEditPlanType(plan, staff?.role) && (plan.canManage || (staff?.role === 'familyDoctor'
      && String(plan.patientId?.assignedFamilyDoctor?._id || plan.patientId?.assignedFamilyDoctor || '') === String(staff?._id || ''))))
  )

  const load = async () => {
    try { const r = await staffAPI.getPlan(id); setPlan(r.data) }
    catch { toast('加载失败') }
    finally { setLoading(false) }
  }
  useEffect(() => { load() }, [id])
  useEffect(() => {
    if (plan?.type !== 'annual_checkup') return
    const patientId = plan.patientId?._id || plan.patientId
    staffAPI.getPlanTemplates('annual_checkup', patientId)
      .then(r => setCheckupTemplates(r.data || []))
      .catch(err => toast(err.message || '套餐模板加载失败'))
  }, [plan?._id, plan?.patientId?._id])
  useEffect(() => {
    if (plan?.type === 'annual_checkup') setSyncTemplateId(String(plan.content?.templateId || ''))
  }, [plan?._id, plan?.content?.templateId])
  const loadScreeningEvidence = async () => {
    try { const r = await staffAPI.getCheckupScreeningReconciliation(id); setScreeningEvidence(r.data) }
    catch (err) { toast(err.message || '已审报告核对信息加载失败') }
  }
  useEffect(() => {
    if (canReviewCheckup) loadScreeningEvidence()
  }, [plan?._id, plan?.updatedAt, canReviewCheckup])

  const reconcileScreening = async () => {
    setScreeningBusy(true)
    try {
      const r = await staffAPI.reconcileCheckupScreening(id)
      toast(`已自动核对 ${r.data?.applied?.length || 0} 项；其余请逐项选择已审核报告`)
      await load()
      await loadScreeningEvidence()
    } catch (err) { toast(err.message || '核对失败') }
    finally { setScreeningBusy(false) }
  }

  const syncCheckupTemplate = async () => {
    const template = checkupTemplates.find(t => String(t._id) === syncTemplateId)
    if (!template) { toast('请选择最新套餐模板'); return }
    const oldNames = (plan.items || []).filter(item => item.itemGroup === 'base').map(item => item.name)
    const newNames = (template.content?.checkItems || []).map(item => item.name)
    const added = newNames.filter(name => !oldNames.includes(name))
    const removed = oldNames.filter(name => !newNames.includes(name))
    const message = `同步「${template.content?.packageName || template.name}」最新模板？\n标准项目：${oldNames.length} → ${newNames.length} 项；新增 ${added.length} 项，移除 ${removed.length} 项。\n加项包：${(plan.content?.addons || []).length} → ${(template.content?.addons || []).length} 项。\n已单独添加的项目和已选加项会保留。`
    if (!window.confirm(message)) return
    setSyncingTemplate(true)
    try { await staffAPI.syncCheckupTemplate(id, syncTemplateId); toast('已同步最新套餐模板'); await load() }
    catch (err) { toast(err.message) }
    finally { setSyncingTemplate(false) }
  }

  const handlePush = async () => {
    if (plan?.type === 'annual_checkup' && !plan.checkupDate) { toast('请先编辑方案，设置明确的体检日期后再推送'); return }
    const importantNames = plan?.type === 'annual_checkup' ? (plan.items || []).filter(isImportantCheckupItem).map(item => item.name) : []
    const prompt = importantNames.length
      ? `检测到 ${importantNames.length} 项需重点准备：${importantNames.join('、')}。系统将在推送时自动补齐醒目的检查前注意事项，确认推送？`
      : '确认推送此方案给会员？'
    if (!window.confirm(prompt)) return
    try { await staffAPI.pushPlan(id); toast('方案已推送'); load() }
    catch (err) { toast(err.message) }
  }

  const handleAdoptAI = async () => {
    try {
      await staffAPI.updatePlan(id, { content: { ...plan.content, aiStatus: 'adopted' } })
      toast('已采纳，方案保留为草稿，确认无误后可推送给会员')
      load()
    } catch (err) { toast(err.message) }
  }

  const handleRejectAI = async () => {
    const reason = window.prompt('请输入拒绝并删除该AI方案的原因')
    if (reason === null) return
    if (!reason.trim()) { toast('必须填写删除原因'); return }
    if (!window.confirm('确认拒绝并删除此AI方案？')) return
    try { await staffAPI.deletePlan(id, reason.trim()); toast('已删除'); nav(-1) }
    catch (err) { toast(err.message) }
  }

  const handleItemStatus = async (itemId, status) => {
    try { await staffAPI.updatePlanItem(id, itemId, { status }); load() }
    catch (err) { toast(err.message) }
  }

  const confirmCheckupItem = async item => {
    const reportId = selectedReportIds[item._id]
    if (!reportId) { toast('请先选择本年度已审核的报告'); return }
    const reason = window.prompt(`请核对「${item.name}」与所选报告的对应关系，填写核对说明：`, '已对照原报告确认该方案项目已完成')
    if (reason === null) return
    if (!reason.trim()) { toast('请填写核对说明'); return }
    setScreeningBusy(true)
    try {
      await staffAPI.updatePlanItem(id, item._id, { status: 'completed', reportId, reason: reason.trim() })
      toast('项目已核对并关联已审核报告')
      await load()
      await loadScreeningEvidence()
    } catch (err) { toast(err.message) }
    finally { setScreeningBusy(false) }
  }

  const skipCheckupItem = async item => {
    const reason = window.prompt(`请填写「${item.name}」本次未做的原因；确认后该项结束核对，仍保留在方案记录中：`, '')
    if (reason === null) return
    if (reason.trim().length < 2) { toast('请填写本次未做的原因'); return }
    setScreeningBusy(true)
    try {
      await staffAPI.updatePlanItem(id, item._id, { status: 'skipped', reason: reason.trim() })
      toast('已记录本次未做原因，项目核对结束')
      await load()
      await loadScreeningEvidence()
    } catch (err) { toast(err.message) }
    finally { setScreeningBusy(false) }
  }

  const handleDeleteItem = async (itemId, name) => {
    if (plan.type === 'annual_checkup' && plan.items?.some(item => item._id === itemId && item.itemGroup === 'base')) {
      toast('基础套餐项目由体检中心确定，不能删减')
      return
    }
    if (!window.confirm(`确认删除方案项目「${name}」？`)) return
    try {
      const items = (plan.items || []).filter(it => it._id !== itemId)
      await staffAPI.updatePlan(id, { items })
      toast('已删除')
      load()
    } catch (err) { toast(err.message) }
  }

  const startEditItem = (item) => {
    setEditingItemId(item._id)
    setEditingItemForm({
      name: item.name || '',
      category: item.category || '',
      scheduledDate: item.scheduledDate ? new Date(item.scheduledDate).toISOString().slice(0, 10) : '',
      notes: item.notes || '',
    })
  }

  const saveEditItem = async () => {
    if (!editingItemForm.name) { toast('项目名称不能为空'); return }
    try {
      const items = (plan.items || []).map(it => it._id === editingItemId
        ? {
          ...it, ...editingItemForm,
          itemType: plan.type === 'annual_checkup' && !it.itemId
            ? ({ '检验检查': 'labTest', '影像检查': 'specialExam', '功能医学检测': 'functionalTest' }[editingItemForm.category] || '')
            : it.itemType,
          scheduledDate: editingItemForm.scheduledDate || null,
        }
        : it)
      await staffAPI.updatePlan(id, { items })
      toast('已保存')
      setEditingItemId(null)
      load()
    } catch (err) { toast(err.message) }
  }

  const handleDelete = async () => {
    const reason = window.prompt('请输入删除原因（例如：模板类型选择错误）')
    if (reason === null) return
    if (!reason.trim()) { toast('必须填写删除原因'); return }
    if (!window.confirm('确定删除此方案？该方案自动生成且尚未完成的随访计划也会一并删除。')) return
    try { await staffAPI.deletePlan(id, reason.trim()); toast('已删除'); nav('/plans') }
    catch (err) { toast(err.message) }
  }

  const handleResetToDraft = async () => {
    if (!window.confirm('将方案重置为草稿状态，修改后可重新推送给会员。确认？')) return
    try {
      await staffAPI.updatePlan(id, { status: 'draft' })
      toast('已重置为草稿，可修改后重新推送')
      load()
    } catch (err) { toast(err.message) }
  }

  const handleComplete = async () => {
    if (!window.confirm('确认此方案已服务完毕？标记完成后会从会员端"进行中"列表移除，不可再推送。')) return
    try {
      await staffAPI.updatePlan(id, { status: 'completed' })
      toast('已标记完成')
      load()
    } catch (err) { toast(err.message) }
  }

  const undoLegacyCheckupCompletion = async () => {
    if (!window.confirm('撤销旧的手动完成标记并恢复为已推送？会员端将重新显示方案，已有项目核对记录保持不变。')) return
    try {
      await staffAPI.updatePlan(id, { status: 'active' })
      toast('已恢复为已推送，请继续逐项核对')
      load()
    } catch (err) { toast(err.message) }
  }

  const startEdit = () => {
    const legacyCheckupDate = plan.items?.find(item => item.scheduledDate)?.scheduledDate
    const rawCheckupDate = plan.checkupDate || legacyCheckupDate
    const base = {
      title: plan.title,
      description: plan.description || '',
      notes: plan.notes || '',
      ...(plan.type === 'annual_checkup' ? { year: plan.year } : {}),
      actualCheckupDate: plan.actualCheckupDate?.slice(0, 10) || '',
      checkupDate: rawCheckupDate ? new Date(rawCheckupDate).toISOString().slice(0, 10) : '',
    }
    if (plan.type === 'medical_assist') {
      const c = plan.content || {}
      Object.assign(base, {
        hospital: c.hospital || '', department: c.department || '', expert: c.expert || '',
        hotel: c.hotel || '', transport: c.transport || '', tasks: c.tasks || '',
      })
    }
    setEditForm(base)
    setEditMode(true)
  }

  // 场景七：AI 润色方案描述
  const handleAIDraftDesc = async () => {
    const pid = plan?.patientId?._id || plan?.patientId
    if (!pid) { toast('缺少会员信息'); return }
    const keypoints = [
      editForm.title && `方案标题：${editForm.title}`,
      editForm.description && `现有描述：${editForm.description}`,
      (plan.items || []).length && `方案项目：${(plan.items || []).map(i => i.name).filter(Boolean).join('、')}`,
      editForm.notes && `备注：${editForm.notes}`,
    ].filter(Boolean).join('；') || (editForm.title || '健康管理方案')
    setPlanDrafting(true)
    try {
      const r = await staffAPI.generateAIDraft(pid, 'plan_desc', { keypoints })
      setEditForm(f => ({ ...f, description: r.data.draft }))
      toast('AI草稿已生成，请审核修改')
    } catch (err) { toast(err.message || 'AI生成失败') }
    finally { setPlanDrafting(false) }
  }

  const saveEdit = async () => {
    if (!editForm.title?.trim()) { toast('方案标题不能为空'); return }
    setSaving(true)
    try {
      const { hospital, department, expert, hotel, transport, tasks, ...rest } = editForm
      const payload = { ...rest }
      if (plan.type !== 'annual_checkup') { delete payload.checkupDate; delete payload.actualCheckupDate }
      if (plan.type === 'medical_assist') {
        payload.content = { ...(plan.content || {}), hospital, department, expert, hotel, transport, tasks }
      }
      await staffAPI.updatePlan(id, payload)
      toast('已保存')
      setEditMode(false)
      load()
    } catch (err) { toast(err.message) }
    finally { setSaving(false) }
  }

  if (loading) return <div className="page-loading">加载中...</div>
  if (!plan) return <div className="page">方案不存在</div>

  const canEdit = canEditPlanType(plan, staff?.role) && !!plan.canManage
  const canDelete = !!plan.canDelete
  const completedCount = plan.type === 'annual_checkup' && screeningEvidence?.progress
    ? screeningEvidence.progress.completed : plan.items?.filter(i => i.status === 'completed').length || 0
  const skippedCount = plan.type === 'annual_checkup' ? screeningEvidence?.progress?.skipped ?? plan.items?.filter(i => i.status === 'skipped').length ?? 0 : 0
  const progress = plan.items?.length ? Math.round(((completedCount + skippedCount) / plan.items.length) * 100) : 0
  const legacyCheckupCompletion = plan.type === 'annual_checkup' && plan.status === 'completed'
  const checkupReviewClosed = plan.type === 'annual_checkup' && screeningEvidence?.progress?.total > 0
    && screeningEvidence.progress.pending.length === 0
  const checkupCompletionLabel = screeningEvidence?.progress
    ? checkupReviewClosed ? screeningEvidence.progress.completed > 0 ? '本次项目已核对' : '本次项目均未做（已备注）' : '仍有项目待核对或缺少已审核报告'
    : '项目核对状态加载中'
  const assistMeta = plan.type === 'medical_assist' ? getAssistTemplateMeta(plan.content?.templateName) : null

  // 按分类分组显示
  const groupedItems = {}
  ;(plan.items || []).forEach((item, idx) => {
    const cat = item.category || '未分类'
    if (!groupedItems[cat]) groupedItems[cat] = []
    groupedItems[cat].push({ ...item, _idx: idx })
  })

  return (
    <div className="page">
      <div className="page-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <button className="btn btn-secondary btn-sm" onClick={() => returnToEntry(nav, '/plans')}>← 返回</button>
          {plan.patientId?._id && (
            <button className="btn btn-secondary btn-sm" onClick={() => nav(`/patients/${plan.patientId._id}`)}>↩ 返回会员详情</button>
          )}
          <div>
            <h1 className="page-title">{plan.title}</h1>
            <p className="page-subtitle">{TYPE_LABEL[plan.type]} · {plan.patientId?.name} · {plan.year}年</p>
          </div>
          {assistMeta && (
            <span style={{
              display: 'inline-flex', alignItems: 'center', gap: 6,
              padding: '6px 14px', borderRadius: 20, fontSize: 14, fontWeight: 700,
              color: assistMeta.color, background: assistMeta.bg, border: `1.5px solid ${assistMeta.color}`,
            }}>
              {assistMeta.icon} {plan.content?.templateName || '就医协助（无匹配模板）'}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {!canEdit && (
            <span style={{ fontSize: 12, color: '#8AA89C', alignSelf: 'center' }}>
              {TYPE_LABEL[plan.type]}由{plan.type === 'nutrition' ? '营养师' : plan.type === 'medical_assist' ? '健康规划师' : '健康顾问'}负责编辑和推送；方案创建人仍可删除本人建立的方案
            </span>
          )}
          {canEdit && plan.content?.aiStatus === 'pending' && (
            <>
              <span style={{ fontSize: 12, color: '#D97706', alignSelf: 'center', background: '#FFF8F0', border: '1px solid #D97706', padding: '3px 10px', borderRadius: 6 }}>✨ AI生成草稿，待审核</span>
              <button className="btn btn-primary btn-sm" onClick={handleAdoptAI}>✅ 采纳方案</button>
              <button className="btn btn-secondary btn-sm" style={{ color: '#DC3545', borderColor: '#DC3545' }} onClick={handleRejectAI}>❌ 拒绝删除</button>
            </>
          )}
          {canEdit && plan.status === 'draft' && !editMode && (
            <button className="btn btn-secondary" onClick={startEdit}>✏️ 编辑信息</button>
          )}
          {canEdit && plan.status === 'draft' && (
            <button className="btn btn-primary" onClick={handlePush}>📤 推送给会员</button>
          )}
          {canEdit && plan.type === 'annual_checkup' && plan.status === 'active' && !editMode && !plan.actualCheckupDate && <button className="btn btn-secondary" onClick={async () => {
            try { await staffAPI.sendCheckupNotice(id); toast('当前检前注意事项已发送') }
            catch (error) { toast(error.message) }
          }}>推送检前注意事项</button>}
          {canEdit && plan.status === 'active' && (
            <button className="btn btn-secondary" onClick={handleResetToDraft}>✏️ 重新编辑</button>
          )}
          {canEdit && plan.status === 'active' && (
            <button className="btn btn-primary" onClick={handlePush}>📤 重新推送</button>
          )}
          {canEdit && plan.status === 'active' && plan.type !== 'annual_checkup' && (
            <button className="btn btn-primary" style={{ background: '#22A06B', borderColor: '#22A06B' }} onClick={handleComplete}>✔️ 标记完成</button>
          )}
          {(plan.status === 'completed' || checkupReviewClosed) && (
            <span style={{ fontSize: 12, color: legacyCheckupCompletion && !checkupReviewClosed ? '#B45309' : '#22A06B', alignSelf: 'center', background: legacyCheckupCompletion && !checkupReviewClosed ? '#FFF8ED' : '#E8F5EF', border: '1px solid currentColor', padding: '3px 10px', borderRadius: 6 }}>
              {plan.type === 'annual_checkup' ? checkupCompletionLabel : '✔️ 服务已完成'}
            </span>
          )}
          {canEdit && legacyCheckupCompletion && screeningEvidence?.progress && !screeningEvidence.progress.ready && (
            <button className="btn btn-secondary" onClick={undoLegacyCheckupCompletion}>撤销旧完成标记</button>
          )}
          {canDelete && <button className="btn btn-secondary" onClick={handleDelete}>删除</button>}
        </div>
      </div>

      {PLAN_AI_SCENE[plan.type] && <AiRuleHint scene={PLAN_AI_SCENE[plan.type]} />}
      {plan.preparationTaskId && canEdit && <CheckupPreparationAddons plan={plan} staff={staff} onSaved={load} />}

      {plan.type === 'annual_checkup' && (plan.items || []).some(isImportantCheckupItem) && (
        <div className="card" style={{ marginBottom: 20, border: '1.5px solid #F59E0B', background: '#FFFBEB' }}>
          <div style={{ padding: '14px 18px', display: 'flex', gap: 12, alignItems: 'flex-start' }}>
            <span style={{ fontSize: 22 }}>⚠️</span>
            <div><div style={{ fontWeight: 700, color: '#92400E' }}>检查前重点准备事项</div><div style={{ marginTop: 4, color: '#A16207', fontSize: 13 }}>已识别到 C13呼气试验、胃肠镜或冠脉CTA 等特殊项目。推送时系统会自动补齐标准注意事项，并重点提示客户提前准备；涉及停药或调整用药时，须由开单医生确认。</div></div>
          </div>
        </div>
      )}

      {/* 标准动作（模板SOP，只读）——直接来自模板原始骨架，不经AI改写，跟下方"本次个性化安排"分开陈列，
          避免模板标准动作和AI针对该会员的个性化内容混在一起分不清（2026-07-13反馈"模版就是为了标准化"） */}
      {plan.type === 'medical_assist' && plan.content?.templateSnapshot && (
        <div className="card" style={{ marginBottom: 20, borderColor: assistMeta?.color, borderWidth: 1.5 }}>
          <div className="card-header" style={{ background: assistMeta?.bg }}>
            <div className="card-title" style={{ color: assistMeta?.color }}>
              {assistMeta?.icon} 标准动作 · {plan.content.templateName}
            </div>
            <span style={{ fontSize: 11, color: '#8AA89C' }}>模板固定内容，仅供参考</span>
          </div>
          <div className="card-body" style={{ display: 'grid', gap: 10 }}>
            {[
              ['适用场景', plan.content.templateSnapshot.applicableScenario],
              ['标准服务步骤', plan.content.templateSnapshot.standardSteps || plan.content.templateSnapshot.tasks],
              ['准备资料', plan.content.templateSnapshot.requiredMaterials],
              ['完成标准', plan.content.templateSnapshot.completionStandard],
              ['可选后勤协助', plan.content.templateSnapshot.optionalLogistics || [plan.content.templateSnapshot.hotel, plan.content.templateSnapshot.transport].filter(Boolean).join('\n')],
              ['风险与注意事项', plan.content.templateSnapshot.riskNotes || plan.content.templateSnapshot.notes],
            ].filter(([, v]) => !!v).map(([k, v]) => (
              <div key={k}>
                <div style={{ fontSize: 12, color: '#8AA89C', marginBottom: 3 }}>{k}</div>
                <div style={{ fontSize: 13, color: '#4A6558', whiteSpace: 'pre-wrap', lineHeight: 1.6, background: '#FAFAF8', borderRadius: 6, padding: '8px 10px' }}>{v}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 基本信息 */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20, marginBottom: 20 }}>
        <div className="card">
          <div className="card-header"><div className="card-title">方案信息</div></div>
          <div className="card-body">
            {editMode ? (
              <>
                <div className="form-group" style={{ marginBottom: 12 }}>
                  <label className="form-label">方案标题 *</label>
                  <input className="form-input" value={editForm.title} onChange={e => setEditForm(f => ({ ...f, title: e.target.value }))} />
                </div>
                <div className="form-group" style={{ marginBottom: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                    <label className="form-label" style={{ margin: 0 }}>方案描述</label>
                    <button type="button" className="btn btn-secondary btn-sm" style={{ fontSize: 12, padding: '2px 10px' }}
                      onClick={handleAIDraftDesc} disabled={planDrafting}>
                      {planDrafting ? '生成中...' : '✨ AI生成草稿'}
                    </button>
                  </div>
                  <textarea className="form-input" rows={3} placeholder="方案整体说明..." value={editForm.description} onChange={e => setEditForm(f => ({ ...f, description: e.target.value }))} />
                </div>
                {plan.type === 'annual_checkup' && (
                  <>
                    <div className="form-group" style={{ marginBottom: 12 }}>
                      <label className="form-label">体检年度</label>
                      <input className="form-input" type="number" value={editForm.year || ''}
                        onChange={e => setEditForm(f => ({ ...f, year: Number(e.target.value) }))} />
                    </div>
                    <div className="form-group" style={{ marginBottom: 12 }}>
                      <label className="form-label">计划体检日期（推送前必填）</label>
                      <DateField className="form-input" type="date" value={editForm.checkupDate || ''}
                        onChange={e => setEditForm(f => ({ ...f, checkupDate: e.target.value, ...(e.target.value ? { year: Number(e.target.value.slice(0, 4)) } : {}) }))} />
                    </div>
                    <div className="form-group">
                      <label className="form-label">实际体检日期（到检后填写）</label>
                      <DateField className="form-input" type="date" value={editForm.actualCheckupDate || ''} onChange={e => setEditForm(f => ({ ...f, actualCheckupDate: e.target.value }))} />
                    </div>
                  </>
                )}
                {plan.type === 'medical_assist' && (
                  <>
                    <div style={{ fontSize: 13, fontWeight: 700, color: '#1A2B24', marginBottom: 10, paddingTop: 4, borderTop: '1px dashed #E0D9CE' }}>
                      ✏️ 本次个性化安排
                      <span style={{ fontSize: 11, fontWeight: 400, color: '#8AA89C', marginLeft: 8 }}>针对该会员的具体内容，可按需调整</span>
                    </div>
                    <div style={{ display: 'flex', gap: 10 }}>
                      <div className="form-group" style={{ marginBottom: 12, flex: 1 }}>
                        <label className="form-label">就诊医院</label>
                        <input className="form-input" value={editForm.hospital} onChange={e => setEditForm(f => ({ ...f, hospital: e.target.value }))} />
                      </div>
                      <div className="form-group" style={{ marginBottom: 12, flex: 1 }}>
                        <label className="form-label">科室</label>
                        <input className="form-input" value={editForm.department} onChange={e => setEditForm(f => ({ ...f, department: e.target.value }))} />
                      </div>
                    </div>
                    <div className="form-group" style={{ marginBottom: 12 }}>
                      <label className="form-label">专家</label>
                      <input className="form-input" value={editForm.expert} onChange={e => setEditForm(f => ({ ...f, expert: e.target.value }))} />
                    </div>
                    <div style={{ display: 'flex', gap: 10 }}>
                      <div className="form-group" style={{ marginBottom: 12, flex: 1 }}>
                        <label className="form-label">住宿安排</label>
                        <textarea className="form-input" rows={2} value={editForm.hotel} onChange={e => setEditForm(f => ({ ...f, hotel: e.target.value }))} />
                      </div>
                      <div className="form-group" style={{ marginBottom: 12, flex: 1 }}>
                        <label className="form-label">交通安排</label>
                        <textarea className="form-input" rows={2} value={editForm.transport} onChange={e => setEditForm(f => ({ ...f, transport: e.target.value }))} />
                      </div>
                    </div>
                    <div className="form-group" style={{ marginBottom: 12 }}>
                      <label className="form-label">服务事项（每行一项）</label>
                      <textarea className="form-input" rows={4} value={editForm.tasks} onChange={e => setEditForm(f => ({ ...f, tasks: e.target.value }))} />
                    </div>
                  </>
                )}
                <div className="form-group" style={{ marginBottom: 16 }}>
                  <label className="form-label">备注</label>
                  <textarea className="form-input" rows={2} placeholder="补充备注..." value={editForm.notes} onChange={e => setEditForm(f => ({ ...f, notes: e.target.value }))} />
                </div>
                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                  <button className="btn btn-ghost btn-sm" onClick={() => setEditMode(false)} disabled={saving}>取消</button>
                  <button className="btn btn-primary btn-sm" onClick={saveEdit} disabled={saving}>{saving ? '保存中...' : '保存'}</button>
                </div>
              </>
            ) : (
              <>
                {[
                  ['会员', plan.patientId?.name + ' · ' + plan.patientId?.phone],
                  ['类型', TYPE_LABEL[plan.type]],
                  ['状态', plan.type === 'annual_checkup' && (checkupReviewClosed || legacyCheckupCompletion) ? checkupCompletionLabel : plan.confirmedAt ? '已确认' : STATUS_LABEL[plan.status]],
                  ['年度', plan.year + ' 年'],
                  ['制定人', plan.staffId?.name],
                  ...(plan.type === 'annual_checkup' ? [['制定时间', plan.createdAt ? new Date(plan.createdAt).toLocaleString('zh-CN') : '未记录']] : []),
                  ...(plan.type === 'annual_checkup' ? [['计划体检日期', plan.checkupDate?.slice(0, 10) || '未设置'], ['实际体检日期', plan.actualCheckupDate?.slice(0, 10) || '待登记']] : []),
                  ['推送时间', plan.pushedAt ? new Date(plan.pushedAt).toLocaleDateString('zh-CN') : '未推送'],
                  ...(plan.confirmedAt ? [['会员确认时间', new Date(plan.confirmedAt).toLocaleDateString('zh-CN')]] : []),
                  ...(plan.description ? [['描述', plan.description]] : []),
                  ...(plan.notes ? [['备注', plan.notes]] : []),
                ].map(([k, v]) => (
                  <div key={k} style={{ display: 'flex', justifyContent: 'space-between', padding: '7px 0', borderBottom: '1px solid #f5f2ec', fontSize: 14 }}>
                    <span style={{ color: '#8AA89C' }}>{k}</span>
                    <span style={{ fontWeight: 500, maxWidth: '65%', textAlign: 'right', whiteSpace: 'pre-wrap' }}>{v}</span>
                  </div>
                ))}
                {plan.type === 'annual_checkup' && !!plan.checkupScheduleHistory?.length && (
                  <details style={{ marginTop: 12, fontSize: 12, color: '#4A6558' }}>
                    <summary style={{ cursor: 'pointer', fontWeight: 600 }}>年度与体检日期修改记录（{plan.checkupScheduleHistory.length}）</summary>
                    {[...plan.checkupScheduleHistory].reverse().map((row, index) => (
                      <div key={row._id || index} style={{ padding: '8px 0', borderBottom: '1px solid #f5f2ec', lineHeight: 1.7 }}>
                        <div>{row.at ? new Date(row.at).toLocaleString('zh-CN') : '时间未记录'} · {row.byName || '工作人员'}</div>
                        <div>年度：{row.fromYear} → {row.toYear}；体检日期：{row.fromCheckupDate ? String(row.fromCheckupDate).slice(0, 10) : '未设置'} → {row.toCheckupDate ? String(row.toCheckupDate).slice(0, 10) : '未设置'}</div>
                      </div>
                    ))}
                  </details>
                )}
                {plan.type === 'medical_assist' && (
                  <>
                    <div style={{ fontSize: 13, fontWeight: 700, color: '#1A2B24', marginTop: 14, marginBottom: 4, paddingTop: 10, borderTop: '1px dashed #E0D9CE' }}>
                      ✏️ 本次个性化安排
                    </div>
                    {[
                      ['就诊医院', plan.content?.hospital],
                      ['科室', plan.content?.department],
                      ['专家', plan.content?.expert],
                      ['住宿安排', plan.content?.hotel],
                      ['交通安排', plan.content?.transport],
                      ['服务事项', plan.content?.tasks],
                    ].filter(([, v]) => !!v).map(([k, v]) => (
                      <div key={k} style={{ display: 'flex', justifyContent: 'space-between', padding: '7px 0', borderBottom: '1px solid #f5f2ec', fontSize: 14 }}>
                        <span style={{ color: '#8AA89C' }}>{k}</span>
                        <span style={{ fontWeight: 500, maxWidth: '65%', textAlign: 'right', whiteSpace: 'pre-wrap' }}>{v}</span>
                      </div>
                    ))}
                  </>
                )}
              </>
            )}
          </div>
        </div>

        <div className="card">
          <div className="card-header"><div className="card-title">执行进度</div></div>
          <div className="card-body">
            <div style={{ fontSize: 36, fontWeight: 800, color: '#1E6B50', marginBottom: 8 }}>{progress}%</div>
            <div style={{ height: 8, background: '#f0f0f0', borderRadius: 4, marginBottom: 12 }}>
              <div style={{ width: `${progress}%`, height: '100%', background: '#1E6B50', borderRadius: 4, transition: 'width 0.3s' }} />
            </div>
            <div style={{ fontSize: 14, color: '#666' }}>{plan.type === 'annual_checkup' ? `已完成 ${completedCount} 项 · 本次未做 ${skippedCount} 项 · 待核对 ${screeningEvidence?.progress?.pending?.length ?? Math.max(0, (plan.items?.length || 0) - completedCount - skippedCount)} 项` : `${completedCount} / ${plan.items?.length || 0} 项已完成`}</div>
            {plan.type === 'annual_checkup' && <p style={{ marginTop: 8, fontSize: 12, color: '#6B7F75' }}>已做项目关联已审核报告；本次未做项目填写原因后结束核对，记录保留在方案中。</p>}
            {plan.description && <p style={{ marginTop: 12, fontSize: 13, color: '#4A6558', lineHeight: 1.6 }}>{plan.description}</p>}
          </div>
        </div>
      </div>

      {/* 方案项目列表 */}
      <div className="card">
        <div className="card-header">
          <div className="card-title">方案项目</div>
          {canReviewCheckup && <button type="button" className="btn btn-secondary btn-sm"
            disabled={screeningBusy} onClick={reconcileScreening}>{screeningBusy ? '核对中…' : '核对已审专项筛查'}</button>}
          {canEdit && <button className="btn btn-primary btn-sm" onClick={() => setShowAddItem(!showAddItem)}>＋ 添加项目</button>}
        </div>

        {['annual_checkup', 'checkup'].includes(plan.type) && plan.status !== 'cancelled' && staff?.role === 'familyDoctor' &&
          String(plan.patientId?.assignedFamilyDoctor?._id || plan.patientId?.assignedFamilyDoctor) === String(staff._id) &&
          <HospitalMailHandoff key={plan._id + plan.updatedAt} plan={plan} />}
        {canReviewCheckup && screeningEvidence && !screeningEvidence.reports?.length && screeningEvidence.progress?.pending?.length > 0 &&
          <div role="status" style={{ padding: '10px 20px', color: '#8A5314', background: '#FFF8EA', fontSize: 13 }}>
            本方案年度暂无可核对的已审核检查报告。请先在报告解读完成审核，并核对报告检查日期是否属于 {plan.year} 年。
          </div>}

        {canEdit && showAddItem && (
          <AddItemPanel plan={plan} onAdded={() => { setShowAddItem(false); load() }} onCancel={() => setShowAddItem(false)} />
        )}

        {plan.type === 'annual_checkup' && canEdit && plan.status === 'draft' && !plan.pushedAt && !plan.confirmedAt &&
          !(plan.items || []).some(item => item.status !== 'pending' || item.reportId) && (
          <div style={{ padding: '12px 20px', borderBottom: '1px solid #E6EBE7', background: '#F8FAF9', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13, fontWeight: 600 }}>Admin 最新套餐模板</span>
            <select className="form-input" aria-label="选择要同步的体检套餐模板" value={syncTemplateId}
              onChange={e => setSyncTemplateId(e.target.value)} style={{ maxWidth: 320 }}>
              <option value="">请选择套餐模板</option>
              {checkupTemplates.map(t => <option key={t._id} value={t._id}>{t.content?.packageName || t.name} · {t.content?.checkItems?.length || 0} 项</option>)}
            </select>
            <button type="button" className="btn btn-secondary btn-sm" disabled={!syncTemplateId || syncingTemplate}
              onClick={syncCheckupTemplate}>{syncingTemplate ? '同步中...' : '同步标准套餐和加项包'}</button>
            <span style={{ fontSize: 12, color: '#68776F' }}>同步前可核对项目变化；定制项目保留。</span>
          </div>
        )}

        {!plan.items?.length ? (
          <div style={{ padding: 30, textAlign: 'center', color: '#aaa', fontSize: 14 }}>暂无项目，点击"添加项目"开始</div>
        ) : (
          <>
            {Object.entries(groupedItems).map(([cat, items]) => (
              <div key={cat}>
                <div style={{ padding: '8px 20px', background: '#f9f7f3', borderBottom: '1px solid #f0ece4', fontSize: 12, fontWeight: 600, color: '#4A6558' }}>
                  {cat} <span style={{ fontWeight: 400, color: '#aaa' }}>（{items.length} 项）</span>
                </div>
                <table className="table">
                  <thead><tr>
                    <th>#</th><th>项目名称</th>{plan.type !== 'annual_checkup' && <th>计划日期</th>}<th>注意事项</th><th>状态</th><th>操作</th>
                  </tr></thead>
                  <tbody>
                    {items.map((item, idx) => (
                      <tr key={item._id} style={isImportantCheckupItem(item) ? { background: '#FFFBEB' } : undefined}>
                        <td style={{ color: '#aaa' }}>{item._idx + 1}</td>
                        <td>
                          <strong>{item.name}</strong>
                          {isImportantCheckupItem(item) && <span style={{ marginLeft: 6, fontSize: 11, color: '#B45309', background: '#FEF3C7', border: '1px solid #FCD34D', padding: '2px 6px', borderRadius: 10, fontWeight: 700 }}>⚠ 重点准备</span>}
                          {/* 套餐基础项/AI加项明确区分，加项的"检查意义"在下方"注意事项"列展示（2026-07-17需求） */}
                          {item.itemGroup === 'base' && (
                            <span style={{ marginLeft: 6, fontSize: 11, color: '#4A6558', background: '#EFEBE3', padding: '1px 5px', borderRadius: 3 }}>基础项</span>
                          )}
                          {item.itemGroup === 'addon' && (
                            <span style={{ marginLeft: 6, fontSize: 11, color: '#7C3AED', background: '#F3EEFF', padding: '1px 5px', borderRadius: 3 }}>✨ 加项</span>
                          )}
                          {/* 2026-07-07修复：此前只判断itemType非空就显示"已关联库"，但历史数据/生成失败场景
                              可能itemType有值而itemId是null(其实没有真正关联到具体医嘱库条目)，
                              导致展示"假关联"。改成itemId和itemType都存在才算真正关联；未关联的（AI生成的
                              项目名在admin医嘱库里找不到匹配）不自动新建库条目（避免污染正式库），
                              标"待人工关联"提示健管/医生手动去库里核对或新建 */}
                          {item.itemId && item.itemType && (
                            <span style={{ marginLeft: 6, fontSize: 11, color: '#8AA89C', background: '#f0ece4', padding: '1px 5px', borderRadius: 3 }}>已关联库</span>
                          )}
                          {/* 待人工关联标签只在体检方案(涉及医嘱库匹配)展示，营养方案等类型的items本来
                              就不走医嘱库关联逻辑，itemId天然为空，不应误标"待关联" */}
                          {!item.itemId && plan.type === 'annual_checkup' && (
                            <span style={{ marginLeft: 6, fontSize: 11, color: '#D97706', background: '#FEF3E2', padding: '1px 5px', borderRadius: 3 }}>待人工关联</span>
                          )}
                        </td>
                        {plan.type !== 'annual_checkup' && <td style={{ fontSize: 13, color: '#666' }}>{item.scheduledDate ? new Date(item.scheduledDate).toLocaleDateString('zh-CN') : '-'}</td>}
                        <td style={{ maxWidth: 280, fontSize: 12, color: isImportantCheckupItem(item) ? '#92400E' : '#8AA89C', whiteSpace: 'pre-wrap', fontWeight: isImportantCheckupItem(item) ? 600 : 400 }}>{item.notes || (isImportantCheckupItem(item) ? '推送时自动补齐标准注意事项' : '-')}</td>
                        <td>
                          <span style={{ color: plan.type === 'annual_checkup' && screeningEvidence?.progress?.pending?.some(row => row.id === String(item._id))
                            ? '#D97706' : ITEM_STATUS_COLOR[item.status], fontWeight: 500, fontSize: 13 }}>
                            {plan.type === 'annual_checkup' && screeningEvidence?.progress?.pending?.some(row => row.id === String(item._id))
                              ? '待核对' : ITEM_STATUS[item.status]}
                          </span>
                          {item.completionSource === 'screening_auto' && <div style={{ fontSize: 11, color: '#527466' }}>自动核对记录</div>}
                          {item.completionSource === 'screening_manual' && <div style={{ fontSize: 11, color: '#527466' }}>人工核对记录</div>}
                          {item.status === 'skipped' && item.completionNote && <div style={{ fontSize: 11, color: '#92610F', whiteSpace: 'pre-wrap' }}>原因：{item.completionNote}</div>}
                          {plan.type === 'annual_checkup' && screeningEvidence?.progress?.pending?.find(row => row.id === String(item._id))?.reason &&
                            <div style={{ fontSize: 11, color: '#B45309' }}>{screeningEvidence.progress.pending.find(row => row.id === String(item._id)).reason}</div>}
                          {item.completedAt && <div style={{ fontSize: 11, color: '#aaa' }}>{new Date(item.completedAt).toLocaleDateString('zh-CN')}</div>}
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          {canReviewCheckup && screeningEvidence?.progress?.pending?.some(row => row.id === String(item._id)) && <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                            <select className="form-input" aria-label={`选择${item.name}对应的已审核报告`}
                              value={selectedReportIds[item._id] || ''} onChange={event => setSelectedReportIds(previous => ({ ...previous, [item._id]: event.target.value }))}
                              style={{ maxWidth: 210, fontSize: 12 }}>
                              <option value="">{screeningEvidence.reports?.length ? '选择已审核报告' : '本年度暂无已审核检查报告'}</option>
                              {(screeningEvidence?.reports || []).map(report => <option key={report.id} value={report.id}>{report.checkDate} · {report.title}</option>)}
                            </select>
                            <button className="btn btn-secondary btn-sm" disabled={screeningBusy || !selectedReportIds[item._id]}
                              onClick={() => confirmCheckupItem(item)}>确认核对</button>
                            <button className="btn btn-secondary btn-sm" disabled={screeningBusy} onClick={() => skipCheckupItem(item)}>本次未做</button>
                          </span>}
                          {plan.type !== 'annual_checkup' && item.status === 'pending' && (
                            <button className="btn btn-secondary btn-sm" style={{ marginRight: 4 }} onClick={() => handleItemStatus(item._id, 'completed')}>✓ 完成</button>
                          )}
                          {item.status === 'completed' && (
                            <button className="btn btn-secondary btn-sm" style={{ marginRight: 4 }} onClick={() => handleItemStatus(item._id, 'pending')}>撤销</button>
                          )}
                          {canReviewCheckup && item.status === 'skipped' && <button className="btn btn-secondary btn-sm" disabled={screeningBusy} style={{ marginRight: 4 }} onClick={() => handleItemStatus(item._id, 'pending')}>重新核对</button>}
                          {canEdit && <button className="btn btn-secondary btn-sm" style={{ marginRight: 4 }} onClick={() => startEditItem(item)}>编辑</button>}
                          {canEdit && !(plan.type === 'annual_checkup' && item.itemGroup === 'base') && (
                            <button className="btn btn-sm" style={{ color: '#DC3545', background: 'none', border: 'none', cursor: 'pointer' }}
                              onClick={() => handleDeleteItem(item._id, item.name)}>删除</button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
          </>
        )}
      </div>

      {/* AI体检方案讨论区：健康顾问对加项/未加项有疑问可留言，AI结合本次方案内容回应
          （2026-07-17需求：如新增了更年期相关检查需求但方案未调整，医生可在此提出疑问并让AI解释/修正）*/}
      {plan.type === 'annual_checkup' && (
        <PlanDiscussionPanel planId={plan._id} discussions={plan.content?.discussions || []} staff={staff} onRefresh={load} />
      )}

      {/* 方案项目编辑弹窗——注意事项是可能写详细建议的长文本(如营养方案早餐建议)，
          之前用行内单行input，2026-07-07反馈"编辑框太小"，改成弹窗+textarea */}
      {editingItemId && (
        <div className="modal-overlay" onClick={e => { if (e.target === e.currentTarget) setEditingItemId(null) }}>
          <div className="modal" style={{ maxWidth: 520 }} onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">编辑方案项目</h3>
              <button className="modal-close" onClick={() => setEditingItemId(null)}>✕</button>
            </div>
            <div className="modal-body" style={{ display: 'grid', gap: 14 }}>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">项目名称 *</label>
                <input className="form-input" value={editingItemForm.name}
                  readOnly={plan.type === 'annual_checkup' && plan.items?.some(item => item._id === editingItemId && item.itemGroup === 'base')}
                  onChange={e => setEditingItemForm(f => ({ ...f, name: e.target.value }))} />
                {plan.type === 'annual_checkup' && plan.items?.some(item => item._id === editingItemId && item.itemGroup === 'base') &&
                  <div style={{ fontSize: 12, color: '#8AA89C', marginTop: 4 }}>基础套餐项目由体检中心确定，项目名称和分类不可修改</div>}
              </div>
              {plan.type === 'annual_checkup' && <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">项目分类</label>
                <select className="form-input" value={editingItemForm.category}
                  disabled={!!plan.items?.find(item => item._id === editingItemId && (item.itemId || item.itemGroup === 'base'))}
                  onChange={e => setEditingItemForm(f => ({ ...f, category: e.target.value }))}>
                  <option value="">请选择</option>
                  {ITEM_CATEGORIES.map(category => <option key={category} value={category}>{category}</option>)}
                </select>
                {!!plan.items?.find(item => item._id === editingItemId)?.itemId &&
                  <div style={{ fontSize: 12, color: '#8AA89C', marginTop: 4 }}>已关联库的项目分类由库中类型决定</div>}
              </div>}
              {plan.type !== 'annual_checkup' && <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">计划日期</label>
                <DateField className="form-input" type="date" value={editingItemForm.scheduledDate}
                  onChange={e => setEditingItemForm(f => ({ ...f, scheduledDate: e.target.value }))} />
              </div>}
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">注意事项 / 具体建议</label>
                <textarea className="form-input" rows={6} placeholder="具体可执行的建议内容..."
                  style={{ resize: 'vertical', lineHeight: 1.6, fontFamily: 'inherit' }}
                  value={editingItemForm.notes}
                  onChange={e => setEditingItemForm(f => ({ ...f, notes: e.target.value }))} />
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-ghost" onClick={() => setEditingItemId(null)}>取消</button>
              <button className="btn btn-primary" onClick={saveEditItem}>保存</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// AI体检方案讨论区：健康顾问对加项/未加项有疑问可留言，AI结合方案内容回应，支持发图（截图说明）
function PlanDiscussionPanel({ planId, discussions, staff, onRefresh }) {
  const toast = useToast()
  const [text, setText] = useState('')
  const [images, setImages] = useState([])
  const [uploadingImg, setUploadingImg] = useState(false)
  const [posting, setPosting] = useState(false)
  const [aiReplying, setAiReplying] = useState(false)
  const [previewUrl, setPreviewUrl] = useState(null)
  const list = Array.isArray(discussions) ? discussions : []

  const handlePickImage = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setUploadingImg(true)
    try {
      const data = await staffAPI.uploadReportFile(file, () => {})
      setImages(prev => [...prev, data.url])
    } catch (err) { toast(err.message || '图片上传失败') }
    finally { setUploadingImg(false) }
  }

  const handlePost = async () => {
    if (!text.trim() && images.length === 0) return
    setPosting(true)
    try {
      await staffAPI.addPlanDiscussion(planId, text.trim(), images)
      setText(''); setImages([])
      onRefresh()
    } catch (err) { toast(err.message || '发布失败'); setPosting(false); return }
    setAiReplying(true)
    try {
      await staffAPI.generatePlanDiscussionReply(planId)
      onRefresh()
    } catch (err) { toast(err.message || 'AI回应失败') }
    finally { setPosting(false); setAiReplying(false) }
  }

  const handleDelete = async (idx) => {
    if (!window.confirm('确认删除这条留言？')) return
    try { await staffAPI.deletePlanDiscussion(planId, idx); toast('已删除'); onRefresh() }
    catch (err) { toast(err.message || '删除失败') }
  }

  return (
    <div className="card" style={{ marginTop: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 20px 10px', borderBottom: '1px solid #F0EDE7' }}>
        <span style={{ fontSize: 17 }}>💬</span>
        <span style={{ fontWeight: 700, fontSize: 14, color: '#1A2B24', flex: 1 }}>方案讨论</span>
        <span style={{ fontSize: 12, color: '#8AA89C' }}>{list.length} 条留言</span>
      </div>
      <div style={{ padding: '12px 20px', display: 'flex', flexDirection: 'column', gap: 10 }}>
        {list.length === 0 ? (
          <div style={{ fontSize: 13, color: '#8AA89C' }}>对方案的加项/未加项有疑问，或有新的检查需求觉得方案没跟上，可在此留言，AI会结合本次方案内容解释或给出修正建议</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {list.map((d, i) => {
              const isOwner = staff?._id && d.staffId && String(d.staffId) === String(staff._id)
              return (
                <div key={i} style={{
                  background: d.isAI ? '#EFF8FF' : '#F9F6F0',
                  borderLeft: d.isAI ? '3px solid #0077B6' : 'none',
                  borderRadius: 8, padding: '10px 14px',
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                    <span style={{ fontSize: 12, fontWeight: 600, color: d.isAI ? '#0077B6' : '#4A6558' }}>
                      {d.isAI ? '✨ ' : ''}{d.staffName}{d.staffRole ? ` · ${d.staffRole}` : ''}
                    </span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 11, color: '#8AA89C' }}>{d.createdAt ? new Date(d.createdAt).toLocaleString('zh-CN') : ''}</span>
                      {(isOwner || staff?.role === 'superadmin') && (
                        <span onClick={() => handleDelete(i)} style={{ fontSize: 11, color: '#DC3545', cursor: 'pointer' }}>删除</span>
                      )}
                    </div>
                  </div>
                  <div style={{ fontSize: 13, color: '#1A2B24', lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{d.content}</div>
                  {Array.isArray(d.images) && d.images.length > 0 && (
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                      {d.images.map((img, ii) => {
                        const src = img.startsWith('/') ? API_ORIGIN + img : img
                        return (
                          <img key={ii} src={src} alt="留言图片" style={{ width: 72, height: 72, objectFit: 'cover', borderRadius: 6, cursor: 'zoom-in', border: '1px solid #E0D9CE' }}
                            onClick={() => setPreviewUrl(src)} />
                        )
                      })}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
        {aiReplying && (
          <div style={{ fontSize: 12, color: '#0077B6', display: 'flex', alignItems: 'center', gap: 6 }}>✨ AI思考中...</div>
        )}
        {images.length > 0 && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {images.map((img, ii) => {
              const src = img.startsWith('/') ? API_ORIGIN + img : img
              return (
                <div key={ii} style={{ position: 'relative' }}>
                  <img src={src} alt="待发送图片" style={{ width: 56, height: 56, objectFit: 'cover', borderRadius: 6, border: '1px solid #E0D9CE' }} />
                  <span onClick={() => setImages(prev => prev.filter((_, x) => x !== ii))}
                    style={{ position: 'absolute', top: -6, right: -6, width: 18, height: 18, borderRadius: '50%', background: '#DC3545', color: '#fff', fontSize: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}>✕</span>
                </div>
              )
            })}
          </div>
        )}
        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
          <textarea className="form-input" rows={2} style={{ flex: 1, resize: 'vertical' }}
            placeholder="对方案有疑问、觉得漏了什么检查需求，AI会自动回复...（可截图说明）" value={text} onChange={e => setText(e.target.value)} />
          <label className="btn btn-secondary btn-sm" style={{ cursor: uploadingImg ? 'not-allowed' : 'pointer', opacity: uploadingImg ? 0.6 : 1 }}>
            {uploadingImg ? '上传中...' : '📷 图片'}
            <input type="file" accept="image/*" style={{ display: 'none' }} disabled={uploadingImg} onChange={handlePickImage} />
          </label>
          <button className="btn btn-primary btn-sm" disabled={posting || (!text.trim() && images.length === 0)} onClick={handlePost}>
            {posting ? (aiReplying ? 'AI回复中...' : '发布中...') : '发布'}
          </button>
        </div>
      </div>
      {previewUrl && (
        <div onClick={() => setPreviewUrl(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'zoom-out' }}>
          <img src={previewUrl} alt="留言图片" style={{ maxWidth: '90vw', maxHeight: '90vh', borderRadius: 8 }} onClick={e => e.stopPropagation()} />
        </div>
      )}
    </div>
  )
}
