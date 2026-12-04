import nutritionMetricRules from '../../../shared/nutritionComparisonMetrics.cjs'
import goalRequirement from '../../../shared/annualGoalRequirement.cjs'
import SpecialtyConcernButton from '../components/SpecialtyConcernButton'
import ProfessionalAssessmentFields from '../components/ProfessionalAssessmentFields'
import DateField from '../../../shared/DateField.jsx'
import '../components/ReportFollowUpDrafts.css'
import React, { useEffect, useState, useCallback } from 'react'
import { Link, useParams, useNavigate, useSearchParams } from 'react-router-dom'
import { staffAPI, rehabAPI } from '../api'
import { useToast, useStaff } from '../App'
import { AssistanceCatalog } from '../components/AssistanceTemplateField'
import { StaffListContext, MedicalResourcesContext, ModulePanel, RecordEditor, NutritionComparisonMetricPicker } from '../components/ModulePanel'
import AnnualServicePeriodPanel from '../components/AnnualServicePeriodPanel'
import AnnualPlanSupplement from '../components/AnnualPlanSupplement'
import AnnualExecutionReview from '../components/AnnualExecutionReview'
import AnnualPlanRevision from '../components/AnnualPlanRevision'
import PublishedAnnualGoals from '../components/PublishedAnnualGoals'
import ReportFollowUpDrafts from '../components/ReportFollowUpDrafts'
import AnnualServiceRecommendations from '../components/AnnualServiceRecommendations'
import AnnualVisitScheduleReview from '../components/AnnualVisitScheduleReview'
import AnnualPlanSection, { annualSectionFor, medicalGroups } from '../components/AnnualPlanSection'
import AnnualPlanPreview from '../components/AnnualPlanPreview'
import AnnualPlanTrackView from '../components/AnnualPlanTrackView'
import MonitoringFrequencyField from '../components/MonitoringFrequencyField'
import PublishedMonitoringCycles from '../components/PublishedMonitoringCycles'
import ManualMonitoringTrial from '../components/ManualMonitoringTrial'
import AnnualNutritionAdvisorTargets from '../components/AnnualNutritionAdvisorTargets'
import nutritionAdvisorTargets from '../../../shared/annualNutritionAdvisorTargets.cjs'
import PublishedAnnualConsensus from '../components/PublishedAnnualConsensus'
import { annualPlanReturnTarget } from '../utils/annualPlanNavigation.mjs'
import { CONSENSUS_TOPICS } from '../utils/annualConsensusTopics.mjs'
import assessmentCriteria from '../../../shared/annualAssessmentCriteria.json'
import { annualTemplateCode, matchingAnnualTemplate } from '../utils/annualTemplateSelection.mjs'
import { annualItemLayout } from '../utils/annualItemLayout.mjs'
import { calendarDate } from '../utils/calendarDate'
import { supplementalAssessmentNote } from '../utils/annualAssessmentNote.mjs'
import annualSchedule from '../../../shared/annualGoalSchedule.cjs'
import { targetIssueId, linkedIssueId, displayIssueId, actionTitle, actionTargetIds, groupTargetsBySharedActions } from '../utils/annualIssueLink.mjs'
import { addOneTimeVisit, visitRows, VISIT_DATE_FIELDS, changeVisitDate, matchingVisitLeaders, assignSharedVisit, changeSharedVisitProvider, syncSharedVisitProviders } from '../utils/annualVisitScheduling.mjs'
import reviewExclusions from '../../../shared/annualReviewExclusion.cjs'
import { removeWithdrawnDraftSources, mergeManagementTargetEdits, carryAnnualTargets } from '../utils/annualTargetCarry.mjs'

const GOAL_VITALS = { weight:['体重','kg'], bloodSugar:['血糖','mmol/L'], heartRate:['心率','次/分'], systolic:['收缩压','mmHg'], diastolic:['舒张压','mmHg'] }
function GoalMetricEditor({ value, onChange, disabled }) {
  const metric = value || null
  return <div style={{ gridColumn:'1/-1', borderTop:'1px solid #E4ECE7', paddingTop:8 }}>
    <label style={{ fontSize:12, color:'#62776A' }}>对照指标 <select className="form-input" value={metric?.source || ''} disabled={disabled} onChange={event => onChange(event.target.value === 'vital' ? { source:'vital', key:'weight', unit:'kg', operator:'', targetValue:'' } : event.target.value === 'report_item' ? { source:'report_item', name:'', unit:'', operator:'', targetValue:'' } : null)}><option value="">暂不绑定结构化指标</option><option value="vital">日常健康数据</option><option value="report_item">已审核报告检查项</option></select></label>
    {metric?.source === 'vital' && <label style={{ marginLeft:8, fontSize:12, color:'#62776A' }}>指标 <select className="form-input" value={metric.key} disabled={disabled} onChange={event => onChange({ ...metric, key:event.target.value, unit:GOAL_VITALS[event.target.value][1] })}>{Object.entries(GOAL_VITALS).map(([key,[label]]) => <option key={key} value={key}>{label}</option>)}</select></label>}
    {metric?.source === 'report_item' && <><label style={{ marginLeft:8, fontSize:12, color:'#62776A' }}>检查项原名 <input className="form-input" maxLength={100} value={metric.name || ''} disabled={disabled} onChange={event => onChange({ ...metric, name:event.target.value })} placeholder="与报告检查项名称完全一致" /></label><label style={{ marginLeft:8, fontSize:12, color:'#62776A' }}>单位 <input className="form-input" maxLength={30} value={metric.unit || ''} disabled={disabled} onChange={event => onChange({ ...metric, unit:event.target.value })} placeholder="与报告单位一致" /></label></>}
    {metric && <><label style={{ marginLeft:8, fontSize:12, color:'#62776A' }}>目标方向 <select className="form-input" value={metric.operator || ''} disabled={disabled} onChange={event => onChange({ ...metric, operator:event.target.value })}><option value="">仅展示变化</option><option value="lte">不高于</option><option value="gte">不低于</option><option value="lt">低于</option><option value="gt">高于</option><option value="eq">等于</option></select></label><label style={{ marginLeft:8, fontSize:12, color:'#62776A' }}>目标数值 <input className="form-input" type="number" step="any" value={metric.targetValue ?? ''} disabled={disabled} onChange={event => onChange({ ...metric, targetValue:event.target.value })} /></label><p style={{ fontSize:12, color:'#62776A', margin:'6px 0 0' }}>仅按相同指标、相同单位对照记录；是否达到医疗或管理目标仍由健康顾问判断。</p></>}
  </div>
}

// ── 方案类型 ─────────────────────────────────────────────────────────
const PLAN_TYPES = [
  { key: 'health_reshape',    name: '健康重塑方案',   icon: '💪', color: '#1E6B50', bg: '#E8F5EF' },
  { key: 'young_state',       name: '健康年轻态方案', icon: '✨', color: '#7C3AED', bg: '#F3E8FF' },
  { key: 'chronic_stable',    name: '慢病维稳方案',   icon: '🩺', color: '#DC2626', bg: '#FEF2F2' },
  { key: 'health_prevention', name: '健康预防方案',   icon: '🛡️', color: '#0077B6', bg: '#EFF6FF' },
]

const SERVICE_VERSION_STRATEGY = {
  jys_young: 'young_state', jys_stable: 'chronic_stable', jys_reshape: 'health_reshape', jys_advisor: 'chronic_stable',
  jygj_escort: 'health_reshape', jygj_prevention: 'health_prevention', jygj_light: 'young_state',
}
const strategyOf = value => SERVICE_VERSION_STRATEGY[value] || value

const SERVICE_MODE_FIELDS = [
  { key: 'serviceMode', label: '服务落地方式', type: 'select', defaultValue: 'reminder', options: [
    { value: 'reminder', label: '仅提醒（客户 + 健管专员）' },
    { value: 'single', label: '单项服务' },
    { value: 'managed', label: '全托管（一站式服务）' },
  ] },
  { key: 'serviceType', label: '单项服务内容', type: 'select', options: [
    { value: '', label: '请选择（仅单项服务需要）' },
    { value: 'proxy_booking', label: '代约 / 代办' },
    { value: 'proxy_visit', label: '代诊' },
    { value: 'escort_visit', label: '陪诊' },
    { value: 'escort_exam', label: '陪检' },
    { value: 'consult_coordination', label: '会诊协调' },
  ] },
]

// ── 板块定义（key → { name, icon, fields }）──────────────────────────
const EXAM_DEPARTMENT_FIELDS = [
  { key: 'order_dept',      label: '先就诊／开单的临床科室', type: 'text' },
  { key: 'orderExpertIds',  label: '开单资源库专家', type: 'medical-experts', departmentKey: 'order_dept' },
  { key: 'order_expert',    label: '其他开单专家/原方案专家', type: 'text' },
  { key: 'department',      label: '实际检查科室（待确认可留空）', type: 'text' },
  { key: 'expertIds',       label: '检查资源库专家', type: 'medical-experts' },
  { key: 'expert',          label: '其他检查专家/原方案专家', type: 'text' },
]

const MODULE_DEFS = {
  medical_treatment: {
    name: '需要安排就医', icon: '🏥', multi: true, summaryKey: 'hospital', summaryLabel: '就医医院',
    fields: [
      { key: 'standardPlanName', label: '来源标准模板', type: 'text' },
      { key: 'standardContent', label: '标准执行内容', type: 'textarea' },
      { key: 'standardSchedule', label: '标准执行周期', type: 'textarea' },
      { key: 'visit_time',   label: '就医时间',   type: 'date' },
      { key: 'hospital',     label: '就医医院',   type: 'text', placeholder: '如：省人民医院' },
      { key: 'department',   label: '就诊科室',   type: 'text', placeholder: '如：心内科' },
      { key: 'expertIds',    label: '资源库专家', type: 'medical-experts' },
      { key: 'expert',       label: '其他专家/原方案专家', type: 'text' },
      { key: 'bookingRequired', label: '需健管专员预约', type: 'yesno' },
      { key: 'reason',       label: '就医原因',   type: 'textarea' },
      { key: 'coordinator',  label: '协调专员',   type: 'staff-select' },
      { key: 'followUpStaff', label: '随访人员',  type: 'staff-select' },
      ...SERVICE_MODE_FIELDS,
      { key: 'notes',        label: '注意事项',   type: 'textarea', internal: true },
    ],
  },
  specialist_collab: {
    name: '全专联合会诊', icon: '👨‍⚕️', multi: true, summaryKey: 'hospital', summaryLabel: '会诊医院',
    fields: [
      { key: 'plan_time',    label: '计划会诊时间', type: 'date' },
      { key: 'plan_method',  label: '计划会诊方式', type: 'text', placeholder: '如：线上/线下' },
      { key: 'hospital',     label: '会诊医院',     type: 'text' },
      { key: 'department',   label: '会诊科室',     type: 'text' },
      { key: 'expertIds',    label: '资源库专家', type: 'medical-experts' },
      { key: 'expert',       label: '其他专家/原方案专家', type: 'text' },
      { key: 'bookingRequired', label: '需健管专员预约', type: 'yesno' },
      { key: 'purpose',      label: '会诊目的',     type: 'textarea' },
      { key: 'coordinator',  label: '协调专员',     type: 'staff-select' },
      { key: 'followUpStaff', label: '随访人员',    type: 'staff-select' },
      ...SERVICE_MODE_FIELDS,
      { key: 'notes',        label: '注意事项',     type: 'textarea', internal: true },
    ],
  },
  abnormal_followup: {
    name: '需要定期复查', icon: '🔔', multi: true, summaryKey: 'items', summaryLabel: '复查项目',
    fields: [
      { key: 'standardPlanName', label: '来源标准模板', type: 'text' },
      { key: 'standardContent', label: '标准执行内容', type: 'textarea' },
      { key: 'standardSchedule', label: '标准执行周期', type: 'textarea' },
      { key: 'items',           label: '复查项目',       type: 'text' },
      { key: 'reason',          label: '复查原因',       type: 'textarea' },
      { key: 'hospital',        label: '复查医院',       type: 'text' },
      { key: 'time',            label: '复查时间',       type: 'date' },
      ...EXAM_DEPARTMENT_FIELDS,
      { key: 'bookingRequired', label: '需健管专员预约', type: 'yesno' },
      ...SERVICE_MODE_FIELDS,
      { key: 'coordinator',     label: '协调专员',       type: 'staff-select' },
      { key: 'followUpStaff',   label: '随访人员',       type: 'staff-select' },
      { key: 'notes',           label: '注意事项',       type: 'textarea', internal: true },
    ],
  },
  vaccine: {
    name: '疫苗接种', icon: '💉', multi: true, summaryKey: 'name', summaryLabel: '疫苗名称',
    fields: [
      { key: 'standardPlanName', label: '来源标准模板', type: 'text' },
      { key: 'standardContent', label: '标准执行内容', type: 'textarea' },
      { key: 'standardSchedule', label: '标准执行周期', type: 'textarea' },
      { key: 'name',        label: '疫苗名称', type: 'text' },
      { key: 'brand',       label: '品牌',     type: 'text' },
      { key: 'time',        label: '接种时间', type: 'date' },
      { key: 'reason',      label: '接种原因', type: 'textarea' },
      { key: 'institution', label: '接种机构', type: 'text' },
      { key: 'followUpStaff', label: '随访人员', type: 'staff-select' },
      ...SERVICE_MODE_FIELDS,
      { key: 'notes',       label: '注意事项', type: 'textarea', internal: true },
    ],
  },
  monitoring: {
    name: '自动监测提醒', icon: '📊', multi: true, summaryKey: 'items', summaryLabel: '监测项目',
    fields: [
      { key: 'items',     label: '监测项目（每条一项）', type: 'monitoring-metrics' },
      { key: 'measurementPeriod', label: '测量时段', type: 'monitoring-period' },
      { key: 'time',      label: '系统提醒时间', type: 'text', placeholder: '如：08:00' },
      { key: 'purpose',   label: '监测目的', type: 'textarea' },
      { key: 'frequency', label: '系统提醒频率', type: 'text', placeholder: '如：每日一次、每周一次' },
      { key: 'notes',     label: '注意事项', type: 'textarea', internal: true },
      ...SERVICE_MODE_FIELDS,
    ],
  },
  lifestyle: {
    name: '生活方式评估', icon: '🌿',
    fields: [
      { key: 'time',  label: '评估周期', type: 'text', placeholder: '如：2026年上半年' },
      { key: 'focus', label: '评估重点', type: 'textarea' },
      { key: 'staff', label: '评估人员', type: 'staff-select' },
      { key: 'notes', label: '注意事项', type: 'textarea', internal: true },
      ...SERVICE_MODE_FIELDS,
    ],
  },
  annual_checkup: {
    name: '年度体检', icon: '🔬',
    fields: [
      { key: 'standardPlanName', label: '来源标准模板', type: 'text' },
      { key: 'standardContent', label: '标准执行内容', type: 'textarea' },
      { key: 'standardSchedule', label: '标准执行周期', type: 'textarea' },
      { key: 'date',        label: '计划体检日期', type: 'date' },
      { key: 'institution', label: '计划体检机构', type: 'text' },
      { key: 'focus',       label: '重点关注',     type: 'textarea' },
      ...SERVICE_MODE_FIELDS,
      { key: 'followUpStaff', label: '随访人员',   type: 'staff-select' },
    ],
  },
  functional_medicine: {
    name: '功能医学检测', icon: '🧪', multi: true, summaryKey: 'items', summaryLabel: '检测项目',
    fields: [
      { key: 'items',       label: '检测项目', type: 'text' },
      { key: 'institution', label: '检测机构', type: 'text' },
      ...EXAM_DEPARTMENT_FIELDS,
      { key: 'reason',      label: '检测原因', type: 'textarea' },
      { key: 'time',        label: '检测时间', type: 'date' },
      { key: 'followUpStaff', label: '随访人员', type: 'staff-select' },
      { key: 'notes',       label: '注意事项', type: 'textarea', internal: true },
      ...SERVICE_MODE_FIELDS,
    ],
  },
  quarterly_eval: {
    name: '季度评估', icon: '📋',
    fields: [
      { key: 'body_composition', label: '人体成分测量',   type: 'yesno' },
      { key: 'diet_analysis',    label: '膳食调研及分析', type: 'yesno' },
      { key: 'followUpStaff',    label: '随访人员',       type: 'staff-select' },
      ...SERVICE_MODE_FIELDS,
    ],
  },
  medication: {
    name: '药物服用', icon: '💊', multi: true, summaryKey: 'items', summaryLabel: '药物/事项',
    fields: [
      { key: 'items', label: '药物或管理事项', type: 'text' },
      { key: 'frequency', label: '频次', type: 'text' },
      { key: 'time', label: '计划时间', type: 'date' },
      { key: 'followUpStaff', label: '随访人员', type: 'staff-select' },
      { key: 'notes', label: '注意事项', type: 'textarea', internal: true },
      ...SERVICE_MODE_FIELDS,
    ],
  },
  supplement: {
    name: '营养素补充', icon: '🧴', multi: true, summaryKey: 'items', summaryLabel: '营养素/事项',
    fields: [
      { key: 'items', label: '营养素或管理事项', type: 'text' },
      { key: 'frequency', label: '频次', type: 'text' },
      { key: 'time', label: '计划时间', type: 'date' },
      { key: 'followUpStaff', label: '随访人员', type: 'staff-select' },
      { key: 'notes', label: '注意事项', type: 'textarea', internal: true },
      ...SERVICE_MODE_FIELDS,
    ],
  },
  nutrition_intervention: {
    name: '强化营养干预', icon: '🥗', multi: true, summaryKey: 'items', summaryLabel: '干预事项',
    fields: [
      { key: 'items', label: '干预内容', type: 'text' },
      { key: 'frequency', label: '干预频次', type: 'text' },
      { key: 'time', label: '计划时间', type: 'date' },
      { key: 'followUpStaff', label: '随访人员', type: 'staff-select' },
      { key: 'notes', label: '注意事项', type: 'textarea', internal: true },
      ...SERVICE_MODE_FIELDS,
    ],
  },
  checkup_completion: {
    name: '需要完善体检', icon: '🧾', multi: true, summaryKey: 'items', summaryLabel: '待完善项目',
    fields: [
      { key: 'standardPlanName', label: '来源标准模板', type: 'text' },
      { key: 'standardContent', label: '标准执行内容', type: 'textarea' },
      { key: 'standardSchedule', label: '标准执行周期', type: 'textarea' },
      { key: 'items', label: '待完善项目', type: 'text' },
      { key: 'reason', label: '完善依据', type: 'textarea' },
      { key: 'time', label: '计划日期', type: 'date' },
      { key: 'hospital', label: '计划医院', type: 'text', placeholder: '与同次就诊的医院一致' },
      ...EXAM_DEPARTMENT_FIELDS,
      { key: 'followUpStaff', label: '执行人', type: 'staff-select' },
      ...SERVICE_MODE_FIELDS,
      { key: 'notes', label: '注意事项', type: 'textarea', internal: true },
    ],
  },
  personalized_followups: {
    name: '个性化方案', icon: '🗓️', multi: true, summaryKey: 'standardPlanName', summaryLabel: '个性化方案',
    fields: [
      { key: 'standardPlanName', label: '标准方案名称', type: 'text' },
      { key: 'standardContent', label: '标准执行内容', type: 'textarea' },
      { key: 'standardSchedule', label: '标准执行周期', type: 'textarea' },
      { key: 'matchReason', label: '选用依据', type: 'textarea' },
      { key: 'personalization', label: '个性化调整', type: 'textarea', placeholder: '只填写相对标准方案需要增加、删减或重点关注的内容；无调整可留空' },
      { key: 'executionDate', label: '主执行日期', type: 'date' },
      { key: 'frequency', label: '执行频次', type: 'text' },
      { key: 'followUpStaff', label: '主执行人', type: 'staff-select' },
      { key: 'collaborator', label: '协同执行人（可选）', type: 'staff-select' },
      { key: 'collaborationDate', label: '协同执行日期（可选）', type: 'date' },
      { key: 'precautions', label: '注意事项', type: 'textarea' },
      { key: 'customerAction', label: '客户行动', type: 'textarea' },
      ...SERVICE_MODE_FIELDS,
    ],
  },
  health_consensus: {
    name: '健康认知与共识', icon: '💬', multi: true, summaryKey: 'question', summaryLabel: '待澄清问题',
    fields: [
      { key: 'currentUnderstanding', label: '客户当前理解', type: 'textarea' },
      { key: 'concern', label: '客户顾虑', type: 'textarea' },
      { key: 'question', label: '希望澄清的具体问题', type: 'textarea' },
      { key: 'method', label: '沟通方式', type: 'select', defaultValue: '电话', options: [{ value: '电话', label: '电话' }, { value: '到店', label: '到店' }, { value: '上门', label: '上门' }] },
      { key: 'frequency', label: '沟通频率', type: 'text', placeholder: '如：先沟通一次，后续按反馈约定' },
      { key: 'firstDate', label: '首次沟通日期', type: 'date' },
    ],
  },
}

// Admin v2年度模板确认的统一事项字段。原模块专属字段继续保留，公共字段用于依据追溯、
// 健康顾问审核和客户确认后的任务拆分。
const COMMON_ACTION_FIELDS = [
  { key: 'basisSummary', label: '设置依据', type: 'textarea', placeholder: '来源报告/研判、日期及已确认事实' },
  { key: 'frequency', label: '执行频率', type: 'text', placeholder: '如：单次、每日1次、每月1次' },
  { key: 'precautions', label: '注意事项', type: 'textarea', placeholder: '检查准备、执行要求或风险提示' },
  { key: 'customerAction', label: '客户行动', type: 'textarea', placeholder: '客户需要查看、记录或完成的事项' },
  { key: 'ownerRole', label: '责任角色', type: 'text', placeholder: '如：健管专员、健康规划师' },
]
const FAMILY_DOCTOR_MODULES = ['medical_treatment', 'specialist_collab', 'checkup_completion', 'abnormal_followup', 'vaccine', 'annual_checkup']
const FAMILY_DOCTOR_GOAL_FIELDS = [
  { key: 'goal', label: '本年度管理目标', type: 'textarea', placeholder: '写清本事项希望解决或明确的问题，由健康顾问核对' },
  { key: 'completionStandard', label: '完成标准', type: 'textarea', placeholder: '写清需要回收的检查、专科意见或复查结果，以及由谁确认' },
]
Object.values(MODULE_DEFS).forEach(def => {
  if (!def.multi) return
  const existing = new Set(def.fields.map(field => field.key))
  def.fields = [...def.fields, ...COMMON_ACTION_FIELDS.filter(field => !existing.has(field.key))]
})
FAMILY_DOCTOR_MODULES.forEach(key => {
  const def = MODULE_DEFS[key]
  const existing = new Set(def.fields.map(field => field.key))
  def.fields = [...def.fields, ...FAMILY_DOCTOR_GOAL_FIELDS.filter(field => !existing.has(field.key))]
})

// Admin“具体方案”名称 → 医护端可编辑板块。顺序完全采用模板 followUpPlans，不再按前端套餐类型猜测。
const templateNodeToModule = (node, index) => {
  const name = String(node?.name || '').replace(/[【】]/g, '').trim()
  let key = ''
  if (/医疗问题解决/.test(name)) key = 'medical_treatment'
  else if (/全专联合会诊/.test(name)) key = 'specialist_collab'
  else if (/异常复查提醒/.test(name)) key = 'abnormal_followup'
  else if (/疫苗接种/.test(name)) key = 'vaccine'
  else if (/药物服用/.test(name)) key = 'medication'
  else if (/营养素补充/.test(name)) key = 'supplement'
  else if (/强化营养干预/.test(name)) key = 'nutrition_intervention'
  else if (/日常监测/.test(name)) key = 'monitoring'
  else if (/年度体检/.test(name)) key = 'annual_checkup'
  else if (/季度评估/.test(name)) key = 'quarterly_eval'
  else if (/生活方式评估/.test(name)) key = `lifestyle_${index}`
  else key = `template_${String(node?.id || index)}`
  const baseKey = key.startsWith('lifestyle_') ? 'lifestyle' : key
  const fallback = { name: name || `方案节点${index + 1}`, icon: '📌', fields: [
    { key: 'time', label: '计划时间/周期', type: 'text' },
    { key: 'content', label: '具体内容', type: 'textarea' },
    { key: 'followUpStaff', label: '随访人员', type: 'staff-select' },
    { key: 'notes', label: '注意事项', type: 'textarea', internal: true },
  ] }
  return { key, def: { ...(MODULE_DEFS[baseKey] || fallback), name: name || MODULE_DEFS[baseKey]?.name || fallback.name }, source: node }
}

const ADMIN_RULE_MODULE_MAP = {
  monitoring: 'monitoring', abnormal_followup: 'abnormal_followup', lifestyle: 'lifestyle',
  medication: 'medication', medical_service: 'medical_treatment', stage_assessment: 'quarterly_eval', annual_checkup: 'annual_checkup',
}

const BASIC_STANDARD_MODULE_KEYS = ['medical_treatment', 'checkup_completion', 'abnormal_followup', 'vaccine', 'annual_checkup']

const inferStandardCategory = name => {
  const text = String(name || '').replace(/[【】\s]/g, '')
  if (/年度体检/.test(text)) return 'annual_checkup'
  if (/完善体检|体检完善/.test(text)) return 'checkup_completion'
  if (/定期复查|复查/.test(text)) return 'abnormal_followup'
  if (/疫苗|接种/.test(text)) return 'vaccine'
  if (/安排就医|就医协助|就医/.test(text)) return 'medical_treatment'
  return 'personalized'
}

const templateEntries = template => {
  // v3起年度规则统一调用全局随访方案库；模板内旧 followUpPlans 只兼容存量，
  // 不再决定客户页面板块。AI筛选结果统一进入“个性化随访方案”。
  const entries = BASIC_STANDARD_MODULE_KEYS.map(key => ({ key, def: MODULE_DEFS[key], source: { key, standardScreening: true } }))
  if (!(template?.content?.moduleRules || []).some(rule => rule.key === 'monitoring' && rule.enabled === false)) {
    entries.push({ key: 'monitoring', def: MODULE_DEFS.monitoring, source: { key: 'monitoring' } })
  }
  const usedBaseKeys = new Set(entries.map(entry => entry.key.startsWith('lifestyle_') ? 'lifestyle' : entry.key))
  ;(template?.content?.moduleRules || []).filter(rule => rule.enabled !== false).forEach(rule => {
    const key = ADMIN_RULE_MODULE_MAP[rule.key]
    if (!key || key === 'monitoring' || usedBaseKeys.has(key) || !MODULE_DEFS[key]) return
    entries.push({ key, def: MODULE_DEFS[key], source: rule })
    usedBaseKeys.add(key)
  })
  entries.push({ key: 'personalized_followups', def: MODULE_DEFS.personalized_followups, source: { key: 'global_followup_library' } })
  entries.push({ key: 'health_consensus', def: MODULE_DEFS.health_consensus, source: { key: 'advisor_consensus' } })
  return entries
}

// ── 各方案类型包含的板块（按顺序）──────────────────────────────────
const PLAN_TYPE_MODULES = {
  health_reshape:    ['medical_treatment', 'specialist_collab', 'abnormal_followup', 'vaccine', 'lifestyle', 'annual_checkup', 'quarterly_eval', 'health_consensus'],
  young_state:       ['abnormal_followup', 'vaccine', 'functional_medicine', 'lifestyle', 'annual_checkup', 'quarterly_eval', 'health_consensus'],
  chronic_stable:    ['abnormal_followup', 'vaccine', 'lifestyle', 'annual_checkup', 'quarterly_eval', 'health_consensus'],
  health_prevention: ['abnormal_followup', 'vaccine', 'annual_checkup', 'health_consensus'],
}


// ── 主页面 ────────────────────────────────────────────────────────────
// patientMode=true：id 为 patientId，读写 AnnualPlan 模型（年度健康管理 Tab 入口）
// patientMode=false：id 为 HealthPlan._id（年度管理方案 Tab 入口，旧流程）
export default function AnnualMgmtPlanPage({ patientMode = false }) {
  const { id } = useParams()
  const nav = useNavigate()
  const toast = useToast()
  const { staff } = useStaff()
  // 年度管理方案只归健康顾问负责：营养师等其他角色可以查看方案内容，但不该看到能编辑/推送的入口
  const canEdit = ['familyDoctor', 'superadmin'].includes(staff?.role)
  const [searchParams, setSearchParams] = useSearchParams()

  const [patient, setPatient]       = useState(null)
  const [plan, setPlan]             = useState(null)
  const [planType, setPlanType]     = useState('')
  const [moduleData, setModuleData] = useState({})
  const [confirmedReviewTargets, setConfirmedReviewTargets] = useState([])
  const [nutritionEvidence, setNutritionEvidence] = useState({})
  const [screeningDraftActions, setScreeningDraftActions] = useState([])
  const [unresolvedAiCheckups, setUnresolvedAiCheckups] = useState([])
  const [unresolvedSymptoms, setUnresolvedSymptoms] = useState([])
  const [staleSourceNotes, setStaleSourceNotes] = useState([])
  const [staleManagementSources, setStaleManagementSources] = useState([])
  const [staleLegacyDecisions, setStaleLegacyDecisions] = useState([])
  const [withdrawalTarget, setWithdrawalTarget] = useState(null)
  const [withdrawalReason, setWithdrawalReason] = useState('')
  const [withdrawalBusy, setWithdrawalBusy] = useState(false)
  const [phaseAssessmentFrequency, setPhaseAssessmentFrequency] = useState('')
  const [lastGenerationKey, setLastGenerationKey] = useState('')
  const [plansByType, setPlansByType] = useState({}) // patientMode: { servicePlanCode: plan }，各服务版本独立保存
  const [year, setYear]             = useState(() => Number(searchParams.get('year')) || new Date().getFullYear())
  const annualPilot = Boolean(patientMode)
  const [loading, setLoading]       = useState(true)
  useEffect(() => {
    if (!patientMode || loading || !window.location.hash) return
    const targetId = decodeURIComponent(window.location.hash.slice(1))
    let done = false
    const go = () => {
      const target = document.getElementById(targetId)
      if (!target || done) return
      done = true
      for (let panel = target?.closest('details'); panel; panel = panel.parentElement?.closest('details')) panel.open = true
      requestAnimationFrame(() => target.scrollIntoView({ block: 'start' }))
      observer.disconnect()
    }
    const observer = new MutationObserver(go)
    observer.observe(document.body, { childList: true, subtree: true })
    go()
    const timeout = setTimeout(() => observer.disconnect(), 15000)
    return () => { observer.disconnect(); clearTimeout(timeout) }
  }, [patientMode, loading, year, planType, annualPilot])
  const [saving, setSaving]         = useState(false)
  const [publishingRevision, setPublishingRevision] = useState(false)
  const [pushing, setPushing]       = useState(false)
  const [internalTaskStarting, setInternalTaskStarting] = useState(false)
  const [internalTaskReason, setInternalTaskReason] = useState('')
  const [dirty, setDirty]           = useState(false)
  const [metricSelectionDirty, setMetricSelectionDirty] = useState(false)
  const [metricSelectionSaving, setMetricSelectionSaving] = useState(false)
  const [nutritionTask, setNutritionTask] = useState(null)
  const [issueProgress, setIssueProgress] = useState([])
  const [issueProgressError, setIssueProgressError] = useState('')
  const [rehabOrders, setRehabOrders] = useState([])
  const [rehabOrderSelections, setRehabOrderSelections] = useState({})
  const [rehabLinkBusy, setRehabLinkBusy] = useState(false)
  const [nutritionTaskLoading, setNutritionTaskLoading] = useState(false)
  const [nutritionDispatching, setNutritionDispatching] = useState(false)
  const [remotePlanChanged, setRemotePlanChanged] = useState(false)
  useEffect(() => setRemotePlanChanged(false), [id, year, planType])
  const currentPlanVersion = plansByType[planType]?.updatedAt
  const currentPlanId = plansByType[planType]?._id
  const [pushedAt, setPushedAt]     = useState(null)
  const [draftCheck, setDraftCheck] = useState(null)
  const [checkAttempt, setCheckAttempt] = useState(0)
  const checkVersion = [id, year, currentPlanId, plansByType[planType]?.updatedAt, checkAttempt].join('/')
  const checkNeeded = patientMode && canEdit && currentPlanId && !pushedAt && !dirty
  useEffect(() => {
    if (!checkNeeded) return
    let active = true
    staffAPI.checkAnnualDraft(id, year, currentPlanId)
      .then(response => { if (active) setDraftCheck({ version: checkVersion, issues: response.issues }) })
      .catch(error => { if (active) setDraftCheck({ version: checkVersion, issues: [], error: error.message || '核对失败' }) })
    return () => { active = false }
  }, [checkNeeded, checkVersion, id, year, currentPlanId])
  const checked = checkNeeded && draftCheck?.version === checkVersion ? draftCheck : null
  const blockedByCheck = checkNeeded && (!checked || checked.error || checked.issues.length > 0)
  const [reviewedResults, setReviewedResults] = useState([])
  const progressEligible = Boolean(annualPilot && patientMode && currentPlanId && plansByType[planType]?.pushedAt)
  const refreshRehabOrders = async () => {
    if (!patientMode) return
    try { const response = await rehabAPI.get(id); setRehabOrders(response.data?.orders || []) }
    catch { setRehabOrders([]) }
  }
  useEffect(() => { if (progressEligible) refreshRehabOrders(); else setRehabOrders([]) }, [progressEligible, id, currentPlanId])
  const linkRehabIssue = async issueId => {
    const orderId = rehabOrderSelections[issueId]
    if (!orderId) { toast('请先选择已支付的运动服务订单'); return }
    setRehabLinkBusy(true)
    try {
      await rehabAPI.send(id, 'link-annual-issue', { planId: currentPlanId, orderId, issueId })
      await Promise.all([refreshRehabOrders(), refreshIssueProgress()])
      toast('运动服务已关联年度管理问题')
    } catch (error) { toast(error.message || '关联失败') }
    finally { setRehabLinkBusy(false) }
  }
  const refreshIssueProgress = async () => {
    if (!progressEligible) return
    try {
      const res = await staffAPI.getAnnualIssueProgress(id, currentPlanId)
      setReviewedResults(res.results || []); setIssueProgress(res.data || []); setIssueProgressError('')
    } catch (error) { setIssueProgressError(error.message || '执行进展读取失败') }
  }
  useEffect(() => {
    setReviewedResults([])
    if (!progressEligible) { setIssueProgress([]); setIssueProgressError(''); return }
    let active = true
    staffAPI.getAnnualIssueProgress(id, currentPlanId)
      .then(res => { if (active) { setReviewedResults(res.results || []); setIssueProgress(res.data || []); setIssueProgressError('') } })
      .catch(error => { if (active) setIssueProgressError(error.message || '执行进展读取失败') })
    return () => { active = false }
  }, [progressEligible, id, currentPlanId])
  useEffect(() => {
    if (!patientMode || !currentPlanId) { setNutritionTask(null); return }
    let active = true
    setNutritionTask(null)
    setNutritionTaskLoading(true)
    staffAPI.getAnnualNutritionTask(id, currentPlanId)
      .then(res => { if (active) setNutritionTask(res.data || null) })
      .catch(() => { if (active) setNutritionTask(null) })
      .finally(() => { if (active) setNutritionTaskLoading(false) })
    return () => { active = false }
  }, [patientMode, id, currentPlanId])
  useEffect(() => {
    if (!patientMode || !planType || !currentPlanVersion) return
    let active = true, fetching = false
    const refresh = async () => {
      if (fetching || document.visibilityState === 'hidden') return
      fetching = true
      try {
        const res = await staffAPI.getAnnualPlan(id, year)
        if (!active) return
        const list = (Array.isArray(res.data) ? res.data : [res.data].filter(Boolean))
          .map(plan => plan.revisionDraft?.moduleData ? { ...plan, moduleData: plan.revisionDraft.moduleData, hasUnpublishedRevision: true } : plan)
        const latest = list.find(p => (p.servicePlanCode || p.planType) === planType)
        if (!list.some(p => String(p._id) === String(currentPlanId))) {
          setPlansByType(prev => { const next = { ...prev }; delete next[planType]; return next })
          setModuleData({}); setPushedAt(null); setConfirmedAt(null); setDirty(false)
          setRemotePlanChanged(true)
          toast('当前方案已删除，请重新进入年度方案页面')
          return
        }
        if (!latest || latest.updatedAt === currentPlanVersion) return
        if (dirty || metricSelectionDirty) { setRemotePlanChanged(true); return }
        setPlansByType(prev => ({ ...prev, [planType]: latest }))
        setModuleData(latest.moduleData || {})
        setPhaseAssessmentFrequency(latest.phaseAssessmentFrequency || '')
        setPushedAt(latest.pushedAt || null)
        setConfirmedAt(latest.confirmedAt || null)
        setRemotePlanChanged(false)
      } catch { /* Existing content stays visible; saving still checks the server version. */ }
      finally { fetching = false }
    }
    refresh()
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => { active = false; window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh) }
  }, [patientMode, id, year, planType, currentPlanVersion, dirty, metricSelectionDirty])
  const [confirmedAt, setConfirmedAt] = useState(null)
  const [aiPlanLoading, setAiPlanLoading] = useState(false)
  const [sourceDecisions, setSourceDecisions] = useState([])
  const [generationError, setGenerationError] = useState('')
  useEffect(() => setGenerationError(''), [id, year, planType])
  const [staffList, setStaffList]   = useState([])
  const [medicalResources, setMedicalResources] = useState({ institutions: [], departments: [], experts: [] })
  const [assistanceCatalog, setAssistanceCatalog] = useState(null)
  const catalogPatientId = patient?._id
  useEffect(() => {
    if (!catalogPatientId) return
    let current = true
    staffAPI.getPlanTemplates('medical_assist', catalogPatientId)
      .then(res => { if (current) setAssistanceCatalog({ patientId: catalogPatientId, rows: res.data || [] }) })
      .catch(() => { if (current) setAssistanceCatalog({ patientId: catalogPatientId, error: '模板加载失败，请刷新重试' }) })
    return () => { current = false }
  }, [catalogPatientId])
  const [adminTemplates, setAdminTemplates] = useState([])
  const [templatesLoading, setTemplatesLoading] = useState(false)
  const [selectedTemplateId, setSelectedTemplateId] = useState('')
  const [preparation, setPreparation] = useState(null)
  const [executionReviewData, setExecutionReviewData] = useState(null)
  const [closedLoopEnabled, setClosedLoopEnabled] = useState(true)
  const [monthlyReviewEnabled, setMonthlyReviewEnabled] = useState(false)
  useEffect(() => {
    if (!patientMode) return
    staffAPI.getMonthlyServiceReviews(id).then(result => setMonthlyReviewEnabled(result.enabled === true)).catch(() => setMonthlyReviewEnabled(false))
  }, [patientMode, id])
  const [continuitySource, setContinuitySource] = useState(null)
  const [generationCoverage, setGenerationCoverage] = useState([])
  useEffect(() => { setLastGenerationKey(''); setGenerationCoverage([]) }, [id, year, planType])
  const [preparationSaving, setPreparationSaving] = useState(false)
  const [preparationDraft, setPreparationDraft] = useState({ assessmentMode: 'required', assessmentConfirmedCriteria: [], assessmentNotRequiredReason: '', requiredAssessmentDomains: '', requiredCaseReviewIds: [], medicationStatus: 'unknown', supplementStatus: 'unknown', advisorReady: false })
  const preparationBlocked = closedLoopEnabled && !pushedAt && !preparation?.checklist?.ready
  const [professionalAssessments, setProfessionalAssessments] = useState([])
  const [assessmentBusy, setAssessmentBusy] = useState(false)
  const [assessmentSaving, setAssessmentSaving] = useState(false)
  const [assessmentDraft, setAssessmentDraft] = useState({ domain: '', title: '', facts: '', risks: '', missingInformation: '', recommendations: '' })

  useEffect(() => {
    staffAPI.getStaffList().then(r => setStaffList(r.data || [])).catch(() => {})
    staffAPI.getMedicalResources().then(r => setMedicalResources(r.data || { institutions: [], departments: [], experts: [] })).catch(() => {})
  }, [])

  useEffect(() => {
    if (!patientMode || !patient?._id) return
    setTemplatesLoading(true)
    staffAPI.getPlanTemplates('health_management', patient._id)
      .then(r => {
        const templates = r.data || []
        setAdminTemplates(templates)
        const recommended = planType ? matchingAnnualTemplate(planType, templates) : templates.find(item => item.isRecommended)
        if (recommended) {
          const key = recommended.content?.servicePlanCode || recommended.content?.planType || ''
          setSelectedTemplateId(current => current || recommended._id)
          setPlanType(current => current || key)
        }
      })
      .catch(err => { setAdminTemplates([]); toast(err.message || '加载Admin管理方案模板失败') })
      .finally(() => setTemplatesLoading(false))
  }, [patientMode, patient?._id])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setClosedLoopEnabled(true)
    if (patientMode) {
      Promise.all([
        staffAPI.getPatient(id),
        staffAPI.getAnnualPlan(id, year),
        staffAPI.getAnnualPlanPreparation(id, year),
        staffAPI.getProfessionalHealthAssessments(id),
        staffAPI.getAnnualManagementTargets(id, year),
        staffAPI.getAnnualManagementDecisions(id, year),
      ]).then(([patRes, planRes, preparationRes, assessmentRes, targetsRes, decisionsRes]) => {
        if (cancelled) return
        setSourceDecisions(decisionsRes.data || [])
        setClosedLoopEnabled(preparationRes.enabled !== false)
        setPatient(patRes.data?.user || patRes.data)
        setProfessionalAssessments(assessmentRes.data || [])
        const preparationData = preparationRes.data || null
        setPreparation(preparationData)
        setPreparationDraft({
          assessmentMode: preparationData?.preparation?.assessmentMode || 'required',
          assessmentConfirmedCriteria: preparationData?.preparation?.assessmentCriteriaVersion === 1 ? (preparationData.preparation.assessmentConfirmedCriteria || []) : [],
          assessmentNotRequiredReason: supplementalAssessmentNote(preparationData?.preparation?.assessmentNotRequiredReason, assessmentCriteria),
          requiredCaseReviewIds: preparationData?.preparation?.requiredCaseReviewIds || [],
          requiredAssessmentDomains: (preparationData?.preparation?.requiredAssessmentDomains || []).join('、'),
          medicationStatus: preparationData?.preparation?.medicationStatus || 'unknown',
          supplementStatus: preparationData?.preparation?.supplementStatus || 'unknown',
          advisorReady: !!preparationData?.preparation?.advisorReadyConfirmedAt,
        })
        // 后端返回该年度全部类型的方案数组，按 updatedAt 降序
        const list = (Array.isArray(planRes.data) ? planRes.data : (planRes.data ? [planRes.data] : []))
          .map(plan => plan.revisionDraft?.moduleData ? { ...plan, moduleData: plan.revisionDraft.moduleData, hasUnpublishedRevision: true } : plan)
        const map = {}
        list.forEach(p => {
          if (!p.pushedAt && !p.confirmedAt) p.moduleData = removeWithdrawnDraftSources(p.moduleData || {}, decisionsRes.withdrawnIssueIds)
          const key = p.servicePlanCode || p.planType
          if (key && !map[key]) map[key] = p
        })
        setPlansByType(map)
        // 从"管理方案"tab点"✨ AI年度管理方案"按钮跳转过来时会带 ?planType=xxx，
        // 优先选择对应类型；服务版本尚无方案时展示同策略的已保存旧版，避免误显示空方案。
        const queryPlanType = searchParams.get('planType')
        const target = queryPlanType && map[queryPlanType]
          ? map[queryPlanType]
          : (queryPlanType ? map[strategyOf(queryPlanType)] || null : list.find(p => p.servicePlanCode || p.planType))
        const confirmedTargets = targetsRes.data || []
        setConfirmedReviewTargets(confirmedTargets)
        setNutritionEvidence(targetsRes.nutritionEvidence || {})
        const incomingDraftActions = targetsRes.draftActions || []
        setScreeningDraftActions(incomingDraftActions)
        setUnresolvedAiCheckups(targetsRes.unresolved || [])
        setUnresolvedSymptoms(targetsRes.unresolvedSymptoms || [])
        setStaleSourceNotes(targetsRes.staleSourceNotes || [])
        setStaleManagementSources(targetsRes.stale || [])
        setStaleLegacyDecisions((decisionsRes.data || []).filter(row =>
          (targetsRes.staleDecisionIds || []).includes(String(row._id)) && row.sourceKey === `screening_report:${row.reportId}`))
        const targetModules = target?.moduleData || {}
        const carried = !target?.pushedAt ? carryAnnualTargets(targetModules, confirmedTargets, incomingDraftActions) : { modules: targetModules, changed: false }
        setModuleData(carried.modules)
        setContinuitySource(target?.continuitySource || preparationData?.continuity?.source || null)
        if (target) {
          setPlanType(target.servicePlanCode || target.planType)
          setSelectedTemplateId(target.templateId || '')
          setPhaseAssessmentFrequency(target.phaseAssessmentFrequency || '')
          setPushedAt(target.pushedAt || null)
          setConfirmedAt(target.confirmedAt || null)
        } else if (queryPlanType) {
          // 该类型还没有任何已保存数据，选中类型但板块留空，等用户点AI生成
          setPlanType(queryPlanType)
          setSelectedTemplateId('')
          setPhaseAssessmentFrequency('')
          setPushedAt(null)
          setConfirmedAt(null)
        } else {
          setPlanType('')
          setSelectedTemplateId('')
          setPhaseAssessmentFrequency('')
          setPushedAt(null)
          setConfirmedAt(null)
        }
        setDirty(carried.changed)
        setMetricSelectionDirty(false)
      }).catch(err => { if (!cancelled) toast(err.message || '加载失败') })
        .finally(() => { if (!cancelled) setLoading(false) })
    } else {
      staffAPI.getPlan(id)
        .then(res => {
          if (cancelled) return
          const p = res.data
          setPlan(p)
          const c = p.content || {}
          setPlanType(c.planType || '')
          setModuleData(c.moduleData || {})
          setDirty(false)
        })
        .catch(err => { if (!cancelled) toast(err.message || '加载失败') })
        .finally(() => { if (!cancelled) setLoading(false) })
    }
    return () => { cancelled = true }
  }, [id, patientMode, year])

  const handleModuleChange = useCallback((moduleKey, fieldKey, value) => {
    setModuleData(prev => ({
      ...prev,
      [moduleKey]: { ...(prev[moduleKey] || {}), [fieldKey]: value },
    }))
    setDirty(true)
  }, [])
  const handleVisitScheduleChange = useCallback(next => {
    setModuleData(next)
    setDirty(true)
  }, [])

  const handlePlanTypeChange = (key, template = null) => {
    // 旧流程（HealthPlan）只有一份数据，保持原行为
    if (!patientMode) { setPlanType(key); setDirty(true); return }
    if (key === planType) return
    if ((dirty || metricSelectionDirty) && !window.confirm('当前方案有未保存的更改，切换类型会丢失这些更改，确认切换？')) return
    // 加载该类型自己的数据（每个类型独立一份）
    const p = plansByType[key]
    setContinuitySource(p?.continuitySource || preparation?.continuity?.source || null)
    setPlanType(key)
    setSelectedTemplateId(template?._id || p?.templateId || '')
    const existingModules = p?.moduleData || {}
    const carried = !p?.pushedAt ? carryAnnualTargets(existingModules, confirmedReviewTargets, screeningDraftActions) : { modules: existingModules, changed: false }
    setModuleData(carried.modules)
    setPhaseAssessmentFrequency(p?.phaseAssessmentFrequency || '')
    setPushedAt(p?.pushedAt || null)
    setConfirmedAt(p?.confirmedAt || null)
    setDirty(carried.changed)
    setMetricSelectionDirty(false)
  }

  const handleNutritionMetricChange = metrics => {
    if (!pushedAt) { setModuleData(prev => ({ ...prev, nutrition_assessment: { ...(prev.nutrition_assessment || {}), nutritionComparisonMetrics: metrics, metricsManuallyAdjusted: true } })); setDirty(true); return }
    setModuleData(prev => ({ ...prev, nutrition_assessment: { ...(prev.nutrition_assessment || {}), nutritionComparisonMetrics: metrics, metricsManuallyAdjusted: true } }))
    setMetricSelectionDirty(true)
  }

  const savePublishedNutritionMetrics = async () => {
    const current = plansByType[planType]
    if (!current?._id) return toast('请先打开已保存的年度方案')
    if (remotePlanChanged) return toast('方案已有更新，请刷新后重新核对')
    setMetricSelectionSaving(true)
    try {
      const res = await staffAPI.reviseAnnualNutritionMetrics(id, {
        planId: current._id, baseUpdatedAt: current.updatedAt,
        metrics: moduleData.nutrition_assessment?.nutritionComparisonMetrics || [],
      })
      setPlansByType(prev => ({ ...prev, [planType]: res.data }))
      setModuleData(res.data.moduleData || {})
      setMetricSelectionDirty(false)
      toast('营养对比指标已保存并留痕；营养师打开评估时会读取最新选择')
    } catch (error) { toast(error.message || '保存指标失败') }
    finally { setMetricSelectionSaving(false) }
  }

  const reloadManagementTargets = async () => {
    if (pushedAt) return toast('已推送年度方案不能直接覆盖目标')
    const existing = moduleData.management_targets?.records || []
    if (existing.length && !window.confirm('将用已确认的年度管理方向更新草稿目标，确认继续？')) return
    try {
      const [res, decisionsRes] = await Promise.all([staffAPI.getAnnualManagementTargets(id, year), staffAPI.getAnnualManagementDecisions(id, year)])
      setUnresolvedAiCheckups(res.unresolved || [])
      setUnresolvedSymptoms(res.unresolvedSymptoms || [])
      setStaleSourceNotes(res.staleSourceNotes || [])
      setStaleManagementSources(res.stale || [])
      setStaleLegacyDecisions((decisionsRes.data || []).filter(row =>
        (res.staleDecisionIds || []).includes(String(row._id)) && row.sourceKey === `screening_report:${row.reportId}`))
      if (!res.data?.length && !decisionsRes.withdrawnIssueIds?.length) return toast('专项筛查及AI健康信息整理中暂无已纳入管理的问题')
      setConfirmedReviewTargets(res.data)
      setNutritionEvidence(res.nutritionEvidence || {})
      setScreeningDraftActions(res.draftActions || [])
      setModuleData(prev => carryAnnualTargets(removeWithdrawnDraftSources(prev, decisionsRes.withdrawnIssueIds), res.data, res.draftActions || []).modules)
      setDirty(true)
      toast(`已带入 ${res.data.length} 条目标，请核对并保存草稿`)
    } catch (error) { toast(error.message || '读取管理方向失败') }
  }

  const withdrawLegacyDecision = async () => {
    if (!withdrawalTarget || withdrawalReason.trim().length < 4) return toast('请填写至少4字的撤销依据')
    setWithdrawalBusy(true)
    try {
      await staffAPI.withdrawAnnualManagementDecision(id, withdrawalTarget._id, withdrawalReason.trim())
      const [targetsRes, decisionsRes] = await Promise.all([staffAPI.getAnnualManagementTargets(id, year), staffAPI.getAnnualManagementDecisions(id, year)])
      setConfirmedReviewTargets(targetsRes.data || [])
      setNutritionEvidence(targetsRes.nutritionEvidence || {})
      setStaleSourceNotes(targetsRes.staleSourceNotes || [])
        setStaleManagementSources(targetsRes.stale || [])
      setStaleLegacyDecisions((decisionsRes.data || []).filter(row =>
        (targetsRes.staleDecisionIds || []).includes(String(row._id)) && row.sourceKey === `screening_report:${row.reportId}`))
      setUnresolvedAiCheckups(targetsRes.unresolved || [])
      setUnresolvedSymptoms(targetsRes.unresolvedSymptoms || [])
      setModuleData(prev => ({ ...prev, management_targets: { ...(prev.management_targets || {}),
        records: (prev.management_targets?.records || []).filter(row => row.issueId !== `management_issue:${withdrawalTarget._id}`) } }))
      setDirty(true)
      setGenerationError('')
      setWithdrawalTarget(null); setWithdrawalReason('')
      toast('旧版错误归属已撤销并留痕，请重新生成、核对并保存草稿')
    } catch (error) { toast(error.message || '撤销失败，请刷新后重试') }
    finally { setWithdrawalBusy(false) }
  }

  const handleSave = async (options = {}) => {
    if (remotePlanChanged) { toast('方案已有补录，请先加载最新方案再保存'); return }
    if (!planType) { toast('请先选择方案类型'); return }
    for (const { key, def } of templateModuleEntries) {
      const data = moduleData[key]
      if (!data || data.enabled === false) continue
      for (const record of def.multi ? data.records || [] : [data]) {
        const invalidDate = def.fields.find(field => field.type === 'date' && record[field.key] && !calendarDate(record[field.key]))
        if (invalidDate) { toast(`${def.name}：请填写完整有效的${invalidDate.label}，如 2026-10-01`); return }
      }
    }
    setSaving(true)
    let savedPlan = null
    try {
      if (patientMode) {
        const selectedTemplate = adminTemplates.find(t => t._id === selectedTemplateId)
        const servicePlanCode = annualTemplateCode(planType, selectedTemplate)
        const nutritionAssessment = moduleData.nutrition_assessment || {}
        const annualModuleData = { ...moduleData, nutrition_assessment: nutritionAssessment.enabled === false
          ? { ...nutritionAssessment, enabled: false }
          : { ...nutritionAssessment, enabled: true, nutritionComparisonMetrics: nutritionMetricRules.selectedFromAnnualPlan({ moduleData }),
            advisorTargets: nutritionAssessment.advisorTargetsManuallyAdjusted
              ? nutritionAssessment.advisorTargets || []
              : nutritionAdvisorTargets.mergeAdvisorTargets(nutritionAssessment.advisorTargets || [], moduleData.management_targets?.records || [], nutritionEvidence) } }
        const res = await staffAPI.saveAnnualPlan(id, { planType: servicePlanCode, servicePlanCode, saveDraft: true, sourcePlanId: plansByType[planType]?._id || null, baseUpdatedAt: plansByType[planType]?.updatedAt || null, moduleData: annualModuleData, phaseAssessmentFrequency, year, continuitySource, templateId: selectedTemplateId || null, templateName: selectedTemplate?.content?.planName || selectedTemplate?.name || '' })
        const saved = res.data
        savedPlan = saved
        if (saved) {
          setModuleData(saved.moduleData || annualModuleData)
          setPlansByType(prev => {
            const next = { ...prev, [servicePlanCode]: saved }
            if (planType !== servicePlanCode) delete next[planType]
            return next
          })
          setPlanType(servicePlanCode)
          setPushedAt(saved.pushedAt || null)
          setConfirmedAt(saved.confirmedAt || null)
        }
        if (!options.quiet) {
          toast('方案草稿已保存')
          if (annualPilot && saved && !options.stayInPlace) requestAnimationFrame(() => {
            const preview = document.getElementById('annual-plan-preview')
            if (preview) { preview.open = true; preview.scrollIntoView({ block: 'start' }) }
          })
        }
      } else {
        await staffAPI.updatePlan(id, { content: { planType, moduleData } })
        toast('方案已保存')
      }
      setDirty(false)
      return savedPlan
    } catch (err) {
      toast(err.message || '保存失败')
    } finally {
      setSaving(false)
    }
  }

  // 提取成可复用函数：runAIGenerate(type, skipConfirm) —— 按钮手动点击时 skipConfirm=false
  // （需要用户确认覆盖），从"管理方案"tab跳转过来自动触发时 skipConfirm=true（新建的类型
  // 还没有任何内容，不存在"覆盖"风险，不用弹确认框打断体验）
  const runAIGenerate = async (type, skipConfirm = false) => {
    if (!type) { toast('请先在下方选择一个方案类型，再点AI生成'); return }
    if (pushedAt || confirmedAt) { toast('方案已推送；请使用局部修订入口修改已发布内容'); return }
    const selectedTemplate = adminTemplates.find(t => t._id === selectedTemplateId)
    if (patientMode && !selectedTemplate) { toast('请先选择从Admin后台调取的健康管理方案模板'); return }
    let requestType = type
    try { if (patientMode) requestType = annualTemplateCode(type, selectedTemplate) }
    catch (error) { toast(error.message); return }
    const ptName = selectedTemplate?.content?.planName || selectedTemplate?.name || PLAN_TYPES.find(pt => pt.key === type)?.name || '该类型'
    if (!skipConfirm && !window.confirm(`AI将基于已审核的汇总分析，生成「${ptName}」对应的方案板块，现有内容将被覆盖，确认继续？`)) return
    setAiPlanLoading(true)
    setGenerationError('')
    try {
      const res = await staffAPI.generateAIAnnualPlan(id, requestType, '', selectedTemplateId, year)
      setGenerationCoverage(res.generation?.evidenceCoverage || [])
      if (res.generation?.fingerprint && (res.generation.fingerprint === lastGenerationKey || (res.generation.reused && dirty && planActions.length > 0))) { toast('依据未变化，保留同一版本及您的编辑，不重复覆盖'); return }
      setLastGenerationKey(res.generation?.fingerprint || '')
      setContinuitySource(res.continuitySource || null)
      const aiData = res.data || {}
      // 只填充当前所选方案类型包含的板块，其余类型的板块忽略（一次只生成一个方案）
      const configuredRules = selectedTemplate?.content?.moduleRules || []
      const enabledRuleKeys = new Set(configuredRules.filter(rule => rule.enabled !== false && rule.aiCanGenerate !== false).map(rule => ADMIN_RULE_MODULE_MAP[rule.key]).filter(Boolean))
      const strategyType = strategyOf(type)
      const configuredKeys = configuredRules.length ? (PLAN_TYPE_MODULES[strategyType] || []).filter(key => enabledRuleKeys.has(key) || ![...Object.values(ADMIN_RULE_MODULE_MAP)].includes(key)) : (PLAN_TYPE_MODULES[strategyType] || [])
      const monitoringRule = configuredRules.find(rule => rule.key === 'monitoring')
      const allowedKeys = [...new Set([...configuredKeys, ...BASIC_STANDARD_MODULE_KEYS, ...(!annualPilot && (!monitoringRule || (monitoringRule.enabled !== false && monitoringRule.aiCanGenerate !== false)) ? ['monitoring'] : [])])]
        .filter(key => !(annualPilot && key === 'monitoring'))
      setModuleData(prev => {
        const merged = { ...prev }
        if (Array.isArray(res.managementTargets)) merged.management_targets = { enabled: true, records: mergeManagementTargetEdits(res.managementTargets, prev.management_targets?.records) }
        // 本次为覆盖式重新筛选。先清掉旧的筛选结果，避免“不适用”的旧方案继续残留。
        ;[...allowedKeys, 'personalized_followups'].forEach(key => { delete merged[key] })
        Object.entries(aiData).forEach(([key, val]) => {
          if (key === 'templateNodes') return
          if (!allowedKeys.includes(key)) return
          if (val && (val.records?.length > 0 || val.enabled)) {
            const oldRows = prev[key]?.records || []
            const identity = row => String(row.items || row.reason || row.focus || '').trim()
            const retain = row => {
              const matches = oldRows.filter(old => identity(old) && identity(old) === identity(row))
              const old = matches.length === 1 ? matches[0] : key === 'annual_checkup' ? prev[key] : null
              if (!old) return row
              const next = { ...row }
              for (const field of ['hospital', 'institution', 'department', 'expert', 'order_dept', 'order_expert']) if (old[field]) next[field] = old[field]
              return next
            }
            merged[key] = Array.isArray(val.records) ? { ...val, ...(key === 'abnormal_followup' && prev[key]?.excludedReviewKeys ? { excludedReviewKeys: prev[key].excludedReviewKeys } : {}), records: val.records.map(retain) } : retain(val)
          }
        })
        const oneTimeVisits = (prev.medical_treatment?.records || []).filter(row => row.oneTimeVisit)
        if (oneTimeVisits.length && allowedKeys.includes('medical_treatment')) {
          const medical = merged.medical_treatment || {}
          merged.medical_treatment = { ...medical, enabled: true, records: [...(medical.records || []), ...oneTimeVisits] }
        }
        if (prev.medical_treatment?.complaintReminderDismissed) merged.medical_treatment = { ...merged.medical_treatment, complaintReminderDismissed: true }
        const personalized = (aiData.templateNodes || [])
          .filter(node => node.defaultRole !== 'nutritionist' && !/营养评估/.test(node.standardPlanName || node.name || ''))
          .map(node => ({
          standardPlanId: node.standardPlanId || '', standardPlanName: node.standardPlanName || '',
          sourceCycles: node.sourceCycles || [], items: node.standardPlanName || '',
          standardContent: node.standardContent || '', standardSchedule: node.standardSchedule || '',
          matchReason: node.matchReason || '', personalization: node.personalization || node.content || '', executionDate: node.executionDate || node.time || '',
          frequency: node.frequency || '', precautions: node.precautions || '',
          sourceIds: node.sourceIds || [],
          customerAction: node.customerAction || '', followUpStaff: node.defaultEmployeeId || '',
          reviewStatus: 'pending_family_doctor_review',
          }))
        if (personalized.length) merged.personalized_followups = { records: personalized }
        const targets = merged.management_targets?.records || []
        merged.nutrition_assessment = { ...(prev.nutrition_assessment || {}), enabled: prev.nutrition_assessment?.enabled !== false, nutritionComparisonMetrics: prev.nutrition_assessment?.metricsManuallyAdjusted ? (prev.nutrition_assessment.nutritionComparisonMetrics || []) : [...new Set([...(prev.nutrition_assessment?.nutritionComparisonMetrics || []), ...nutritionMetricRules.metricsFromTargets(targets)])] }
        Object.keys(merged).forEach(key => {
          if (!Array.isArray(merged[key]?.records) || key === 'management_targets') return
          merged[key] = { ...merged[key], records: merged[key].records.map(record => { const issueId = displayIssueId(record, targets) || record.issueId || ''; const target = targets.find((row, index) => targetIssueId(row, index) === issueId); return { ...record, issueId, ...(target ? { goal: target.goal } : {}) } }) }
        })
        return carryAnnualTargets(removeWithdrawnDraftSources(merged, res.inactiveIssueIds), res.managementTargets || [], res.draftActions || []).modules
      })
      setDirty(true)
      if (Array.isArray(res.managementTargets)) setConfirmedReviewTargets(res.managementTargets)
      if (Array.isArray(res.draftActions)) setScreeningDraftActions(res.draftActions)
      const appliedCount = BASIC_STANDARD_MODULE_KEYS.reduce((total, key) => {
        const value = aiData[key]
        return total + (MODULE_DEFS[key]?.multi ? (value?.records?.length || 0) : (value?.enabled ? 1 : 0))
      }, 0) + (aiData.templateNodes?.length || 0)
      toast(appliedCount
        ? `AI已按「${ptName}」采用 ${appliedCount} 项方案，请检查并保存`
        : `「${ptName}」标准动作筛查完成，当前资料下暂无适用项目`)
    } catch (err) {
      setGenerationCoverage([])
      setGenerationError({ message: err.message || 'AI生成方案失败', issueId: err.issueId, field: err.correctionField })
      if (err.issueId) openDetailedAction('#annual-generation-error')
      toast(err.message || 'AI生成方案失败')
    } finally {
      setAiPlanLoading(false)
    }
  }
  const handleGenerateAIAnnualPlan = () => runAIGenerate(planType, false)

  const handleSavePreparation = async () => {
    if (preparationDraft.assessmentMode === 'none' && !assessmentCriteria.every(item => preparationDraft.assessmentConfirmedCriteria.includes(item.key))) {
      toast('请逐项核对全部五项条件；不符合或不确定时不能选择无需新增专科评估'); return
    }
    setPreparationSaving(true)
    try {
      const requiredAssessmentDomains = preparationDraft.requiredAssessmentDomains.split(/[、,，;；\n]/).map(item => item.trim()).filter(Boolean)
      const res = await staffAPI.updateAnnualPlanPreparation(id, {
        year,
        assessmentMode: preparationDraft.assessmentMode,
        assessmentConfirmedCriteria: preparationDraft.assessmentConfirmedCriteria,
        assessmentNotRequiredReason: preparationDraft.assessmentNotRequiredReason,
        requiredCaseReviewIds: preparationDraft.requiredCaseReviewIds || [],
        requiredAssessmentDomains,
        medicationStatus: preparationDraft.medicationStatus,
        supplementStatus: preparationDraft.supplementStatus,
        advisorReady: preparationDraft.advisorReady,
      })
      setPreparation(res.data || null)
      setContinuitySource(current => current || res.data?.continuity?.source || null)
      toast(res.data?.checklist?.ready ? '准备清单已完成，可以生成年度方案' : '准备情况已保存，请继续完成未满足项目')
    } catch (err) {
      toast(err.message || '保存准备清单失败')
    } finally {
      setPreparationSaving(false)
    }
  }

  const splitLines = value => value.split(/[\n；;]/).map(item => item.trim()).filter(Boolean)
  const handleCreateAssessment = async () => {
    if (!assessmentDraft.domain.trim() || !assessmentDraft.title.trim() || !assessmentDraft.facts.trim()) { toast('请填写评估领域、标题和客观评估结论'); return }
    setAssessmentSaving(true)
    try {
      const res = await staffAPI.createProfessionalHealthAssessment(id, {
        purpose: 'annual_input', domain: assessmentDraft.domain.trim(), title: assessmentDraft.title.trim(),
        facts: splitLines(assessmentDraft.facts), risks: splitLines(assessmentDraft.risks), missingInformation: splitLines(assessmentDraft.missingInformation),
        recommendations: { followUps: splitLines(assessmentDraft.recommendations).map(content => ({ content })) },
      })
      setProfessionalAssessments(prev => [res.data, ...prev])
      setAssessmentDraft({ domain: '', title: '', facts: '', risks: '', missingInformation: '', recommendations: '' })
      toast('专业健康评估草稿已建立，需健康顾问终审后才能进入年度方案')
    } catch (err) { toast(err.message || '建立评估失败') } finally { setAssessmentSaving(false) }
  }
  const handleReviewAssessment = async (assessmentId, action) => {
    if (action === 'take_over_followups' && !window.confirm('AI未完成。是否改为由健康顾问人工核对并填写本次随访？确认无新增行动时，可保留空列表再终审。')) return
    setAssessmentBusy(true)
    try {
      const current = professionalAssessments.find(item => item._id === assessmentId)
      const res = await staffAPI.reviewProfessionalHealthAssessment(assessmentId, { action, revision: current?.__v, followUpDrafts: action === 'approve_advisor' && current?.status !== 'approved' ? (current?.followUpDrafts || []) : undefined })
      setProfessionalAssessments(prev => prev.map(item => item._id === assessmentId ? res.data : item))
      const prepRes = await staffAPI.getAnnualPlanPreparation(id, year)
      setPreparation(prepRes.data || null)
      toast(res.dynamicFollowUps?.warnings?.length ? res.dynamicFollowUps.warnings.join('；') : action === 'take_over_followups' ? '已转人工核对，请补充必要随访后终审' : action === 'approve_advisor' ? '终审已通过，随访发布完成' : '专业评估已提交健康顾问审核')
    } catch (err) { toast(err.message || '审核失败') } finally { setAssessmentBusy(false) }
  }
  const removeAssessmentFollowUpDraft = (assessmentId, index) => setProfessionalAssessments(prev => prev.map(item => item._id === assessmentId ? { ...item, followUpDrafts: (item.followUpDrafts || []).filter((_, draftIndex) => draftIndex !== index) } : item))
  const updateAssessmentFollowUpDraft = (assessmentId, index, patch) => setProfessionalAssessments(prev => prev.map(item => item._id === assessmentId ? { ...item, followUpDrafts: (item.followUpDrafts || []).map((draft, draftIndex) => draftIndex === index ? { ...draft, ...patch } : draft) } : item))
  const handleAssessmentFollowUpDraft = async assessmentId => {
    const current = professionalAssessments.find(item => item._id === assessmentId)
    if (current?.supersedesAssessmentId && !window.confirm('这是修订反馈。请先核对历史随访，生成后仅保留新增或变化的事项；不会自动撤销旧任务。确认继续？')) return
    setAssessmentBusy(true)
    try {
      const res = await staffAPI.generateAssessmentFollowUpDraft(assessmentId, { revision: current?.__v, allowRevision: !!current?.supersedesAssessmentId })
      setProfessionalAssessments(prev => prev.map(item => item._id === assessmentId ? { ...item, followUpDrafts: res.data?.followUpDrafts || [], followUpAutomation: res.data?.automation, __v: res.data?.revision } : item))
      toast(res.data?.automation?.message || '草稿状态已更新')
    } catch (err) { toast(err.message || '生成随访草稿失败') } finally { setAssessmentBusy(false) }
  }
  const refreshAssessments = async () => {
    if (professionalAssessments.some(item => item.followUpDrafts?.length && item.status === 'advisor_review') && !window.confirm('刷新会替换页面尚未终审的草稿编辑，是否继续？')) return
    setAssessmentBusy(true)
    try {
      const res = await staffAPI.getProfessionalHealthAssessments(id)
      setProfessionalAssessments(res.data || [])
    } catch (err) { toast(err.message || '刷新失败') } finally { setAssessmentBusy(false) }
  }

  const handlePush = async () => {
    if (dirty || metricSelectionDirty) { toast('有未保存的更改，请先暂存草稿'); return }
    if (blockedByCheck) { openDetailedAction('#annual-push-check'); return }
    if (preparationBlocked) { toast('请先完成方案准备清单'); openDetailedAction('#annual-plan-preparation'); return }
    if (!planType) { toast('请先选择方案类型并保存'); return }
    if (!window.confirm('确认已完成专业审核并推送给客户？推送后将生成正式执行任务。')) return
    setPushing(true)
    try {
      const pushPlanId = plansByType[planType]?._id
      const res = await staffAPI.pushAnnualPlan(id, year, planType, pushPlanId)
      const pushedAtVal = res.data?.pushedAt || new Date().toISOString()
      setPushedAt(pushedAtVal)
      setPlansByType(prev => prev[planType]
        ? { ...prev, [planType]: { ...prev[planType], ...(res.data || {}), pushedAt: pushedAtVal } }
        : prev)
      toast(res.dispatch?.warnings?.length ? `方案已推送，部分任务待核对：${res.dispatch.warnings.join('；')}` : '方案已推送，客户与工作人员任务已同步')
    } catch (err) {
      setCheckAttempt(value => value + 1)
      toast(err.message || '推送失败，请先保存方案')
    } finally {
      setPushing(false)
    }
  }

  const handleInternalTaskRelease = async () => {
    const current = plansByType[planType]
    if (!current?.internalTaskReleaseEligible || dirty) { toast('请先刷新并核对已推送方案'); return }
    if (!current.serviceTaskReleasedAt && internalTaskReason.trim().length < 10) { toast('请填写沟通情况与提前启动原因，至少10字'); return }
    if (!window.confirm('确认已核对郭学清的沟通情况，并启动内部随访和服务任务？这不会记录为客户确认。')) return
    setInternalTaskStarting(true)
    try {
      const res = await staffAPI.releaseAnnualInternalTasks(id, { planId: current._id, baseUpdatedAt: current.updatedAt, reason: internalTaskReason.trim() })
      setPlansByType(prev => ({ ...prev, [planType]: { ...prev[planType], ...res.data.plan, internalTaskReleaseEligible: true } }))
      setInternalTaskReason('')
      toast(`内部任务已同步：新增随访 ${res.data.followUps || 0} 条，服务需求 ${res.data.serviceTasks?.created || 0} 条；客户仍待确认`)
    } catch (err) { toast(err.message || '内部任务同步失败，请稍后重试') }
    finally { setInternalTaskStarting(false) }
  }

  const handleDelete = async () => {
    if (patientMode && !plansByType[planType]) return
    const reason = window.prompt('请输入删除原因（例如：模板类型选择错误）')
    if (reason === null) return
    if (!reason.trim()) { toast('必须填写删除原因'); return }
    if (!window.confirm('确定删除当前年度管理方案？该方案自动生成且尚未完成的随访计划也会一并删除。')) return
    try {
      const res = patientMode
        ? await staffAPI.deleteAnnualPlan(id, year, planType, reason.trim(), plansByType[planType]?._id)
        : await staffAPI.deletePlan(id, reason.trim())
      if (!patientMode) { toast('方案已删除'); nav(backPath); return }
      setPlansByType(prev => { const next = { ...prev }; delete next[planType]; return next })
      setModuleData({}); setSelectedTemplateId(''); setPushedAt(null); setConfirmedAt(null); setDirty(false)
      toast(res.relatedFollowUpsDeleted ? `方案已删除，同时删除 ${res.relatedFollowUpsDeleted} 条未完成随访计划` : '方案已删除')
    } catch (err) { toast(err.message || '删除失败') }
  }

  const patientName = patientMode ? (patient?.name || '会员') : (plan?.patientId?.name || '会员')
  const planTitle = patientMode ? '年度健康管理方案' : (plan?.title || '年度管理方案')
  const selectedAdminTemplate = adminTemplates.find(t => t._id === selectedTemplateId)
  const configuredModuleEntries = selectedAdminTemplate
    ? templateEntries(selectedAdminTemplate)
    : (PLAN_TYPE_MODULES[strategyOf(planType)] || []).map(key => ({ key, def: MODULE_DEFS[key] }))
  const templateModuleEntries = annualPilot ? [...configuredModuleEntries, ...[...BASIC_STANDARD_MODULE_KEYS, 'health_consensus']
    .filter(key => !configuredModuleEntries.some(entry => entry.key === key) && (key === 'annual_checkup' || moduleData[key]?.records?.length))
    .map(key => ({ key, def: MODULE_DEFS[key] }))] : configuredModuleEntries
  const pendingExecutionChanges = (executionReviewData?.reviews || []).filter(review => review.status === 'pending').flatMap(review => review.changes || [])
  const visibleModuleEntries = templateModuleEntries.filter(entry => {
    if (pendingExecutionChanges.some(change => change.key === entry.key)) return true
    const data = moduleData[entry.key]
    if (!data || data.enabled === false) return false
    return entry.def.multi ? (data.records || []).length > 0 : data.enabled !== false && (data.enabled === true || entry.def.fields.some(field => data[field.key] !== undefined && data[field.key] !== '' && data[field.key] !== false))
  })
  const goalsRequired = goalRequirement.requiresAnnualGoals(patient)
  const managementTargets = moduleData.management_targets?.records || []
  const nutritionScreeningIssues = managementTargets.filter(row => row.sourceGoals?.includes('营养评估') || row.sourceGoal === '营养评估')
  const nutritionSummary = nutritionMetricRules.nutritionSummary({ moduleData })
  const planActions = visibleModuleEntries.flatMap(entry => {
    const data = moduleData[entry.key] || {}
    return (entry.def.multi ? data.records || [] : [data]).map((record, index) => ({
      key: entry.key, index, record, moduleName: entry.def.name,
      title: actionTitle(record, entry.def.name),
      date: (VISIT_DATE_FIELDS[entry.key] && record[VISIT_DATE_FIELDS[entry.key]]) || record.executionDate || record.visit_time || record.plan_time || record.time || record.date || '',
    }))
  })
  const defaultActionGoals = { medical_treatment: '及时完成就医，明确诊治方案', specialist_collab: '完成专家会诊，明确后续诊治方案', checkup_completion: '完成检查，明确结果与后续处理方向', abnormal_followup: '按计划完成复查，明确变化与后续管理措施', vaccine: '核实接种适宜性，按确认的方案完成接种', annual_checkup: '按计划完成年度体检，核对重点项目结果', rehab_assessment: '完成运动复健评估，明确干预方案', health_consensus: '完成本次主题沟通，确认客户理解与下一步安排' }
  const goalForAction = action => !action.record.goal || ['管控', '管理', '评估'].includes(String(action.record.goal).trim())
    ? defaultActionGoals[action.key] || '完成本项安排后与健康顾问确认结果'
    : action.record.goal
  const displayedGoals = managementTargets.length ? managementTargets.map((row, index) => ({ id: targetIssueId(row, index), title: row.sourceTitle || `问题 ${index + 1}`, goal: row.goal || '目标待健康顾问确认' }))
    : planActions.filter(action => defaultActionGoals[action.key]).map(action => ({ id: `${action.key}:${action.index}`, title: action.title, goal: action.record.goal || defaultActionGoals[action.key] }))
  const integratedActions = planActions.map(action => ({ ...action, issueId: patientMode ? displayIssueId(action.record, managementTargets) : '' }))
  const scheduledGoals = annualSchedule.annualGoals(moduleData)
  const managementTargetGroups = groupTargetsBySharedActions(managementTargets, integratedActions)
  const groupActions = group => integratedActions.filter(action => actionTargetIds(action, managementTargets).some(id => group.ids.includes(id)))
  const groupTaskProgress = group => [...new Map(issueProgress.filter(row => group.ids.includes(row.issueId))
    .flatMap(row => row.tasks || []).map(task => [task.id, task])).values()]
  const groupHeading = group => {
    const actions = groupActions(group)
    const sameDayAndCategory = actions.length > 1 && actions[0].date && actions.every(action => action.date === actions[0].date && action.key === actions[0].key)
    return `${sameDayAndCategory ? '同日同类安排' : '关联问题安排'} · ${group.entries.length} 项问题 · ${actions.length} 项执行事项`
  }
  const sharedActions = integratedActions.filter(action => actionTargetIds(action, managementTargets).length === 0)
  const renderPlanAction = (action, editable = false) => {
    const entry = visibleModuleEntries.find(item => item.key === action.key)
    if (annualPilot && !pushedAt && !editable) return <div key={`${action.key}:${action.index}`} style={{ paddingTop: 8, fontSize: 13, color: '#52675D', lineHeight: 1.7 }}>
      {action.key === 'annual_checkup' ? <>体检机构：{action.record.institution || '待确认'} · 服务方式：{{ reminder: '仅提醒', single: '方案定制＋机构安排', managed: '体检一站式服务' }[action.record.serviceMode || 'reminder']}</> : <>{action.record.hospital && `医院：${action.record.hospital} · `}{action.record.department && `科室：${action.record.department} · `}{action.record.reviewItems?.length ? `检查：${action.record.reviewItems.join('、')}` : action.record.items || action.record.reason || '安排待核对'}</>}
    </div>
    if (annualPilot && pushedAt && canEdit && ['medical_treatment', 'specialist_collab', 'checkup_completion', 'abnormal_followup', 'vaccine', 'nutrition_assessment', 'annual_checkup'].includes(action.key) && plansByType[planType])
      return <AnnualPlanRevision goalsRequired={goalsRequired} key={`${action.key}:${action.index}`} pilot inlineItem={{ key: action.key, target: action.index }} defaultGoal={goalForAction(action)} patientId={id} plan={plansByType[planType]} staffList={staffList} assignedManagerId={patient?.assignedHealthManager?._id || patient?.assignedHealthManager || ''} toast={toast} onSaved={saved => { setPlansByType(prev => ({ ...prev, [planType]: saved })); setModuleData(saved.moduleData || {}); setRemotePlanChanged(false) }} />
    if (annualPilot && pushedAt) return <div key={`${action.key}:${action.index}`} style={{ display: 'grid', gap: 5, paddingTop: 8, fontSize: 13, color: '#52675D' }}>
      {action.key === 'health_consensus' && <>
        <div>本次主题：{action.record.question || action.record.topicPath?.[0] || '待确认'}</div>
        <div>客户当前理解：{action.record.currentUnderstanding || '未填写'}</div>
        <div>客户顾虑：{action.record.concern || '未填写'}</div>
        <div>沟通安排：{[action.record.method, action.record.frequency, action.record.firstDate].filter(Boolean).join(' · ') || '待确认'}</div>
      </>}
      {action.record.hospital && <div>医院：{action.record.hospital}</div>}
      {action.record.department && <div>科室：{action.record.department}</div>}
      {action.key === 'annual_checkup' && <div>体检机构：{action.record.institution || '待确认'} · 服务方式：{{ reminder: '仅提醒', single: '方案定制＋机构安排', managed: '体检一站式服务' }[action.record.serviceMode || 'reminder'] || '待确认'}</div>}
      {action.record.goal && <div>目标：{action.record.goal}</div>}
      {action.record.reviewItems?.length > 0 && <div>检查：{action.record.reviewItems.join('、')}</div>}
      {action.key !== 'vaccine' && action.record.notes && <div style={{ whiteSpace: 'pre-wrap' }}>内部备注：{action.record.notes}</div>}
    </div>
    const def = annualItemLayout(entry.key, entry.def, patient?.assignedHealthManager?.name || staffList.find(s => String(s._id) === String(patient?.assignedHealthManager?._id || patient?.assignedHealthManager))?.name, patient?.assignedNutritionist?.name || staffList.find(s => String(s._id) === String(patient?.assignedNutritionist?._id || patient?.assignedNutritionist))?.name, currentPlanId, dirty)
    if (action.record.reviewGroupVersion === 1) def.fields = def.fields.filter(field => field.key !== 'items')
    if (action.issueId) def.fields = def.fields.filter(field => field.key !== 'goal' && (field.key !== 'completionStandard' || action.record.completionStandard))
    const changes = pendingExecutionChanges.filter(change => change.key === action.key && (!change.after?.title || change.after.title === (action.record.items || action.record.name || action.record.department || action.record.standardPlanName)))
    const visitCandidates = VISIT_DATE_FIELDS[action.key] ? matchingVisitLeaders(moduleData, action.key, action.index) : []
    const selectVisitLeader = leaderKey => {
      try { handleVisitScheduleChange(assignSharedVisit(moduleData, action.key, action.index, leaderKey)) }
      catch (error) { toast(error.message) }
    }
    return <div key={`${action.key}:${action.index}`} style={{ marginTop: 8 }}>
      <div style={{ fontSize: 12, color: '#62776A', marginBottom: 4 }}>{action.date || '时间待确认'}{action.record.hospital ? ` · ${action.record.hospital}` : ''}{action.record.department ? ` · ${action.record.department}` : ''}</div>
      {!!action.record.reviewItems?.length && <div style={{ fontSize: 13, color: '#254C3B', marginBottom: 5 }}>本次复查项目：{action.record.reviewItems.join('、')}</div>}
      {pushedAt && canEdit && ['medical_treatment', 'checkup_completion', 'abnormal_followup', 'vaccine', 'nutrition_assessment'].includes(action.key) && <button type="button" className="btn btn-secondary btn-sm" style={{ marginBottom: 8 }} onClick={() => window.dispatchEvent(new CustomEvent('annual-plan-edit-item', { detail: { key: action.key, target: action.index } }))}>修改本项</button>}
      <fieldset disabled={!!pushedAt} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
      {entry.def.multi ? <RecordEditor def={{ ...def, moduleKey: action.key, summaryKey: '__displayTitle' }} record={{ ...action.record, __displayTitle: action.title }} index={action.index} total={Math.max(2, planActions.length)} executionReviewChanges={changes}
        visitCandidates={visitCandidates} onShareVisit={() => {
          if (visitCandidates.length === 1) { selectVisitLeader(visitCandidates[0].key); return }
          if (!visitCandidates.length) { toast('请先核对日期和医院，并将其中一项设为门诊一站式或单项服务'); return }
          handleVisitScheduleChange({ ...moduleData, [action.key]: { ...moduleData[action.key], records: moduleData[action.key].records.map((row, index) => index === action.index ? { ...row, serviceMode: 'shared', serviceType: '', managedServiceType: '', visitGroupId: '' } : row) } })
        }} onSelectVisitLeader={selectVisitLeader} onFollowVisit={(field, enabled) => handleVisitScheduleChange(changeSharedVisitProvider(moduleData, action.key, action.index, field, enabled))}
        onChange={record => { const { __displayTitle, ...saved } = record; const next = { ...moduleData, [action.key]: { ...moduleData[action.key], records: moduleData[action.key].records.map((row, index) => index === action.index ? saved : row) } }; const dateKey = VISIT_DATE_FIELDS[action.key]; handleVisitScheduleChange(syncSharedVisitProviders(dateKey && saved[dateKey] !== action.record[dateKey] ? changeVisitDate(next, action.key, action.index, saved[dateKey]) : next)) }}
        onDelete={() => {
          setModuleData(previous => {
            const module = previous[action.key]
            const records = module.records.filter((_, index) => index !== action.index)
            const row = module.records[action.index]
            const source = action.key === 'abnormal_followup' && screeningDraftActions.find(item =>
              item.key === action.key && row.sourceIds?.some(id => item.record.sourceIds?.includes(id)))
            const key = source && reviewExclusions.reviewKey(source.record)
            return { ...previous, [action.key]: { ...module, records,
              ...(key ? { excludedReviewKeys: [...new Set([...(module.excludedReviewKeys || []), key])] } : {}) } }
          })
          setDirty(true)
        }} />
        : <ModulePanel moduleKey={action.key} def={def} data={moduleData[action.key]} onChange={handleModuleChange} showPlanSummary executionReviewChanges={changes} />}
      </fieldset>
      {action.key === 'health_consensus' && <label style={{ display: 'block', margin: '8px 0 12px', fontSize: 12, color: '#62776A' }}>关联管理问题
        <select className="form-input" style={{ display: 'block', width: '100%', marginTop: 4 }} value={action.record.sourceIds?.[0] || ''} disabled={!canEdit || !!pushedAt} onChange={event => handleModuleChange('health_consensus', 'records', moduleData.health_consensus.records.map((row, index) => index === action.index ? { ...row, sourceIds: event.target.value ? [event.target.value] : [] } : row))}>
          <option value="">一般健康认知，不关联特定问题</option>
          {managementTargets.map((target, index) => <option key={target.issueId || index} value={target.issueId}>{target.goal || `管理问题 ${index + 1}`}</option>)}
        </select>
      </label>}
    </div>
  }
  const setOptionalIncluded = (key, enabled) => {
    setModuleData(previous => ({ ...previous, [key]: { ...previous[key], enabled, advisorExcluded: !enabled } }))
    setDirty(true)
  }
  const editDraftItem = (key, index = 0) => {
    if (key === 'annual_checkup') {
      handleModuleChange(key, 'enabled', true)
      handleModuleChange(key, 'targetYear', year + 1)
    } else if (!moduleData[key]?.records?.[index]) {
      const record = key === 'health_consensus' ? { consensusId: crypto.randomUUID(), question: '', topicPath: [] } : {}
      handleModuleChange(key, 'records', [...(moduleData[key]?.records || []), record])
    }
    openDetailedAction(`#annual-operation-${key}-${index}`)
  }
  const nutritionEditor = <AnnualNutritionAdvisorTargets patientId={id} plan={plansByType[planType]} rows={moduleData.nutrition_assessment?.advisorTargets || []}
      metrics={nutritionMetricRules.selectedFromAnnualPlan({ moduleData })} managementTargets={managementTargets} nutritionEvidence={nutritionEvidence} autoImport={!moduleData.nutrition_assessment?.advisorTargetsManuallyAdjusted && !pushedAt}
      executionDate={moduleData.nutrition_assessment?.executionDate || ''} executorId={moduleData.nutrition_assessment?.executorId || ''}
      assignedNutritionistId={patient?.assignedNutritionist?._id || patient?.assignedNutritionist || ''} staffList={staffList} canEdit={canEdit} toast={toast}
      onDraftChange={change => { setModuleData(previous => ({ ...previous, nutrition_assessment: { ...previous.nutrition_assessment, ...change } })); setDirty(true) }}
      onSaved={saved => { setPlansByType(previous => ({ ...previous, [planType]: saved })); setModuleData(saved.moduleData || {}); setRemotePlanChanged(false) }} />
  const pilotOverview = annualPilot && patientMode && planType && <AnnualPlanTrackView actions={integratedActions} targets={managementTargets} renderAction={renderPlanAction} goalForAction={goalForAction}
    latestCheckupDate={preparation?.checklist?.latestCheckupDate || ''}
    onEditItem={canEdit && !pushedAt ? editDraftItem : null}
    nutritionScreeningIssues={nutritionScreeningIssues}
    nutritionAdvisorTargets={moduleData.nutrition_assessment?.advisorTargetsManuallyAdjusted || pushedAt ? moduleData.nutrition_assessment?.advisorTargets || [] : nutritionAdvisorTargets.mergeAdvisorTargets(moduleData.nutrition_assessment?.advisorTargets || [], managementTargets, nutritionEvidence)} nutritionEnabled={!!moduleData.nutrition_assessment && moduleData.nutrition_assessment.enabled !== false}
    nutritionExecutionDate={moduleData.nutrition_assessment?.executionDate || ''} nutritionExecutorName={staffList.find(staff => String(staff._id) === String(moduleData.nutrition_assessment?.executorId || patient?.assignedNutritionist?._id || patient?.assignedNutritionist || ''))?.name || patient?.assignedNutritionist?.name || ''}
    nutritionTask={nutritionTask} nutritionTaskLoading={nutritionTaskLoading} canEditNutrition={canEdit && !pushedAt}
    nutritionAdvisorEditor={nutritionEditor}
    onNutrition={() => {
      if (annualPilot && pushedAt) {
        if (nutritionTask) nav(`/patients/${id}?tab=followups&followUpId=${nutritionTask._id}`)
        return
      }
      const tools = document.getElementById('annual-plan-tools')
      if (tools?.tagName === 'DETAILS') tools.open = true
      const assessment = document.querySelector('[aria-label="年度标准营养评估"]')
      if (assessment?.tagName === 'DETAILS') assessment.open = true
      requestAnimationFrame(() => assessment?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
    }}
    consensusTopics={CONSENSUS_TOPICS} canAddConsensus={canEdit && !pushedAt && !moduleData.health_consensus?.records?.length}
    onConsensus={() => editDraftItem('health_consensus')}
    monitoringRecords={moduleData.monitoring?.enabled === false ? [] : moduleData.monitoring?.records || []}
    consensusEditor={canEdit && pushedAt && confirmedAt && plansByType[planType] && <PublishedAnnualConsensus patientId={id} plan={plansByType[planType]} topics={CONSENSUS_TOPICS} toast={toast}
      onSaved={saved => { setPlansByType(previous => ({ ...previous, [planType]: saved })); setModuleData(saved.moduleData || {}); setRemotePlanChanged(false) }} />} />
  const openDetailedAction = selector => {
    requestAnimationFrame(() => {
      const target = document.querySelector(selector)
      for (let panel = target?.closest('details'); panel; panel = panel.parentElement?.closest('details')) panel.open = true
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
  }
  const correction = generationError?.issueId && sourceDecisions.find(row => `management_issue:${row._id}` === generationError.issueId)
  const locateDraftIssue = issue => {
    const { key, index, message, title } = issue
    if (key === 'ai') return nav(`/patients/${id}?tab=ai&checkupReview=1&checkupYear=${year}&checkupText=${encodeURIComponent(title)}#ai-checkup-review`)
    if (key === 'source') return nav(`/patients/${id}?tab=ai`)
    if (key === 'team' || /分配|责任营养师不可用/.test(message)) return nav(`/patients/${id}`)
    if (key === 'preparation' || /准备清单|上一年度方案/.test(message)) return openDetailedAction('#annual-plan-preparation')
    if (/营养干预|营养评估/.test(message) || key === 'nutrition_assessment') return openDetailedAction('#annual-nutrition-assessment')
    if (/人工监测|使用 App/.test(message)) return openDetailedAction('#annual-section-monitoring')
    if (key === 'visits' || /同次就诊|同日就医|随同本次/.test(message)) return openDetailedAction('#annual-visit-schedule-review')
    if (key === 'visits' || /同日就医|同次就诊|随同本次就诊/.test(message)) return openDetailedAction('#annual-visit-schedule-review')
    if (key === 'sync') return openDetailedAction('#annual-screening-sync')
    const item = key && `#annual-operation-${key}-${index ?? 0}`
    const section = key && `#annual-section-${key}`
    openDetailedAction(item && document.querySelector(item) ? item : section && document.querySelector(section) ? section : '#annual-plan-tools')
  }
  const optionalSections = [['vaccine','疫苗接种'], ['health_consensus','健康认知与共识'], ['monitoring','日常监测'], ['annual_checkup','下一年度体检']]
  const symptomVisit = action => action.key === 'medical_treatment' && (action.record.oneTimeVisit || action.record.visitOrigin === 'symptom')
  const symptomActions = integratedActions.filter(symptomVisit)
  const complaintHidden = moduleData.medical_treatment?.complaintReminderDismissed === true && !symptomActions.length
  const visitOptions = [...new Map(visitRows(moduleData).filter(item => item.date && item.hospital)
    .map(item => [JSON.stringify([item.date, item.hospital, item.row.visitGroupId || '']), item])).values()]
  const regularActions = integratedActions.filter(action => action.key !== 'nutrition_assessment' && !optionalSections.some(([key]) => key === action.key))
  const dentalAction = regularActions.find(action => action.key === 'medical_treatment' &&
    /牙结石|洁牙|洗牙/.test([action.title, action.record.reason, action.record.items, ...managementTargets.filter(t => action.record.sourceIds?.includes(t.issueId)).map(t => t.sourceTitle)].join(' ')))
  const SecondaryPlanSection = annualPilot ? 'details' : 'div'
  const activePlanType = selectedAdminTemplate
    ? { ...(PLAN_TYPES.find(pt => pt.key === strategyOf(planType)) || PLAN_TYPES[3]), key: planType, name: selectedAdminTemplate.content?.planName || selectedAdminTemplate.name }
    : PLAN_TYPES.find(pt => pt.key === strategyOf(planType))
  const backPath = patientMode ? '/plans?tab=annual_health_mgmt' : '/plans?type=annual_mgmt'
  const goBack = () => nav(annualPlanReturnTarget(window.history.state?.idx, backPath))
  const saveCurrentPublishedItem = () => {
    const selected = document.querySelector('[data-annual-save-active="true"]')
    const validSelected = selected && (selected.classList.contains('annual-nutrition-advisor-editor') || selected.closest('details')?.open)
    const editor = validSelected ? selected : document.querySelector('.annual-nutrition-advisor-editor, details[open] .annual-plan-revision--inline')
    const button = editor?.querySelector('.btn-primary')
    if (!button || button.disabled) { toast('请先展开要修改的事项，填写后再保存本项'); return }
    button.click()
  }
  const saveVisitReview = async review => {
    const plan = plansByType[planType]
    try {
      const {data} = await staffAPI.reviseAnnualPlan(id, {planId:plan._id,baseUpdatedAt:plan.updatedAt,action:'reviewVisits',reason:'顾问核对同次就诊安排',review})
      setPlansByType(prev => ({...prev,[planType]:data}))
      setModuleData(data.moduleData)
      setRemotePlanChanged(false)
      toast('就诊安排已暂存，请核对后发布本次修订')
    } catch (error) { toast(error.message) }
  }
  const publishRevision = async () => {
    const current = plansByType[planType]
    if (!current?.hasUnpublishedRevision || publishingRevision) return
    if (!window.confirm('确认一次发布本次暂存的全部修订？发布后客户方案会更新，并收到一条通知；原执行安排仍需核对。')) return
    setPublishingRevision(true)
    try {
      const response = await staffAPI.reviseAnnualPlan(id, { planId: current._id, baseUpdatedAt: current.updatedAt, action: 'publish' })
      const saved = { ...response.data, hasUnpublishedRevision: false, revisionDraft: null }
      setPlansByType(previous => ({ ...previous, [planType]: saved }))
      setModuleData(saved.moduleData || {})
      setRemotePlanChanged(false)
      toast(response.message || '本次修订已发布')
    } catch (error) {
      if (/同次就诊|同日复查|就诊日期须一致|就诊医院须一致/.test(error.message || '')) {
        const panel = document.getElementById('annual-visit-schedule-review')
        if (panel) { panel.open = true; panel.scrollIntoView({block:'center'}) }
      }
      toast(error.message || '发布失败，请刷新后重试')
    }
    finally { setPublishingRevision(false) }
  }

  const yearOptions = [new Date().getFullYear() - 1, new Date().getFullYear(), new Date().getFullYear() + 1]

  const renderGroupedAction = action => <details key={`${action.key}:${action.index}`} id={`annual-operation-${action.key}-${action.index}`} style={{ border: '1px solid #DCE9E1', borderRadius: 10, marginBottom: 8, padding: '10px 12px' }}>
              <summary style={{ cursor: 'pointer', fontWeight: 600 }}>{action.key === 'annual_checkup' ? '下一年度体检随访' : action.title || action.moduleName} · {action.date || '日期待确认'}</summary>
              {renderPlanAction(action, true)}
              {dentalAction === action && <AnnualServiceRecommendations patient={patient} staffList={staffList} planId={currentPlanId} pushedAt={pushedAt} canEdit={canEdit} toast={toast} />}
            </details>
  const renderNutrition = () => <details id="annual-nutrition-assessment" style={{ background: '#fff', border: '1px solid #B9D8C8', borderRadius: 12, padding: 16, marginBottom: 12 }} aria-label="年度标准营养评估">
            <summary style={{ cursor: 'pointer', fontSize: 15, fontWeight: 700, color: '#1A2B24' }}>🥗 营养评估与干预 · {moduleData.nutrition_assessment?.enabled === false ? '已从本次方案移除' : `${nutritionSummary.metrics.length} 项对比指标${nutritionTask ? ' · 已派发营养师' : ' · 顾问推送时派发'}`}{pendingExecutionChanges.some(change => change.key === 'nutrition_assessment') && <span style={{ marginLeft: 8, color: '#9A5B13', fontSize: 12 }}>执行待核对</span>}</summary>
            {moduleData.nutrition_assessment?.enabled === false ? <div style={{ marginTop: 10, fontSize: 13, color: '#62776A' }}>本次方案不再重复派发营养评估。{canEdit && !pushedAt && <button type="button" className="btn btn-secondary btn-sm" style={{ marginLeft: 8 }} onClick={() => setOptionalIncluded('nutrition_assessment', true)}>恢复此项</button>}</div> : <>
            <div style={{ fontSize: 12, color: '#62776A', margin: '8px 0' }}>研判内容自动带入；顾问核对并推送方案时同步派发营养师。营养师评估后调整并形成方案。</div>
            {canEdit && !pushedAt && <button type="button" className="btn btn-secondary btn-sm" disabled={Boolean(nutritionTask)} onClick={() => {
              if (!window.confirm('确认从本次年度方案移除营养评估与干预？已有的其他强化干预方案不会删除；本项将不再随年度方案派发。')) return
              setOptionalIncluded('nutrition_assessment', false)
            }}>移除本次营养评估与干预</button>}
            {nutritionTask && !pushedAt && <div style={{ fontSize: 12, color: '#9A5B13', marginTop: 6 }}>营养师任务已派发，保留营养评估可继续保存草稿。需要移除或删除方案时，请先核对下面的任务。
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => nav(`/patients/${id}?tab=followups&followUpId=${nutritionTask._id}`)}>查看营养评估任务</button>
              {canEdit && nutritionTask.status === 'planned' && !nutritionTask.formData?.nutritionAssessment && !nutritionTask.formData?.lifestyleInterview && <button type="button" className="btn btn-secondary btn-sm" disabled={nutritionDispatching} onClick={async () => {
                const reason = window.prompt('取消未开始的营养评估，请填写原因。取消后可移除本项或删除方案草稿。')
                if (!reason?.trim()) return
                setNutritionDispatching(true)
                try { const result = await staffAPI.cancelAnnualNutritionTask(id, { planId: currentPlanId, taskId: nutritionTask._id, reason: reason.trim() }); setNutritionTask(null); toast(result.message) }
                catch (error) { toast(error.message || '取消失败，请刷新核对') }
                finally { setNutritionDispatching(false) }
              }}>取消未开始的营养评估</button>}
            </div>}
            {annualPilot && nutritionEditor}
            <div style={{fontSize:13,marginBottom:8}}>相关问题：{nutritionSummary.problems.join('、') || '按研判相关问题评估膳食与生活方式'}</div>
            <div style={{fontSize:13,marginBottom:8}}>对比指标：{nutritionSummary.metrics.join('、') || '基础体成分评估'}；固定包含骨骼肌、体脂率、内脏脂肪。</div>
            <div style={{fontSize:13,marginBottom:8}}>研判参考目标：{nutritionSummary.references.join('；') || '研判未给出明确数值目标，由营养师结合原报告参考范围及实际情况制定。'}{nutritionSummary.references.length > 0 && '（沿用研判，供营养师评估调整）'}</div>
            <details style={{fontSize:12,color:'#62776A',marginBottom:12}}><summary style={{cursor:'pointer'}}>查看研判医疗背景</summary>{nutritionSummary.background.map((row,index)=><div key={index} style={{marginTop:6}}>{row.goal}</div>)}<div>就医、检查与用药评估由对应医疗安排执行。</div></details>
            <label style={{ display: 'block', fontSize: 13, color: '#4A6558' }}>计划评估日期<DateField type="date" className="form-input" value={moduleData.nutrition_assessment?.executionDate || ''} disabled={!canEdit || Boolean(pushedAt)} onChange={e => handleModuleChange('nutrition_assessment', 'executionDate', e.target.value)} style={{ display: 'block', maxWidth: 240, marginTop: 5 }} /></label>
            <div style={{ fontSize: 13, marginTop: 12, color: '#4A6558' }}>责任营养师：{patient?.assignedNutritionist?.name || staffList.find(s => String(s._id) === String(patient?.assignedNutritionist?._id || patient?.assignedNutritionist))?.name || '待分配'}</div>
            <details style={{marginTop:12}}><summary style={{cursor:'pointer'}}>调整营养对比指标</summary>
            <NutritionComparisonMetricPicker value={nutritionSummary.metrics} onChange={handleNutritionMetricChange} disabled={!canEdit} /></details>
            {!!moduleData.nutrition_assessment?.records?.length && <div style={{ marginTop: 12 }}><strong>专项评估重点</strong>{moduleData.nutrition_assessment.records.map((row, index) => <div key={index} style={{ padding: '9px 0', borderBottom: '1px solid #E5ECE7' }}>
              {canEdit && !pushedAt ? <>
                <label style={{ display: 'block', fontSize: 12 }}>评估重点<input className="form-input" value={row.items || ''} onChange={e => handleModuleChange('nutrition_assessment', 'records', moduleData.nutrition_assessment.records.map((item, i) => i === index ? { ...item, items: e.target.value } : item))} /></label>
                <label style={{ display: 'block', fontSize: 12, marginTop: 6 }}>依据<textarea className="form-input" rows={2} value={row.basisSummary || ''} onChange={e => handleModuleChange('nutrition_assessment', 'records', moduleData.nutrition_assessment.records.map((item, i) => i === index ? { ...item, basisSummary: e.target.value } : item))} /></label>
                <label style={{ display: 'block', fontSize: 12, marginTop: 6 }}>评估建议<textarea className="form-input" rows={2} value={row.personalizedAdvice || ''} onChange={e => handleModuleChange('nutrition_assessment', 'records', moduleData.nutrition_assessment.records.map((item, i) => i === index ? { ...item, personalizedAdvice: e.target.value } : item))} /></label>
                <button type="button" className="btn btn-secondary btn-sm" style={{ marginTop: 6 }} onClick={() => handleModuleChange('nutrition_assessment', 'records', moduleData.nutrition_assessment.records.filter((_, i) => i !== index))}>删除此重点</button>
              </> : <><div>{row.items}{pendingExecutionChanges.some(change => change.key === 'nutrition_assessment' && change.after?.title === row.items) && <span style={{ marginLeft: 8, color: '#9A5B13', fontSize: 12 }}>执行待核对</span>}</div><div style={{ fontSize: 12, color: '#62776A', whiteSpace: 'pre-wrap' }}>依据：{row.basisSummary || row.reason || '待核对'}</div><div style={{ fontSize: 12, color: '#62776A', whiteSpace: 'pre-wrap' }}>评估建议：{row.personalizedAdvice || '待确认'}</div></>}
            </div>)}</div>}
            {pendingExecutionChanges.filter(change => change.key === 'nutrition_assessment').map((change, index) => <details key={`nutrition-review-${index}`} style={{ marginTop: 8, color: '#9A5B13', fontSize: 12 }}><summary style={{ cursor: 'pointer' }}>{change.action}：{change.title} · 查看本项修订</summary><div style={{ whiteSpace: 'pre-wrap' }}>原方案：{change.before?.title || '无'} · {change.before?.date || '日期待确认'} · {change.before?.advice || ''}</div><div style={{ whiteSpace: 'pre-wrap' }}>当前方案：{change.after?.title || '无'} · {change.after?.datePending ? '日期待确认' : change.after?.date || '日期待确认'} · {change.after?.advice || ''}</div></details>)}
            {pushedAt && canEdit && <button type="button" className="btn btn-secondary btn-sm" disabled={!metricSelectionDirty || metricSelectionSaving} onClick={savePublishedNutritionMetrics}>{metricSelectionSaving ? '保存中…' : '保存指标调整（留痕）'}</button>}
            <div style={{ marginTop: 12, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {nutritionTask && <button type="button" className="btn btn-secondary btn-sm" onClick={() => nav(`/patients/${id}?tab=followups&followUpId=${nutritionTask._id}`)}>营养师任务已派发 · 查看{nutritionTask.status === 'completed' ? '结果' : '任务'}</button>}
              {!nutritionTask && <span style={{ fontSize: 12, color: '#62776A' }}>{nutritionTaskLoading ? '正在读取营养师任务…' : pushedAt ? '暂未查到对应营养师任务。' : !patient?.assignedNutritionist ? '请先为客户分配责任营养师。' : '年度方案推送并分发时，系统会将评估任务派给责任营养师。'}</span>}
            </div>
            {!!plansByType[planType]?.nutritionMetricHistory?.length && <details style={{ marginTop: 10, fontSize: 12, color: '#52675D' }}><summary>指标调整记录（{plansByType[planType].nutritionMetricHistory.length}次）</summary>{plansByType[planType].nutritionMetricHistory.map((entry, index) => <div key={index} style={{ padding: '6px 0' }}>{new Date(entry.changedAt).toLocaleString('zh-CN')} · {entry.changedByName || '健康顾问'}：{(entry.before || []).join('、') || '未选'} → {(entry.after || []).join('、') || '未选'}</div>)}</details>}
            </>}
          </details>
  const renderOptional = ([key, label]) => {
            const data = moduleData[key]
            const removed = data?.enabled === false
            const actions = integratedActions.filter(action => action.key === key)
            return <details key={key} id={`annual-section-${key}`} className="annual-plan-secondary"><summary>{label}{removed ? ' · 已移除' : ''}</summary>
              {canEdit && <button type="button" className="btn btn-secondary btn-sm" onClick={() => setOptionalIncluded(key, removed)}>{removed ? '恢复此项' : '移除本项'}</button>}
              {!removed && <>{key !== 'monitoring' && actions.map(action => <div key={action.index} id={`annual-operation-${key}-${action.index}`}>{renderPlanAction(action, true)}</div>)}
                {canEdit && key === 'health_consensus' && <label><input type="checkbox" checked={data?.shareWithCustomer === true} onChange={event => handleModuleChange(key, 'shareWithCustomer', event.target.checked)} /> 将沟通主题和日期纳入客户方案</label>}
                {key === 'monitoring' && !pushedAt && (data?.records || []).map((row, index) => <div key={index} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 7 }}>
                  <span>{row.items || '监测项目待确认'}{row.measurementPeriod && ` · ${row.measurementPeriod}`}</span>
                  {canEdit ? <MonitoringFrequencyField label={row.items || '监测项目'} value={row.frequency || ''}
                    onChange={frequency => handleModuleChange('monitoring', 'records', data.records.map((item, i) => i === index ? { ...item, frequency } : item))} /> : <span>· {row.frequency || '周期待确认'}</span>}
                </div>)}
                {key === 'monitoring' && !pushedAt && (data?.records || []).length > 0 && <div style={{ display: 'grid', gap: 8, marginTop: 14, fontSize: 13 }}>
                  <label>客户是否使用 App／小程序　{canEdit ? <select className="form-input" aria-label="客户是否使用App或小程序" style={{ width: 'auto' }} value={data.clientAppUsage || ''} onChange={event => handleModuleChange('monitoring', 'clientAppUsage', event.target.value)}>
                    <option value="">请选择</option><option value="yes">使用</option><option value="no">不使用</option>
                  </select> : data.clientAppUsage === 'yes' ? '使用' : data.clientAppUsage === 'no' ? '不使用' : '待确认'}</label>
                  {data.clientAppUsage === 'no' && <><div>推送方案时将按上述周期给责任健管专员建立内部随访。</div>
                    <label>首次随访日期　{canEdit ? <input className="form-input" type="date" aria-label="人工监测首次随访日期" style={{ width: 'auto' }} value={data.firstManualFollowUpDate || ''} onChange={event => handleModuleChange('monitoring', 'firstManualFollowUpDate', event.target.value)} /> : data.firstManualFollowUpDate || '待确认'}</label></>}
                </div>}
                {key === 'monitoring' && pushedAt && (data?.records || []).length > 0 && (canEdit
                  ? <PublishedMonitoringCycles patientId={id} plan={plansByType[planType]} rows={data.records} toast={toast}
                    onSaved={saved => { setPlansByType(previous => ({ ...previous, [planType]: saved })); setModuleData(saved.moduleData || {}); setRemotePlanChanged(false) }} />
                  : data.records.map((row, index) => <div key={index}>{row.items || '监测项目待确认'}{row.measurementPeriod && ` · ${row.measurementPeriod}`} · {row.frequency || '周期待确认'}</div>))}
                {key === 'monitoring' && canEdit && pushedAt && data.clientAppUsage === 'no' && currentPlanId && (data?.records || []).length > 0 &&
                  <ManualMonitoringTrial patientId={id} year={year} planId={currentPlanId} rows={data.records}
                    assignedManagerId={patient?.assignedHealthManager?._id || patient?.assignedHealthManager || ''}
                    managerName={patient?.assignedHealthManager?.name || staffList.find(person => String(person._id) === String(patient?.assignedHealthManager?._id || patient?.assignedHealthManager))?.name || ''} toast={toast} />}
                {canEdit && (key === 'vaccine' || !actions.length && key !== 'monitoring') && <button type="button" className="btn btn-secondary btn-sm" onClick={() => editDraftItem(key, actions.length)}>{key === 'annual_checkup' ? '安排体检日期、机构与服务方式' : key === 'vaccine' ? '添加疫苗接种' : '安排当前沟通主题'}</button>}
              </>}
            </details>
          }

  if (loading) return <div style={{ textAlign: 'center', padding: 80, color: '#aaa' }}>加载中...</div>

  return (
    <AssistanceCatalog.Provider value={assistanceCatalog?.patientId === catalogPatientId ? assistanceCatalog : null}>
    <StaffListContext.Provider value={staffList}>
    <MedicalResourcesContext.Provider value={medicalResources}>
    <div className={annualPilot ? 'annual-plan-page--pilot' : undefined} style={{ maxWidth: annualPilot ? 1000 : 860, margin: '0 auto', padding: '24px 20px 80px' }}>

      {/* 顶部导航 */}
      <div id="annual-plan-actions" className={`annual-plan-actions${annualPilot && patientMode ? ' annual-plan-actions--pilot' : ''}`} style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 24 }}>
        <button
          onClick={goBack}
          style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 20, color: '#4A6558', padding: 4 }}
        >←</button>
        <div>
          <div style={{ fontSize: 18, fontWeight: 700, color: '#1A2B24' }}>{planTitle}</div>
          <div style={{ fontSize: 13, color: '#8AA89C', marginTop: 2 }}>
            {patientName}
            {!annualPilot && activePlanType && <span style={{ marginLeft: 8, color: activePlanType.color, fontWeight: 600 }}>{activePlanType.icon} {activePlanType.name}</span>}
          </div>
        </div>
        {patientMode && (
          <select
            value={year}
            onChange={e => { if ((dirty || metricSelectionDirty) && !window.confirm('当前有未保存的更改，切换年度会丢失这些更改，确认切换？')) return; setYear(parseInt(e.target.value)); setDirty(false); setMetricSelectionDirty(false) }}
            style={{ marginLeft: 12, padding: '6px 12px', borderRadius: 8, border: '1px solid #E0D9CE', fontSize: 14, background: '#fff', cursor: 'pointer' }}
          >
            {yearOptions.map(y => <option key={y} value={y}>{y}年</option>)}
          </select>
        )}
        {annualPilot && patientMode && <span className="annual-service-type-badge" aria-label="客户服务类型">客户服务类型：{activePlanType?.name || (templatesLoading ? '匹配中' : '待匹配')}</span>}
        <div className="annual-plan-action-buttons" style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8 }}>
          {patientMode && monthlyReviewEnabled && !(annualPilot && pushedAt) && <button className="btn btn-secondary btn-sm" onClick={() => nav(`/patients/${id}/monthly-reviews`)}>月度服务复盘</button>}
          {pushedAt && !dirty && (
            <span style={{ fontSize: 12, color: '#22A06B', background: '#E8F5EF', padding: '4px 10px', borderRadius: 20 }}>
              ✓ 已推送 {new Date(pushedAt).toLocaleDateString('zh-CN')}
            </span>
          )}
          {confirmedAt ? (
            <span style={{ fontSize: 12, color: '#1E6B50', background: '#D1FAE5', padding: '4px 10px', borderRadius: 20, fontWeight: 600 }}>
              ✓ 客户已确认 {new Date(confirmedAt).toLocaleDateString('zh-CN')}
            </span>
          ) : pushedAt && !dirty ? (
            <span style={{ fontSize: 12, color: '#D97706', background: '#FEF9EC', padding: '4px 10px', borderRadius: 20 }}>
              待客户确认
            </span>
          ) : null}
          {dirty && <span style={{ fontSize: 12, color: '#D97706', background: '#FEF9EC', padding: '4px 8px', borderRadius: 20 }}>有未保存更改</span>}
          {canEdit && (!annualPilot || !pushedAt) && ((!patientMode && plan) || (patientMode && plansByType[planType])) && (
            <button onClick={handleDelete} style={{ background: '#fff', color: '#DC2626', border: '1px solid #FCA5A5', padding: '8px 14px', borderRadius: 8, cursor: 'pointer', fontSize: 13 }}>删除方案</button>
          )}
          {/* 年度管理方案只归健康顾问负责：营养师等其他角色可以查看，但不显示生成/推送这些编辑入口 */}
          {patientMode && canEdit && (!annualPilot || !pushedAt || (plansByType[planType]?.followUpReleasedAt && !plansByType[planType]?.distributionSyncedAt)) && (
            <>
              {(!annualPilot || !pushedAt) && <button
                onClick={handleGenerateAIAnnualPlan}
                disabled={aiPlanLoading || preparationBlocked || !!pushedAt || !!confirmedAt}
                title={pushedAt ? '方案已发布；修改现有内容请使用局部修订入口' : preparationBlocked ? '请先完成方案准备清单' : '按顾问已确认的管理方向及审核资料生成草稿'}
                style={{ background: '#7C3AED', color: '#fff', border: 'none', padding: '8px 16px', borderRadius: 8, cursor: 'pointer', fontSize: 14, fontWeight: 600, opacity: (aiPlanLoading || preparationBlocked || pushedAt || confirmedAt) ? 0.5 : 1 }}
              >
                {aiPlanLoading ? 'AI生成中…' : '✨ AI生成方案'}
              </button>}
              {(!pushedAt || Boolean(plansByType[planType]?.followUpReleasedAt && !plansByType[planType]?.distributionSyncedAt)) && !confirmedAt && <button
                onClick={handlePush}
                disabled={pushing || saving}
                title={preparationBlocked ? '请先完成首次方案准备清单' : ''}
                style={{ background: '#1E6B50', color: '#fff', border: 'none', padding: '8px 16px', borderRadius: 8, cursor: 'pointer', fontSize: 14, fontWeight: 600, opacity: (pushing || dirty || !planType || preparationBlocked) ? 0.5 : 1 }}
              >
                {pushing ? '同步中...' : pushedAt ? '重试任务分发' : checked?.issues.length ? `推送前待处理（${checked.issues.length}）` : '推送并分发'}
              </button>}
            </>
          )}
          {(!annualPilot || !pushedAt) && <button
            onClick={() => handleSave({ stayInPlace: true })}
            disabled={saving || Boolean(pushedAt)}
            title={pushedAt ? '已推送方案的营养指标请在下方单独保存并留痕' : ''}
            style={{ background: '#1E6B50', color: '#fff', border: 'none', padding: '8px 20px', borderRadius: 8, cursor: 'pointer', fontSize: 14, fontWeight: 600, opacity: saving || pushedAt ? 0.5 : 1 }}
          >
            {saving ? '保存中...' : '暂存草稿'}
          </button>}
          {annualPilot && pushedAt && canEdit && <button type="button" className="btn btn-primary btn-sm" onClick={saveCurrentPublishedItem}>暂存当前项</button>}
          {pushedAt && canEdit && plansByType[planType]?.hasUnpublishedRevision && <button type="button" className="btn btn-secondary btn-sm" disabled={publishingRevision} onClick={publishRevision}>{publishingRevision ? '发布中…' : '发布本次修订'}</button>}
        </div>
      </div>

      {checkNeeded && <section id="annual-push-check" aria-label="推送前核对" aria-live="polite" style={{ marginBottom: 20, padding: 14, background: '#fff', borderRadius: 10 }}>
        <strong>{!checked ? '正在核对已保存的草稿…' : checked.error ? '推送前核对未完成' : checked.issues.length ? `推送前还有 ${checked.issues.length} 项待处理` : '推送前核对通过，可以推送并分发'}</strong>
        {checked?.error && <span>　{checked.error}</span>}
        {checked?.issues.map((issue, index) => <div key={index} style={{ marginTop: 8 }}>
          {issue.key === 'daily' ? <form onSubmit={event => {
          event.preventDefault()
          const date = event.currentTarget.elements.followDate.value
          setModuleData(previous => {
            const module = previous.personalized_followups || {}
            const records = [...(module.records || [])]
            const index = records.findIndex(row => /^【?日常跟进(?:与动态调整)?】?$/.test(row.standardPlanName || row.items || '') && row.executionDate === date)
            const row = records[index] || { standardPlanName: '日常跟进与动态调整', executionDate: date }
            const updated = { ...row, sourceIds: [...new Set([...(row.sourceIds || []), issue.sourceId])],
              personalization: [row.personalization, issue.title].filter(Boolean).join('；') }
            if (index < 0) records.push(updated)
            else records[index] = updated
            return { ...previous, personalized_followups: { ...module, enabled: true, records } }
          })
          setDirty(true)
          toast('已加入日常跟进，请暂存草稿后推送')
        }}><label>首次跟进日期 <DateField name="followDate" type="date" required /></label> <button type="submit" className="btn btn-secondary btn-sm">加入日常跟进</button></form> : <button type="button" className="btn btn-secondary btn-sm" onClick={() => locateDraftIssue(issue)}>去处理</button>}　{issue.title && !issue.message.includes(issue.title) ? `${issue.title} · ` : ''}{issue.message}
        </div>)}
        {checked && <button type="button" className="btn btn-secondary btn-sm" style={{ marginLeft: 8 }} onClick={() => setCheckAttempt(value => value + 1)}>重新核对</button>}
      </section>}
      {patientMode && pushedAt && canEdit && <AnnualVisitScheduleReview data={moduleData} editable onRevision={saveVisitReview} onError={toast} />}
      {annualPilot && planType && !pushedAt && <AnnualVisitScheduleReview data={moduleData} editable={canEdit} nearbyOnly onChange={handleVisitScheduleChange} onError={toast} />}
      {patientMode && planType && canEdit && <div id="annual-screening-sync" style={{ margin: '-12px 0 20px', padding: '12px 14px', border: '1px solid #C7DCCF', borderRadius: 10, background: '#F4FAF6', fontSize: 13, color: '#365E4C' }}>
        {!pushedAt ? <><strong>核对已纳入的问题</strong><span style={{ marginLeft: 8 }}>已确认的专项筛查与已审核 AI 整理中的明确待补检查可同步到草稿；推送前请核对方案安排。</span>
          <button type="button" className="btn btn-secondary btn-sm" style={{ marginLeft: 10 }} onClick={reloadManagementTargets}>同步最新纳入问题</button></>
          : <><strong>此方案已推送</strong><span style={{ marginLeft: 8 }}>新增检查请到客户档案的“筛查事项去向”核对并补入；营养指标请在本页“营养干预”中留痕调整。</span>
            <button type="button" className="btn btn-secondary btn-sm" style={{ marginLeft: 10 }} onClick={() => nav(`/patients/${id}?tab=ai`)}>查看筛查事项去向</button></>}
      </div>}

      {patientMode && unresolvedAiCheckups.length > 0 && <div role="alert" style={{ margin: '0 0 20px', padding: '12px 14px', border: '1px solid #E9BB7A', borderRadius: 10, background: '#FFF7ED', color: '#713F12', fontSize: 13 }}>
        <strong>AI 提示有 {unresolvedAiCheckups.length} 项检查尚待顾问逐项核对</strong>
        <div style={{ marginTop: 5 }}>这些提示目前不会出现在年度方案的“完善检查”；顾问确认“确需检查”后，再同步草稿或补入已推送方案。</div>
        <div style={{ marginTop: 5 }}>{unresolvedAiCheckups.slice(0, 3).join('、')}{unresolvedAiCheckups.length > 3 ? `等 ${unresolvedAiCheckups.length} 项` : ''}</div>
        <button type="button" className="btn btn-secondary btn-sm" style={{ marginTop: 8 }} onClick={() => nav(`/patients/${id}?tab=ai&checkupReview=1&checkupYear=${year}&checkupText=${encodeURIComponent(unresolvedAiCheckups[0])}#ai-checkup-review`)}>去逐项核对</button>
      </div>}

      {annualPilot && patientMode && <div style={{ margin: '-12px 0 20px', fontSize: 12, color: '#52675D' }}>
        {confirmedAt ? '客户已确认方案。暂存当前项仅保留医护端修改；核对后点击“发布本次修订”，客户才会看到更新。原执行安排另行核对。'
          : pushedAt ? '方案已推送，等待客户确认。暂存当前项不会更新客户方案或发送通知；核对后再发布本次修订。'
            : '逐项保存后，点击“推送并分发”完成顾问确认；客户确认状态会在上方显示。'}
      </div>}
      {annualPilot && pushedAt && plansByType[planType]?.hasUnpublishedRevision && <div role="status" style={{ padding: '10px 14px', marginBottom: 16, borderRadius: 8, background: '#FFF5E6', color: '#855315', fontSize: 13, fontWeight: 600 }}>
        当前展示的是医护端暂存修订；客户仍看到上一版方案。核对完成后点击“发布本次修订”。
      </div>}

      {patientMode && (searchParams.get('reviewAnnualInputs') === '1' || searchParams.has('reviewDraftId')) && (
        <ReportFollowUpDrafts patientId={id} year={year} canEdit={canEdit} />
      )}

      {generationError && <div id="annual-generation-error" role="alert" style={{ padding: 16, marginBottom: 16, background: '#FFF1F2', color: '#9F1239', borderRadius: 10 }}>生成未完成：{generationError.message}。已有方案未被本次生成替换。
        {correction && <div style={{ marginTop: 8 }}>
          {correction.sourceSnapshot?.reportTitle || '原管理决定'} · {correction.title}　
          <SpecialtyConcernButton patient={patient} key={correction._id} correctionId={correction._id} correctionField={generationError.field} correctionMessage={generationError.message} patientId={id} year={year} staff={staff} toast={toast}
            source={{ kind: correction.sourceKey.split(':')[0], reportId: correction.reportId, itemId: correction.itemId, recordId: correction.symptomRecordId }}
            sourceLabel={correction.sourceSnapshot?.reportTitle} onSaved={() => { setGenerationError(''); toast('管理决定已更新，可重新生成方案') }} />
        </div>}
      </div>}
      {patientMode && pushedAt && !annualPilot && <div style={{ padding: 12, marginBottom: 16, background: '#F0F8F3', borderRadius: 8, color: '#2F614A', fontSize: 13 }}>方案已发送给客户，并已启动相应随访与专业评估。客户提出修改意见后，请核对并局部修订。</div>}

      {annualPilot && pushedAt && patientMode && plansByType[planType]?._id && <AnnualExecutionReview key={`${id}:${plansByType[planType]._id}`} patientId={id} planId={plansByType[planType]._id} planVersion={currentPlanVersion} canEdit={canEdit} onDataChange={setExecutionReviewData} />}
      {annualPilot && patientMode && pushedAt && (moduleData.monitoring?.records || []).length > 0 && moduleData.monitoring?.enabled !== false && <section aria-label="日常监测周期与人工随访" style={{ padding: 14, marginBottom: 16, border: '1px solid #C7DCCF', borderRadius: 10, background: '#fff' }}>
        <strong>日常监测 · 逐项周期</strong>
        {canEdit ? <PublishedMonitoringCycles patientId={id} plan={plansByType[planType]} rows={moduleData.monitoring.records} toast={toast}
          onSaved={saved => { setPlansByType(previous => ({ ...previous, [planType]: saved })); setModuleData(saved.moduleData || {}); setRemotePlanChanged(false) }} />
          : moduleData.monitoring.records.map((row, index) => <div key={index}>{row.items || '监测项目'}{row.measurementPeriod && ` · ${row.measurementPeriod}`} · {row.frequency || '周期待确认'}</div>)}
        {canEdit && moduleData.monitoring.clientAppUsage === 'no' && currentPlanId && <ManualMonitoringTrial patientId={id} year={year} planId={currentPlanId} rows={moduleData.monitoring.records}
          assignedManagerId={patient?.assignedHealthManager?._id || patient?.assignedHealthManager || ''}
          managerName={patient?.assignedHealthManager?.name || staffList.find(person => String(person._id) === String(patient?.assignedHealthManager?._id || patient?.assignedHealthManager))?.name || ''} toast={toast} />}
      </section>}
      {patientMode && plansByType[planType]?.returnedAt && pushedAt && <div role="alert" style={{ padding: 14, marginBottom: 16, background: '#FFF4E8', border: '1px solid #E9BB7A', borderRadius: 8 }}>客户修改意见：{plansByType[planType].returnReason || '请核对客户反馈'}。</div>}
      {patientMode && plansByType[planType]?.returnedAt && !pushedAt && <div role="alert" style={{ padding: 14, marginBottom: 16, background: '#FFF4E8', border: '1px solid #E9BB7A', borderRadius: 8 }}>客户退回方案：{plansByType[planType].returnReason || '请核对客户反馈'}。请修改草稿并重新推送。</div>}
      {remotePlanChanged && <div role="alert" style={{padding:12,background:'#FFF4D6',marginBottom:12}}>方案已有新补录，当前未保存编辑尚未覆盖。<button onClick={() => { if (window.confirm('放弃当前未保存编辑，加载最新方案？')) window.location.reload() }}>加载最新方案</button></div>}
      {patientMode && plansByType[planType]?.updatedAt && <div style={{color:'#65776F',marginBottom:12}}>方案最后更新：{new Date(plansByType[planType].updatedAt).toLocaleString('zh-CN')}</div>}
      {annualPilot && pushedAt && <details className="annual-plan-secondary"><summary>方案设置与详情</summary>{pilotOverview}</details>}
      {!(annualPilot && pushedAt) && <SecondaryPlanSection id="annual-plan-tools" style={annualPilot ? { marginBottom: 20, padding: '14px 16px', border: '1px solid #C7DCCF', borderRadius: 12, background: '#fff' } : undefined}>
      {annualPilot && <summary style={{ cursor: 'pointer', fontWeight: 700, fontSize: 18 }}>方案设置与详情</summary>}

      {patientMode && canEdit && pushedAt && plansByType[planType] && <AnnualPlanRevision patientId={id} plan={plansByType[planType]} toast={toast} onSaved={saved => { setPlansByType(prev => ({ ...prev, [planType]: saved })); setModuleData(saved.moduleData || {}); setRemotePlanChanged(false) }} />}
      {annualPilot && patientMode && canEdit && pushedAt && confirmedAt && plansByType[planType] && <div id="annual-management-goals"><PublishedAnnualGoals key={plansByType[planType]._id} patientId={id} plan={plansByType[planType]} toast={toast} onSaved={saved => { setPlansByType(prev => ({ ...prev, [planType]: saved })); setModuleData(saved.moduleData || {}); setRemotePlanChanged(false) }} /></div>}
      {patientMode && plansByType[planType]?.internalTaskReleaseEligible && !confirmedAt && <section aria-label="郭学清年度方案内部任务启动" style={{ background: '#FFF9ED', border: '1px solid #E9D3A3', borderRadius: 10, padding: 14, marginBottom: 14 }}>
        <strong style={{ fontSize: 14 }}>郭学清 · 内部执行任务</strong>
        <div style={{ fontSize: 12, color: '#6B5C3D', marginTop: 5 }}>客户暂无法在客户端确认。健康顾问核对已沟通的方案后，可先把随访交给健管专员、服务需求交给健康规划师；此操作不代表客户确认，也不会生成客户的方案启动任务。</div>
        {plansByType[planType].serviceTaskReleasedAt ? <div style={{ marginTop: 9, fontSize: 13, color: '#1E6B50' }}>内部任务已启动：{new Date(plansByType[planType].serviceTaskReleasedAt).toLocaleString('zh-CN')}。客户仍待确认。</div>
          : <textarea aria-label="沟通情况与提前启动原因" value={internalTaskReason} onChange={event => setInternalTaskReason(event.target.value)} maxLength={500} rows={2} placeholder="记录已沟通情况、客户暂无法确认的原因及提前启动内部工作的依据" style={{ width: '100%', boxSizing: 'border-box', marginTop: 10, padding: 8, border: '1px solid #D9C9A7', borderRadius: 7, fontFamily: 'inherit' }} />}
        {canEdit && <button type="button" className="btn btn-secondary btn-sm" disabled={internalTaskStarting || dirty || remotePlanChanged} onClick={handleInternalTaskRelease} style={{ marginTop: 8 }}>{internalTaskStarting ? '同步中…' : plansByType[planType].serviceTaskReleasedAt ? '重新同步内部任务' : '确认并启动内部任务'}</button>}
      </section>}
      <details id="annual-plan-preparation" className="annual-plan-secondary" open={['#professional-assessments', '#annual-execution-review'].includes(window.location.hash) || undefined}>
        <summary>方案准备{!pushedAt && preparation?.checklist && ` · ${preparation.checklist.ready ? '已就绪' : `还差 ${preparation.checklist.progress.total - preparation.checklist.progress.completed} 项`}`}{!pushedAt && !preparation?.checklist?.ready && preparation?.checklist?.items?.length ? `：${preparation.checklist.items.filter(item => !item.complete).map(item => item.label).slice(0, 2).join('、')}${preparation.checklist.items.filter(item => !item.complete).length > 2 ? '等' : ''}` : ''} · 展开办理</summary>
      {patientMode && closedLoopEnabled && pushedAt && <div style={{ padding: 12, marginBottom: 16, borderRadius: 8, background: '#F0F8F3', color: '#2F614A', fontSize: 13 }}>本年度方案已推送，以方案中保存的内容为准；后续新检查结果按单项随访处理。</div>}
      {patientMode && closedLoopEnabled && !pushedAt && preparation?.checklist && (
        <div style={{ background: preparation.checklist.ready ? '#F0FDF4' : '#FFFDF7', border: `1px solid ${preparation.checklist.ready ? '#86EFAC' : '#F3D49A'}`, borderRadius: 12, padding: 18, marginBottom: 20 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <div>
              <div style={{ fontSize: 16, fontWeight: 700, color: '#1A2B24' }}>{preparation.continuity?.mode === 'renewal' ? '下一年度方案准备清单' : '首次方案准备清单'}</div>
              <div style={{ fontSize: 13, color: '#6B7F75', marginTop: 4 }}>已完成 {preparation.checklist.progress.completed}/{preparation.checklist.progress.total}；未完成前不能由 AI 生成或正式发布年度方案。</div>
            </div>
            <span style={{ fontSize: 12, fontWeight: 700, color: preparation.checklist.ready ? '#15803D' : '#B45309' }}>{preparation.checklist.ready ? '✓ 已就绪' : '待完善'}</span>
          </div>
          {preparation.continuity?.mode === 'renewal' && <div style={{ marginTop: 10, fontSize: 13, color: '#4A6558' }}>参考 {preparation.continuity.previousYear} 年已确认方案；年度总评可作为补充资料。{preparation.continuity.summary && <details style={{ marginTop: 8 }}><summary>已审核总评内容</summary><div style={{ whiteSpace: 'pre-wrap', marginTop: 8 }}>{preparation.continuity.summary}</div></details>}</div>}
          {!!preparation.caseReviews?.length && <details style={{ marginTop: 10 }}><summary>按需查看团队研判</summary><div>专项研判仅用于复杂问题的团队讨论，不作为年度方案生成或推送条件。已确认的结论可作补充依据。</div><Link to={`/patients/${id}?tab=aiCase`}>查看研判记录</Link></details>}
          {!!generationCoverage.length && <details style={{ marginTop: 10 }}><summary>本次来源核对（含待确认及未采用原因）</summary>{generationCoverage.map(item => <div key={item.sourceId}>{item.sourceId}：{{ included: '已纳入', deferred: '待确认', not_applicable: '未采用' }[item.status]}；{item.reason}</div>)}</details>}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 8, marginTop: 14 }}>
            {preparation.checklist.items.filter(item => !item.complete).map(item => (
              <div key={item.key} style={{ fontSize: 13, color: '#9A5B13' }}>○ {item.key === 'complete_checkup' ? <button type="button" className="btn btn-link" style={{ padding: 0, fontSize: 13, color: '#9A5B13', textDecoration: 'underline' }} onClick={() => nav(`/patients/${id}?tab=reports${item.reportId ? `&reportId=${encodeURIComponent(item.reportId)}` : ''}&annualWorkflowYear=${year}&workflowStep=interpretation`)}>{item.label} → 查看问题</button> : item.label}{item.detail && <div style={{ marginTop: 4, color: '#744315' }}>{item.detail}</div>}</div>
            ))}
          </div>
          <details style={{ marginTop: 8, fontSize: 12, color: '#62776A' }}><summary>已完成 {preparation.checklist.progress.completed} 项</summary><div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>{preparation.checklist.items.filter(item => item.complete).map(item => <span key={item.key}>✓ {item.label}</span>)}</div></details>
          {canEdit && (
            <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr auto', gap: 10, alignItems: 'end', marginTop: 16 }}>
              <label style={{ gridColumn: '1 / -1', fontSize: 13 }}>本年度专科评估需求
                <select aria-label="本年度专科评估需求" value={preparationDraft.assessmentMode} onChange={e => setPreparationDraft(prev => ({ ...prev, assessmentMode: e.target.value, assessmentConfirmedCriteria: [], advisorReady: false }))} className="form-control">
                  <option value="required">需要专科评估</option><option value="none">本次无需新增专科评估（健康顾问确认）</option>
                </select>
              </label>
              {preparationDraft.assessmentMode === 'none' && <div style={{ gridColumn: '1 / -1', fontSize: 13 }}>
                <div>以下五项必须全部符合并由顾问确认，仅适用于本年度本次判断：</div>
                {assessmentCriteria.map(item => <label key={item.key} style={{ display: 'block', marginTop: 8 }}><input type="checkbox" checked={preparationDraft.assessmentConfirmedCriteria.includes(item.key)} onChange={e => setPreparationDraft(prev => ({ ...prev, assessmentConfirmedCriteria: e.target.checked ? [...prev.assessmentConfirmedCriteria, item.key] : prev.assessmentConfirmedCriteria.filter(key => key !== item.key), advisorReady: false }))} /> {item.label}</label>)}
                <div style={{ marginTop: 8, color: '#9A5B13' }}>任一项不符合或不确定，不得确认无需新增。客户拒绝、时间或费用原因属于暂缓/未完成，不代表无需；出现新情况应重新核对。本清单不替代医生判断。</div>
                <label>补充说明（选填，仅填写额外说明）<textarea aria-label="无需专科评估补充说明" className="form-control" rows={Math.max(3, String(preparationDraft.assessmentNotRequiredReason || '').split('\n').length + 1)} style={{ lineHeight: 1.8, resize: 'vertical' }} value={preparationDraft.assessmentNotRequiredReason} onChange={e => setPreparationDraft(prev => ({ ...prev, assessmentNotRequiredReason: e.target.value, advisorReady: false }))} /></label>
              </div>}
              <label style={{ fontSize: 12, color: '#4A6558' }}>{preparation.continuity?.mode === 'renewal' ? '按需补充的专业评估领域（可留空）' : '所需专业评估领域（用顿号分隔）'}
                <input disabled={preparationDraft.assessmentMode === 'none'} value={preparationDraft.assessmentMode === 'none' ? '' : preparationDraft.requiredAssessmentDomains} onChange={e => setPreparationDraft(prev => ({ ...prev, requiredAssessmentDomains: e.target.value }))} placeholder="如：心血管、营养、中医健康" style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: 5, padding: '8px 10px', border: '1px solid #D9D4CA', borderRadius: 8 }} />
              </label>
              <label style={{ fontSize: 12, color: '#4A6558' }}>用药档案
                <select value={preparationDraft.medicationStatus} onChange={e => setPreparationDraft(prev => ({ ...prev, medicationStatus: e.target.value }))} style={{ display: 'block', width: '100%', marginTop: 5, padding: '8px', border: '1px solid #D9D4CA', borderRadius: 8 }}><option value="unknown">待完善</option><option value="documented">已完善</option><option value="none">确认无</option></select>
              </label>
              <label style={{ fontSize: 12, color: '#4A6558' }}>营养素档案
                <select value={preparationDraft.supplementStatus} onChange={e => setPreparationDraft(prev => ({ ...prev, supplementStatus: e.target.value }))} style={{ display: 'block', width: '100%', marginTop: 5, padding: '8px', border: '1px solid #D9D4CA', borderRadius: 8 }}><option value="unknown">待完善</option><option value="documented">已完善</option><option value="none">确认无</option></select>
              </label>
              <button onClick={handleSavePreparation} disabled={preparationSaving} style={{ padding: '9px 14px', border: 'none', borderRadius: 8, color: '#fff', background: '#1E6B50', cursor: 'pointer' }}>{preparationSaving ? '保存中…' : '保存准备情况'}</button>
              <label style={{ gridColumn: '1 / -1', fontSize: 13, color: '#4A6558' }}><input type="checkbox" checked={preparationDraft.advisorReady} onChange={e => setPreparationDraft(prev => ({ ...prev, advisorReady: e.target.checked }))} /> 健康顾问已确认资料足够生成本年度方案</label>
            </div>
          )}
        </div>
      )}
      {patientMode && closedLoopEnabled && canEdit && <AnnualPlanSupplement key={`${id}:${year}:${planType}:${selectedTemplateId}`} patientId={id} year={year} planType={planType} template={adminTemplates.find(t => t._id === selectedTemplateId)} templateId={selectedTemplateId} plan={plansByType[planType]} moduleData={moduleData} canEdit={canEdit} blocked={preparationBlocked} toast={toast} onApply={data => { setModuleData(data); setDirty(true) }} />}
      {patientMode && ['superadmin', 'healthPlanner', 'familyDoctor', 'healthManager'].includes(staff?.role) && preparation?.continuity?.mode === 'renewal' && <AnnualServicePeriodPanel key={`${year}:${planType}`} planId={plansByType[planType]?._id} staff={staff} />}

      {patientMode && closedLoopEnabled && (
        <div id="professional-assessments" style={{ background: '#fff', border: '1px solid #D7E4DD', borderRadius: 12, padding: 18, marginBottom: 20 }}>
          <div style={{ fontSize: 16, fontWeight: 700, color: '#1A2B24' }}>专业健康评估</div>
          <button disabled={assessmentBusy} onClick={refreshAssessments} className="btn btn-secondary btn-sm">刷新评估与草稿状态</button>
          <div style={{ fontSize: 13, color: '#6B7F75', marginTop: 4 }}>年度综合评估输入经终审后用于年度方案；后续专项协作生成动态随访，不重建年度方案。</div>
          <div style={{ display: 'grid', gap: 8, marginTop: 12 }}>
            {professionalAssessments.map(item => <div key={item._id} style={{ border: '1px solid #E8E3DA', borderRadius: 9, padding: 11, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
              <div style={{ flex: 1 }}><b>{item.domain} · {item.title}</b><div style={{ fontSize: 12, color: '#6B7F75', marginTop: 3 }}>{item.purpose === 'annual_input' ? '年度综合评估输入' : '专项协作评估'} · {(item.facts || []).join('；') || '暂无结论摘要'}</div></div>
              <span style={{ fontSize: 12, color: item.status === 'approved' ? '#15803D' : '#B45309' }}>{{ approved: '已终审', advisor_review: '待健康顾问终审', superseded: '已被修订版本替代', rejected: '已退回' }[item.status] || '待专业审核'}</span>
              {item.followUpAutomation?.message && <div style={{ flexBasis: '100%', color: item.followUpAutomation.status === 'failed' ? '#DC2626' : '#6B7F75', fontSize: 13 }}>{item.followUpAutomation.message}</div>}
              {canEdit && item.status === 'advisor_review' && <>
                {item.purpose !== 'annual_input' && item.followUpAutomation?.status !== 'ready' && <button disabled={assessmentBusy || ['queued', 'running'].includes(item.followUpAutomation?.status)} onClick={() => handleAssessmentFollowUpDraft(item._id)} className="btn btn-secondary btn-sm">{item.followUpAutomation?.status === 'failed' ? '重试生成草稿' : 'AI随访草稿'}</button>}
                {item.followUpAutomation?.status === 'failed' && <button disabled={assessmentBusy} onClick={() => handleReviewAssessment(item._id, 'take_over_followups')} className="btn btn-secondary btn-sm">改为人工核对</button>}
                {item.purpose !== 'annual_input' && !['queued', 'running', 'failed'].includes(item.followUpAutomation?.status) && <button disabled={assessmentBusy} className="btn btn-secondary btn-sm" onClick={() => setProfessionalAssessments(prev => prev.map(row => row._id === item._id ? { ...row, followUpDrafts: [...(row.followUpDrafts || []), { title: '', content: '', date: '', category: 'information', requiresService: false }] } : row))}>补充随访草稿</button>}
                <button disabled={assessmentBusy || ['queued', 'running', 'failed'].includes(item.followUpAutomation?.status)} onClick={() => handleReviewAssessment(item._id, 'approve_advisor')} className="btn btn-primary btn-sm">终审通过</button>
              </>}
              {!canEdit && item.status === 'professional_review' && <button disabled={assessmentBusy} onClick={() => handleReviewAssessment(item._id, 'submit_advisor')} className="btn btn-primary btn-sm">提交顾问审核</button>}
              {item.status === 'approved' && item.followUpPublication?.status !== 'published' && !!item.followUpDrafts?.length && <div style={{ flexBasis: '100%', color: '#B45309' }}>
                {item.followUpPublication?.message || '随访尚未完整发布'}
                {canEdit && <button disabled={assessmentBusy} onClick={() => handleReviewAssessment(item._id, 'approve_advisor')} className="btn btn-secondary btn-sm">重试发布</button>}
              </div>}
              {!!item.followUpDrafts?.length && <div style={{ flexBasis: '100%', fontSize: 13, color: '#52685D' }}>
                <b>{item.followUpPublication?.status === 'published' ? '已发布随访' : '随访草稿（终审后发布）'}</b>
                {item.followUpDrafts.map((draft, index) => <fieldset key={index} disabled={assessmentBusy || !canEdit || item.status !== 'advisor_review'} style={{ border: '1px solid #E8E3DA', borderRadius: 8, padding: 10, marginTop: 8 }}>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <input aria-label={`随访${index + 1}标题`} value={draft.title} maxLength={40} onChange={e => updateAssessmentFollowUpDraft(item._id, index, { title: e.target.value })} style={{ flex: 1, minWidth: 150 }} />
                    <DateField aria-label={`随访${index + 1}日期`} type="date" value={draft.date} onChange={e => updateAssessmentFollowUpDraft(item._id, index, { date: e.target.value })} />
                    <select aria-label={`随访${index + 1}类型`} value={draft.category} onChange={e => updateAssessmentFollowUpDraft(item._id, index, { category: e.target.value })}>
                      <option value="medical_visit">安排就医</option><option value="examination">完善检查</option><option value="review">复查随访</option><option value="lifestyle">生活方式</option><option value="information">资料核对</option>
                    </select>
                  </div>
                  <textarea aria-label={`随访${index + 1}内容`} value={draft.content} maxLength={3000} rows={3} onChange={e => updateAssessmentFollowUpDraft(item._id, index, { content: e.target.value })} style={{ width: '100%', boxSizing: 'border-box', marginTop: 8 }} />
                  <label><input type="checkbox" checked={draft.requiresService === true} onChange={e => updateAssessmentFollowUpDraft(item._id, index, { requiresService: e.target.checked })} />需健康规划师安排服务</label>
                  {canEdit && item.status === 'advisor_review' && <button onClick={() => removeAssessmentFollowUpDraft(item._id, index)} style={{ border: 0, background: 'none', color: '#DC2626', cursor: 'pointer', marginLeft: 12 }}>移除</button>}
                </fieldset>)}
              </div>}
            </div>)}
            {!professionalAssessments.length && <div style={{ color: '#9A6A28', fontSize: 13 }}>暂无专业评估记录；请完成所需评估，或由健康顾问在准备清单中确认“无需新增专科评估”的全部五项条件。其余准备要求仍保留。</div>}
          </div>
          <details style={{ marginTop: 14 }}>
            <summary style={{ cursor: 'pointer', color: '#1E6B50', fontWeight: 600 }}>＋ 新建专业评估记录</summary>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: 10, marginTop: 12 }}>
              <div style={{gridColumn:"1 / -1"}}><ProfessionalAssessmentFields value={assessmentDraft} onChange={setAssessmentDraft}/></div>
              <button onClick={handleCreateAssessment} disabled={assessmentSaving} className="btn btn-primary" style={{ justifySelf: 'start' }}>{assessmentSaving ? '保存中…' : '保存评估草稿'}</button>
            </div>
          </details>
        </div>
      )}

      </details>


      {!annualPilot && <details open={(!annualPilot && !selectedTemplateId) || undefined} style={{ background: '#fff', border: '1px solid #E0D9CE', borderRadius: 12, padding: '12px 16px', marginBottom: 16 }}>
        {!annualPilot && <summary style={{ cursor: 'pointer', fontWeight: 600, color: '#4A6558' }}>方案设置 · {activePlanType?.name || '待选服务版本'}</summary>}
      {patientMode && planType && <details style={{ background: '#F4F8F5', border: '1px solid #DDEAE0', borderRadius: 10, padding: '12px 16px', marginBottom: 16 }}>
        <summary style={{ cursor: 'pointer', fontWeight: 600, color: '#4A6558' }}>正式阶段评估：{{ biweekly: '每 2 周', monthly: '每月', quarterly: '每季度' }[phaseAssessmentFrequency] || '按服务包周期'}</summary>
        <label htmlFor="phase-assessment-frequency" style={{ display: 'block', fontSize: 13, margin: '12px 0 8px' }}>调整评估周期</label>
        <select id="phase-assessment-frequency" className="form-input" value={phaseAssessmentFrequency} disabled={!canEdit || !!pushedAt || !!confirmedAt} onChange={e => { setPhaseAssessmentFrequency(e.target.value); setDirty(true) }}>
          <option value="">按服务包已配置周期；若服务包写“按计划阶段安排”，请在此选择</option>
          <option value="biweekly">方案约定：每 2 周</option><option value="monthly">方案约定：每月</option><option value="quarterly">方案约定：每季度</option>
        </select>
        <div style={{ fontSize: 12, color: '#65776F', marginTop: 8 }}>服务包已有固定周期时，以服务包为准；未配置周期时，以客户确认的本方案安排自动生成待审核评估。</div>
      </details>}
      {/* 方案类型选择 */}
      {!annualPilot && <details open={(!annualPilot && !selectedTemplateId) || undefined} style={{ background: '#fff', borderRadius: 12, padding: '12px 20px', marginBottom: 20, border: '1px solid #E0D9CE' }}>
        <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 14, color: '#4A6558' }}>方案版本：{activePlanType?.name || '请选择方案类型'}{selectedTemplateId ? ' · 点击更换' : ''}</summary>
        <div style={{ marginTop: 14 }} />
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 10 }}>
          {templatesLoading && <div style={{ gridColumn: '1/-1', textAlign: 'center', padding: 20, color: '#8AA89C' }}>正在从Admin后台加载模板...</div>}
          {!templatesLoading && adminTemplates.length === 0 && <div style={{ gridColumn: '1/-1', textAlign: 'center', padding: 20, color: '#D97706' }}>该客户所属平台暂无健康管理方案模板，请在Admin后台配置“客户归属”和“方案归类”</div>}
          {!templatesLoading && adminTemplates.length > 1 && !adminTemplates.some(item => item.isRecommended) && !selectedTemplateId && (
            <div style={{ gridColumn: '1/-1', padding: '10px 12px', borderRadius: 8, background: '#FEF9EC', color: '#9A6700', fontSize: 12 }}>
              已读取客户资料：会员类型「{patient?.memberType || '未填写'}」，服务包「{patient?.servicePackage || '未填写'}」；尚未唯一匹配到年度服务版本，请在Admin模板中配置对应的适用会员类型或服务包。
            </div>
          )}
          {adminTemplates.map((tpl, index) => {
            const key = tpl.content?.servicePlanCode || tpl.content?.planType || 'health_prevention'
            const base = PLAN_TYPES.find(pt => pt.key === strategyOf(key)) || PLAN_TYPES[index % PLAN_TYPES.length]
            const pt = { ...base, key, templateId: tpl._id, name: tpl.content?.planName || tpl.name }
            const isSelected = selectedTemplateId === tpl._id
            return (
            <div
              key={tpl._id}
              onClick={() => handlePlanTypeChange(pt.key, tpl)}
              style={{
                display: 'flex', alignItems: 'center', gap: 10,
                padding: '12px 16px', borderRadius: 10, cursor: 'pointer',
                border: `2px solid ${isSelected ? pt.color : '#E0D9CE'}`,
                background: isSelected ? pt.bg : '#fff',
                transition: 'all 0.15s',
              }}
            >
              <span style={{ fontSize: 22 }}>{pt.icon}</span>
              <div style={{ fontWeight: 600, fontSize: 14, color: isSelected ? pt.color : '#1A2B24' }}>{pt.name}</div>
              {tpl.isRecommended && <span style={{ marginLeft: 'auto', fontSize: 11, color: '#1E6B50', background: '#E8F5EF', padding: '2px 7px', borderRadius: 10, fontWeight: 600 }}>系统已匹配</span>}
              {patientMode && plansByType[pt.key] && (
                <span style={{
                  marginLeft: planType === pt.key ? 8 : 'auto', fontSize: 11, fontWeight: 600,
                  color: plansByType[pt.key].pushedAt ? '#22A06B' : '#8AA89C',
                  background: plansByType[pt.key].pushedAt ? '#E8F5EF' : '#F2EDE3',
                  padding: '1px 7px', borderRadius: 10,
                }}>{plansByType[pt.key].pushedAt ? '已推送' : '已配置'}</span>
              )}
              {isSelected && <span style={{ marginLeft: plansByType[pt.key] ? 6 : 'auto', color: pt.color, fontSize: 18 }}>✓</span>}
            </div>
          )})}
        </div>
      </details>}
      </details>}

      {patientMode && plansByType[planType]?._id && <AnnualExecutionReview key={`${id}:${plansByType[planType]._id}`} patientId={id} planId={plansByType[planType]._id} planVersion={currentPlanVersion} canEdit={canEdit} onDataChange={setExecutionReviewData} />}

      {/* 板块列表 */}
      {planType ? (
        <div id={annualPilot && pushedAt && confirmedAt ? 'annual-plan-details' : 'annual-management-goals'} style={{ marginBottom: 20 }}>
          <div style={{ marginBottom: 14 }}>
            <h2 style={{ margin: 0, fontSize: 20, color: '#1A2B24' }}>{annualPilot ? '问题目标与执行明细' : '本年度管理方案'}</h2>
            <div style={{ marginTop: 5, fontSize: 13, color: '#62776A' }}>
              已纳入 {managementTargets.length} 项问题 · 已生成 {planActions.length} 项执行安排
              {!pushedAt && preparation?.checklist && <button type="button" onClick={() => { const panel = document.getElementById('annual-plan-preparation'); if (panel) { panel.open = true; panel.scrollIntoView({ behavior: 'smooth', block: 'start' }) } }} style={{ marginLeft: 10, padding: 0, border: 0, background: 'none', color: preparation.checklist.ready ? '#287A50' : '#9A5B13', cursor: 'pointer', textDecoration: 'underline', fontSize: 13 }}>准备情况：{preparation.checklist.progress.completed}/{preparation.checklist.progress.total} · 查看</button>}
              {pendingExecutionChanges.length > 0 && <button type="button" onClick={() => { const panel = document.getElementById('annual-plan-preparation'); if (panel) { panel.open = true; document.getElementById('annual-execution-review')?.scrollIntoView({ behavior: 'smooth', block: 'start' }) } }} style={{ marginLeft: 10, padding: 0, border: 0, background: 'none', color: '#9A5B13', cursor: 'pointer', textDecoration: 'underline', fontSize: 13 }}>{pendingExecutionChanges.length} 项执行待核对 · 处理</button>}
            </div>
          </div>

          {patientMode && <details open={!annualPilot || window.location.hash === '#annual-management-goals'} style={{ marginBottom: 16 }} aria-label="按问题查看年度管理方案">
            <summary style={{ cursor: 'pointer', fontWeight: 700, fontSize: 15 }}>{annualPilot ? '管理问题、目标与来源 · 展开核对' : '按问题查看年度管理方案'}</summary>
      {patientMode && staleManagementSources.length > 0 && !pushedAt && <div role="alert" style={{ padding: 16, marginBottom: 16, background: '#FFF7ED', border: '1px solid #F4C995', borderRadius: 10, color: '#713F12' }}>
        <b>管理来源待核对</b><div style={{ marginTop: 5, fontSize: 13 }}>{staleManagementSources.map((title,index) => <div key={index}>{title}{staleSourceNotes.find(row => row.title === title)?.reason && ` · ${staleSourceNotes.find(row => row.title === title).reason}`}</div>)}</div>
        {staleLegacyDecisions.map(row => <div key={row._id} style={{ marginTop: 10, padding: 10, background: '#fff', borderRadius: 8 }}>
          <div><b>{row.title}</b> · {row.sourceSnapshot?.reportTitle || '原报告'} · 旧版整份报告归属</div>
          <div style={{ fontSize: 12, marginTop: 5 }}>若该问题确实来自报告中的某项检查，请到专项筛查的具体检查项重新归属；若旧纳入本身有误，可说明原因并撤销。删除年度方案不会自动删除管理来源。</div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => nav(`/patients/${id}?tab=ai`)}>去专项筛查重新归属</button>
            {canEdit && <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setWithdrawalTarget(row); setWithdrawalReason('') }}>撤销错误归属</button>}
          </div>
          {withdrawalTarget?._id === row._id && <div style={{ marginTop: 10 }}>
            <label style={{ display: 'block', fontSize: 12 }}>撤销原因（保留原决定及本次操作记录）</label>
            <textarea className="form-input" rows={2} maxLength={500} value={withdrawalReason} onChange={event => setWithdrawalReason(event.target.value)} placeholder="例如：脂肪肝已在其他检查项管理，原整份报告归属有误" style={{ width: '100%', boxSizing: 'border-box', marginTop: 5 }} />
            <div style={{ display: 'flex', gap: 8, marginTop: 7 }}><button type="button" className="btn btn-secondary btn-sm" onClick={() => setWithdrawalTarget(null)}>取消</button><button type="button" className="btn btn-primary btn-sm" disabled={withdrawalBusy || withdrawalReason.trim().length < 4} onClick={withdrawLegacyDecision}>{withdrawalBusy ? '处理中…' : '确认撤销旧归属'}</button></div>
          </div>}
        </div>)}
        {!staleLegacyDecisions.length && <button type="button" className="btn btn-secondary btn-sm" style={{ marginTop: 8 }} onClick={() => nav(`/patients/${id}?tab=ai`)}>查看专项筛查来源</button>}
      </div>}

            <section>
            <div style={{ fontSize: 16, fontWeight: 700, color: '#1A2B24', marginBottom: 8 }}>年度管理目标</div>
            {['行为习惯','指标','症状','就医与检查','待分类'].filter(category => scheduledGoals.some(goal => goal.category === category)).map(category => <section key={category}>
              <strong>{category}</strong>
              {scheduledGoals.filter(goal => goal.category === category).map((goal, index) => {
                const review = reviewedResults.find(row => row.issueId === goal.issueId && row.goal === goal.goal);
                return <p key={index}>{goal.title} · {goal.goal || '待定目标'} · {review?.nextDueDate || goal.date || '待定完成日期'} · {({achieved:'已达成', partial:'部分达成', not_achieved:'未达成', not_applicable:'本期不适用'})[review?.outcome] || '待核实'}</p>
              })}
            </section>)}
            {unresolvedSymptoms.length > 0 && <div role="alert" style={{ fontSize: 12, color: '#9A5B13', background: '#FFF5E8', borderRadius: 8, padding: 10, marginBottom: 10 }}>截至本方案年度有尚未处理的不适主诉（展示最近 {unresolvedSymptoms.length} 条），请先核对是否需要立即就医及是否进入年度管理：{unresolvedSymptoms.map(row => row.value).join('、')}。<Link to={`/patients/${id}?tab=symptoms`} style={{ marginLeft: 6 }}>查看并处理主诉</Link></div>}
            {!moduleData.management_targets?.records?.length && <div style={{ fontSize: 12, color: '#62776A', marginTop: 8 }}>{goalsRequired ? '暂无逐条管理目标。可在专项筛查选择“纳入管理”，或在AI健康信息整理中核对待完善检查。' : '本会员无需制定年度管理目标，可继续办理方案。'}</div>}
            <details open={scheduledGoals.some(goal => !goal.date || !goal.goal) || undefined}><summary>补充目标与查看来源</summary>
            {managementTargetGroups.map(group => <div key={group.ids[0]} style={{ background: '#fff', border: '1px solid #B9D8C8', borderRadius: 12, padding: 16, marginBottom: 10 }}>
              {group.entries.length > 1 && <div style={{ fontSize: 13, fontWeight: 700, color: '#1E6B50', marginBottom: 8 }}>{groupHeading(group)}</div>}
              {group.entries.map(({ row, index }) => <div key={targetIssueId(row, index)} style={group.entries.length > 1 ? { paddingBottom: 10, marginBottom: 10, borderBottom: '1px solid #E4ECE7' } : undefined}>
              <div style={{ fontSize: 15, fontWeight: 700, color: '#1A2B24', marginBottom: 5 }}>{index + 1}. {row.sourceTitle || '管理问题'}</div>
              <div style={{ fontSize: 13, color: '#1E6B50', marginBottom: 7 }}>目标：{row.goal || '待健康顾问确认'}</div>
              <details><summary style={{ cursor: 'pointer', fontSize: 12, color: '#62776A' }}>查看来源依据、调整目标与干预重点</summary>
              <div style={{ fontSize: 12, color: '#62776A', marginBottom: 10 }}>来源：{row.sourceTitle || '年度方案补充'}{row.sourceConfirmedAt ? ` · ${new Date(row.sourceConfirmedAt).toLocaleDateString('zh-CN')}` : ''}{row.sourceGoal && (row.goal !== row.sourceGoal || row.focus !== row.sourceFocus) ? ' · 年度草稿已调整' : ''}</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 8 }}>
                <label>目标完成日期<DateField type="date" value={scheduledGoals.find(goal => goal.issueId === row.issueId && goal.sourceDate)?.sourceDate || row.goalDueDate || ''} disabled={!canEdit || !!pushedAt || scheduledGoals.some(goal => goal.issueId === row.issueId && goal.sourceDate)} onChange={e => handleModuleChange('management_targets', 'records', managementTargets.map((item, i) => i === index ? { ...item, goalDueDate: e.target.value } : item))} /></label>
                <label style={{ fontSize: 12, color: '#62776A' }}>管理目标<textarea className="form-input" aria-label={`管理目标 ${index + 1}`} rows={2} style={{ display: 'block', width: '100%', boxSizing: 'border-box', resize: 'vertical' }} value={row.goal || ''} disabled={!canEdit || !!pushedAt} onChange={e => handleModuleChange('management_targets', 'records', moduleData.management_targets.records.map((item, i) => i === index ? { ...item, goal: e.target.value } : item))} /></label>
                <label style={{ fontSize: 12, color: '#62776A' }}>干预重点<textarea className="form-input" aria-label={`干预重点 ${index + 1}`} rows={2} style={{ display: 'block', width: '100%', boxSizing: 'border-box', resize: 'vertical' }} value={row.focus || ''} disabled={!canEdit || !!pushedAt} onChange={e => handleModuleChange('management_targets', 'records', moduleData.management_targets.records.map((item, i) => i === index ? { ...item, focus: e.target.value } : item))} /></label>
                {annualPilot && <><label style={{ fontSize: 12, color: '#62776A' }}>目标维度<select className="form-input" aria-label={`目标维度 ${index + 1}`} style={{ display: 'block', width: '100%' }} value={row.goalDimension || ''} disabled={!canEdit || !!pushedAt} onChange={e => handleModuleChange('management_targets', 'records', moduleData.management_targets.records.map((item, i) => i === index ? { ...item, goalDimension: e.target.value } : item))}><option value="">待确定</option><option value="data">数据</option><option value="symptom">症状</option><option value="lifestyle">生活方式</option></select></label>
                <label style={{ fontSize: 12, color: '#62776A' }}>当前基线<textarea className="form-input" aria-label={`当前基线 ${index + 1}`} rows={2} maxLength={500} style={{ display: 'block', width: '100%', boxSizing: 'border-box', resize: 'vertical' }} value={row.baseline || ''} disabled={!canEdit || !!pushedAt} onChange={e => handleModuleChange('management_targets', 'records', moduleData.management_targets.records.map((item, i) => i === index ? { ...item, baseline: e.target.value } : item))} /></label>
                {row.goalDimension === 'data' && <GoalMetricEditor value={row.goalMetric} disabled={!canEdit || !!pushedAt} onChange={value => handleModuleChange('management_targets', 'records', moduleData.management_targets.records.map((item, i) => i === index ? { ...item, goalMetric:value } : item))} />}
                {row.goalDimension === 'symptom' && <label style={{ fontSize: 12, color: '#62776A' }}>追踪的症状关键词<input className="form-input" aria-label={`症状关键词 ${index + 1}`} maxLength={80} value={row.symptomTerm || ''} disabled={!canEdit || !!pushedAt} onChange={e => handleModuleChange('management_targets', 'records', moduleData.management_targets.records.map((item, i) => i === index ? { ...item, symptomTerm:e.target.value } : item))} placeholder="如便秘；空白时仅显示本期全部主诉线索" /></label>}
                {row.goalDimension === 'lifestyle' && <label style={{ fontSize: 12, color: '#62776A' }}>追踪的记录类别<select className="form-input" aria-label={`生活方式记录类别 ${index + 1}`} value={row.lifestyleType || ''} disabled={!canEdit || !!pushedAt} onChange={e => handleModuleChange('management_targets', 'records', moduleData.management_targets.records.map((item, i) => i === index ? { ...item, lifestyleType:e.target.value } : item))}><option value="">待选择</option><option value="diet">饮食</option><option value="exercise">运动</option><option value="sleep">睡眠</option><option value="smoking">吸烟</option><option value="alcohol">饮酒</option><option value="mood">情绪</option></select></label>}</>}
              </div>
              <label style={{ fontSize: 13, display: 'inline-block', marginTop: 7 }}><input type="checkbox" checked={row.nutritionRelevant === true} disabled={!canEdit || !!pushedAt || row.sourceGoals?.includes('营养评估') || row.sourceGoal === '营养评估'} onChange={e => handleModuleChange('management_targets', 'records', moduleData.management_targets.records.map((item, i) => i === index ? { ...item, nutritionRelevant: e.target.checked } : item))} /> 营养师参与此项目{row.sourceGoals?.includes('营养评估') || row.sourceGoal === '营养评估' ? '（顾问已确认）' : ''}</label>
              {annualPilot && <label style={{ fontSize: 13, display: 'inline-block', marginLeft: 14, marginTop: 7 }}><input type="checkbox" checked={row.rehabRelevant === true} disabled={!canEdit || !!pushedAt} onChange={e => handleModuleChange('management_targets', 'records', moduleData.management_targets.records.map((item, i) => i === index ? { ...item, rehabRelevant: e.target.checked } : item))} /> 建议运动复健评估</label>}
              </details>
              {row.nutritionRelevant === true && <div style={{ fontSize: 12, color: '#1E6B50', marginTop: 8 }}>营养师参与 · 纳入下方统一评估</div>}
              {annualPilot && row.rehabRelevant === true && <div style={{ fontSize: 12, color: '#1E6B50', marginTop: 8 }}>运动复健评估建议 · 具体服务由客户选择后进入现有运动服务流程{progressEligible && <div style={{ marginTop: 7 }}>{rehabOrders.filter(order => order.rehabAnnualLink?.issueIds?.includes(row.issueId)).map(order => <span key={order._id} style={{ marginRight: 8 }}>已关联 {order.serviceName || order.orderNo}</span>)}{canEdit && <><select className="form-input" aria-label={`运动服务订单 ${index + 1}`} value={rehabOrderSelections[row.issueId] || ''} onChange={event => setRehabOrderSelections(previous => ({ ...previous, [row.issueId]: event.target.value }))}><option value="">选择已支付的运动服务订单</option>{rehabOrders.filter(order => order.paymentStatus === 'paid' && !['cancelled', 'completed'].includes(order.status) && !['closed', 'refund_pending', 'refunded'].includes(order.tradeStatus) && (!order.rehabAnnualLink?.annualPlanId || String(order.rehabAnnualLink.annualPlanId) === String(currentPlanId))).map(order => <option key={order._id} value={order._id}>{order.serviceName || '运动服务'} · {order.orderNo || order._id}</option>)}</select> <button type="button" className="btn btn-secondary btn-sm" disabled={rehabLinkBusy} onClick={() => linkRehabIssue(row.issueId)}>关联服务</button></>}</div>}</div>}
              </div>)}
              {!annualPilot && groupActions(group).map(renderPlanAction)}
              {progressEligible && <details style={{ marginTop: 10, borderTop: '1px solid #E4ECE7', paddingTop: 9 }}>
                <summary style={{ cursor: 'pointer', fontSize: 13, color: '#1E6B50' }}>查看岗位执行进展 · {groupTaskProgress(group).length} 条关联任务</summary>
                {groupTaskProgress(group).length === 0 && <div style={{ fontSize: 12, color: '#62776A', marginTop: 8 }}>暂无关联任务。请核对方案是否已派发，或由顾问确认本项下一步安排。</div>}
                {groupTaskProgress(group).map(task => <div key={task.id} style={{ marginTop: 8, padding: 9, background: '#F6F9F7', borderRadius: 7, fontSize: 12 }}>
                  <div><strong>{task.theme || '执行事项'}</strong> · {({ planned: '待执行', in_progress: '执行中', missed: '待跟进', completed: '已完成', cancelled: '已取消' })[task.status] || task.status}{task.serviceStatus ? ` · 服务${task.serviceStatus}` : ''}</div>
                  <div style={{ color: '#62776A', marginTop: 3 }}>{task.assignee || task.role || '负责人待核对'}{task.plannedAt ? ` · 计划 ${new Date(task.plannedAt).toLocaleDateString('zh-CN')}` : ''}{task.completedAt ? ` · 完成 ${new Date(task.completedAt).toLocaleDateString('zh-CN')}` : ''}</div>
                  {task.latestProgress && <div style={{ marginTop: 4 }}>最近进展：{task.latestProgress}</div>}
                  {task.result && <div style={{ marginTop: 4 }}>执行记录：{task.result}</div>}
                </div>)}
              </details>}
            </div>)}
            </details>
            {progressEligible && <div style={{ marginBottom: 12, fontSize: 12 }}><button type="button" className="btn btn-secondary btn-sm" onClick={refreshIssueProgress}>刷新执行进展</button>{issueProgressError && <span role="alert" style={{ marginLeft: 8, color: '#B42318' }}>{issueProgressError}</span>}</div>}
            </section>
          </details>}
          {!annualPilot && <AnnualVisitScheduleReview data={moduleData} editable={canEdit && !pushedAt} onChange={handleVisitScheduleChange} onError={toast} />}
          {annualPilot ? <div className="annual-track-stack">
            <AnnualPlanSection section="medical">
              {medicalGroups.map(group => <div key={group.title} className="annual-medical-group">
                <h4 className="annual-medical-group-heading">{group.title}</h4>
                {group.keys.includes('medical_treatment') ? <>
                  <h5 className="annual-visit-subheading">年度管理就医安排</h5>
                  {regularActions.filter(action => group.keys.includes(action.key) && !symptomVisit(action)).map(renderGroupedAction)}
                  {!regularActions.some(action => group.keys.includes(action.key) && !symptomVisit(action)) && <p>暂无年度管理就医安排</p>}
                  {!complaintHidden && <><h5 className="annual-visit-subheading">不适主诉就医安排</h5>
                    {symptomActions.map(renderGroupedAction)}
                    {!symptomActions.length && <p>暂无不适主诉就医安排。{canEdit && !pushedAt && <>请核对客户近期是否提出新的不适。 <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleModuleChange('medical_treatment', 'complaintReminderDismissed', true)}>无主诉，移除提醒</button></>}</p>}
                  </>}
                  {complaintHidden && canEdit && !pushedAt && <button className="btn btn-secondary btn-sm" onClick={() => handleModuleChange('medical_treatment', 'complaintReminderDismissed', false)}>添加不适主诉就医安排</button>}
                  {!complaintHidden && canEdit && !pushedAt && <details><summary>新增主诉就医</summary>
                  <form style={{ display: 'grid', gap: 8, padding: '12px 0' }} onSubmit={event => {
                    event.preventDefault()
                    const form = event.currentTarget
                    const fields = new FormData(form)
                    try {
                      const next = addOneTimeVisit(moduleData, fields.get('reason'), fields.get('department'), fields.get('trip'))
                      handleVisitScheduleChange(next)
                      form.reset()
                      form.closest('details').open = false
                      openDetailedAction(`#annual-operation-medical_treatment-${next.medical_treatment.records.length - 1}`)
                    } catch (error) { toast(error.message) }
                  }}>
                    <label>本次就医原因 <input className="form-input" name="reason" required maxLength={500} /></label>
                    <label>就诊科室 <input className="form-input" name="department" placeholder="可稍后确认" /></label>
                    <label>就医安排 <select className="form-input" name="trip"><option value="">单独安排日期和医院</option>
                      {visitOptions.map(item => <option key={item.key} value={item.key}>{item.date} · {item.row.hospital}{item.row.visitGroupId ? ' · 同次就诊' : ' · '+item.title}</option>)}
                    </select></label>
                    <button type="submit" className="btn btn-secondary btn-sm">加入草稿</button>
                  </form>
                </details>}
                </> : <>
                {regularActions.filter(action => group.keys.includes(action.key)).map(renderGroupedAction)}
                {!regularActions.some(action => group.keys.includes(action.key)) && <p>待安排</p>}
                </>}
              </div>)}
              {regularActions.filter(action => annualSectionFor(action.key) === 'medical' && !medicalGroups.some(group => group.keys.includes(action.key))).map(renderGroupedAction)}
            </AnnualPlanSection>
            <AnnualPlanSection section="management">
              {patientMode && renderNutrition()}
              {regularActions.filter(action => annualSectionFor(action.key) === 'management').map(renderGroupedAction)}
              {optionalSections.filter(([key]) => key !== 'annual_checkup').map(renderOptional)}
            </AnnualPlanSection>
            <AnnualPlanSection section="checkup">{optionalSections.filter(([key]) => key === 'annual_checkup').map(renderOptional)}</AnnualPlanSection>
          </div> : patientMode && renderNutrition()}
          {!annualPilot && sharedActions.length > 0 && <section style={{ background: '#fff', border: '1px solid #E0D9CE', borderRadius: 12, padding: 16, marginBottom: 12 }}>
            <div style={{ fontSize: 15, fontWeight: 700 }}>其他年度安排 · {sharedActions.length} 项</div>
            {sharedActions.map(renderPlanAction)}
          </section>}
          {!annualPilot && canEdit && <details style={{ marginBottom: 12 }}><summary style={{cursor:'pointer'}}>补充执行安排</summary><div style={{display:'flex',gap:8,flexWrap:'wrap',marginTop:8}}>{templateModuleEntries.filter(entry => entry.def.multi && (!annualPilot || entry.key !== 'monitoring') && (annualPilot || entry.key !== 'health_consensus')).map(entry => <button key={entry.key} type="button" className="btn btn-secondary btn-sm" onClick={() => handleModuleChange(entry.key,'records',[...(moduleData[entry.key]?.records || []),entry.key === 'health_consensus' ? { consensusId: crypto.randomUUID() } : {}])}>＋ {entry.def.name}</button>)}</div></details>}
          {patientMode && !annualPilot && <AnnualServiceRecommendations patient={patient} staffList={staffList} planId={plansByType[planType]?._id} pushedAt={pushedAt} canEdit={canEdit} toast={toast} />}
          {visibleModuleEntries.length === 0 && (
            <div style={{ background: '#fff', border: '1px solid #E0D9CE', borderRadius: 12, padding: '30px 20px', textAlign: 'center', color: '#8AA89C' }}>
              尚未生成适用方案。点击“AI生成方案”后，系统会依次筛查就医安排、体检完善、定期复查、疫苗接种和年度体检；无适用内容的板块不会展示。
            </div>
          )}
        </div>
      ) : (
        <div style={{ background: '#fff', borderRadius: 12, padding: '32px 20px', border: '1px solid #E0D9CE', textAlign: 'center', color: '#aaa', marginBottom: 20 }}>
          请先选择方案类型，然后填写对应板块内容
        </div>
      )}
      {annualPilot && pushedAt && canEdit && plansByType[planType] && <details style={{ marginTop: 14, fontSize: 13 }}><summary style={{ cursor: 'pointer', color: '#62776A' }}>其他操作</summary><button type="button" onClick={handleDelete} style={{ marginTop: 10, background: '#fff', color: '#DC2626', border: '1px solid #FCA5A5', padding: '8px 14px', borderRadius: 8, cursor: 'pointer', fontSize: 13 }}>删除方案</button></details>}
      </SecondaryPlanSection>}

      <div className="annual-plan-footer">
        {canEdit && !pushedAt && planType && <button type="button" className="btn btn-primary" disabled={saving} onClick={() => handleSave()}>{saving ? '保存中…' : '保存方案草稿'}</button>}
        {annualPilot && pushedAt && canEdit && <button type="button" className="btn btn-primary" onClick={saveCurrentPublishedItem}>暂存当前项</button>}
        {pushedAt && canEdit && plansByType[planType]?.hasUnpublishedRevision && <button type="button" className="btn btn-secondary" disabled={publishingRevision} onClick={publishRevision}>{publishingRevision ? '发布中…' : '发布本次修订'}</button>}
        <button className="btn btn-secondary" onClick={goBack}>返回方案列表</button>
      </div>
      {annualPilot && planType && <AnnualPlanPreview patientId={id} planId={currentPlanId} version={plansByType[planType]?.updatedAt} staffList={staffList} assignedNutritionist={patient?.assignedNutritionist} />}

{annualPilot && planType && <details style={{ marginBottom: 16, padding: '14px 16px', background: '#F5FAF7', border: '1px solid #CFE3D7', borderRadius: 12 }} aria-label="年度管理目标">
            <summary style={{ cursor: 'pointer', fontWeight: 700 }}>查看本年度管理目标</summary>
            {displayedGoals.length ? displayedGoals.map(row => <div key={row.id} style={{ display: 'grid', gridTemplateColumns: 'minmax(120px, 220px) 1fr', gap: 10, paddingTop: 9, marginTop: 9, borderTop: '1px solid #E2EDE6', fontSize: 13 }}>
              <b>{row.title}</b><span>{row.goal}</span>
            </div>) : <p style={{ margin: '8px 0 0', fontSize: 13, color: '#9A5B13' }}>{goalsRequired ? '尚无管理目标，请先确认需要纳入的年度事项。' : '本会员无需制定年度管理目标。'}</p>}
          </details>}

    </div>
    </MedicalResourcesContext.Provider>
    </StaffListContext.Provider>
    </AssistanceCatalog.Provider>
  )
}
