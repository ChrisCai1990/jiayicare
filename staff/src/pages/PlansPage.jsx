import DateField from '../../../shared/DateField.jsx'
import { medicalAssistanceLaunchUrl } from '../components/NextMedicalAssistance'
import React, { useEffect, useState, useCallback, useRef } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { staffAPI } from '../api'
import { useToast, usePermission, useStaff } from '../App'
import NutritionAssessmentFields, { initialNutritionAssessment, missingNutritionAssessment } from '../components/NutritionAssessmentFields'
import ScheduleBookingDialog from '../components/ScheduleBookingDialog'
import noReportMedicalProxyPilot from '../../../shared/noReportMedicalProxyPilot.cjs'

const { isNoReportMedicalProxyPilot } = noReportMedicalProxyPilot

const TYPE_LABEL = {
  annual_checkup:  '年度体检方案',
  annual_mgmt:     '年度管理方案',
  nutrition:       '营养干预方案',
  medical_assist:  '就医协助方案',
  tcm:             '中医调理方案',
  rehab:           '运动复健方案',
  psychology:      '心理咨询方案',
  // 旧类型兼容展示
  checkup:'体检方案', health:'健康管理方案', followup:'随访计划',
}
const STATUS_LABEL = { draft:'草稿', active:'已推送', confirmed:'已确认', completed:'已完成', cancelled:'已取消', service_started:'服务已发起' }
const STATUS_COLOR = { draft:'#8AA89C', active:'#1E6B50', confirmed:'#22A06B', completed:'#22A06B', cancelled:'#DC3545', service_started:'#1E6B50' }
const getPlanStatus = (p) => p.confirmedAt ? 'confirmed' : p.content?.serviceWorkflow === 'order_tracking' ? 'service_started' : p.status

const ANNUAL_PLAN_TYPE_LABEL = {
  health_reshape:    '健康重塑方案',
  young_state:       '健康年轻态方案',
  chronic_stable:    '慢病维稳方案',
  health_prevention: '健康预防方案',
}
const ANNUAL_PLAN_TYPE_COLOR = {
  health_reshape:    '#1E6B50',
  young_state:       '#7C3AED',
  chronic_stable:    '#DC2626',
  health_prevention: '#0077B6',
}

export default function PlansPage() {
  const nav = useNavigate()
  const toast = useToast()
  const can = usePermission()
  const { staff } = useStaff()
  const [searchParams, setSearchParams] = useSearchParams()
  const typeFilter = searchParams.get('type') || ''
  // 会员档案页与本页共用同一套方案创建弹窗；从会员页进入时只预选会员，不另走一套流程。
  const initialPatientId = searchParams.get('patientId') || ''
  const initialPatientName = searchParams.get('patientName') || ''
  const reservedOrderId = searchParams.get('reservedOrderId') || ''
  const giftId = searchParams.get('giftId') || ''
  const annualExpert = searchParams.get('annualExpert') === '1'
  const giftServiceName = searchParams.get('giftServiceName') || ''
  const reservedProductName = searchParams.get('reservedProductName') || ''
  const requestedPlanType = searchParams.get('openPlan') || (searchParams.get('openMedicalAssist') === '1' ? 'medical_assist' : '')

  const isAnnualMgmt = typeFilter === 'annual_mgmt'

  // 普通方案列表
  const [plans, setPlans]   = useState([])
  const [total, setTotal]   = useState(0)
  const [loading, setLoading] = useState(true)

  // 年度管理方案列表（AnnualPlan 模型）
  const [ahPlans, setAhPlans]     = useState([])
  const [ahLoading, setAhLoading] = useState(false)
  const [ahYear, setAhYear]       = useState(new Date().getFullYear())

  // 会员姓名搜索（普通方案列表 / 年度管理方案列表共用）
  const [patientName, setPatientName] = useState('')

  // 弹窗
  const [showModal, setShowModal]               = useState(false)
  const [showCheckupModal, setShowCheckupModal] = useState(false)
  const [showMedicalModal, setShowMedicalModal] = useState(false)
  const [showMedicalServicePicker, setShowMedicalServicePicker] = useState(false)
  const [showNutritionModal, setShowNutritionModal] = useState(false)
  const [showAhModal, setShowAhModal]           = useState(false)
  const [scheduleBookingContext, setScheduleBookingContext] = useState(null)

  const loadPlans = useCallback(async () => {
    setLoading(true)
    try {
      const res = await staffAPI.getPlans({ type: typeFilter, patientName, limit: 50 })
      setPlans(res.data.plans)
      setTotal(res.data.total)
    } finally { setLoading(false) }
  }, [typeFilter, patientName])

  const loadAhPlans = useCallback(async () => {
    setAhLoading(true)
    try {
      const res = await staffAPI.getAnnualHealthPlans(ahYear, patientName)
      setAhPlans(res.data || [])
    } catch { setAhPlans([]) }
    finally { setAhLoading(false) }
  }, [ahYear, patientName])

  useEffect(() => {
    if (isAnnualMgmt) loadAhPlans()
    else loadPlans()
  }, [isAnnualMgmt, loadPlans, loadAhPlans])

  useEffect(() => {
    if (requestedPlanType === 'annual_checkup') setShowCheckupModal(true)
    if (requestedPlanType === 'annual_mgmt') setShowAhModal(true)
    if (requestedPlanType === 'nutrition') setShowNutritionModal(true)
    if (requestedPlanType === 'medical_assist') {
      if (reservedOrderId || giftId || annualExpert || (staff?.role === 'superadmin' && searchParams.get('legacyPlan') === '1')) setShowMedicalModal(true)
      else if (initialPatientId) nav(medicalAssistanceLaunchUrl(initialPatientId))
      else if (['familyDoctor', 'healthPlanner', 'superadmin'].includes(staff?.role)) setShowMedicalServicePicker(true)
    }
  }, [requestedPlanType, staff?.role, searchParams])

  const closePlanModal = (setVisible) => {
    setVisible(false)
    if (requestedPlanType) setSearchParams(typeFilter ? { type: typeFilter } : {})
  }

  const yearOptions = [new Date().getFullYear() - 1, new Date().getFullYear(), new Date().getFullYear() + 1]

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">服务方案</h1>
          <p className="page-subtitle">跨客户方案总览 · {isAnnualMgmt ? `${ahPlans.length} 份年度管理方案` : `共 ${total} 个方案`}；可从此处选择模板后再选会员，也可从会员档案预选会员后进入同一流程</p>
        </div>
      </div>

      {/* 类型筛选 + 新建按钮同行 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 20, flexWrap: 'wrap' }}>
        {[
          { v: '', l: '全部' },
          { v: 'annual_checkup', l: '年度体检方案' },
          { v: 'annual_mgmt',    l: '年度管理方案' },
          { v: 'nutrition',      l: '营养干预方案' },
          { v: 'medical_assist', l: '就医协助方案' },
          { v: 'tcm',            l: '中医调理方案' },
          { v: 'rehab',          l: '运动复健方案' },
          { v: 'psychology',     l: '心理咨询方案' },
        ].map(opt => (
          <button key={opt.v}
            className={`btn btn-sm ${typeFilter === opt.v ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setSearchParams(opt.v ? { type: opt.v } : {})}>{opt.l}</button>
        ))}
        {typeFilter === 'medical_assist' && ['familyDoctor', 'healthPlanner', 'superadmin'].includes(staff?.role) && (
          <button className="btn btn-primary btn-sm" onClick={() => setShowMedicalServicePicker(true)}>
            ＋ 发起就医协助服务
          </button>
        )}
        {typeFilter === 'medical_assist' && can('plans', 'create') && staff?.role === 'superadmin' && (
          <button className="btn btn-secondary btn-sm" onClick={() => setShowMedicalModal(true)}>补录历史方案</button>
        )}
        {typeFilter === 'annual_checkup' && can('plans', 'create') && ['familyDoctor', 'superadmin'].includes(staff?.role) && (
          <button className="btn btn-primary btn-sm" onClick={() => setShowCheckupModal(true)}>＋ 新增年度体检方案</button>
        )}
        {typeFilter === 'nutrition' && can('plans', 'create') && ['nutritionist', 'superadmin'].includes(staff?.role) && (
          <button className="btn btn-primary btn-sm" onClick={() => setShowNutritionModal(true)}>＋ 生成营养干预方案</button>
        )}
        {typeFilter === 'annual_mgmt' && can('plans', 'create') && ['familyDoctor', 'superadmin'].includes(staff?.role) && (
          <button className="btn btn-primary btn-sm" onClick={() => setShowAhModal(true)}>＋ 新增年度管理方案</button>
        )}
        <input
          className="form-control"
          placeholder="按会员姓名搜索..."
          value={patientName}
          onChange={e => setPatientName(e.target.value)}
          style={{ width: 180, marginLeft: 'auto' }}
        />
      </div>
      {typeFilter === 'medical_assist' && (
        <div style={{ marginBottom: 16, padding: '10px 14px', borderRadius: 8, background: '#F0F8F4', color: '#426457', fontSize: 13 }}>
          选择会员后核对就医服务权益及已付款订单；年度会员专家约诊在有效期内不限次，记录服务过程，不核销次数。其他计次套餐按实际服务核销。下方保留历史方案。
        </div>
      )}
      {showMedicalServicePicker && <SelectPatientForAhModal title="发起就医协助服务 — 选择会员" actionLabel="核对会员权益" initialPatientId={initialPatientId} initialPatientName={initialPatientName} onClose={() => closePlanModal(setShowMedicalServicePicker)} onSelected={patientId => { closePlanModal(setShowMedicalServicePicker); nav(medicalAssistanceLaunchUrl(patientId)) }} />}

      {/* ── 年度管理方案（AnnualPlan） ── */}
      {isAnnualMgmt && (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
            <select
              value={ahYear}
              onChange={e => setAhYear(parseInt(e.target.value))}
              style={{ padding: '6px 12px', borderRadius: 8, border: '1px solid #E0D9CE', fontSize: 14, background: '#fff' }}
            >
              {yearOptions.map(y => <option key={y} value={y}>{y}年</option>)}
            </select>
          </div>
          <div className="card">
            {ahLoading
              ? <div style={{ padding: 40, textAlign: 'center', color: '#aaa' }}>加载中...</div>
              : ahPlans.length === 0
                ? <div style={{ padding: 40, textAlign: 'center', color: '#aaa' }}>暂无 {ahYear} 年度管理方案</div>
                : <table className="table">
                    <thead><tr>
                      <th>会员</th><th>联系方式</th><th>方案类型</th><th>年度</th><th>推送状态</th><th>负责人</th><th>最后更新</th><th>操作</th>
                    </tr></thead>
                    <tbody>
                      {ahPlans.map(p => (
                        <tr key={p._id} style={{ cursor: 'pointer' }} onClick={() => nav(`/patients/${p.patientId?._id}/annual-health`)}>
                          <td><strong>{p.patientId?.name || '-'}</strong></td>
                          <td style={{ color: '#8AA89C', fontSize: 12 }}>{p.patientId?.phone || '-'}</td>
                          <td>
                            {p.planType
                              ? <span style={{ fontSize: 12, fontWeight: 600, color: ANNUAL_PLAN_TYPE_COLOR[p.strategyType || p.planType] || '#666', background: '#F5F5F5', padding: '2px 8px', borderRadius: 20 }}>
                                  {p.templateName || ANNUAL_PLAN_TYPE_LABEL[p.strategyType || p.planType] || p.planType}
                                </span>
                              : <span style={{ fontSize: 12, color: '#aaa' }}>未选择</span>}
                          </td>
                          <td style={{ color: '#666' }}>{p.year} 年</td>
                          <td>
                            {p.confirmedAt
                              ? <span style={{ fontSize: 12, fontWeight: 600, color: '#1E6B50', background: '#E8F5EF', padding: '2px 8px', borderRadius: 20 }}>✓ 客户已确认</span>
                              : p.pushedAt
                                ? <span style={{ fontSize: 12, fontWeight: 600, color: '#D97706', background: '#FEF9EC', padding: '2px 8px', borderRadius: 20 }}>已推送·待确认</span>
                                : <span style={{ fontSize: 12, color: '#aaa' }}>未推送</span>}
                          </td>
                          <td style={{ color: '#666', fontSize: 13 }}>{p.createdBy?.name || '-'}</td>
                          <td style={{ color: '#8AA89C', fontSize: 12 }}>{new Date(p.updatedAt).toLocaleDateString('zh-CN')}</td>
                          <td>
                            <button className="btn btn-secondary btn-sm" onClick={e => { e.stopPropagation(); nav(`/patients/${p.patientId?._id}/annual-health`) }}>编辑</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>}
          </div>
          {showAhModal && <SelectPatientForAhModal initialPatientId={initialPatientId} initialPatientName={initialPatientName} year={ahYear} onClose={() => closePlanModal(setShowAhModal)} onSelected={patientId => { closePlanModal(setShowAhModal); nav(`/patients/${patientId}/annual-health`) }} />}
        </>
      )}

      {/* ── 其他方案列表 ── */}
      {!isAnnualMgmt && (
        <>
          <div className="card">
            {loading ? <div style={{ padding: 40, textAlign: 'center', color: '#aaa' }}>加载中...</div>
            : plans.length === 0 ? <div style={{ padding: 40, textAlign: 'center', color: '#aaa' }}>暂无方案</div>
            : <table className="table">
                <thead><tr>
                  <th>方案名称</th><th>类型</th><th>会员</th><th>状态</th><th>项目数</th><th>创建时间</th><th>操作</th>
                </tr></thead>
                <tbody>
                  {plans.map(p => (
                    <tr key={p._id} onClick={() => nav(['nutrition', 'medical_assist'].includes(p.type) ? `/plans/${p._id}/modules` : `/plans/${p._id}`)} style={{ cursor: 'pointer' }}>
                      <td>
                        <strong>{p.title}</strong>
                        {/* 就医协助按模板细分服务类型，同一会员多次生成时标题常年雷同（AI都写"XX就医协助方案"），
                            列表里加模板名标签，不然专员分不清是哪次预约（2026-07-13 反馈"名称都一样"）*/}
                        {p.type === 'medical_assist' && p.content?.templateName && (
                          <span style={{ marginLeft: 6, fontSize: 11, fontWeight: 600, color: '#7C3AED', background: '#F2EEFF', borderRadius: 4, padding: '1px 6px' }}>
                            {p.content.templateName}
                          </span>
                        )}
                      </td>
                      <td><span className="badge badge-info">{TYPE_LABEL[p.type]}</span></td>
                      <td>{p.patientId?.name || '-'} <span style={{ color: '#aaa', fontSize: 12 }}>{p.patientId?.phone}</span></td>
                      <td>
                        <span style={{ color: p.type === 'annual_checkup' && p.status === 'completed' ? '#B45309' : STATUS_COLOR[getPlanStatus(p)], fontWeight: 500 }}>
                          {p.type === 'annual_checkup' && p.status === 'completed' ? '历史手动完成 · 以项目进度为准' : STATUS_LABEL[getPlanStatus(p)]}
                        </span>
                      </td>
                      <td>{p.items?.length || 0} 项</td>
                      <td style={{ color: '#8AA89C', fontSize: 12 }}>{new Date(p.createdAt).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</td>
                      <td>
                        <button className="btn btn-secondary btn-sm" onClick={e => { e.stopPropagation(); nav(['nutrition', 'medical_assist'].includes(p.type) ? `/plans/${p._id}/modules` : `/plans/${p._id}`) }}>编辑</button>
                        <button type="button" className="btn btn-secondary btn-sm" style={{ marginLeft: 6 }} onClick={e => { e.stopPropagation(); setScheduleBookingContext({ relatedType: 'health_plan', relatedId: p._id, patientId: p.patientId?._id || p.patientId, label: `${p.patientId?.name || '会员'} · ${p.title}`, title: p.title, category: 'service' }) }}>预约时间</button>
                        {p.type === 'medical_assist' && p.patientId?._id && ['familyDoctor', 'healthPlanner', 'superadmin'].includes(staff?.role) && (
                          <button className="btn btn-primary btn-sm" style={{ marginLeft: 6 }} onClick={e => { e.stopPropagation(); nav(`/patients/${p.patientId._id}?tab=consumption&serviceFilter=medical`) }}>选择服务与权益</button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>}
          </div>
          {showCheckupModal   && <AnnualCheckupPlanModal initialPatientId={initialPatientId} initialPatientName={initialPatientName} onClose={() => closePlanModal(setShowCheckupModal)} onSaved={() => { closePlanModal(setShowCheckupModal); loadPlans(); toast('体检方案已创建') }} />}
          {showMedicalModal   && <MedicalAssistPlanModal initialPatientId={initialPatientId} initialPatientName={initialPatientName} reservedOrderId={reservedOrderId} reservedProductName={reservedProductName} giftId={giftId} giftServiceName={giftServiceName} annualExpert={annualExpert} onClose={() => { closePlanModal(setShowMedicalModal); if (reservedOrderId || giftId || annualExpert) nav(`/patients/${initialPatientId}?tab=membership`) }} onSaved={result => { closePlanModal(setShowMedicalModal); loadPlans(); toast(result?.warning || (annualExpert ? '已按年度会员不限次权益发起专家约诊' : giftId ? '已使用赠送权益发起就医协助' : reservedOrderId ? '原服务订单已进入就医协助流程' : '就医协助方案已创建')); if (reservedOrderId || giftId || annualExpert) nav(result?.warning && result?.planId ? `/plans/${result.planId}/modules` : `/patients/${initialPatientId}?tab=followups`) }} />}
          {showNutritionModal && <NutritionAIDraftModal initialPatientId={initialPatientId} initialPatientName={initialPatientName} onClose={() => closePlanModal(setShowNutritionModal)} onSaved={plan => { closePlanModal(setShowNutritionModal); loadPlans(); toast('AI营养草稿已生成，请核对后推送'); nav(`/plans/${plan._id}/modules`) }} />}
          {showModal && <NewPlanModal type={typeFilter || 'annual_checkup'} onClose={() => setShowModal(false)} onSaved={() => { setShowModal(false); loadPlans(); toast('方案已创建') }} />}
          {scheduleBookingContext && <ScheduleBookingDialog context={scheduleBookingContext} onClose={() => setScheduleBookingContext(null)} onSaved={() => toast('已预约时间，可在排班与预约中查看')} />}
        </>
      )}
    </div>
  )
}

// ── 新建年度健康管理：选择会员弹窗 ────────────────────────────────────────
function SelectPatientForAhModal({ year, title, actionLabel = '进入编辑', onClose, onSelected, initialPatientId = '', initialPatientName = '' }) {
  const [patientId, setPatientId] = useState(initialPatientId)
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 440 }} onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h3 className="modal-title">{title || `新建年度管理方案 — ${year}年`}</h3>
          <button className="modal-close" onClick={onClose}>×</button>
        </div>
        <div className="modal-body">
          <label className="form-label">选择会员</label>
          <PatientSearchInput value={patientId} onChange={setPatientId} initialSelectedId={initialPatientId} initialSelectedName={initialPatientName} inlineResults />
        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose}>取消</button>
          <button className="btn btn-primary" disabled={!patientId} onClick={() => patientId && onSelected(patientId)}>{actionLabel}</button>
        </div>
      </div>
    </div>
  )
}

// ── 会员搜索组件（按姓名或手机号实时搜索） ────────────────────────────
function PatientSearchInput({ value, onChange, initialSelectedName = '', initialSelectedId = '', inlineResults = false }) {
  const [keyword, setKeyword] = useState('')
  const [results, setResults] = useState([])
  const [searching, setSearching] = useState(false)
  const [open, setOpen] = useState(false)
  const [selectedName, setSelectedName] = useState('')
  const timerRef = useRef(null)
  const wrapRef = useRef(null)

  useEffect(() => {
    if (value && value === initialSelectedId && initialSelectedName && !selectedName) setSelectedName(initialSelectedName)
  }, [value, initialSelectedId, initialSelectedName, selectedName])

  // 点击外部关闭下拉
  useEffect(() => {
    const handler = e => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  // 防抖搜索
  const handleInput = e => {
    const kw = e.target.value
    setKeyword(kw)
    setOpen(true)
    if (!kw.trim()) { setResults([]); return }
    clearTimeout(timerRef.current)
    timerRef.current = setTimeout(async () => {
      setSearching(true)
      try {
        const res = await staffAPI.getPatients({ search: kw, limit: 20 })
        setResults(res.data.patients || [])
      } catch { setResults([]) }
      finally { setSearching(false) }
    }, 300)
  }

  const handleSelect = patient => {
    onChange(patient._id)
    setSelectedName(`${patient.name}  ${patient.phone}`)
    setKeyword('')
    setResults([])
    setOpen(false)
  }

  const handleClear = () => {
    onChange('')
    setSelectedName('')
    setKeyword('')
    setResults([])
  }

  return (
    <div ref={wrapRef} style={{ position: 'relative' }}>
      {value && selectedName ? (
        // 已选中态
        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          padding: '8px 12px', border: '1px solid #1E6B50', borderRadius: 8,
          background: '#E8F5EF', fontSize: 14,
        }}>
          <span>
            <span style={{ fontWeight: 600, color: '#1A2B24' }}>{selectedName.split('  ')[0]}</span>
            <span style={{ color: '#8AA89C', marginLeft: 8, fontSize: 13 }}>{selectedName.split('  ')[1]}</span>
          </span>
          <button
            type="button"
            onClick={handleClear}
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#aaa', fontSize: 16, lineHeight: 1, padding: 0 }}
          >✕</button>
        </div>
      ) : (
        // 搜索输入态
        <div style={{ position: 'relative' }}>
          <input
            className="form-input"
            type="text"
            value={keyword}
            onChange={handleInput}
            onFocus={() => keyword && setOpen(true)}
            placeholder="输入姓名或手机号搜索会员..."
            autoComplete="off"
          />
          {searching && (
            <span style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', fontSize: 12, color: '#aaa' }}>搜索中...</span>
          )}
        </div>
      )}

      {/* 搜索结果下拉 */}
      {open && !value && (
        <div style={{
          position: inlineResults ? 'relative' : 'absolute', top: inlineResults ? undefined : '100%', left: 0, right: 0, zIndex: 9999,
          background: '#fff', border: '1px solid #E0D9CE', borderRadius: 8,
          boxShadow: '0 4px 16px rgba(0,0,0,0.12)', maxHeight: 220, overflowY: 'auto',
          marginTop: 4,
        }}>
          {results.length === 0 && keyword && !searching && (
            <div style={{ padding: '12px 16px', color: '#aaa', fontSize: 13 }}>未找到匹配会员</div>
          )}
          {results.length === 0 && !keyword && (
            <div style={{ padding: '12px 16px', color: '#aaa', fontSize: 13 }}>请输入姓名或手机号</div>
          )}
          {results.map(p => (
            <div
              key={p._id}
              onMouseDown={() => handleSelect(p)}
              style={{
                padding: '10px 16px', cursor: 'pointer', fontSize: 14,
                display: 'flex', alignItems: 'center', gap: 10,
                borderBottom: '1px solid #F5F2EC',
              }}
              onMouseEnter={e => e.currentTarget.style.background = '#F9F6F0'}
              onMouseLeave={e => e.currentTarget.style.background = '#fff'}
            >
              <div style={{
                width: 32, height: 32, borderRadius: '50%', background: '#1E6B50',
                color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontSize: 13, fontWeight: 600, flexShrink: 0,
              }}>{p.name?.[0] || '?'}</div>
              <div>
                <div style={{ fontWeight: 600, color: '#1A2B24' }}>{p.name}</div>
                <div style={{ fontSize: 12, color: '#8AA89C' }}>{p.phone}</div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ── 弹窗标题 & 模板类型映射 ────────────────────────────────────────────
const MODAL_TITLE = {
  annual_checkup: '新建体检方案',
  annual_mgmt:    '新建年度管理方案',
  nutrition:      '新建营养干预方案',
  medical_assist: '新建就医协助方案',
  tcm:            '新建中医调理方案',
  rehab:          '新建运动复健方案',
  psychology:     '新建心理咨询方案',
}

// plan type → admin 后台模板 type
const TEMPLATE_TYPE_MAP = {
  annual_checkup: 'annual_checkup',
  annual_mgmt:    'health_management',
  nutrition:      'nutrition',
  medical_assist: 'medical_assist',
  tcm:            'tcm',
  rehab:          'rehab',
  psychology:     'psychology',
}

// 检验/检查/功能医学检测三类项目 → 分类名 + itemType 映射（跟 admin 模板 OrderSelector 的 _type: lab/exam/func 对应）
const ORDER_TYPE_META = {
  lab:  { category: '检验检查', itemType: 'labTest' },
  exam: { category: '影像检查', itemType: 'specialExam' },
  func: { category: '功能医学检测', itemType: 'functionalTest' },
}
function normalizeOrderType(t) {
  return ({ labTestOrder: 'lab', labTestPackage: 'lab', specialExam: 'exam', functionalTest: 'func' })[t] || t
}
function orderTypeMeta(t) { return ORDER_TYPE_META[normalizeOrderType(t)] || ORDER_TYPE_META.exam }
const CHECKUP_TYPE_ORDER = { lab: 0, exam: 1, func: 2 }
const groupCheckupOrders = items => (Array.isArray(items) ? items : [])
  .map((item, index) => ({ item, index }))
  .sort((a, b) => (CHECKUP_TYPE_ORDER[normalizeOrderType(a.item?.type)] ?? 3) - (CHECKUP_TYPE_ORDER[normalizeOrderType(b.item?.type)] ?? 3) || a.index - b.index)
  .map(({ item }) => item)
const addonSelectionKey = addon => `${addon.id || addon._id || ''}|${addon.type || ''}|${addon.name || ''}`

// getRequisitionItems 接口返回的 item.type 取值(labTestOrder/specialExam/functionalTest/labTestPackage)
// 跟上面 admin 模板用的 lab/exam/func 键名不是同一套，单独映射
const REQUISITION_TYPE_META = {
  labTestOrder:    { category: '检验检查', itemType: 'labTest', label: '检验', color: '#0077B6', bg: '#E8F4FD' },
  specialExam:     { category: '影像检查', itemType: 'specialExam', label: '检查', color: '#1E6B50', bg: '#E8F5EF' },
  functionalTest:  { category: '功能医学检测', itemType: 'functionalTest', label: '功能医学', color: '#8B5CF6', bg: '#F3EEFF' },
  labTestPackage:  { category: '检验检查', itemType: 'labTest', label: '套餐', color: '#0077B6', bg: '#E8F4FD' },
}
function requisitionTypeMeta(t) { return REQUISITION_TYPE_META[t] || REQUISITION_TYPE_META.specialExam }

// 从选中的模板推导方案名称
function getTemplateTitle(tpl) {
  if (!tpl) return ''
  const c = tpl.content || {}
  return c.packageName || c.planName || tpl.name || ''
}

// 从选中的模板生成方案 items
function templateToItems(tpl) {
  if (!tpl) return []
  const c = tpl.content || {}

  // ── 年度体检方案 ──────────────────────────────────────────
  if (tpl.type === 'annual_checkup') {
    return groupCheckupOrders(c.checkItems).map(ci => ({
      name:     ci.name,
      category: orderTypeMeta(ci.type).category,
      itemId:   ci.id || null,
      itemType: orderTypeMeta(ci.type).itemType,
    }))
  }

  // ── 健康管理方案（随访节点）────────────────────────────────
  if (tpl.type === 'health_management') {
    return (c.followUpPlans || []).map(fp => ({
      name:     fp.name,
      category: '随访方案',
    }))
  }

  // ── 营养干预方案 ──────────────────────────────────────────
  if (tpl.type === 'nutrition') {
    const items = []
    const meals = [
      { timeKey: 'breakfastTime', key: 'breakfast', label: '早餐' },
      { timeKey: 'lunchTime',     key: 'lunch',     label: '午餐' },
      { timeKey: 'dinnerTime',    key: 'dinner',     label: '晚餐' },
      { timeKey: 'snackTime',     key: 'snack',      label: '加餐' },
    ]
    meals.forEach(m => {
      if (c[m.key]) {
        const t = c[m.timeKey] ? `（${c[m.timeKey]}）` : ''
        items.push({ name: `${m.label}${t}：${c[m.key]}`, category: '饮食干预' })
      }
    })
    if (c.dailyWater)           items.push({ name: `每日饮水：${c.dailyWater} ml`, category: '饮食干预' })
    if (c.dietPrinciple)        items.push({ name: `膳食原则：${c.dietPrinciple}`, category: '饮食干预' })
    if (c.cookingMethod)        items.push({ name: `烹饪方式：${c.cookingMethod}`, category: '饮食干预' })
    if (c.mealOrder)            items.push({ name: `进餐顺序：${c.mealOrder}`, category: '饮食干预' })
    if (c.allowedFoods)         items.push({ name: `推荐食物：${c.allowedFoods}`, category: '饮食干预' })
    if (c.forbiddenFoods)       items.push({ name: `禁忌食物：${c.forbiddenFoods}`, category: '饮食干预' })
    if (c.notes)                items.push({ name: '备注', notes: c.notes, category: '营养干预' })
    if (c.nutritionSupplements) items.push({ name: `营养素补充：${c.nutritionSupplements}`, category: '营养干预' })
    if (c.exerciseSuggestion)   items.push({ name: `运动建议：${c.exerciseSuggestion}`, category: '运动干预' })
    return items
  }

  // ── 就医协助方案 ──────────────────────────────────────────
  if (tpl.type === 'medical_assist') {
    const items = []
    if (c.hospital) {
      const campus = c.campus ? ` · ${c.campus}` : ''
      const dept   = c.department ? ` · ${c.department}` : ''
      const expert = c.expert     ? `（${c.expert}）`    : ''
      items.push({ name: `就诊：${c.hospital}${campus}${dept}${expert}`, category: '就医协助' })
    }
    if (c.datetime)  items.push({ name: `就医时间：${c.datetime}`, category: '就医协助' })
    if (c.staffName) items.push({ name: `服务专员：${c.staffName}`, category: '就医协助' })
    if (c.tasks) {
      c.tasks.split('\n').filter(t => t.trim()).forEach(task => {
        items.push({ name: task.trim(), category: '就医协助' })
      })
    }
    if (c.transport) items.push({ name: `交通接送：${c.transport}`, category: '就医协助' })
    if (c.hotel)     items.push({ name: `住宿安排：${c.hotel}`, category: '就医协助' })
    if (c.notes)     items.push({ name: `备注：${c.notes}`, category: '就医协助' })
    return items
  }

  // ── 运动复健方案 ──────────────────────────────────────────
  if (tpl.type === 'rehab') {
    const items = []
    if (c.goal)       items.push({ name: `复健目标：${c.goal}`, category: '运动复健' })
    if (c.weeklyFreq) items.push({ name: `训练频率：${c.weeklyFreq}`, category: '运动复健' })
    if (c.duration)   items.push({ name: `每次时长：${c.duration} 分钟`, category: '运动复健' })
    if (c.exercises) {
      c.exercises.split('\n').filter(e => e.trim()).forEach(ex => {
        items.push({ name: ex.trim(), category: '运动复健' })
      })
    }
    if (c.precautions)  items.push({ name: `注意事项：${c.precautions}`, category: '运动复健' })
    if (c.progression)  items.push({ name: `进阶计划：${c.progression}`, category: '运动复健' })
    return items
  }

  // ── 中医养生方案 ──────────────────────────────────────────
  if (tpl.type === 'tcm') {
    const items = []
    if (c.chineseMedicine) items.push({ name: `中药调理：${c.chineseMedicine}`, category: '中医养生' })
    if (c.acupuncture)     items.push({ name: `针灸推拿：${c.acupuncture}`, category: '中医养生' })
    if (c.diet)            items.push({ name: `饮食宜忌：${c.diet}`, category: '中医养生' })
    if (c.lifestyle)       items.push({ name: `起居建议：${c.lifestyle}`, category: '中医养生' })
    if (c.other)           items.push({ name: c.other, category: '中医养生' })
    return items
  }

  // ── 心理咨询方案 ──────────────────────────────────────────
  if (tpl.type === 'psychology') {
    const items = []
    if (c.frequency)  items.push({ name: `咨询频次：${c.frequency}`, category: '心理咨询' })
    if (c.duration)   items.push({ name: `每次时长：${c.duration} 分钟`, category: '心理咨询' })
    if (c.mode)       items.push({ name: `咨询方式：${c.mode}`, category: '心理咨询' })
    if (c.homework) {
      c.homework.split('\n').filter(h => h.trim()).forEach(hw => {
        items.push({ name: hw.trim(), category: '心理咨询' })
      })
    }
    if (c.assessmentTools) {
      c.assessmentTools.split('\n').filter(t => t.trim()).forEach(tool => {
        items.push({ name: `评估工具：${tool.trim()}`, category: '心理咨询' })
      })
    }
    return items
  }

  return []
}

// ── 就医协助方案：两步创建弹窗 ────────────────────────────────────────
function MedicalAssistPlanModal({ onClose, onSaved, initialPatientId = '', initialPatientName = '', reservedOrderId = '', reservedProductName = '', giftId = '', giftServiceName = '', annualExpert = false }) {
  const canViewMedicalResources = usePermission()('medical_resources', 'view')
  const [step, setStep] = useState(1)
  const [templates, setTemplates] = useState([])
  const [templateQuery, setTemplateQuery] = useState('')
  const [loadingTpls, setLoadingTpls] = useState(true)
  const [tplError, setTplError] = useState('')
  const [selectedTpl, setSelectedTpl] = useState(null)
  const [medicalAssistants, setMedicalAssistants] = useState([])
  const [workflowProducts, setWorkflowProducts] = useState([])
  const [workflowProductId, setWorkflowProductId] = useState('')
  const [resourceKnowledge, setResourceKnowledge] = useState([])
  const [selectedResourceIds, setSelectedResourceIds] = useState([])

  // 模板内容字段（与管理端完全一致）
  const [form, setForm] = useState({
    name: '', templateName: '', assistanceType: '', hospital: '', campus: '', department: '', expert: '', consultations: [{ department: '', expert: '' }], clinicType: '', insuranceUse: '', insurerName: '', settlementMethod: 'pending',
    staffId: '', staffName: '', supervisorId: '', followUpPlanId: '', followUpPlanName: '', followUpPlans: [], serviceDomain: '', serviceMode: '', serviceDate: '', serviceTime: '', escortDepartments: [{ department: '', expert: '', time: '' }], escortExams: [{ item: '', department: '', expert: '', time: '', precautions: '' }], escortTreatments: [{ item: '', department: '', time: '', medicalOrder: '', precautions: '', course: '' }], transport: '', tasks: '', hotel: '', notes: '',
    preferredDateStart: '', preferredDateEnd: '', appointmentTargets: [{ hospital: '', campus: '', department: '', expert: '' }], sourceMedicationId: '', medicationOptions: [], medicationItems: [{ sourceMedicationId: '', medicationName: '', medicationBrand: '', medicationSpecification: '', medicationQuantity: '' }], medicationName: '', medicationBrand: '', medicationSpecification: '', medicationQuantity: '', medicationAutoFilled: false, medicationAutoSource: '', institutionType: '', platformName: '', pharmacyName: '', pharmacyAddress: '', purchasePath: '', paymentMethod: '', deliveryTime: '', agencyExams: [{ item: '', department: '', expert: '', notes: '' }],
  })
  const set = (k, v) => {
    setForm(prev => ({ ...prev, [k]: v }))
    setError('')
  }

  const [patientId, setPatientId] = useState(initialPatientId)
  const [assignedPlanner, setAssignedPlanner] = useState(null)
  const [patientReports, setPatientReports] = useState([])
  const [selectedReportIds, setSelectedReportIds] = useState([])
  const [noMaterialsConfirmed, setNoMaterialsConfirmed] = useState(false)
  const [patientReportsLoaded, setPatientReportsLoaded] = useState(false)
  const [description, setDescription] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const isMedicalProxy = /医疗代诊/.test(selectedTpl?.name || '')
  const isExpertAppointment = selectedTpl?.content?.assistanceType === 'expert_appointment' || /专家约诊/.test(selectedTpl?.name || '')
  const isMedicationProxy = /代配药|代取药/.test(selectedTpl?.name || '')
  const isAgencyService = selectedTpl?.content?.assistanceType === 'agency' || (/医务代办服务-/.test(selectedTpl?.name || '') && !isMedicationProxy)
  const isAgencyExamBooking = isAgencyService && /代约检/.test(selectedTpl?.name || '')
  const isExamEscort = /陪同检查/.test(selectedTpl?.name || '')
  const isTreatmentEscort = /陪同治疗/.test(selectedTpl?.name || '')
  const isMedicalEscort = isExamEscort || isTreatmentEscort || /陪同就医|就医陪同/.test(selectedTpl?.name || '')
  const isOutpatientService = /门诊一站式/.test(`${selectedTpl?.name || ''} ${form.name || ''}`)

  useEffect(() => {
    setAssignedPlanner(null)
    if (!patientId) return
    let active = true
    staffAPI.getPatient(patientId).then(res => {
      if (active) setAssignedPlanner(res.data?.user?.assignedHealthPlanner || null)
    }).catch(err => { if (active) setError(err.message || '读取客户健康规划师失败') })
    return () => { active = false }
  }, [patientId])

  useEffect(() => {
    if (!patientId || !isMedicationProxy) return
    let active = true
    setForm(prev => ({ ...prev, sourceMedicationId: '', medicationOptions: [], medicationItems: [{ sourceMedicationId: '', medicationName: '', medicationBrand: '', medicationSpecification: '', medicationQuantity: '' }], medicationName: '', medicationBrand: '', medicationSpecification: '', medicationQuantity: '', medicationAutoFilled: false, medicationAutoSource: '' }))
    staffAPI.getMedicationProxyDefaults(patientId).then(res => {
      if (!active) return
      const defaults = res.data || {}
      if (!defaults.medicationName && !defaults.medicationBrand && !defaults.medicationQuantity) {
        setForm(prev => ({ ...prev, medicationOptions: defaults.medicationOptions || [] }))
        return
      }
      setForm(prev => ({
        ...prev,
        sourceMedicationId: defaults.sourceMedicationId || '',
        medicationOptions: defaults.medicationOptions || [],
        medicationName: defaults.medicationName || '',
        medicationBrand: defaults.medicationBrand || '',
        medicationSpecification: defaults.medicationSpecification || '',
        medicationQuantity: defaults.medicationQuantity || '',
        medicationItems: [{ sourceMedicationId: defaults.sourceMedicationId || '', medicationName: defaults.medicationName || '', medicationBrand: defaults.medicationBrand || '', medicationSpecification: defaults.medicationSpecification || '', medicationQuantity: defaults.medicationQuantity || '' }],
        institutionType: defaults.institutionType || '',
        hospital: defaults.hospital || '',
        campus: defaults.campus || '',
        department: defaults.department || '',
        expert: defaults.expert || '',
        platformName: defaults.platformName || '',
        pharmacyName: defaults.pharmacyName || '',
        pharmacyAddress: defaults.pharmacyAddress || '',
        purchasePath: defaults.purchasePath || '',
        paymentMethod: defaults.paymentMethod || '',
        deliveryTime: defaults.deliveryTime || '',
        medicationAutoFilled: true,
        medicationAutoSource: defaults.sourceLabel || '配药随访计划',
      }))
    }).catch(err => { if (active) setError(err.message || '读取客户配药提醒失败') })
    return () => { active = false }
  }, [patientId, isMedicationProxy])

  useEffect(() => {
    let active = true
    setNoMaterialsConfirmed(false)
    setPatientReportsLoaded(false)
    setPatientReports([])
    setSelectedReportIds([])
    if (!patientId || !isMedicalProxy) return () => { active = false }
    staffAPI.getPatientReports(patientId).then(res => {
      if (!active) return
      const audited = (res.data || []).filter(report => report.audit_status === 'audited')
      setPatientReports(audited)
      setPatientReportsLoaded(true)
    }).catch(err => { if (active) setError(err.message || '加载客户资料失败') })
    return () => { active = false }
  }, [patientId, isMedicalProxy])

  useEffect(() => {
    // 模板是创建方案的必要数据；辅助资料各自加载，不能因某项无权限阻断模板选择。
    staffAPI.getPlanTemplates('medical_assist')
      .then(res => setTemplates(res.data || []))
      .catch(err => setTplError(err.message || '加载模板失败'))
      .finally(() => setLoadingTpls(false))
    staffAPI.getStaffList({ roles: 'medicalAssistant,healthPlanner' })
      .then(res => setMedicalAssistants(res.data || []))
      .catch(() => {})
    staffAPI.getWorkflowProducts('checkup')
      .then(res => {
        setWorkflowProducts(res.data || [])
        if ((res.data || []).length === 1) setWorkflowProductId(res.data[0]._id)
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (!canViewMedicalResources) return
    staffAPI.getMedicalResourceKnowledge()
      .then(res => setResourceKnowledge(res.data || []))
      .catch(() => setResourceKnowledge([]))
  }, [canViewMedicalResources])

  const selectTemplate = (tpl) => {
    setSelectedTpl(tpl)
    const c = tpl.content || {}
    setForm({
      name:      tpl.name || '',
      templateName: tpl.name || '',
      assistanceType: c.assistanceType || '',
      hospital:  c.hospital  || '',
      campus:    c.campus    || '',
      department:c.department|| '',
      expert:    c.expert    || '',
      consultations: Array.isArray(c.consultations) && c.consultations.length ? c.consultations.map(item => ({ department: item.department || '', expert: item.expert || '' })) : [{ department: c.department || '', expert: c.expert || '' }],
      appointmentTargets: Array.isArray(c.appointmentTargets) && c.appointmentTargets.length ? c.appointmentTargets.map(item => ({ hospital: item.hospital || '', campus: item.campus || '', department: item.department || '', expert: item.expert || '' })) : [{ hospital: c.hospital || '', campus: c.campus || '', department: c.department || '', expert: c.expert || '' }],
      escortDepartments: Array.isArray(c.escortDepartments) && c.escortDepartments.length ? c.escortDepartments.map(item => ({ department: item.department || '', expert: item.expert || '', time: item.time || '' })) : [{ department: c.department || '', expert: c.expert || '', time: '' }],
      escortExams: Array.isArray(c.escortExams) && c.escortExams.length ? c.escortExams.map(item => ({ item: item.item || '', department: item.department || '', expert: item.expert || '', time: item.time || '', precautions: item.precautions || '' })) : [{ item: c.examItem || '', department: c.department || '', expert: c.expert || '', time: '', precautions: c.examPrecautions || '' }],
      escortTreatments: Array.isArray(c.escortTreatments) && c.escortTreatments.length ? c.escortTreatments.map(item => ({ item: item.item || '', department: item.department || '', time: item.time || '', medicalOrder: item.medicalOrder || '', precautions: item.precautions || '', course: item.course || '' })) : [{ item: c.treatmentItem || '', department: c.department || '', time: '', medicalOrder: c.medicalOrder || '', precautions: c.treatmentPrecautions || '', course: c.treatmentCourse || '' }],
      clinicType: c.clinicType || '',
      insuranceUse: c.insuranceUse || '',
      insurerName: c.insurerName || '',
      settlementMethod: c.settlementMethod || 'pending',
      staffId:   c.staffId || '',
      staffName: c.staffName || '',
      supervisorId: c.supervisorId || '',
      followUpPlanId: c.followUpPlanId || '',
      followUpPlanName: c.followUpPlanName || '',
      followUpPlans: c.followUpPlans?.length ? c.followUpPlans : (c.followUpPlanId ? [{ id: c.followUpPlanId, name: c.followUpPlanName || '已关联方案' }] : []),
      serviceDomain: c.serviceDomain || '',
      serviceMode: c.serviceMode || '',
      serviceDate: c.serviceDate || (c.datetime && /^\d{4}-\d{2}-\d{2}/.test(c.datetime) ? c.datetime.slice(0, 10) : ''),
      serviceTime: c.serviceTime || (c.datetime && !/^\d{4}-\d{2}-\d{2}$/.test(c.datetime) ? c.datetime.replace(/^\d{4}-\d{2}-\d{2}\s*/, '') : ''),
      transport: c.transport || '',
      tasks:     c.tasks     || '',
      hotel:     c.hotel     || '',
      notes:     c.notes     || '',
      preferredDateStart: '',
      preferredDateEnd: '',
      sourceMedicationId: '', medicationOptions: [], medicationItems: [{ sourceMedicationId: '', medicationName: '', medicationBrand: '', medicationSpecification: '', medicationQuantity: '' }], medicationName: '', medicationBrand: '', medicationSpecification: '', medicationQuantity: '', medicationAutoFilled: false, medicationAutoSource: '', institutionType: '', platformName: '', pharmacyName: '', pharmacyAddress: '', purchasePath: '', paymentMethod: '', deliveryTime: '', agencyExams: [{ item: '', department: '', expert: '', notes: '' }],
    })
    setStep(2)
    setError('')
    setSelectedResourceIds([])
  }

  const toggleResourceKnowledge = resourceId => {
    const id = String(resourceId)
    if (selectedResourceIds.includes(id)) {
      setSelectedResourceIds(ids => ids.filter(item => item !== id))
      return
    }
    const resource = resourceKnowledge.find(item => String(item._id) === id)
    const appointment = resource?.appointmentInfo || {}
    const noteParts = [
      appointment.advanceDays ? `建议提前期：${appointment.advanceDays}` : '',
      Array.isArray(appointment.materials) && appointment.materials.length ? `资料清单：${appointment.materials.join('、')}` : '',
      appointment.feeAndInsurance ? `费用/保险：${appointment.feeAndInsurance}` : '',
      resource?.precautions ? `注意事项：${resource.precautions}` : '',
      resource?.serviceBoundary ? `服务边界：${resource.serviceBoundary}` : '',
      resource?.riskNotice ? `风险提示：${resource.riskNotice}` : '',
    ].filter(Boolean)
    const block = noteParts.length ? `【资源引用：${resource.title}】\n${noteParts.join('\n')}` : ''
    setSelectedResourceIds(ids => [...ids, id])
    if (block) setForm(current => ({ ...current, notes: current.notes ? `${current.notes}\n\n${block}` : block }))
  }

  const handleSubmit = async () => {
    const outpatientService = isOutpatientService
    const checkupOneStop = /体检一站式服务/.test(selectedTpl?.name || '')
    if (!patientId) { setError('请搜索并选择会员'); return }
    if (!isMedicalEscort && !form.name.trim()) { setError('请填写方案名称'); return }
    if (!isMedicalProxy && !isExpertAppointment && !form.serviceDate) { setError('请选择服务日期'); return }
    if (outpatientService && (!form.hospital.trim() || !form.consultations?.length || form.consultations.length > 12 || form.consultations.some(row => !row.department.trim() || row.department.length > 100 || row.expert.length > 100))) { setError('请填写医院及1至12组就诊科室，专家可留空'); return }
    if (isMedicationProxy && (!form.medicationItems?.length || form.medicationItems.length > 12 || form.medicationItems.some(row => !row.medicationName.trim() || !row.medicationBrand.trim() || !row.medicationSpecification.trim() || !row.medicationQuantity.trim()))) { setError('请逐项确认1至12种药物的名称、品牌、规格和数量'); return }
    if (isMedicationProxy && !['hospital', 'online', 'pharmacy'].includes(form.institutionType)) { setError('请选择配备机构'); return }
    if (isMedicationProxy && form.institutionType === 'hospital' && !form.hospital.trim()) { setError('请填写配药医院'); return }
    if (isMedicationProxy && form.institutionType === 'online' && (!form.platformName.trim() || !form.purchasePath.trim())) { setError('请填写线上平台和购买路径'); return }
    if (isMedicationProxy && form.institutionType === 'pharmacy' && !form.pharmacyName.trim()) { setError('请填写线下药房'); return }
    if (isExpertAppointment && (!form.appointmentTargets?.length || form.appointmentTargets.length > 12 || form.appointmentTargets.some(row => !row.hospital.trim() || !row.department.trim()) || !form.preferredDateStart || !form.preferredDateEnd || form.preferredDateEnd < form.preferredDateStart)) { setError('请逐项填写1至12个预约目标的医院、科室和有效的期望日期区间'); return }
    if (isExpertAppointment && (!form.clinicType || !form.insuranceUse)) { setError('请选择门诊类型和费用与保险方式'); return }
    if (isMedicalProxy && (!form.hospital.trim() || !form.department.trim() || !form.expert.trim() || !form.proxyGoal?.trim() || !form.communicationContent?.trim())) { setError('请完整填写医院、科室、专家、代诊目标和交流内容'); return }
    if (isMedicalProxy && !patientReportsLoaded) { setError('客户资料尚未加载完成，请稍后重试'); return }
    if (isMedicalProxy && !selectedReportIds.length && !(isNoReportMedicalProxyPilot(patientId) && noMaterialsConfirmed)) { setError('请从客户既有资料中选择至少一份已审核资料'); return }
    if (checkupOneStop && !workflowProductId) { setError('请选择 Admin 已发布的体检服务流程'); return }
    if (checkupOneStop && !description.trim()) { setError('请填写具体服务需求'); return }
    if (isAgencyExamBooking && (!form.agencyExams?.length || form.agencyExams.length > 12 || form.agencyExams.some(row => !row.item.trim()))) { setError('请逐项填写1至12个代约检查项目'); return }
    if (isAgencyService && !isAgencyExamBooking && !form.tasks.trim()) { setError('请填写本次代办事项'); return }
    if (!assignedPlanner?._id) { setError('该客户尚未分配健康规划师，请先在客户档案中分配'); return }
    if (isMedicalEscort && (!form.hospital.trim() || !form.serviceDate || !form.serviceTime.trim() || !form.tasks.trim())) { setError('请完整填写服务日期时间、医院和具体服务事项'); return }
    if (isMedicalEscort && !isExamEscort && !isTreatmentEscort && (!form.escortDepartments?.length || form.escortDepartments.some(item => !item.department.trim()))) { setError('请填写每个就诊科室'); return }
    if (isExamEscort && (!form.escortExams?.length || form.escortExams.some(item => !item.item.trim()))) { setError('请填写每个检查项目'); return }
    if (isTreatmentEscort && (!form.escortTreatments?.length || form.escortTreatments.some(item => !item.item.trim() || !item.medicalOrder.trim()))) { setError('请填写每项治疗项目及已确认的医嘱或治疗依据'); return }
    if (!isAgencyService && !isMedicalEscort && !isMedicationProxy && !isMedicalProxy && !isExpertAppointment && !checkupOneStop && !outpatientService && !form.staffId) { setError('请选择就医专员'); return }
    if (!isMedicalEscort && !isMedicationProxy && !isMedicalProxy && !isExpertAppointment && !(form.followUpPlans?.length || form.followUpPlanId)) { setError('所选模板尚未关联 Admin 岗位任务方案，请先在 Admin 完成配置'); return }
    setError(''); setSaving(true)
    try {
      if (isMedicalProxy || isExpertAppointment || isMedicationProxy) {
        const medicationItems = isMedicationProxy ? form.medicationItems.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, String(value || '').trim()]))) : []
        const firstMedication = medicationItems[0] || {}
        const appointmentTargets = isExpertAppointment ? form.appointmentTargets.map(row => ({ hospital: row.hospital.trim(), campus: row.campus.trim(), department: row.department.trim(), expert: row.expert.trim() })) : []
        const firstTarget = appointmentTargets[0]
        await staffAPI.startStaffMedicalProxy(patientId, { reservedOrderId, giftId, hospital: firstTarget?.hospital || form.hospital.trim(), campus: firstTarget?.campus || form.campus.trim(), department: firstTarget?.department || form.department.trim(), expert: firstTarget?.expert || form.expert.trim(), appointmentTargets, clinicType: form.clinicType, insuranceUse: form.insuranceUse, insurerName: form.insurerName.trim(), settlementMethod: form.settlementMethod, proxyGoal: form.proxyGoal?.trim() || '', communicationContent: form.communicationContent?.trim() || '', selectedReportIds, noMaterialsConfirmed: isMedicalProxy && !selectedReportIds.length && noMaterialsConfirmed, appointmentOnly: isExpertAppointment, medicationProxy: isMedicationProxy, ...firstMedication, medicationItems, institutionType: form.institutionType, platformName: form.platformName.trim(), pharmacyName: form.pharmacyName.trim(), pharmacyAddress: form.pharmacyAddress.trim(), purchasePath: form.purchasePath.trim(), paymentMethod: form.paymentMethod, expectedDeliveryDate: isMedicationProxy ? form.serviceDate : '', deliveryTime: form.deliveryTime.trim(), preferredDateStart: isMedicationProxy ? form.serviceDate : form.preferredDateStart, preferredDateEnd: isMedicationProxy ? form.serviceDate : form.preferredDateEnd, serviceTime: form.serviceTime, notes: form.notes })
        onSaved()
        return
      }
      if (isMedicalEscort) {
        await staffAPI.startStaffMedicalProxy(patientId, {
          medicalEscort: true,
          reservedOrderId,
          giftId,
          escortCategory: isExamEscort ? 'exam' : isTreatmentEscort ? 'treatment' : 'consultation',
          escortDate: form.serviceDate,
          escortTime: form.serviceTime.trim(),
          hospital: form.hospital.trim(),
          campus: form.campus.trim(),
          department: (isExamEscort ? form.escortExams[0].department : isTreatmentEscort ? form.escortTreatments[0].department : form.escortDepartments[0].department).trim(),
          expert: (isExamEscort ? form.escortExams[0].expert : isTreatmentEscort ? '' : form.escortDepartments[0].expert).trim(),
          ...(isExamEscort ? { escortExams: form.escortExams.map(item => ({ item: item.item.trim(), department: item.department.trim(), expert: item.expert.trim(), time: item.time.trim(), precautions: item.precautions.trim() })) } : isTreatmentEscort ? { escortTreatments: form.escortTreatments.map(item => ({ item: item.item.trim(), department: item.department.trim(), time: item.time.trim(), medicalOrder: item.medicalOrder.trim(), precautions: item.precautions.trim(), course: item.course.trim() })) } : { escortDepartments: form.escortDepartments.map(item => ({ department: item.department.trim(), expert: item.expert.trim(), time: item.time.trim() })) }),
          escortGoal: form.tasks.trim(),
          medicalAssistantId: form.staffId || '',
          transport: form.transport.trim(),
          hotel: form.hotel.trim(),
          notes: form.notes.trim(),
        })
        onSaved()
        return
      }
      if (checkupOneStop) {
        await staffAPI.generateAIAnnualCheckupPlan(patientId, selectedTpl._id, description.trim(), workflowProductId, form.serviceDate, description.trim())
        onSaved()
        return
      }
      // items 从内容字段派生
      const items = []
      if (outpatientService) {
        form.consultations.forEach(row => items.push({ name: `就诊：${form.hospital.trim()}${form.campus.trim() ? ` · ${form.campus.trim()}` : ''} · ${row.department.trim()}${row.expert.trim() ? `（${row.expert.trim()}）` : ''}`, category: '就医协助' }))
      } else if (form.hospital) {
        const campus = form.campus ? ` · ${form.campus}` : ''
        const dept = form.department ? ` · ${form.department}` : ''
        const exp  = form.expert     ? `（${form.expert}）`    : ''
        items.push({ name: `就诊：${form.hospital}${campus}${dept}${exp}`, category: '就医协助' })
      }
      items.push({ name: `服务日期：${form.serviceDate}`, category: '就医协助' })
      if (form.serviceTime) items.push({ name: `具体时间：${form.serviceTime}`, category: '就医协助' })
      if (!isAgencyService && form.staffName) items.push({ name: `服务专员：${form.staffName}`, category: '就医协助' })
      if (!isAgencyService && form.transport) items.push({ name: `交通接送：${form.transport}`, category: '就医协助' })
      if (isAgencyExamBooking) form.agencyExams.forEach(row => items.push({ name: `代约检查：${row.item.trim()}${row.department.trim() ? ` · ${row.department.trim()}` : ''}`, category: '就医协助' }))
      if (!isAgencyExamBooking && form.tasks) form.tasks.split('\n').filter(t => t.trim()).forEach(t =>
        items.push({ name: t.trim(), category: '就医协助' })
      )
      if (!isAgencyService && form.hotel) items.push({ name: `住宿安排：${form.hotel}`, category: '就医协助' })
      if (form.notes) items.push({ name: `备注：${form.notes}`,     category: '就医协助' })

      const { consultations: consultationDraft, ...baseForm } = form
      const created = await staffAPI.createPlan({
        reservedOrderId,
        giftId,
        patientId, type: 'medical_assist', title: form.name,
        description: isAgencyService ? '' : description, year: Number(form.serviceDate.slice(0, 4)), items,
        content: {
          ...baseForm,
          ...(outpatientService ? { consultations: consultationDraft.map(row => ({ department: row.department.trim(), expert: row.expert.trim() })) } : {}),
          resourceReferences: selectedResourceIds.map(resourceId => ({ resourceId })),
          supervisorId: assignedPlanner._id,
          ...(isAgencyService ? { staffId: '', staffName: '', transport: '', hotel: '' } : {}),
          ...(isAgencyExamBooking ? { tasks: form.agencyExams.map(row => [row.item, row.department, row.expert, row.notes].filter(Boolean).join(' · ')).join('\n') } : {}),
          datetime: [form.serviceDate, form.serviceTime].filter(Boolean).join(' '),
        },
      })
      if (reservedOrderId || giftId) {
        try { await staffAPI.pushPlan(created.data._id) }
        catch (pushError) { onSaved({ planId: created.data._id, warning: `方案已保存，但启动未完成：${pushError.message}。请在方案页完成后推送。` }); return }
      }
      onSaved({ planId: created.data?._id })
    } catch (err) { setError(err.message) }
    finally { setSaving(false) }
  }

  const inputStyle = { width: '100%', padding: '7px 10px', border: '1px solid #E0D9CE', borderRadius: 8, fontSize: 13, boxSizing: 'border-box', fontFamily: 'inherit' }
  const checkupOneStop = /体检一站式服务/.test(selectedTpl?.name || '')
  const normalizedTemplateQuery = templateQuery.trim().toLocaleLowerCase()
  const visibleTemplates = normalizedTemplateQuery
    ? templates.filter(tpl => [tpl.name, tpl.content?.hospital, tpl.content?.campus, tpl.content?.department, tpl.content?.expert]
      .some(value => String(value || '').toLocaleLowerCase().includes(normalizedTemplateQuery)))
    : templates
  const supportedMedicalTemplate = tpl => /医务代办|医疗代诊|专家约诊|代配药|代取药|代配营养素|陪同检查|陪同治疗|陪同就医|就医陪同|门诊一站式/.test(tpl.name || '')
  const targetServiceName = annualExpert ? '专家约诊服务' : giftId ? giftServiceName : reservedProductName
  const matchingTemplates = giftId && !giftServiceName ? visibleTemplates.filter(supportedMedicalTemplate) : targetServiceName
    ? visibleTemplates.filter(tpl => {
      const name = String(tpl.name || '')
      if (targetServiceName === '就医协助服务') return supportedMedicalTemplate(tpl)
      if (/代办/.test(targetServiceName)) return /代办|代配药|代取药|代配营养素/.test(name)
      if (/陪同检查|陪检/.test(targetServiceName)) return /陪同检查|陪检/.test(name)
      if (/陪同治疗/.test(targetServiceName)) return /陪同治疗/.test(name)
      if (/陪同|陪诊/.test(targetServiceName)) return /陪同就医|就医陪同|陪诊/.test(name)
      if (/代诊/.test(targetServiceName)) return /代诊/.test(name)
      if (/约诊/.test(targetServiceName)) return /约诊/.test(name)
      return name.includes(targetServiceName.replace(/服务$/, ''))
    }) : visibleTemplates
  // 注意：作为函数调用而非 JSX 组件，避免每次 render 创建新组件导致输入框失焦
  const renderField = (label, fieldKey, rows, placeholder) => (
    <div className="form-group" style={{ marginBottom: 0 }}>
      <label className="form-label">{label}</label>
      {rows
        ? <textarea rows={rows} value={form[fieldKey]} onChange={e => set(fieldKey, e.target.value)} placeholder={placeholder} style={{ ...inputStyle, resize: 'vertical' }} />
        : <input type="text" value={form[fieldKey]} onChange={e => set(fieldKey, e.target.value)} placeholder={placeholder} style={inputStyle} />
      }
    </div>
  )

  // ── Step 1：模板选择 ──────────────────────────────────────────────
  if (step === 1) return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ maxWidth: 520 }}>
        <div className="modal-header">
          <h3 className="modal-title">新建就医协助方案 — 选择方案模板</h3>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>
        <div className="modal-body" style={{ maxHeight: 440, overflowY: 'auto' }}>
          <input
            type="search"
            value={templateQuery}
            onChange={e => setTemplateQuery(e.target.value)}
            placeholder="搜索方案模板名称、医院、科室或专家"
            aria-label="搜索就医协助方案模板"
            style={{ ...inputStyle, marginBottom: 12 }}
          />
          {loadingTpls && <div style={{ padding: 20, textAlign: 'center', color: '#aaa' }}>加载模板中...</div>}
          {tplError && <div style={{ color: '#DC3545', fontSize: 13, padding: '8px 12px', background: '#FEF2F2', borderRadius: 8 }}>⚠️ {tplError}</div>}
          {!loadingTpls && !tplError && templates.length === 0 && (
            <div style={{ padding: 20, textAlign: 'center', color: '#aaa' }}>暂无可用模板，请先在超管后台创建就医协助方案模板</div>
          )}
          {!loadingTpls && !tplError && templates.length > 0 && matchingTemplates.length === 0 && (
            <div style={{ padding: 20, textAlign: 'center', color: '#aaa' }}>没有匹配的方案模板</div>
          )}
          {reservedOrderId && <div style={{ marginBottom: 12, color: '#1E6B50', fontSize: 13 }}>本次服务：{reservedProductName} · 已关联现有服务订单；提交后沿用原订单。</div>}
          {annualExpert && <div style={{ marginBottom: 12, color: '#1E6B50', fontSize: 13 }}>年度会员专家约诊服务期内不限次；提交后记录本次服务过程，不核销次数。</div>}
          {giftId && <div style={{ marginBottom: 12, color: '#1E6B50', fontSize: 13 }}>本次使用会员赠送权益；提交服务后记入该赠送记录，不生成付费订单。</div>}
          {matchingTemplates.map(tpl => {
            const c = tpl.content || {}
            const summary = [c.hospital, c.campus, c.department, c.expert].filter(Boolean).join(' · ')
            return (
              <div key={tpl._id} onClick={() => selectTemplate(tpl)}
                style={{ border: '1px solid #E0D9CE', borderRadius: 10, padding: '14px 18px', marginBottom: 10, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 14 }}
                onMouseEnter={e => { e.currentTarget.style.border = '1px solid #DC2626'; e.currentTarget.style.background = '#FEF2F2' }}
                onMouseLeave={e => { e.currentTarget.style.border = '1px solid #E0D9CE'; e.currentTarget.style.background = '#fff' }}
              >
                <span style={{ fontSize: 26 }}>🏥</span>
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 600, fontSize: 14, color: '#1A2B24' }}>{tpl.name}</div>
                  {summary && <div style={{ fontSize: 12, color: '#8AA89C', marginTop: 2 }}>{summary}</div>}
                  {c.datetime && <div style={{ fontSize: 12, color: '#4A6558', marginTop: 2 }}>服务时间：{c.datetime}</div>}
                </div>
                <span style={{ color: '#DC2626', fontSize: 18 }}>→</span>
              </div>
            )
          })}
        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose}>取消</button>
        </div>
      </div>
    </div>
  )

  // ── Step 2：完整内容表单 ──────────────────────────────────────────
  return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ maxWidth: 600, maxHeight: '92vh', display: 'flex', flexDirection: 'column' }}>
        <div className="modal-header">
          <h3 className="modal-title">{isExamEscort ? '发起陪同检查服务' : isTreatmentEscort ? '发起陪同治疗服务' : isMedicalEscort ? '发起陪同就医服务' : '新建就医协助方案'}</h3>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>
        {error && <div className="login-err" style={{ margin: '0 20px 8px' }}>⚠️ {error}</div>}
        <div className="modal-body" style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>

          {/* 已选模板 */}
          <div style={{ background: '#FEF2F2', borderRadius: 8, padding: '8px 14px', fontSize: 13, color: '#DC2626', display: 'flex', alignItems: 'center', gap: 8 }}>
            <span>已选模板：<strong>{selectedTpl?.name}</strong></span>
            <button type="button" onClick={() => setStep(1)}
              style={{ marginLeft: 'auto', fontSize: 12, color: '#DC2626', background: 'none', border: '1px solid #DC2626', borderRadius: 14, padding: '2px 10px', cursor: 'pointer' }}>
              更换模板
            </button>
          </div>

          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">搜索会员 *</label>
            <PatientSearchInput value={patientId} onChange={setPatientId} initialSelectedId={initialPatientId} initialSelectedName={initialPatientName} />
          </div>

          <div style={{ padding: '10px 12px', background: '#EFF8F4', borderRadius: 8, fontSize: 13, color: '#1E6B50' }}>总督办：{assignedPlanner?.name || (patientId ? '该客户尚未分配健康规划师' : '选择会员后自动带出客户的健康规划师')}（固定由健康规划师负责）</div>

          {isMedicationProxy && <div style={{ display: 'grid', gap: 10, padding: 12, border: '1px solid #CFE4DA', borderRadius: 8, background: '#F7FBF9' }}>
            <div style={{ fontSize: 13, fontWeight: 650, color: '#1E6B50' }}>本次配备药物（可一次增加多种）</div>
            {form.medicationItems.map((row, index) => <div key={index} style={{ background: '#fff', border: '1px solid #DCE8E1', borderRadius: 8, padding: 10, display: 'grid', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}><strong>药物 {index + 1}</strong>{form.medicationItems.length > 1 && <button type="button" className="btn btn-secondary" onClick={() => set('medicationItems', form.medicationItems.filter((_, i) => i !== index))}>删除此项</button>}</div>
              {!!form.medicationOptions.length && <label className="form-group" style={{ marginBottom: 0 }}><span className="form-label">从药物档案带出（可选）</span><select className="form-input" value={row.sourceMedicationId || ''} onChange={async e => {
                const id = e.target.value
                if (!id) { set('medicationItems', form.medicationItems.map((item, i) => i === index ? { ...item, sourceMedicationId: '' } : item)); return }
                try {
                  const res = await staffAPI.getMedicationProxyDefaults(patientId, id)
                  const d = res.data || {}
                  setForm(prev => ({ ...prev, medicationItems: prev.medicationItems.map((item, i) => i === index ? { sourceMedicationId: String(d.sourceMedicationId || id), medicationName: d.medicationName || '', medicationBrand: d.medicationBrand || '', medicationSpecification: d.medicationSpecification || '', medicationQuantity: d.medicationQuantity || '' } : item) }))
                } catch (err) { setError(err.message || '读取关联药物失败') }
              }}><option value="">手动填写</option>{form.medicationOptions.map(item => <option key={item.id} value={item.id}>{item.brandName || item.name}{item.specification ? ` · ${item.specification}` : ''}</option>)}</select></label>}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                {[['medicationName', '药物名称 *'], ['medicationBrand', '品牌 *'], ['medicationSpecification', '规格 *'], ['medicationQuantity', '数量 *']].map(([key, label]) => <label key={key} className="form-group" style={{ marginBottom: 0 }}><span className="form-label">{label}</span><input className="form-input" value={row[key] || ''} onChange={e => set('medicationItems', form.medicationItems.map((item, i) => i === index ? { ...item, [key]: e.target.value } : item))} /></label>)}
              </div>
            </div>)}
            <button type="button" className="btn btn-secondary" disabled={form.medicationItems.length >= 12} onClick={() => set('medicationItems', [...form.medicationItems, { sourceMedicationId: '', medicationName: '', medicationBrand: '', medicationSpecification: '', medicationQuantity: '' }])}>＋ 增加药物</button>
            <div style={{ borderTop: '1px solid #DCE8E1', paddingTop: 10, fontSize: 13, fontWeight: 650, color: '#1E6B50' }}>配备与交付信息</div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">配备机构 *</label>
              <select className="form-input" value={form.institutionType} onChange={e => set('institutionType', e.target.value)}>
                <option value="">请选择</option><option value="hospital">医院</option><option value="online">线上平台</option><option value="pharmacy">线下药房</option>
              </select>
            </div>
            {form.institutionType === 'hospital' && <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              {renderField('配药医院 *', 'hospital', 0, '医院名称')}{renderField('院区', 'campus', 0, '院区名称')}{renderField('科室', 'department', 0, '科室名称')}{renderField('专家', 'expert', 0, '如需指定专家请填写')}
            </div>}
            {form.institutionType === 'online' && <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              {renderField('线上平台 *', 'platformName', 0, '平台名称')}{renderField('购买路径 *', 'purchasePath', 0, '链接、店铺或操作路径')}
            </div>}
            {form.institutionType === 'pharmacy' && <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              {renderField('线下药房 *', 'pharmacyName', 0, '药房名称')}{renderField('药房地址', 'pharmacyAddress', 0, '地址')}{renderField('购买路径', 'purchasePath', 0, '会员信息或购买说明')}
            </div>}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div className="form-group" style={{ marginBottom: 0 }}><label className="form-label">支付方式</label><select className="form-input" value={form.paymentMethod} onChange={e => set('paymentMethod', e.target.value)}><option value="">待健管确认</option><option value="self_pay">自费</option><option value="medical_insurance">医保</option><option value="commercial_insurance">商业保险</option></select></div>
              {renderField('期望送达时段', 'deliveryTime', 0, '如：09:00-11:30')}
            </div>
          </div>}

          {/* 方案名称 */}
          {!isMedicalEscort && renderField('方案名称 *', 'name', 0, '就医协助方案名称')}

          {checkupOneStop && <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">执行服务流程（来自 Admin） *</label>
            <select className="form-input" value={workflowProductId} onChange={e => setWorkflowProductId(e.target.value)}>
              <option value="">请选择已发布的体检服务</option>
              {workflowProducts.map(product => <option key={product._id} value={product._id}>{product.name}</option>)}
            </select>
          </div>}

          {/* 两栏布局 */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            {!isMedicationProxy && !isExpertAppointment && renderField('医院',     'hospital',   0, '医院名称')}
            {!isMedicationProxy && !isExpertAppointment && renderField('院区',     'campus',     0, '院区名称（可选）')}
            {!isMedicationProxy && !isMedicalEscort && !isExpertAppointment && !isOutpatientService && renderField('科室',     'department', 0, '科室名称')}
            {!isMedicationProxy && !isMedicalEscort && !isExpertAppointment && !isOutpatientService && renderField('专家', 'expert', 0, '专家姓名（可选）')}
            {!isAgencyService && !isMedicationProxy && !isMedicalProxy && !isExpertAppointment && !checkupOneStop && !/门诊一站式/.test(`${selectedTpl?.name || ''} ${form.name || ''}`) && <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">就医专员</label>
              <select
                className="form-input"
                value={form.staffId || ''}
                onChange={e => {
                  const selected = medicalAssistants.find(s => String(s._id) === e.target.value)
                  setForm(prev => ({ ...prev, staffId: e.target.value, staffName: selected?.name || '' }))
                }}
              >
                <option value="">请选择就医专员</option>
                {medicalAssistants.filter(s => !isMedicalEscort || s.role === 'medicalAssistant').map(s => (
                  <option key={s._id} value={s._id}>{s.name}{s.title ? ` · ${s.title}` : ''}</option>
                ))}
              </select>
            </div>}
            {!isMedicalProxy && !isExpertAppointment && <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">{form.serviceDomain === 'checkup' ? '体检日期' : '主服务日期'} *</label>
              <DateField className="form-input" type="date" value={form.serviceDate}
                onChange={e => set('serviceDate', e.target.value)} />
            </div>}
            {!isMedicalProxy && !isExpertAppointment && renderField(isMedicalEscort ? '整体时间安排 *' : '具体时间安排', 'serviceTime', 0, '如：09:30，或 09:00-11:30')}
            {!isAgencyService && !isMedicationProxy && !isMedicalProxy && !isExpertAppointment && renderField('交通接送', 'transport',  0, '是否专车、集合地点')}
          </div>

          {isOutpatientService && <div style={{ display: 'grid', gap: 10, padding: 12, border: '1px solid #CFE4DA', borderRadius: 8, background: '#F7FBF9' }}>
            <div style={{ fontWeight: 700, color: '#1E6B50' }}>本次就诊专科（可增加多组）</div>
            {form.consultations.map((row, index) => <div key={index} style={{ background: '#fff', border: '1px solid #DCE8E1', borderRadius: 8, padding: 10, display: 'grid', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}><strong>专科 {index + 1}</strong>{form.consultations.length > 1 && <button type="button" className="btn btn-secondary" onClick={() => set('consultations', form.consultations.filter((_, rowIndex) => rowIndex !== index))}>删除此项</button>}</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
                <label className="form-group" style={{ marginBottom: 0 }}><span className="form-label">科室 *</span><input className="form-input" value={row.department} placeholder="如：肿瘤外科" onChange={e => set('consultations', form.consultations.map((item, rowIndex) => rowIndex === index ? { ...item, department: e.target.value } : item))} /></label>
                <label className="form-group" style={{ marginBottom: 0 }}><span className="form-label">专家</span><input className="form-input" value={row.expert} placeholder="专家姓名（可选）" onChange={e => set('consultations', form.consultations.map((item, rowIndex) => rowIndex === index ? { ...item, expert: e.target.value } : item))} /></label>
              </div>
            </div>)}
            <button type="button" className="btn btn-secondary" style={{ justifySelf: 'start' }} disabled={form.consultations.length >= 12} onClick={() => set('consultations', [...form.consultations, { department: '', expert: '' }])}>＋ 增加就诊专科</button>
          </div>}

          {isMedicalEscort && !isExamEscort && !isTreatmentEscort && <div style={{ display: 'grid', gap: 10, padding: 12, border: '1px solid #CFE4DA', borderRadius: 8, background: '#F7FBF9' }}>
            <div style={{ fontWeight: 700, color: '#1E6B50' }}>当天就诊安排</div>
            <div style={{ fontSize: 12, color: '#60776C' }}>同一天多个科室可逐项新增；每项可记录专家和到诊时间。不同日期请分别发起服务。</div>
            {form.escortDepartments.map((item, index) => <div key={index} style={{ padding: 10, border: '1px solid #DCE8E1', borderRadius: 8, background: '#fff' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <strong>第 {index + 1} 项</strong>
                {form.escortDepartments.length > 1 && <button type="button" className="btn btn-secondary" onClick={() => set('escortDepartments', form.escortDepartments.filter((_, rowIndex) => rowIndex !== index))}>删除此项</button>}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))', gap: 10 }}>
                {[['department', '就诊科室 *', '科室名称'], ['expert', '专家', '专家姓名（可选）'], ['time', '到诊时间', '如：09:30']].map(([key, label, placeholder]) => <label key={key} className="form-group" style={{ marginBottom: 0 }}><span className="form-label">{label}</span><input type="text" value={item[key]} placeholder={placeholder} style={inputStyle} onChange={e => set('escortDepartments', form.escortDepartments.map((row, rowIndex) => rowIndex === index ? { ...row, [key]: e.target.value } : row))} /></label>)}
              </div>
            </div>)}
            <button type="button" className="btn btn-secondary" onClick={() => set('escortDepartments', [...form.escortDepartments, { department: '', expert: '', time: '' }])}>＋ 增加就诊科室</button>
          </div>}

          {isExamEscort && <div style={{ display: 'grid', gap: 10, padding: 12, border: '1px solid #CFE4DA', borderRadius: 8, background: '#F7FBF9' }}>
            <div style={{ fontWeight: 700, color: '#1E6B50' }}>当天检查安排</div>
            <div style={{ fontSize: 12, color: '#60776C' }}>每项检查单独记录项目、地点、时间和检查前注意事项；具体准备要求以开单医生及检查机构告知为准。</div>
            {form.escortExams.map((item, index) => <div key={index} style={{ padding: 10, border: '1px solid #DCE8E1', borderRadius: 8, background: '#fff', display: 'grid', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}><strong>检查 {index + 1}</strong>{form.escortExams.length > 1 && <button type="button" className="btn btn-secondary" onClick={() => set('escortExams', form.escortExams.filter((_, rowIndex) => rowIndex !== index))}>删除此项</button>}</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))', gap: 10 }}>
                {[['item', '检查项目 *', '如：甲状腺超声'], ['department', '检查科室/地点', '如：超声科'], ['expert', '检查专家', '如有指定请填写'], ['time', '检查时间', '如：10:30']].map(([key, label, placeholder]) => <label key={key} className="form-group" style={{ marginBottom: 0 }}><span className="form-label">{label}</span><input type="text" value={item[key]} placeholder={placeholder} style={inputStyle} onChange={e => set('escortExams', form.escortExams.map((row, rowIndex) => rowIndex === index ? { ...row, [key]: e.target.value } : row))} /></label>)}
              </div>
              <label className="form-group" style={{ marginBottom: 0 }}><span className="form-label">检查前注意事项</span><textarea rows={2} value={item.precautions} placeholder="填写医生或检查机构已确认的准备要求；不确定时填写待核实" style={{ ...inputStyle, resize: 'vertical' }} onChange={e => set('escortExams', form.escortExams.map((row, rowIndex) => rowIndex === index ? { ...row, precautions: e.target.value } : row))} /></label>
            </div>)}
            <button type="button" className="btn btn-secondary" onClick={() => set('escortExams', [...form.escortExams, { item: '', department: '', expert: '', time: '', precautions: '' }])}>＋ 增加检查项目</button>
          </div>}

          {isTreatmentEscort && <div style={{ display: 'grid', gap: 10, padding: 12, border: '1px solid #CFE4DA', borderRadius: 8, background: '#F7FBF9' }}>
            <div style={{ fontWeight: 700, color: '#1E6B50' }}>当天治疗安排</div>
            <div style={{ fontSize: 12, color: '#60776C' }}>仅根据已确认的医生医嘱或治疗单安排陪同；治疗方案、风险告知和准备要求以治疗机构为准。</div>
            {form.escortTreatments.map((item, index) => <div key={index} style={{ padding: 10, border: '1px solid #DCE8E1', borderRadius: 8, background: '#fff', display: 'grid', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}><strong>治疗 {index + 1}</strong>{form.escortTreatments.length > 1 && <button type="button" className="btn btn-secondary" onClick={() => set('escortTreatments', form.escortTreatments.filter((_, rowIndex) => rowIndex !== index))}>删除此项</button>}</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))', gap: 10 }}>
                {[['item', '治疗项目 *', '如：输液治疗'], ['department', '治疗科室/地点', '如：日间治疗中心'], ['time', '本次治疗时间', '如：14:00'], ['course', '疗程/本次序号', '如：第2次，共6次']].map(([key, label, placeholder]) => <label key={key} className="form-group" style={{ marginBottom: 0 }}><span className="form-label">{label}</span><input type="text" value={item[key]} placeholder={placeholder} style={inputStyle} onChange={e => set('escortTreatments', form.escortTreatments.map((row, rowIndex) => rowIndex === index ? { ...row, [key]: e.target.value } : row))} /></label>)}
              </div>
              <label className="form-group" style={{ marginBottom: 0 }}><span className="form-label">已确认的医嘱/治疗依据 *</span><textarea rows={2} value={item.medicalOrder} placeholder="简述医生已确认的治疗医嘱或治疗单；不可自行拟定治疗方案" style={{ ...inputStyle, resize: 'vertical' }} onChange={e => set('escortTreatments', form.escortTreatments.map((row, rowIndex) => rowIndex === index ? { ...row, medicalOrder: e.target.value } : row))} /></label>
              <label className="form-group" style={{ marginBottom: 0 }}><span className="form-label">治疗前注意事项</span><textarea rows={2} value={item.precautions} placeholder="填写治疗机构已确认的准备要求；不确定时填写待核实" style={{ ...inputStyle, resize: 'vertical' }} onChange={e => set('escortTreatments', form.escortTreatments.map((row, rowIndex) => rowIndex === index ? { ...row, precautions: e.target.value } : row))} /></label>
            </div>)}
            <button type="button" className="btn btn-secondary" onClick={() => set('escortTreatments', [...form.escortTreatments, { item: '', department: '', time: '', medicalOrder: '', precautions: '', course: '' }])}>＋ 增加治疗项目</button>
          </div>}

          {isMedicalProxy && <>
            {renderField('代诊目标 *', 'proxyGoal', 3, '本次希望专家明确或解决的问题')}
            {renderField('与医生交流的内容 *', 'communicationContent', 4, '需要代为询问、核实和记录的具体内容')}
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">选择本次使用的已审核资料 *</label>
              <div style={{ display: 'grid', gap: 7, padding: 10, border: '1px solid #E0D9CE', borderRadius: 8 }}>
                {patientReports.map(report => <label key={report._id} style={{ fontSize: 13 }}>
                  <input type="checkbox" checked={selectedReportIds.includes(String(report._id))} onChange={e => setSelectedReportIds(ids => e.target.checked ? [...ids, String(report._id)] : ids.filter(id => id !== String(report._id)))} /> {report.title || report.type || '资料'} · {report.checkDate || report.date || ''} <span style={{ color: '#1E6B50' }}>已审核</span>
                </label>)}
                {!patientId && <span style={{ color: '#8AA89C', fontSize: 13 }}>请先选择会员</span>}
                {patientId && patientReportsLoaded && !patientReports.length && !isNoReportMedicalProxyPilot(patientId) && <span style={{ color: '#B45309', fontSize: 13 }}>该会员暂无已审核资料，不能直接发起</span>}
                {patientId && patientReportsLoaded && !patientReports.length && isNoReportMedicalProxyPilot(patientId) && <label style={{ color: '#B45309', fontSize: 13 }}><input type="checkbox" checked={noMaterialsConfirmed} onChange={e => setNoMaterialsConfirmed(e.target.checked)} /> 确认这是模拟测试客户，本次无检查资料或病历；代诊问题仅依据上方人工填写内容。</label>}
              </div>
            </div>
            <div style={{ padding: 10, borderRadius: 8, background: '#EFF8F4', color: '#1E6B50', fontSize: 13 }}>健康顾问提交后，将自动生成健康规划师全程督办任务，并直接流转给健管专员预约专家。</div>
          </>}
          {isExpertAppointment && <div style={{ display: 'grid', gap: 10, padding: 12, border: '1px solid #CFE4DA', borderRadius: 8, background: '#F7FBF9' }}>
            <strong>本次预约目标</strong>
            {form.appointmentTargets.map((row, index) => <div key={index} style={{ padding: 10, background: '#fff', border: '1px solid #DCE8E1', borderRadius: 8, display: 'grid', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}><strong>专家预约 {index + 1}</strong>{form.appointmentTargets.length > 1 && <button type="button" className="btn btn-secondary btn-sm" onClick={() => set('appointmentTargets', form.appointmentTargets.filter((_, i) => i !== index))}>删除此项</button>}</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
                {[[ 'hospital', '医院 *', '医院名称' ], [ 'campus', '院区', '院区名称（可选）' ], [ 'department', '科室 *', '科室名称' ], [ 'expert', '期望专家或线索（选填）', '不清楚姓名可留空，由健管预约时核实' ]].map(([key, label, placeholder]) => <div key={key} className="form-group" style={{ marginBottom: 0 }}><label className="form-label">{label}</label><input className="form-input" value={row[key] || ''} placeholder={placeholder} onChange={e => set('appointmentTargets', form.appointmentTargets.map((item, i) => i === index ? { ...item, [key]: e.target.value } : item))} /></div>)}
              </div>
            </div>)}
            <button type="button" className="btn btn-secondary" style={{ justifySelf: 'start' }} onClick={() => set('appointmentTargets', [...form.appointmentTargets, { hospital: '', campus: '', department: '', expert: '' }])} disabled={form.appointmentTargets.length >= 12}>＋ 增加专家预约</button>
          </div>}
          {isExpertAppointment && <>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div className="form-group" style={{ marginBottom: 0 }}><label className="form-label">门诊类型 *</label><select className="form-input" value={form.clinicType} onChange={e => set('clinicType', e.target.value)}><option value="">请选择</option><option value="general">普通门诊</option><option value="expert">专家门诊</option><option value="special">特需门诊</option><option value="international">国际门诊</option></select></div>
              <div className="form-group" style={{ marginBottom: 0 }}><label className="form-label">费用与保险 *</label><select className="form-input" value={form.insuranceUse} onChange={e => set('insuranceUse', e.target.value)}><option value="">请选择</option><option value="self_pay">自费</option><option value="medical_insurance">医保</option><option value="commercial_insurance">商保</option>{form.insuranceUse === 'high_end' && <option value="high_end">高端医疗险（历史方案）</option>}</select></div>
            </div>
            {['high_end', 'commercial_insurance'].includes(form.insuranceUse) && <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              {renderField('保险公司', 'insurerName', 0, '保险公司名称（可选）')}
              <div className="form-group" style={{ marginBottom: 0 }}><label className="form-label">结算方式</label><select className="form-input" value={form.settlementMethod} onChange={e => set('settlementMethod', e.target.value)}><option value="pending">待核实</option><option value="direct">直付</option><option value="reimbursement">先付后报</option></select></div>
            </div>}
            {['high_end', 'commercial_insurance'].includes(form.insuranceUse) && <div style={{ fontSize: 12, color: '#8A6D3B' }}>健管专员预约前需核实医院、院区、门诊类型及商保直付或报销适用情况。</div>}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div className="form-group" style={{ marginBottom: 0 }}><label className="form-label">期望开始日期 *</label><DateField className="form-input" type="date" value={form.preferredDateStart} onChange={e => set('preferredDateStart', e.target.value)} /></div>
              <div className="form-group" style={{ marginBottom: 0 }}><label className="form-label">期望结束日期 *</label><DateField className="form-input" type="date" min={form.preferredDateStart} value={form.preferredDateEnd} onChange={e => set('preferredDateEnd', e.target.value)} /></div>
            </div>
            <div style={{ padding: 10, borderRadius: 8, background: '#EFF8F4', color: '#1E6B50', fontSize: 13 }}>健康顾问提交后，将直接生成健管专员的专家预约任务；预约完成后通知客户并结束服务。</div>
          </>}

          {/* 全宽多行字段 */}
          {isAgencyExamBooking && <div style={{ display: 'grid', gap: 10, padding: 12, border: '1px solid #CFE4DA', borderRadius: 8, background: '#F7FBF9' }}>
            <strong>本次代约检查项目</strong>
            {form.agencyExams.map((row, index) => <div key={index} style={{ padding: 10, background: '#fff', border: '1px solid #DCE8E1', borderRadius: 8, display: 'grid', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}><strong>检查 {index + 1}</strong>{form.agencyExams.length > 1 && <button type="button" className="btn btn-secondary" onClick={() => set('agencyExams', form.agencyExams.filter((_, i) => i !== index))}>删除此项</button>}</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 8 }}>
                {[['item', '检查项目 *'], ['department', '检查科室'], ['expert', '指定专家'], ['notes', '预约要求 / 注意事项']].map(([key, label]) => <label key={key} className="form-group" style={{ marginBottom: 0 }}><span className="form-label">{label}</span><input className="form-input" value={row[key] || ''} onChange={e => set('agencyExams', form.agencyExams.map((item, i) => i === index ? { ...item, [key]: e.target.value } : item))} /></label>)}
              </div>
            </div>)}
            <button type="button" className="btn btn-secondary" disabled={form.agencyExams.length >= 12} onClick={() => set('agencyExams', [...form.agencyExams, { item: '', department: '', expert: '', notes: '' }])}>＋ 增加检查项目</button>
          </div>}
          {!isAgencyExamBooking && !isMedicationProxy && !isMedicalProxy && !isExpertAppointment && !checkupOneStop && renderField(isAgencyService ? '代办事项 *' : isExamEscort || isTreatmentEscort ? '陪同服务事项 *' : '具体服务事项', 'tasks', 3, isTreatmentEscort ? '如：核对治疗单、协助签到缴费、记录完成情况及下一次治疗安排' : isExamEscort ? '如：核对检查申请单、协助签到、确认报告领取方式' : '如：代取报告、陪同检查，每行一项')}
          {canViewMedicalResources && !isAgencyService && !isMedicalEscort && !isMedicationProxy && !isMedicalProxy && !isExpertAppointment && !checkupOneStop && <div style={{ padding: 12, border: '1px solid #CFE4DA', borderRadius: 8, background: '#F7FBF9' }}>
            <div style={{ fontWeight: 700, color: '#1E6B50', marginBottom: 4 }}>引用已发布的就医资源</div>
            <div style={{ fontSize: 12, color: '#60776C', marginBottom: 8 }}>勾选后会自动带入预约要点、资料清单、注意事项和服务边界；保存方案时冻结当前资源版本。</div>
            {!resourceKnowledge.length ? <div style={{ fontSize: 13, color: '#8AA89C' }}>暂无可引用资源，请联系管理员发布资源知识条目。</div> : <div style={{ display: 'grid', gap: 7, maxHeight: 180, overflowY: 'auto' }}>{resourceKnowledge.map(resource => <label key={resource._id} style={{ display: 'block', padding: '8px 10px', border: '1px solid #DCE8E1', borderRadius: 7, background: selectedResourceIds.includes(String(resource._id)) ? '#E8F5EF' : '#fff', fontSize: 13 }}><input type="checkbox" checked={selectedResourceIds.includes(String(resource._id))} onChange={() => toggleResourceKnowledge(resource._id)} /> <b>{resource.title}</b><span style={{ color: '#60776C' }}> · {resource.summary || [resource.institutionId?.name, resource.departmentId?.name, resource.expertId?.name].filter(Boolean).join(' / ') || '内部资源'}</span></label>)}</div>}
          </div>}
          {!isAgencyService && !isMedicationProxy && !isMedicalProxy && !isExpertAppointment && !checkupOneStop && renderField('酒店安排',     'hotel', 2, '是否需要住宿及酒店信息')}
          {!isMedicalProxy && !isExpertAppointment && !checkupOneStop && renderField('备注',         'notes', 2, '其他注意事项')}

          {/* 方案说明 */}
          {!isAgencyService && !isMedicalEscort && !isMedicationProxy && !isMedicalProxy && !isExpertAppointment && <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">{checkupOneStop ? '具体服务需求 *' : '方案说明'}</label>
            <textarea className="form-input" rows={3} placeholder={checkupOneStop ? '请填写服务地点、时间段、体检目标及具体需求' : '简要说明方案目标'} value={description} onChange={e => setDescription(e.target.value)} />
          </div>}
          {isMedicalEscort && <div style={{ padding: 10, borderRadius: 8, background: '#EFF8F4', color: '#1E6B50', fontSize: 13 }}>健康规划师自动作为督办人。已选择就医专员时先由健管专员完成预约，再直接转给就医专员执行；未选择时先由健康规划师安排人员。陪同结束并上传资料后，再由健管专员审核归档。此操作只创建陪同服务工单，不生成就医协助方案。</div>}

        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={() => setStep(1)}>← 重新选模板</button>
          <button className="btn btn-secondary" onClick={onClose}>取消</button>
          <button className="btn btn-primary" onClick={handleSubmit} disabled={saving}>
            {saving ? '创建中...' : isExamEscort ? '发起陪同检查服务' : isTreatmentEscort ? '发起陪同治疗服务' : isMedicalEscort ? '发起陪同就医服务' : isMedicationProxy ? '确认药物并转健管预约' : isMedicalProxy || isExpertAppointment ? '确认方案并转健管预约' : checkupOneStop ? '生成体检一站式方案' : '创建就医协助方案'}
          </button>
        </div>
      </div>
    </div>
  )
}

// 统一走“核实资料 → AI 草稿 → 营养师审核”流程，模板只提供约束与参考。
function NutritionAIDraftModal({ onClose, onSaved, initialPatientId = '', initialPatientName = '' }) {
  const [patientId, setPatientId] = useState(initialPatientId)
  const [patient, setPatient] = useState(null)
  const [templates, setTemplates] = useState([])
  const [selectedTpl, setSelectedTpl] = useState(null)
  const [step, setStep] = useState(1)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [goal, setGoal] = useState('')
  const [assessment, setAssessment] = useState(() => initialNutritionAssessment())
  const [previousAssessmentAt, setPreviousAssessmentAt] = useState('')
  const [prefillError, setPrefillError] = useState('')

  useEffect(() => {
    setPatient(null)
    setTemplates([])
    setSelectedTpl(null)
    setStep(1)
    setAssessment(initialNutritionAssessment())
    setPreviousAssessmentAt('')
    setPrefillError('')
    setGoal('')
    setError('')
    if (!patientId) { setLoading(false); return }
    let active = true
    setLoading(true)
    Promise.all([staffAPI.getPatient(patientId), staffAPI.getPlanTemplates('nutrition', patientId),
      staffAPI.getNutritionAssessmentPrefill(patientId).catch(() => ({ data: null, prefillError: true }))])
      .then(([patientResult, templateResult, prefillResult]) => {
        if (!active) return
        const user = patientResult.data?.user
        const previous = prefillResult.data || null
        setPatient(user || null)
        setAssessment(initialNutritionAssessment(user, previous))
        setGoal(previous?.goal || '')
        setPreviousAssessmentAt(previous?.recordedAt || '')
        setPrefillError(prefillResult.prefillError ? '最新检查记录及既往营养评估暂未加载；目前仅带入客户档案，请核实日期。可关闭弹窗后重试。' : '')
        setTemplates(templateResult.data || [])
      })
      .catch(err => { if (active) setError(err.message || '加载会员资料与模板失败') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [patientId])

  const selectTemplate = template => {
    setSelectedTpl(template)
    setAssessment(current => ({ ...current, templateCompatibilityConfirmed: false }))
    setError('')
    setStep(2)
  }

  const generate = async () => {
    if (!patientId || !selectedTpl || !patient) { setError('请先选择会员和模板'); return }
    const missing = missingNutritionAssessment(assessment, goal, patient)
    if (missing.length) { setError(`生成前请补齐：${missing.join('、')}`); return }
    if (assessment.riskStatus === 'specialist') { setError('此客户需专业评估，请先完成评估后人工制定方案'); return }
    setError('')
    setSaving(true)
    try {
      const result = await staffAPI.generateAINutritionPlan(patientId, selectedTpl._id, { ...assessment, goal: goal.trim() })
      await onSaved(result.data)
    } catch (err) { setError(err.message || '生成失败，请核对资料后重试') }
    finally { setSaving(false) }
  }

  return <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
    <div className="modal" style={{ maxWidth: 700, maxHeight: '92vh', display: 'flex', flexDirection: 'column' }}>
      <div className="modal-header">
        <h3 className="modal-title">生成营养干预方案 · {step === 1 ? '选择会员和模板' : '核实资料'}</h3>
        <button className="modal-close" onClick={onClose}>✕</button>
      </div>
      {error && <div role="alert" className="login-err" style={{ margin: '8px 20px' }}>⚠️ {error}</div>}
      <div className="modal-body" style={{ flex: 1, overflowY: 'auto', display: 'grid', gap: 14 }}>
        {step === 1 ? <>
          <div className="form-group"><label className="form-label">选择会员 *</label><PatientSearchInput value={patientId} onChange={setPatientId} initialSelectedId={initialPatientId} initialSelectedName={initialPatientName} /></div>
          {loading && <div>正在加载会员资料与适用模板…</div>}
          {patient && !loading && <>
            <div style={{ color: '#52675D', fontSize: 13 }}>请选择本次干预的模板。模板内容仅作约束与参考，选择后还需核实客户资料并生成草稿。</div>
            {!templates.length && <div style={{ color: '#8A6A35' }}>没有可用的营养方案模板，请先在管理端配置。</div>}
            {templates.map(template => <button key={template._id} type="button" onClick={() => selectTemplate(template)} style={{ textAlign: 'left', padding: 12, border: '1px solid #D9E3DC', background: '#fff', borderRadius: 8, cursor: 'pointer' }}>
              <strong>{template.name}</strong>
              {template.content?.dietPrinciple && <div style={{ marginTop: 5, color: '#63766C', fontSize: 12 }}>{template.content.dietPrinciple}</div>}
            </button>)}
          </>}
        </> : <>
          <div style={{ padding: 12, borderRadius: 8, background: '#F3E8FF', color: '#6330BA' }}>会员：{patient?.name || initialPatientName}　模板：{selectedTpl?.name}</div>
          <label className="form-label">本次营养目标 *<textarea className="form-input" rows={2} value={goal} onChange={e => setGoal(e.target.value)} placeholder="填写已与客户确认的具体营养目标" /></label>
          {prefillError && <div role="alert" style={{ color: '#8A6A35', fontSize: 12 }}>{prefillError}</div>}
          <NutritionAssessmentFields patient={patient} value={assessment} onChange={setAssessment} previousAssessmentAt={previousAssessmentAt} />
          <div style={{ color: '#52675D', fontSize: 12 }}>点击生成后会进入待审核方案。营养师需逐项核对餐次、分量及禁忌，再推送给客户。</div>
        </>}
      </div>
      <div className="modal-footer">
        {step === 2 && <button className="btn btn-secondary" disabled={saving} onClick={() => setStep(1)}>← 更换模板</button>}
        <button className="btn btn-secondary" disabled={saving} onClick={onClose}>取消</button>
        {step === 2 && <button className="btn btn-primary" disabled={saving} onClick={generate}>{saving ? 'AI生成中…' : '生成AI营养草稿'}</button>}
      </div>
    </div>
  </div>
}

// 随访表字段类型标签
const FIELD_TYPE_LABEL = { text: '单行文本', textarea: '多行文本', number: '数字', radio: '单选', checkbox: '多选', date: '日期' }

// 随访方案周期格式化
function formatCycle(plan) {
  if (!plan?.cycles?.length) return null
  const c = plan.cycles[0]
  if (c.cycleType === 'date') {
    return c.cycleDate ? new Date(c.cycleDate).toLocaleDateString('zh-CN') + ' 执行' : '固定日期（待定）'
  }
  const unitMap = { day: '天', week: '周', month: '个月' }
  return `每 ${c.cycleDuration} ${unitMap[c.cycleUnit] || c.cycleUnit}`
}

// ── 健康管理方案：两步创建弹窗 ───────────────────────────────────────
const ANNUAL_MGMT_TYPE_LABELS = {
  health_reshape:    '健康重塑方案',
  young_state:       '健康年轻态方案',
  chronic_stable:    '慢病维稳方案',
  health_prevention: '健康预防方案',
}
const ANNUAL_MGMT_TYPE_COLORS = {
  health_reshape:    { color: '#1E6B50', bg: '#E8F5EF' },
  young_state:       { color: '#7C3AED', bg: '#F3E8FF' },
  chronic_stable:    { color: '#DC2626', bg: '#FEF2F2' },
  health_prevention: { color: '#0077B6', bg: '#EFF6FF' },
}

function AnnualMgmtPlanModal({ onClose, onSaved }) {
  const [step, setStep]               = useState(1)
  const [templates, setTemplates]     = useState([])
  const [loadingTpls, setLoadingTpls] = useState(true)
  const [tplError, setTplError]       = useState('')
  const [selectedTpl, setSelectedTpl] = useState(null)

  const [patientId, setPatientId]     = useState('')
  const [planName, setPlanName]       = useState('')
  const [planDesc, setPlanDesc]       = useState('')
  const [planType, setPlanType]       = useState('')
  const [nodes, setNodes]             = useState([])  // { id, name, formId }
  const [year, setYear]               = useState(new Date().getFullYear())
  const [description, setDescription] = useState('')
  const [saving, setSaving]           = useState(false)
  const [error, setError]             = useState('')

  const [followupPlans, setFollowupPlans] = useState([])
  const [followupForms, setFollowupForms] = useState([])

  useEffect(() => {
    setSelectedTpl(null)
    setTemplates([])
    if (!patientId) { setLoadingTpls(false); setTplError(''); return }
    setLoadingTpls(true)
    setTplError('')
    staffAPI.getPlanTemplates('health_management', patientId)
      .then(res => setTemplates(res.data || []))
      .catch(err => setTplError(err.message || '加载失败'))
      .finally(() => setLoadingTpls(false))
  }, [patientId])

  useEffect(() => {
    Promise.all([staffAPI.getFollowupPlans(), staffAPI.getFollowupForms()])
      .then(([pr, fr]) => { setFollowupPlans(pr.data || []); setFollowupForms(fr.data || []) })
      .catch(() => {})
  }, [])

  const selectTemplate = (tpl) => {
    setSelectedTpl(tpl)
    const c = tpl.content || {}
    setPlanType(c.planType || '')
    setPlanName(c.planName || tpl.name || '')
    setPlanDesc(c.planDesc || '')
    setNodes((c.followUpPlans || []).map(fp => {
      const plan   = followupPlans.find(p => String(p._id) === String(fp.id))
      const raw    = plan?.formId
      const formId = raw?._id ? String(raw._id) : (raw ? String(raw) : null)
      return { id: fp.id, name: fp.name, formId }
    }))
    setStep(2); setError('')
  }

  const handleSubmit = async () => {
    if (!patientId)       { setError('请搜索并选择会员'); return }
    if (!planName.trim()) { setError('请填写方案名称'); return }
    setError(''); setSaving(true)
    try {
      const items = nodes.map(n => ({ name: n.name, category: '随访方案', itemId: n.id || null, itemType: 'followUpPlan', formId: n.formId || null }))
      await staffAPI.createPlan({ patientId, type: 'annual_mgmt', title: planName, description, year, items, content: { planType, moduleData: {} } })
      onSaved()
    } catch (err) { setError(err.message) } finally { setSaving(false) }
  }

  const typeStyle = ANNUAL_MGMT_TYPE_COLORS[planType] || { color: '#1A2B24', bg: '#F0F0F0' }

  if (step === 1) return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ maxWidth: 520 }}>
        <div className="modal-header">
          <h3 className="modal-title">新建年度管理方案 — 选择方案模板</h3>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>
        <div className="modal-body" style={{ maxHeight: 440, overflowY: 'auto' }}>
          <div className="form-group">
            <label className="form-label">先选择会员，系统将按客户归属加载模板 *</label>
            <PatientSearchInput value={patientId} onChange={setPatientId} />
          </div>
          {!patientId && <div style={{ padding: 20, textAlign: 'center', color: '#8AA89C' }}>请选择会员后查看所属平台的管理方案模板</div>}
          {loadingTpls && <div style={{ padding: 20, textAlign: 'center', color: '#aaa' }}>加载模板中...</div>}
          {tplError && <div style={{ color: '#DC3545', fontSize: 13, padding: '8px 12px', background: '#FEF2F2', borderRadius: 8 }}>⚠️ {tplError}</div>}
          {patientId && !loadingTpls && !tplError && templates.length === 0 && <div style={{ padding: 20, textAlign: 'center', color: '#aaa' }}>该客户所属平台暂无可用模板，请先在超管后台创建对应归属的健康管理方案模板</div>}
          {templates.map(tpl => {
            const c = tpl.content || {}
            const ts = ANNUAL_MGMT_TYPE_COLORS[c.planType] || { color: '#666', bg: '#f0f0f0' }
            return (
              <div key={tpl._id} onClick={() => selectTemplate(tpl)}
                style={{ border: '1px solid #E0D9CE', borderRadius: 10, padding: '14px 18px', marginBottom: 10, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 14 }}
                onMouseEnter={e => { e.currentTarget.style.border = `1px solid ${ts.color}`; e.currentTarget.style.background = ts.bg }}
                onMouseLeave={e => { e.currentTarget.style.border = '1px solid #E0D9CE'; e.currentTarget.style.background = '#fff' }}
              >
                <span style={{ fontSize: 26 }}>📋</span>
                <div style={{ flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 3 }}>
                    <span style={{ fontWeight: 600, fontSize: 14, color: '#1A2B24' }}>{c.planName || tpl.name}</span>
                    {c.planType && <span style={{ fontSize: 11, padding: '1px 7px', borderRadius: 10, fontWeight: 600, color: ts.color, background: ts.bg }}>{ANNUAL_MGMT_TYPE_LABELS[c.planType]}</span>}
                  </div>
                  {c.planDesc && <div style={{ fontSize: 12, color: '#8AA89C' }}>{c.planDesc}</div>}
                  <div style={{ fontSize: 12, color: '#4A6558', marginTop: 2 }}>随访方案节点：{c.followUpPlans?.length || 0} 个</div>
                </div>
                <span style={{ color: ts.color, fontSize: 18 }}>→</span>
              </div>
            )
          })}
        </div>
        <div className="modal-footer"><button className="btn btn-secondary" onClick={onClose}>取消</button></div>
      </div>
    </div>
  )

  return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ maxWidth: 580, maxHeight: '92vh', display: 'flex', flexDirection: 'column' }}>
        <div className="modal-header">
          <h3 className="modal-title">新建年度管理方案</h3>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>
        {error && <div className="login-err" style={{ margin: '0 20px 8px' }}>⚠️ {error}</div>}
        <div className="modal-body" style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* 已选模板 */}
          <div style={{ background: typeStyle.bg, borderRadius: 8, padding: '8px 14px', fontSize: 13, color: typeStyle.color, display: 'flex', alignItems: 'center', gap: 8 }}>
            <span>已选模板：<strong>{selectedTpl?.content?.planName || selectedTpl?.name}</strong></span>
            {planType && <span style={{ fontSize: 11, padding: '1px 7px', borderRadius: 10, fontWeight: 600, color: typeStyle.color, border: `1px solid ${typeStyle.color}` }}>{ANNUAL_MGMT_TYPE_LABELS[planType]}</span>}
            <button type="button" onClick={() => setStep(1)} style={{ marginLeft: 'auto', fontSize: 12, color: typeStyle.color, background: 'none', border: `1px solid ${typeStyle.color}`, borderRadius: 14, padding: '2px 10px', cursor: 'pointer' }}>更换模板</button>
          </div>
          {/* 方案名称 */}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">方案名称 *</label>
            <input className="form-input" value={planName} onChange={e => setPlanName(e.target.value)} placeholder="年度管理方案名称" />
          </div>
          {/* 状态说明 */}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">状态说明</label>
            <input className="form-input" value={planDesc} onChange={e => setPlanDesc(e.target.value)} placeholder="方案适用场景或说明" />
          </div>
          {/* 随访方案节点列表 */}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span>随访方案节点</span>
              <span style={{ fontWeight: 400, color: '#8AA89C', fontSize: 12 }}>共 {nodes.length} 个</span>
            </label>
            <div style={{ border: '1px solid #E0D9CE', borderRadius: 8, overflow: 'hidden', background: '#faf8f5' }}>
              {nodes.length === 0 && <div style={{ padding: '10px 14px', color: '#aaa', fontSize: 12 }}>暂无随访节点</div>}
              {nodes.map((n, idx) => {
                const planData = followupPlans.find(p => String(p._id) === String(n.id))
                const cycle    = formatCycle(planData)
                const role     = planData?.defaultRole || ''
                const form     = followupForms.find(f => f._id === n.formId)
                const fieldCnt = form?.fields?.length || 0
                return (
                  <div key={idx} style={{ padding: '10px 12px', borderBottom: '1px solid #F0EDE7' }}>
                    {/* 节点名称行 */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, marginBottom: 6 }}>
                      <span style={{ fontSize: 11, padding: '1px 6px', borderRadius: 3, flexShrink: 0, fontWeight: 600, color: '#7C3AED', background: '#F3E8FF' }}>随访</span>
                      <input
                        value={n.name}
                        onChange={e => setNodes(prev => prev.map((it, i) => i === idx ? { ...it, name: e.target.value } : it))}
                        style={{ flex: 1, border: 'none', outline: 'none', background: 'transparent', fontSize: 13, fontFamily: 'inherit', padding: 0, fontWeight: 500 }}
                      />
                      <button type="button" onClick={() => setNodes(prev => prev.filter((_, i) => i !== idx))}
                        style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#ccc', fontSize: 16, padding: '0 2px' }}
                        onMouseEnter={e => e.currentTarget.style.color = '#DC3545'}
                        onMouseLeave={e => e.currentTarget.style.color = '#ccc'}
                      >×</button>
                    </div>
                    {/* 周期 / 角色 标签行 */}
                    {(cycle || role) && (
                      <div style={{ display: 'flex', gap: 8, paddingLeft: 38, marginBottom: 6, flexWrap: 'wrap' }}>
                        {cycle && (
                          <span style={{ fontSize: 11, padding: '1px 8px', borderRadius: 10, color: '#1E6B50', background: '#E8F5EF', fontWeight: 500 }}>
                            ⏱ {cycle}
                          </span>
                        )}
                        {role && (
                          <span style={{ fontSize: 11, padding: '1px 8px', borderRadius: 10, color: '#0077B6', background: '#EFF6FF', fontWeight: 500 }}>
                            👤 {role}
                          </span>
                        )}
                      </div>
                    )}
                    {/* 随访表选择 */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, paddingLeft: 38 }}>
                      <span style={{ fontSize: 11, color: '#8AA89C', flexShrink: 0, whiteSpace: 'nowrap' }}>随访表：</span>
                      <select
                        value={n.formId || ''}
                        onChange={e => setNodes(prev => prev.map((it, i) => i === idx ? { ...it, formId: e.target.value || null } : it))}
                        style={{ flex: 1, fontSize: 12, padding: '3px 8px', border: '1px solid #E0D9CE', borderRadius: 6, background: '#fff', color: n.formId ? '#1A2B24' : '#aaa' }}
                      >
                        <option value="">请选择随访表</option>
                        {followupForms.map(f => <option key={f._id} value={f._id}>{f.name}{f.fields?.length ? ` (${f.fields.length}题)` : ''}</option>)}
                      </select>
                    </div>
                    {/* 选中随访表后展开完整题目结构 */}
                    {form && form.fields?.length > 0 && (
                      <div style={{ marginTop: 8, paddingLeft: 38 }}>
                        <div style={{ border: '1px solid #E0D9CE', borderRadius: 8, background: '#faf8f5', overflow: 'hidden' }}>
                          <div style={{ padding: '6px 12px', background: '#F0F9F4', borderBottom: '1px solid #E0D9CE', fontSize: 11, color: '#1E6B50', fontWeight: 600 }}>
                            📋 {form.name}（共 {form.fields.length} 题）
                          </div>
                          {form.fields.map((field, fi) => (
                            <div key={fi} style={{ padding: '8px 12px', borderBottom: fi < form.fields.length - 1 ? '1px solid #F5F2EC' : 'none' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3 }}>
                                <span style={{ fontSize: 11, color: '#8AA89C', flexShrink: 0 }}>{fi + 1}.</span>
                                <span style={{ fontSize: 12, color: '#1A2B24', flex: 1 }}>
                                  {field.label}
                                  {field.required && <span style={{ color: '#DC2626', marginLeft: 2 }}>*</span>}
                                </span>
                                <span style={{ fontSize: 10, color: '#aaa', background: '#F5F2EC', padding: '1px 5px', borderRadius: 4, flexShrink: 0 }}>
                                  {FIELD_TYPE_LABEL[field.type] || field.type}
                                </span>
                              </div>
                              {(field.type === 'radio' || field.type === 'checkbox') && field.options?.length > 0 && (
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '3px 10px', paddingLeft: 16 }}>
                                  {field.options.map((opt, oi) => (
                                    <span key={oi} style={{ fontSize: 11, color: '#4A6558' }}>
                                      {field.type === 'radio' ? '○' : '☐'} {opt}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                    {/* 提示：未选随访表时 */}
                    {!n.formId && (
                      <div style={{ marginTop: 4, paddingLeft: 38, fontSize: 11, color: '#aaa' }}>
                        请在上方选择随访表后查看题目结构
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
          {/* 方案年度 */}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">方案年度</label>
            <input className="form-input" type="number" value={year} onChange={e => setYear(Number(e.target.value))} />
          </div>
          {/* 方案说明 */}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">方案说明</label>
            <textarea className="form-input" rows={3} placeholder="简要说明方案目标" value={description} onChange={e => setDescription(e.target.value)} />
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={() => setStep(1)}>← 重新选模板</button>
          <button className="btn btn-secondary" onClick={onClose}>取消</button>
          <button className="btn btn-primary" onClick={handleSubmit} disabled={saving}>{saving ? '创建中...' : '创建年度管理方案'}</button>
        </div>
      </div>
    </div>
  )
}

// ── 年度体检方案：两步创建弹窗 ────────────────────────────────────────
function AnnualCheckupPlanModal({ onClose, onSaved, initialPatientId = '', initialPatientName = '' }) {
  const [step, setStep] = useState(1)
  const [templates, setTemplates] = useState([])
  const [loadingTpls, setLoadingTpls] = useState(true)
  const [tplError, setTplError] = useState('')
  const [selectedTpl, setSelectedTpl] = useState(null)

  // 表单字段
  const [patientId, setPatientId] = useState(initialPatientId)
  const [packageName, setPackageName] = useState('')
  const [packageDesc, setPackageDesc] = useState('')
  const [checkItems, setCheckItems] = useState([])   // { type, id, name }
  const [addons, setAddons] = useState([])            // { type, id, name, reason }
  const [selectedAddonKeys, setSelectedAddonKeys] = useState(new Set())
  const [year, setYear] = useState(new Date().getFullYear())
  const [checkupDate, setCheckupDate] = useState('')
  const [description, setDescription] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  // 加项库搜索
  const [showAddonSearch, setShowAddonSearch] = useState(false)
  const [addonQ, setAddonQ] = useState('')
  const [addonResults, setAddonResults] = useState([])
  const [addonSearching, setAddonSearching] = useState(false)
  const addonTimer = useRef(null)

  useEffect(() => {
    staffAPI.getPlanTemplates('annual_checkup', initialPatientId)
      .then(res => setTemplates(res.data || []))
      .catch(err => setTplError(err.message || '加载失败'))
      .finally(() => setLoadingTpls(false))
  }, [])

  const selectTemplate = (tpl) => {
    setSelectedTpl(tpl)
    const c = tpl.content || {}
    setPackageName(c.packageName || tpl.name || '')
    setPackageDesc(c.packageDesc || '')
    setCheckItems(groupCheckupOrders(c.checkItems).map(ci => ({ ...ci })))
    setAddons(groupCheckupOrders(c.addons).map(a => ({ ...a })))
    setSelectedAddonKeys(new Set((c.addons || []).map(addonSelectionKey)))
    setStep(2)
    setError('')
  }

  // 加项库搜索
  const handleAddonSearch = (q) => {
    setAddonQ(q)
    clearTimeout(addonTimer.current)
    if (!q.trim()) { setAddonResults([]); return }
    addonTimer.current = setTimeout(async () => {
      setAddonSearching(true)
      try { const r = await staffAPI.searchPlanCatalogItems(q); setAddonResults(r.data || []) }
      catch {} finally { setAddonSearching(false) }
    }, 300)
  }
  const addAddon = (item) => {
    const addon = { type: normalizeOrderType(item.type), id: item._id, name: item.name, reason: '' }
    setAddons(prev => groupCheckupOrders([...prev, addon]))
    setSelectedAddonKeys(prev => new Set([...prev, addonSelectionKey(addon)]))
    setAddonQ(''); setAddonResults([]); setShowAddonSearch(false)
  }

  const handleSubmit = async () => {
    if (!patientId) { setError('请搜索并选择会员'); return }
    if (!packageName.trim()) { setError('请填写套餐名称'); return }
    setError(''); setSaving(true)
    try {
      const baseItems = checkItems.map(ci => ({
        name: ci.name,
        category: orderTypeMeta(ci.type).category,
        itemId: ci.id || null,
        itemType: orderTypeMeta(ci.type).itemType,
        itemGroup: 'base',
      }))
      const baseNames = new Set(baseItems.map(item => item.name))
      const addonItems = addons.filter(addon => selectedAddonKeys.has(addonSelectionKey(addon)) && !baseNames.has(addon.name))
        .map(addon => ({
          name: addon.name,
          category: orderTypeMeta(addon.type).category,
          itemId: addon.id || null,
          itemType: orderTypeMeta(addon.type).itemType,
          itemGroup: 'addon',
          notes: addon.reason ? `检查意义：${addon.reason}` : '',
        }))
      const items = [...baseItems, ...addonItems]
      await staffAPI.createPlan({
        patientId, type: 'annual_checkup', title: packageName,
        description, year, checkupDate: checkupDate || null, items,
        content: { packageName, packageDesc, checkItems, addons,
          templateId: selectedTpl?._id || null, templateUpdatedAt: selectedTpl?.updatedAt || null },
      })
      onSaved()
    } catch (err) { setError(err.message) }
    finally { setSaving(false) }
  }

  // 通用标签样式
  const typeTag = (t) => normalizeOrderType(t) === 'lab'
    ? { label: '检验', color: '#0077B6', bg: '#E8F4FD' }
    : normalizeOrderType(t) === 'func'
      ? { label: '功能医学', color: '#8B5CF6', bg: '#F3EEFF' }
      : { label: '检查', color: '#1E6B50', bg: '#E8F5EF' }

  // 内联搜索下拉
  const SearchDropdown = ({ results, searching, q, onSelect }) => (
    (searching || results.length > 0 || (q && !searching)) ? (
      <div style={{ border: '1px solid #E0D9CE', borderRadius: 6, background: '#fff', maxHeight: 180, overflowY: 'auto', marginTop: 4, boxShadow: '0 4px 12px rgba(0,0,0,0.08)' }}>
        {searching && <div style={{ padding: '10px 14px', color: '#aaa', fontSize: 12 }}>搜索中...</div>}
        {!searching && results.length === 0 && q && <div style={{ padding: '10px 14px', color: '#aaa', fontSize: 12 }}>无匹配结果</div>}
        {results.map((r, i) => {
          const tag = typeTag(r.type)
          return (
            <div key={i} onMouseDown={() => onSelect(r)}
              style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 14px', cursor: 'pointer', fontSize: 13, borderBottom: '1px solid #F8F6F2' }}
              onMouseEnter={e => e.currentTarget.style.background = '#F0F9F4'}
              onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
            >
              <span style={{ fontSize: 11, padding: '1px 5px', borderRadius: 3, fontWeight: 600, color: tag.color, background: tag.bg }}>{tag.label}</span>
              <span style={{ flex: 1 }}>{r.name}</span>
              <span style={{ fontSize: 11, color: '#1E6B50' }}>＋ 添加</span>
            </div>
          )
        })}
      </div>
    ) : null
  )

  // ── Step 1：模板选择 ──────────────────────────────────────────────
  if (step === 1) return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ maxWidth: 560 }}>
        <div className="modal-header">
          <h3 className="modal-title">新建体检方案 — 选择套餐模板</h3>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>
        <div className="modal-body" style={{ maxHeight: 480, overflowY: 'auto' }}>
          {loadingTpls && <div style={{ padding: 20, textAlign: 'center', color: '#aaa' }}>加载模板中...</div>}
          {tplError && <div style={{ color: '#DC3545', fontSize: 13, padding: '8px 12px', background: '#FEF2F2', borderRadius: 8 }}>⚠️ {tplError}</div>}
          {!loadingTpls && !tplError && templates.length === 0 && (
            <div style={{ padding: 20, textAlign: 'center', color: '#aaa' }}>暂无可用模板，请先在超管后台创建年度体检方案模板</div>
          )}
          {templates.map(tpl => {
            const c = tpl.content || {}
            const name = c.packageName || tpl.name
            const desc = c.packageDesc || ''
            const count = c.checkItems?.length || 0
            return (
              <div key={tpl._id} onClick={() => selectTemplate(tpl)}
                style={{
                  border: '1px solid #E0D9CE', borderRadius: 10, padding: '14px 18px',
                  marginBottom: 10, cursor: 'pointer', transition: 'all 0.15s',
                  display: 'flex', alignItems: 'center', gap: 14,
                }}
                onMouseEnter={e => { e.currentTarget.style.border = '1px solid #1E6B50'; e.currentTarget.style.background = '#F0F9F4' }}
                onMouseLeave={e => { e.currentTarget.style.border = '1px solid #E0D9CE'; e.currentTarget.style.background = '#fff' }}
              >
                <span style={{ fontSize: 28 }}>🔬</span>
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 600, fontSize: 14, color: '#1A2B24' }}>{name}</div>
                  {desc && <div style={{ fontSize: 12, color: '#8AA89C', marginTop: 2 }}>{desc}</div>}
                  <div style={{ fontSize: 12, color: '#4A6558', marginTop: 4 }}>
                    包含 <strong>{count}</strong> 项检查项目
                    {(c.addons?.length > 0) && <span style={{ marginLeft: 8, color: '#8AA89C' }}>· {c.addons.length} 项可选加项</span>}
                  </div>
                </div>
                <span style={{ color: '#1E6B50', fontSize: 18 }}>→</span>
              </div>
            )
          })}
        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose}>取消</button>
        </div>
      </div>
    </div>
  )

  // ── Step 2：完整表单 ──────────────────────────────────────────────
  return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ maxWidth: 600, maxHeight: '92vh', display: 'flex', flexDirection: 'column' }}>
        <div className="modal-header">
          <h3 className="modal-title">新建体检方案</h3>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>
        {error && <div className="login-err" style={{ margin: '0 20px 8px' }}>⚠️ {error}</div>}
        <div className="modal-body" style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>

          {/* 已选模板提示 */}
          <div style={{ background: '#E8F5EF', borderRadius: 8, padding: '8px 14px', fontSize: 13, color: '#1E6B50', display: 'flex', alignItems: 'center', gap: 8 }}>
            <span>已选套餐：<strong>{selectedTpl?.content?.packageName || selectedTpl?.name}</strong></span>
            <button type="button" onClick={() => setStep(1)}
              style={{ marginLeft: 'auto', fontSize: 12, color: '#1E6B50', background: 'none', border: '1px solid #1E6B50', borderRadius: 14, padding: '2px 10px', cursor: 'pointer' }}>
              更换模板
            </button>
          </div>

          {/* 搜索会员 */}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">搜索会员 *</label>
            <PatientSearchInput value={patientId} onChange={setPatientId} initialSelectedId={initialPatientId} initialSelectedName={initialPatientName} />
          </div>

          {/* 套餐名称 */}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">套餐名称 *</label>
            <input className="form-input" value={packageName} onChange={e => setPackageName(e.target.value)} placeholder="如：心脑血管深度筛查套餐" />
          </div>

          {/* 状态说明 */}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">状态说明</label>
            <input className="form-input" value={packageDesc} onChange={e => setPackageDesc(e.target.value)} placeholder="套餐描述" />
          </div>

          {/* 包含检查项目 */}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span>标准套餐项目（由体检中心确定，不可删减）</span>
              <span style={{ fontWeight: 400, color: '#8AA89C', fontSize: 12 }}>共 {checkItems.length} 项</span>
            </label>
            <div style={{ border: '1px solid #E0D9CE', borderRadius: 8, background: '#faf8f5', overflow: 'hidden' }}>
              {checkItems.length === 0 && <div style={{ padding: '10px 14px', color: '#aaa', fontSize: 12 }}>暂无检查项目</div>}
              {checkItems.map((ci, idx) => {
                const tag = typeTag(ci.type)
                return (
                  <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 12px', borderBottom: '1px solid #F0EDE7', fontSize: 13 }}>
                    <span style={{ fontSize: 11, padding: '1px 6px', borderRadius: 3, flexShrink: 0, fontWeight: 600, color: tag.color, background: tag.bg }}>{tag.label}</span>
                    <span style={{ flex: 1 }}>{ci.name}</span>
                  </div>
                )
              })}
            </div>
          </div>

          {/* 本次从套餐加项包中选择 */}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span>本次从套餐加项包中选择</span>
              <span style={{ fontWeight: 400, color: '#8AA89C', fontSize: 12 }}>已选 {addons.filter(a => selectedAddonKeys.has(addonSelectionKey(a))).length} / {addons.length} 项</span>
            </label>
            <div style={{ border: '1px solid #E0D9CE', borderRadius: 8, background: '#faf8f5', overflow: 'hidden' }}>
              {addons.length === 0 && <div style={{ padding: '10px 14px', color: '#aaa', fontSize: 12 }}>暂无加项</div>}
              {addons.map((a, idx) => {
                const tag = typeTag(a.type)
                return (
                  <div key={idx} style={{ padding: '8px 12px', borderBottom: '1px solid #F0EDE7' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                      <input type="checkbox" checked={selectedAddonKeys.has(addonSelectionKey(a))}
                        aria-label={`选择加项${a.name}`}
                        onChange={e => setSelectedAddonKeys(prev => {
                          const next = new Set(prev)
                          if (e.target.checked) next.add(addonSelectionKey(a))
                          else next.delete(addonSelectionKey(a))
                          return next
                        })} />
                      <span style={{ fontSize: 11, padding: '1px 6px', borderRadius: 3, flexShrink: 0, fontWeight: 600, color: tag.color, background: tag.bg }}>{tag.label}</span>
                      <span style={{ flex: 1 }}>{a.name}</span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 5, paddingLeft: 42 }}>
                      <span style={{ fontSize: 11, color: '#8AA89C', flexShrink: 0 }}>推荐原因：</span>
                      <input
                        value={a.reason || ''}
                        onChange={e => setAddons(prev => prev.map((it, i) => i === idx ? { ...it, reason: e.target.value } : it))}
                        placeholder="选填说明"
                        style={{ flex: 1, border: 'none', borderBottom: '1px solid #E0D9CE', outline: 'none', background: 'transparent', fontSize: 12, fontFamily: 'inherit', padding: '2px 0' }}
                      />
                    </div>
                  </div>
                )
              })}
              <div style={{ padding: '8px 12px', background: '#fff', borderTop: addons.length > 0 ? '1px solid #F0EDE7' : 'none' }}>
                {!showAddonSearch ? (
                  <button type="button" onClick={() => setShowAddonSearch(true)}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#1E6B50', fontSize: 12, padding: 0, fontWeight: 500 }}>
                    ＋ 添加可选加项
                  </button>
                ) : (
                  <div>
                    <div style={{ position: 'relative' }}>
                      <input className="form-input" autoFocus value={addonQ} onChange={e => handleAddonSearch(e.target.value)}
                        placeholder="搜索可选加项名称..." style={{ fontSize: 12, paddingRight: 44 }} />
                      <button type="button" onClick={() => { setShowAddonSearch(false); setAddonQ(''); setAddonResults([]) }}
                        style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: '#aaa', fontSize: 12 }}>
                        取消
                      </button>
                    </div>
                    <SearchDropdown results={addonResults} searching={addonSearching} q={addonQ} onSelect={addAddon} />
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* 方案年度 */}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">方案年度</label>
            <input className="form-input" type="number" value={year} onChange={e => setYear(Number(e.target.value))} />
          </div>

          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">体检日期（推送前必填）</label>
            <DateField className="form-input" type="date" value={checkupDate}
              onChange={e => { setCheckupDate(e.target.value); if (e.target.value) setYear(Number(e.target.value.slice(0, 4))) }} />
          </div>

          {/* 方案说明 */}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">方案说明</label>
            <textarea className="form-input" rows={3} placeholder="简要说明方案目标" value={description} onChange={e => setDescription(e.target.value)} />
          </div>

        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={() => setStep(1)}>← 重新选模板</button>
          <button className="btn btn-secondary" onClick={onClose}>取消</button>
          <button className="btn btn-primary" onClick={handleSubmit} disabled={saving}>
            {saving ? '创建中...' : '创建体检方案'}
          </button>
        </div>
      </div>
    </div>
  )
}

// 自由文本新增一行项目
function AddFreeItem({ onAdd, checkup = false }) {
  const [open, setOpen] = useState(false)
  const [val, setVal] = useState('')
  const [category, setCategory] = useState('')
  const submit = () => {
    const name = val.trim()
    if (!name || (checkup && !category)) return
    onAdd(name, category)
    setVal('')
    setOpen(false)
  }
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)}
        style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#1E6B50', fontSize: 12, padding: 0, fontWeight: 500 }}>
        ＋ 添加项目
      </button>
    )
  }
  return (
    <div style={{ display: 'flex', gap: 6, flex: 1, alignItems: 'center' }}>
      <input
        autoFocus
        value={val}
        onChange={e => {
          setVal(e.target.value)
          if (checkup && !category && /(?:超声|彩超|B超)\s*$/i.test(e.target.value.trim())) setCategory('影像检查')
        }}
        onKeyDown={e => { if (e.key === 'Enter') submit(); if (e.key === 'Escape') setOpen(false) }}
        placeholder="输入项目内容后按 Enter 添加"
        style={{ flex: 1, fontSize: 12, padding: '4px 8px', border: '1px solid #E0D9CE', borderRadius: 6, outline: 'none' }}
      />
      {checkup && <select value={category} onChange={e => setCategory(e.target.value)}
        aria-label="项目分类" title="项目分类"
        style={{ fontSize: 12, padding: '4px 6px', border: '1px solid #E0D9CE', borderRadius: 6, background: '#fff' }}>
        <option value="">选择分类</option>
        <option value="检验检查">检验检查</option>
        <option value="影像检查">影像检查</option>
        <option value="功能医学检测">功能医学检测</option>
        <option value="体格检查">体格检查</option>
        <option value="其他">其他</option>
      </select>}
      <button type="button" onClick={submit} disabled={checkup && !category}
        style={{ fontSize: 12, padding: '4px 10px', background: '#1E6B50', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer', flexShrink: 0 }}>
        添加
      </button>
      <button type="button" onClick={() => { setOpen(false); setVal('') }}
        style={{ fontSize: 12, color: '#aaa', background: 'none', border: 'none', cursor: 'pointer', flexShrink: 0 }}>
        取消
      </button>
    </div>
  )
}

function NewPlanModal({ onClose, onSaved, type }) {
  const [patientId, setPatientId]     = useState('')
  const [templateId, setTemplateId]   = useState('')
  const [year, setYear]               = useState(new Date().getFullYear())
  const [description, setDescription] = useState('')
  const [items, setItems]             = useState([])
  const [templates, setTemplates]     = useState([])
  const [loadingTpls, setLoadingTpls] = useState(true)   // 初始 true 避免首帧闪"暂无模板"
  const [tplError, setTplError]       = useState('')
  const [saving, setSaving]           = useState(false)
  const [error, setError]             = useState('')
  const [freeTitle, setFreeTitle]     = useState('')   // 无模板时的纯文字标题

  // 随访方案 + 随访表（annual_mgmt 专用）
  const [followupPlans, setFollowupPlans] = useState([])
  const [followupForms, setFollowupForms] = useState([])

  // 搜索添加项目（仅 annual_checkup 用）
  const [showSearch, setShowSearch]       = useState(false)
  const [searchQ, setSearchQ]             = useState('')
  const [searchResults, setSearchResults] = useState([])
  const [searching, setSearching]         = useState(false)
  const searchTimer = useRef(null)

  const tplType    = TEMPLATE_TYPE_MAP[type] || type
  const modalTitle = MODAL_TITLE[type] || '新建方案'

  // 加载模板列表
  useEffect(() => {
    setLoadingTpls(true)
    setTplError('')
    setTemplateId('')
    setTemplates([])
    if (!patientId) { setLoadingTpls(false); return }
    staffAPI.getPlanTemplates(tplType, patientId)
      .then(res => setTemplates(res.data || []))
      .catch(err => setTplError(err.message || '加载失败，请刷新重试'))
      .finally(() => setLoadingTpls(false))
  }, [tplType, patientId])

  // annual_mgmt：加载随访方案库 + 随访表库
  useEffect(() => {
    if (type !== 'annual_mgmt') return
    Promise.all([
      staffAPI.getFollowupPlans(),
      staffAPI.getFollowupForms(),
    ]).then(([plansRes, formsRes]) => {
      setFollowupPlans(plansRes.data || [])
      setFollowupForms(formsRes.data || [])
    }).catch(() => {})
  }, [type])

  // 切换模板时重置 items（annual_mgmt 需等随访方案加载完毕）
  useEffect(() => {
    const tpl = templates.find(t => t._id === templateId) || null
    if (!tpl) {
      setItems([])
      setShowSearch(false); setSearchQ(''); setSearchResults([])
      return
    }
    if (tpl.type === 'health_management') {
      // 把 followUpPlan 记录中的 formId 一并带入 items
      setItems((tpl.content?.followUpPlans || []).map(fp => {
        const plan     = followupPlans.find(p => String(p._id) === String(fp.id))
        const rawForm  = plan?.formId           // 已 populate：{ _id, name } 或纯 ObjectId 字符串
        const formId   = rawForm?._id ? String(rawForm._id) : (rawForm ? String(rawForm) : null)
        return {
          name:     fp.name,
          category: '随访方案',
          itemId:   fp.id   || null,
          itemType: 'followUpPlan',
          formId:   formId,
        }
      }))
    } else {
      setItems(templateToItems(tpl))
    }
    setShowSearch(false); setSearchQ(''); setSearchResults([])
  }, [templateId, templates, followupPlans])

  const selectedTpl = templates.find(t => t._id === templateId) || null
  const desc = selectedTpl?.content?.planDesc || selectedTpl?.content?.packageDesc || ''

  // 删除单个项目
  const removeItem = (idx) => setItems(prev => prev.filter((_, i) => i !== idx))

  // 切换某个随访节点的关联随访表
  const changeItemForm = (idx, formId) => {
    setItems(prev => prev.map((item, i) =>
      i === idx ? { ...item, formId: formId || null } : item
    ))
  }

  // 搜索检验/检查项目
  const handleSearch = (q) => {
    setSearchQ(q)
    clearTimeout(searchTimer.current)
    if (!q.trim()) { setSearchResults([]); return }
    searchTimer.current = setTimeout(async () => {
      setSearching(true)
      try {
        const r = await staffAPI.searchPlanCatalogItems(q)
        setSearchResults(r.data || [])
      } catch {}
      finally { setSearching(false) }
    }, 300)
  }

  // 从库里添加项目
  const addFromLibrary = (item) => {
    setItems(prev => [...prev, {
      name:     item.name,
      category: requisitionTypeMeta(item.type).category,
      itemId:   item._id || null,
      itemType: requisitionTypeMeta(item.type).itemType,
    }])
    setSearchQ('')
    setSearchResults([])
    setShowSearch(false)
  }

  const noTemplates = !loadingTpls && templates.length === 0

  const handleSubmit = async () => {
    if (!patientId) { setError('请搜索并选择会员'); return }
    let title, content, planItems
    if (noTemplates) {
      // 降级：无模板时直接用自填标题创建
      if (!freeTitle.trim()) { setError('请填写方案名称'); return }
      title = freeTitle.trim()
      content = {}
      planItems = []
    } else {
      if (!templateId) { setError('请选择方案套餐'); return }
      title = getTemplateTitle(selectedTpl)
      if (!title) { setError('所选模板没有名称，请联系管理员'); return }
      const tplContent = selectedTpl?.content || {}
      content = type === 'annual_mgmt'
        ? { planType: tplContent.planType || '', moduleData: {} }
        : tplContent
      planItems = items
    }
    setError('')
    setSaving(true)
    try {
      await staffAPI.createPlan({ patientId, type, title, description, year, items: planItems, content })
      onSaved()
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  // item 的类型标签
  const itemTag = (item) => {
    const isLab = item.itemType === 'labTest' || item.category === '检验检查'
    const isFollowUp = item.category === '随访方案'
    if (isFollowUp) return { label: '随访', color: '#7C3AED', bg: '#F3E8FF' }
    if (isLab)      return { label: '检验', color: '#0077B6', bg: '#E8F4FD' }
    return           { label: '检查', color: '#1E6B50', bg: '#E8F5EF' }
  }

  return (
    <div className="modal-overlay" onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal" style={{ maxWidth: 560, maxHeight: '90vh', display: 'flex', flexDirection: 'column' }}>
        <div className="modal-header">
          <h3 className="modal-title">{modalTitle}</h3>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>
        {error && <div className="login-err" style={{ margin: '0 20px 8px' }}>⚠️ {error}</div>}
        <div className="modal-body" style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>

          {/* 搜索会员 */}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">搜索会员 *</label>
            <PatientSearchInput value={patientId} onChange={setPatientId} />
          </div>

          {/* 方案类型（从模板库选）*/}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">方案类型 *</label>
            {!patientId ? (
              <div style={{ color: '#8AA89C', fontSize: 13, padding: '8px 12px', background: '#F3F7F5', borderRadius: 8 }}>
                请先选择会员，系统将自动显示其所属平台模板
              </div>
            ) : loadingTpls ? (
              <div style={{ color: '#aaa', fontSize: 13, padding: '8px 0' }}>加载模板中...</div>
            ) : tplError ? (
              <div style={{ color: '#DC3545', fontSize: 13, padding: '8px 12px', background: '#FEF2F2', borderRadius: 8 }}>
                ⚠️ {tplError}（请退出重新登录后再试）
              </div>
            ) : templates.length === 0 ? (
              <div style={{ color: '#D97706', fontSize: 13, padding: '8px 12px', background: '#FEF9EC', borderRadius: 8 }}>
                暂无可用模板，请先在超管后台创建方案模板
              </div>
            ) : (
              <select className="form-input" value={templateId} onChange={e => setTemplateId(e.target.value)}>
                <option value="">请选择方案套餐</option>
                {templates.map(t => (
                  <option key={t._id} value={t._id}>
                    {t.content?.packageName || t.content?.planName || t.name}
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* 模板描述 */}
          {desc && (
            <div style={{ background: '#E8F5EF', borderRadius: 8, padding: '8px 12px', fontSize: 12, color: '#1E6B50' }}>
              {desc}
            </div>
          )}

          {/* ── 可编辑项目列表（选中模板后显示）── */}
          {templateId && (
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span>
                  {type === 'annual_checkup' ? '检查项目' : type === 'annual_mgmt' ? '随访方案节点' : '方案项目'}
                </span>
                <span style={{ fontWeight: 400, color: '#8AA89C', fontSize: 12 }}>
                  共 {items.length} 项，可删减或增加
                </span>
              </label>
              <div style={{ border: '1px solid #E0D9CE', borderRadius: 8, overflow: 'hidden', background: '#faf8f5' }}>

                {/* 项目列表 */}
                {items.length === 0 && (
                  <div style={{ padding: '12px 14px', color: '#aaa', fontSize: 12, textAlign: 'center' }}>
                    暂无项目，可点击下方"＋ 添加项目"添加
                  </div>
                )}
                <div>
                  {items.map((item, idx) => {
                    const tag = itemTag(item)
                    const isFollowUpNode = item.itemType === 'followUpPlan'
                    return (
                      <div key={idx} style={{ borderBottom: '1px solid #F0EDE7', padding: '8px 12px' }}>
                        {/* 节点名称行（名称可直接编辑）*/}
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                          <span style={{ fontSize: 11, padding: '1px 6px', borderRadius: 3, flexShrink: 0, fontWeight: 600, color: tag.color, background: tag.bg }}>
                            {tag.label}
                          </span>
                          <input
                            value={item.name}
                            onChange={e => setItems(prev => prev.map((it, i) => i === idx ? { ...it, name: e.target.value } : it))}
                            style={{ flex: 1, border: 'none', outline: 'none', background: 'transparent', fontSize: 13, color: '#1A2B24', fontFamily: 'inherit', padding: 0 }}
                            placeholder="请填写项目内容"
                          />
                          <button
                            type="button"
                            onClick={() => removeItem(idx)}
                            style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#ccc', fontSize: 17, lineHeight: 1, padding: '0 2px', flexShrink: 0 }}
                            onMouseEnter={e => e.currentTarget.style.color = '#DC3545'}
                            onMouseLeave={e => e.currentTarget.style.color = '#ccc'}
                            title="删除此项"
                          >×</button>
                        </div>
                        {/* 随访表选择（仅随访节点类型）*/}
                        {isFollowUpNode && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, paddingLeft: 38 }}>
                            <span style={{ fontSize: 11, color: '#8AA89C', flexShrink: 0, whiteSpace: 'nowrap' }}>随访表：</span>
                            <select
                              value={item.formId || ''}
                              onChange={e => changeItemForm(idx, e.target.value)}
                              onClick={e => e.stopPropagation()}
                              style={{
                                flex: 1, fontSize: 12, padding: '3px 8px',
                                border: '1px solid #E0D9CE', borderRadius: 6, background: '#fff',
                                color: item.formId ? '#1A2B24' : '#aaa',
                              }}
                            >
                              <option value="">请选择随访表</option>
                              {followupForms.map(f => (
                                <option key={f._id} value={f._id}>{f.name}</option>
                              ))}
                            </select>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>

                {/* 添加项目区 */}
                <div style={{ padding: '8px 12px', borderTop: items.length > 0 ? '1px solid #F0EDE7' : 'none', background: '#fff' }}>
                  {!showSearch ? (
                    <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                      {/* 所有类型都支持自由文本新增 */}
                      <AddFreeItem checkup={type === 'annual_checkup'} onAdd={(name, category) => setItems(prev => [...prev, {
                        name,
                        category: type === 'annual_checkup' ? category : '方案项目',
                        itemType: type === 'annual_checkup' ? ({ '检验检查': 'labTest', '影像检查': 'specialExam', '功能医学检测': 'functionalTest' }[category] || '') : '',
                      }])} />
                      {/* 年度体检额外支持从检验/检查库搜索 */}
                      {type === 'annual_checkup' && (
                        <button type="button" onClick={() => setShowSearch(true)}
                          style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#4A6558', fontSize: 12, padding: 0, whiteSpace: 'nowrap' }}>
                          从检验库搜索
                        </button>
                      )}
                    </div>
                  ) : (
                    <div>
                      <div style={{ position: 'relative' }}>
                        <input
                          className="form-input"
                          autoFocus
                          value={searchQ}
                          onChange={e => handleSearch(e.target.value)}
                          placeholder="搜索检验/检查项目名称..."
                          style={{ fontSize: 12, paddingRight: 44 }}
                        />
                        <button type="button" onClick={() => { setShowSearch(false); setSearchQ(''); setSearchResults([]) }}
                          style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: '#aaa', fontSize: 12 }}>
                          取消
                        </button>
                      </div>
                      {(searching || searchResults.length > 0 || (searchQ && !searching)) && (
                        <div style={{ border: '1px solid #E0D9CE', borderRadius: 6, background: '#fff', maxHeight: 180, overflowY: 'auto', marginTop: 4, boxShadow: '0 4px 12px rgba(0,0,0,0.08)' }}>
                          {searching && <div style={{ padding: '10px 14px', color: '#aaa', fontSize: 12 }}>搜索中...</div>}
                          {!searching && searchResults.length === 0 && searchQ && (
                            <div style={{ padding: '10px 14px', color: '#aaa', fontSize: 12 }}>无匹配结果</div>
                          )}
                          {searchResults.map((r, i) => (
                            <div key={i} onMouseDown={() => addFromLibrary(r)}
                              style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 14px', cursor: 'pointer', fontSize: 13, borderBottom: '1px solid #F8F6F2' }}
                              onMouseEnter={e => e.currentTarget.style.background = '#F0F9F4'}
                              onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                            >
                              <span style={{ fontSize: 11, padding: '1px 5px', borderRadius: 3, fontWeight: 600, color: requisitionTypeMeta(r.type).color, background: requisitionTypeMeta(r.type).bg }}>
                                {requisitionTypeMeta(r.type).label}
                              </span>
                              <span style={{ flex: 1 }}>{r.name}</span>
                              <span style={{ fontSize: 11, color: '#1E6B50' }}>＋ 添加</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* 方案年度 */}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">方案年度</label>
            <input className="form-input" type="number" value={year} onChange={e => setYear(Number(e.target.value))} />
          </div>

          {/* 方案说明 */}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">方案说明</label>
            <textarea className="form-input" rows={3} placeholder="简要说明方案目标" value={description} onChange={e => setDescription(e.target.value)} />
          </div>

        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose}>取消</button>
          <button className="btn btn-primary" onClick={handleSubmit} disabled={saving}>
            {saving ? '创建中...' : '创建方案'}
          </button>
        </div>
      </div>
    </div>
  )
}
