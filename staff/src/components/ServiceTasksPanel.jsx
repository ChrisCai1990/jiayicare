import { groupServiceTasks, isServiceActionable } from '../utils/workbenchReminder.mjs'
import React, { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { staffAPI } from '../api'
import { formatChineseDate, formatChineseDateTime } from '../utils/date'
import { isCheckupDesignStage } from '../utils/checkupTaskRouting'
import { useStaff } from '../App'
import AnnualDispatchCard from './AnnualDispatchCard'
import annualDispatch from '../../../shared/annualDispatch.cjs'
import { serviceTaskTitle } from '../utils/serviceTaskTitle.mjs'
import { isCustomerOrder, serviceTaskGroupKey } from '../utils/plannerOrderProgress.mjs'
import MedicalAssistClosureAction from './MedicalAssistClosureAction'
import annualNutrition from '../../../shared/annualNutrition.cjs'

const TASKS_PER_PAGE = 5

const checkupProgress = task => {
  if (task?.workflowKey !== 'checkup_appointment:supervise') return null
  const stage = task.formData?.currentStage || 'booking'
  const stages = {
    booking: { step: 2, label: '健管专员预约中', next: '完成预约后转交就医专员' },
    medical: { step: 3, label: '就医专员办理开单与检查预约', next: '检查后提醒客户上传报告和病历' },
    manager_review: { step: 4, label: '健管专员审核报告与病历', next: '生成后续随访计划并转健康顾问审核' },
    advisor_review: { step: 5, label: '健康顾问审核后续随访计划', next: '审核通过后由健康规划师确认结案' },
  }
  return stages[stage] || stages.booking
}

const medicationProxyProgress = task => {
  if (task?.workflowKey !== 'medical_proxy:supervise' || task?.formData?.medicationProxy !== true) return null
  const stage = task.formData?.currentStage || 'booking'
  const stages = {
    booking: { step: 1, label: '健管专员预约配药门诊', next: '预约完成后由健康规划师安排就医专员' },
    planner: { step: 2, label: '健康规划师安排配药执行人员', next: '确认后直接转给就医专员' },
    execute: { step: 3, label: '就医专员配药并上传交付资料', next: '资料齐全后由健康规划师确认结案' },
    resolution: { step: 4, label: '健管专员制定并落实异常解决方案', next: '落实替代渠道或退费结果后由健康规划师确认结案' },
    completed: { step: 4, label: '代配药服务已完成', next: '服务已闭环' },
  }
  return { ...(stages[stage] || stages.booking), total: 5, steps: ['预约', '人员分配', '配药执行', '异常解决', '完成'] }
}

const medicalEscortProgress = task => {
  if (task?.workflowKey !== 'medical_proxy:supervise' || task?.formData?.medicalEscort !== true) return null
  const stage = task.formData?.currentStage || 'planner'
  const assigned = task.formData?.assignmentMode === 'automatic'
  if (task.formData?.adHocConsultation === true) {
    const steps = ['人员分配', '现场加诊', '资料审核', '完成']
    const index = { planner: 1, execute: 2, post_visit_audit: 3, completed: 4 }[stage] || 1
    return { step: index, total: 4, steps, label: steps[index - 1], next: index === 2 ? '完成现场加诊后提交资料审核' : '按当前环节办理' }
  }
  const stages = {
    planner: { step: 1, label: '健康规划师分配就医专员', next: '分配后转健管专员预约' },
    booking: { step: 2, label: '健管专员预约陪同服务', next: '预约后直接转给已指定的就医专员' },
    execute: { step: 3, label: '就医专员执行陪同服务', next: '完成陪同并上传报告、病历等资料' },
    post_visit_audit: { step: 4, label: '健管专员审核归档资料', next: '审核归档后由健康规划师确认结案' },
    completed: { step: 5, label: '就医陪同服务已完成', next: '服务已闭环' },
  }
  return { ...(stages[stage] || stages.planner), total: 5, steps: ['人员分配', '预约', '陪同执行', '资料审核', '完成'], automaticAssignment: assigned }
}

export default function ServiceTasksPanel({ onTasksLoaded }) {
  const nav = useNavigate()
  const { staff } = useStaff()
  const [dispatchTask, setDispatchTask] = useState(null)
  const [initialAssignment, setInitialAssignment] = useState(null)
  const [managerOptions, setManagerOptions] = useState([])
  const [managerId, setManagerId] = useState('')
  const [assignmentError, setAssignmentError] = useState('')
  const [assignmentBusy, setAssignmentBusy] = useState(false)
  const [items, setItems] = useState([])
  const [loadError, setLoadError] = useState('')
  const [loading, setLoading] = useState(true)
  // 默认只看今天需要亲自处理的事项；任务堆积时不会再把未来计划、督办卡和
  // 等待上游的任务混在最前面。
  const [group, setGroup] = useState('actionable')
  const [timeGroup, setTimeGroup] = useState('all')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyItems, setHistoryItems] = useState([])
  const [historySelected, setHistorySelected] = useState('')
  const [historyLoading, setHistoryLoading] = useState(false)
  const refreshTasks = async () => {
    const response = await staffAPI.getServiceTasks({ status: 'active', includeFuture: '1', limit: 100 })
    const tasks = (response.data || []).filter(task => task.taskRole === 'supervisor' || task.serviceTracking?.status !== 'waiting')
    setLoadError('')
    setItems(tasks)
    onTasksLoaded?.(tasks)
  }

  const showHistory = async () => {
    if (historyOpen) { setHistoryOpen(false); return }
    setHistoryOpen(true)
    setHistoryLoading(true)
    try {
      const response = await staffAPI.getServiceTasks({ status: 'completed', includeFuture: '1', limit: 200 })
      setHistoryItems(response.data || [])
    } catch { setHistoryItems([]) }
    finally { setHistoryLoading(false) }
  }

  useEffect(() => {
    const refresh = () => staffAPI.getServiceTasks({ status: 'active', includeFuture: '1', limit: 100 })
      .then(r => {
        const tasks = (r.data || []).filter(task => task.taskRole === 'supervisor' || task.serviceTracking?.status !== 'waiting')
        setLoadError('')
        setItems(tasks)
        onTasksLoaded?.(tasks)
      })
      .catch(error => setLoadError(error.message || '服务待办加载失败，请刷新重试'))
      .finally(() => setLoading(false))
    refresh()
    const refreshIfVisible = () => { if (document.visibilityState === 'visible') refresh() }
    window.addEventListener('focus', refreshIfVisible)
    document.addEventListener('visibilitychange', refreshIfVisible)
    const timer = window.setInterval(refreshIfVisible, 15000)
    return () => {
      window.removeEventListener('focus', refreshIfVisible)
      document.removeEventListener('visibilitychange', refreshIfVisible)
      window.clearInterval(timer)
    }
  }, [])

  // Customer purchases have one progress card in the order section above.
  // Staff-originated services (including zero-price internal orders) stay here.
  const visibleItems = ['healthPlanner', 'healthManager'].includes(staff?.role)
    ? items.filter(task => !(task.sourceType === 'order' && isCustomerOrder(task.sourceOrderId, task)))
    : items
  const historyGroups = Object.values(historyItems
    .filter(task => !['healthPlanner', 'healthManager'].includes(staff?.role) || !(task.sourceType === 'order' && isCustomerOrder(task.sourceOrderId, task)))
    .reduce((result, task) => {
      const key = serviceTaskGroupKey(task)
      if (!result[key]) result[key] = { key, tasks: [], lastAt: task.completedAt || task.updatedAt }
      result[key].tasks.push(task)
      return result
    }, {})).sort((a, b) => new Date(b.lastAt || 0) - new Date(a.lastAt || 0))
  const planner = staff?.role === 'healthPlanner'
  const serviceGroups = groupServiceTasks(visibleItems).map(service => {
    if (!planner) return service
    const candidates = [service.task, ...service.tasks]
    const ownsStep = task => task.taskRole !== 'supervisor' || task.feedbackReview
      || ['medical_assist:closure', 'system:outpatient_initial_assignment'].includes(task.workflowKey)
    const own = candidates.find(task => ownsStep(task) && !task.isBlocked)
    const supervisor = candidates.find(task => !ownsStep(task))
    return { ...service, task: own || supervisor || service.task, superviseOnly: !own && !!supervisor }
  })
  const now = new Date()
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const tomorrowStart = new Date(todayStart); tomorrowStart.setDate(tomorrowStart.getDate() + 1)
  const weekEnd = new Date(todayStart); weekEnd.setDate(weekEnd.getDate() + 8)
  const monthEnd = new Date(todayStart); monthEnd.setDate(monthEnd.getDate() + 31)
  const bucketOf = value => {
    const date = new Date(value)
    if (date < todayStart) return 'overdue'
    if (date < tomorrowStart) return 'today'
    if (date < weekEnd) return 'week'
    if (date < monthEnd) return 'month'
    return 'later'
  }
  // 年度营养评估在方案发布时已经交到营养师手中；即使约在未来几天，首页也应看得到。
  const isActionableNow = service => isServiceActionable(service, now)
    || (staff?.role === 'nutritionist' && service.task.workflowKey === 'annual_nutrition_assessment')
  const actionableCount = serviceGroups.filter(isActionableNow).length
  const roleServices = planner ? serviceGroups.filter(service => service.superviseOnly === (group === 'supervisor'))
    : group === 'all' ? serviceGroups
    : group === 'actionable' ? serviceGroups.filter(isActionableNow)
      : serviceGroups.filter(service => service.task.taskRole === group)
  const visibleServices = roleServices
    .filter(service => timeGroup === 'all' || bucketOf(service.task.date) === timeGroup)
    .filter(service => {
      const query = search.trim().toLocaleLowerCase()
      if (!query) return true
      return service.tasks.some(task => [task.patientId?.name, task.patientId?.phone, task.theme,
        task.sourceOrderId?.serviceName, task.sourceOrderId?.orderNo, task.plannedContent]
        .some(value => String(value || '').toLocaleLowerCase().includes(query)))
    })
    .sort((a, b) => {
      const priority = service => {
        if(service.task.feedbackReview)return -1;
        const bucket = bucketOf(service.task.date)
        return bucket === 'overdue' ? 0 : bucket === 'today' ? 1 : bucket === 'week' ? 2 : bucket === 'month' ? 3 : 4
      }
      return priority(a) - priority(b) || new Date(a.task.date) - new Date(b.task.date)
    })
  const pageCount = Math.max(1, Math.ceil(visibleServices.length / TASKS_PER_PAGE))
  const currentPage = Math.min(page, pageCount)
  const pagedServices = visibleServices.slice((currentPage - 1) * TASKS_PER_PAGE, currentPage * TASKS_PER_PAGE)
  const executorCount = serviceGroups.filter(service => service.task.taskRole !== 'supervisor').length
  const supervisorCount = serviceGroups.filter(service => service.task.taskRole === 'supervisor').length

  const supervised = serviceGroups.filter(service => service.superviseOnly).length
  const tabs = planner
    ? [['actionable', '我办理的任务', serviceGroups.length - supervised], ['supervisor', '我督办的服务', supervised]]
    : [['actionable', '当前待办', actionableCount], ['executor', '待执行', executorCount], ['supervisor', '待督办', supervisorCount], ['all', '全部', serviceGroups.length]]

  const openTask = async (task) => {
    if (task.workflowKey === 'system:outpatient_initial_assignment') {
      setInitialAssignment(task)
      setManagerId('')
      setAssignmentError('')
      try {
        const response = await staffAPI.getStaffList({ roles: 'healthManager', pageSize: 500 })
        setManagerOptions((response.data || []).filter(person => person.role === 'healthManager' && person.staffStatus !== 'inactive'))
      } catch (error) { setAssignmentError(error.message || '健管专员列表加载失败') }
      return
    }
    if (task.workflowKey === 'medical_assist:closure') return
    if (String(task.workflowKey || '').startsWith('rehab:') || task.sourceOrderId?.serviceWorkflowSnapshot?.key === 'rehab') {
      nav(`/patients/${task.patientId?._id || task.patientId}?tab=plans&serviceView=rehab`)
      return
    }
    if (task.taskRole === 'supervisor' && task.workflowKey === 'medical_proxy:supervise'
      && /专家约诊/.test(task.theme || '')) {
      nav(`/patients/${task.patientId?._id || task.patientId}?tab=followups`, { state: { openFollowUp: task } })
      return
    }
    if (task.feedbackReview) { setDispatchTask(task); return }
    if (annualDispatch.dedicated(task)) { setDispatchTask(task); return }
    if (task.sourceType === 'report_followup' && task.workflowKey === 'report_followup:advisor_review') {
      nav(`/patients/${task.patientId?._id}/report-followup?reviewDraftId=${task.sourceId}`)
      return
    }
    if (task.sourceType === 'professional_assessment' && task.workflowKey === 'professional_assessment:advisor_review') {
      nav(`/patients/${task.patientId?._id}/annual-health#professional-assessments`)
      return
    }
    if (task.sourceType === 'professional_assessment' && task.workflowKey === 'professional_assessment:professional_review') {
      nav(`/patients/${task.patientId?._id}?tab=referrals`)
      return
    }
    const sourcePlan = task.sourceHealthPlanId
    const sourcePlanId = sourcePlan?._id || sourcePlan
    if (task.workflowKey === 'system:outpatient_report_audit') {
      const reportId = task.formData?.reportIds?.[0]
      nav(`/patients/${task.patientId?._id}?tab=reports${reportId ? `&reportId=${reportId}` : ''}`)
      return
    }
    const checkupText = `${sourcePlan?.title || ''} ${sourcePlan?.content?.templateName || ''}`
    const isCheckupPlanningTask = task.taskRole !== 'supervisor'
      && isCheckupDesignStage(task)
      && task.assignedTo?.role === 'familyDoctor'
      && sourcePlanId
      && (sourcePlan?.content?.serviceDomain === 'annual_checkup'
        || sourcePlan?.content?.templateSnapshot?.serviceDomain === 'annual_checkup'
        || /体检/.test(checkupText))

    if (isCheckupPlanningTask) {
      // 客户确认后，后端会立即完成健康顾问任务。页面若尚未来得及刷新，旧卡片仍可能
      // 被点击；先重新读取有效任务，避免再次打开生成弹窗并制造一份重复草稿。
      try {
        const response = await staffAPI.getServiceTasks({ status: 'active', includeFuture: '1', limit: 100 })
        const activeItems = response.data || []
        setItems(activeItems)
        if (!activeItems.some(item => String(item._id) === String(task._id))) {
          nav(`/patients/${task.patientId?._id}?tab=plans&serviceView=checkup`)
          return
        }
      } catch {}
      nav(`/patients/${task.patientId?._id}?tab=plans&serviceView=checkup`, {
        state: { openAiCheckupDesign: true },
      })
      return
    }
    if (annualNutrition.isTask(task) && ['nutritionist', 'superadmin'].includes(staff?.role)) {
      nav(`/patients/${task.patientId?._id || task.patientId}?tab=records&recordView=lifestyle&interviewTaskId=${task._id}`)
      return
    }
    nav(`/patients/${task.patientId?._id}?tab=followups`, { state: { openFollowUp: task } })
  }

  if (!loading && !loadError && !serviceGroups.length && !historyOpen) return <section id="service-tasks-panel" className="workbench-compact"><span>{planner ? '服务流程' : '服务流程任务（执行/督办）'} · 暂无待办</span>{staff?.role !== 'healthManager' && <button type="button" className="btn btn-secondary btn-sm" onClick={showHistory}>查看已处理</button>}</section>

  return (
    <div id="service-tasks-panel" className="card" style={{ marginBottom: 20, border: '1.5px solid #1E6B5035' }}>
      <div className="card-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ minWidth: 0 }}>
          <div className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span>{planner ? '服务流程' : '服务流程任务（执行/督办）'}</span>
            <span style={{ fontSize: 12, color: '#fff', background: '#1E6B50', padding: '2px 8px', borderRadius: 99 }}>{serviceGroups.length}</span>
          </div>
          {!planner && <div style={{ marginTop: 3, fontSize: 12, color: '#667085' }}>已进入服务流程的岗位任务；与下方 AI 审核任务不是同一项。</div>}
        </div>
        {staff?.role !== 'healthManager' && <button type="button" className="btn btn-secondary btn-sm" onClick={showHistory}>{historyOpen ? '收起已处理' : '查看已处理'}</button>}
      </div>
      {loading && <div role="status" style={{ padding: 16 }}>正在加载服务任务…</div>}
      {loadError && <div role="alert" style={{ padding: '10px 20px', color: '#B42318' }}>{loadError}；当前列表可能不是最新结果。</div>}
      <div style={{ padding: '10px 20px 2px' }}>
        <input type="search" className="form-input" aria-label="搜索服务任务" placeholder="搜索客户姓名、手机号、服务名称或任务" value={search}
          onChange={event => { setSearch(event.target.value); setPage(1) }} />
      </div>
      <div style={{ display: 'flex', gap: 8, padding: '10px 20px 6px', borderTop: '1px solid #F3EFE8' }}>
        {tabs.map(([key, label, count]) => (planner || key === 'actionable' || count > 0) && (
          <button key={key} onClick={() => { setGroup(key); setTimeGroup('all'); setPage(1) }} style={{ border: group === key ? '1px solid #1E6B50' : '1px solid #DDD7CD', background: group === key ? '#EAF5F0' : '#fff', color: group === key ? '#1E6B50' : '#5F6B65', borderRadius: 16, padding: '5px 12px', cursor: 'pointer', fontSize: 12 }}>{label} {count}</button>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 8, padding: '4px 20px 8px', flexWrap: 'wrap' }}>
        {[['all', '全部计划'], ['today', '今日'], ['week', '未来7天'], ['month', '未来30天'], ['later', '30天以后'], ['overdue', '已逾期']].map(([key, label]) => {
          const count = key === 'all' ? roleServices.length : roleServices.filter(service => bucketOf(service.task.date) === key).length
          return <button key={key} onClick={() => { setTimeGroup(key); setPage(1) }} style={{ border: timeGroup === key ? '1px solid #1E6B50' : '1px solid #DDD7CD', background: timeGroup === key ? '#EAF5F0' : '#fff', color: timeGroup === key ? '#1E6B50' : '#5F6B65', borderRadius: 16, padding: '5px 12px', cursor: 'pointer', fontSize: 12 }}>{label} {count}</button>
        })}
      </div>
      <div className="card-body" style={{ padding: '8px 20px' }}>
        {!loading && !loadError && !pagedServices.length && <div style={{ padding: '12px 0', color: '#667085', fontSize: 13 }}>没有找到匹配的服务任务</div>}
        {pagedServices.map((service, index) => {
          const task = service.task
          const isFuture = task.date && new Date(task.date).getTime() > Date.now()
          const isWaitingPrevious = !!task.isBlocked
          const dueBucket = bucketOf(task.date)
          const isDueNow = !isWaitingPrevious && task.taskRole === 'executor' && ['overdue', 'today'].includes(dueBucket)
          const progress = task.taskRole === 'supervisor' ? null : checkupProgress(task) || medicationProxyProgress(task) || medicalEscortProgress(task)
          const isOutpatientEscortProgress = isWaitingPrevious && task.taskRole === 'supervisor' && /门诊一站式.*检查及专家门诊陪诊与归档/.test(task.theme || '')
          const isOutpatientReportAuditWait = isWaitingPrevious && task.taskRole === 'executor' && /门诊一站式.*查看陪诊资料并制定随访计划/.test(task.theme || '')
          const isReadOnlyExpertSupervision = task.taskRole === 'supervisor' && task.workflowKey === 'medical_proxy:supervise' && /专家约诊/.test(task.theme || '')
          return (
          <div key={task._id}
            onClick={() => openTask(task)}
            title={isReadOnlyExpertSupervision ? '查看专家约诊的订单、执行记录与结案状态' : isOutpatientReportAuditWait ? '等待健管专员审核本次门诊病历和检验检查单' : isOutpatientEscortProgress ? '当前已进入陪诊及资料闭环阶段' : isWaitingPrevious ? '上一环节完成后即可办理' : ''}
            style={{ display: 'flex', gap: 12, alignItems: 'center', padding: '10px 8px', cursor: isWaitingPrevious && !isReadOnlyExpertSupervision ? 'default' : 'pointer', opacity: isWaitingPrevious ? 0.78 : 1, borderBottom: index < pagedServices.length - 1 ? '1px solid #f0ede8' : 'none', borderRadius: 8, background: isDueNow ? '#FFF9EB' : 'transparent' }}>
            <span style={{ fontSize: 18 }}>{isWaitingPrevious ? '⏳' : task.taskRole === 'supervisor' ? '🔎' : '✅'}</span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontSize: 13, color: '#1A2B24' }}>
                {serviceTaskTitle(task)}
                {task.workflowKey === 'medical_assist:closure' && <span style={{ marginLeft: 8, fontSize: 11, color: '#8A6A20', background: '#FFF4D6', padding: '2px 6px', borderRadius: 8 }}>待确认结案</span>}
                {task.feedbackReview&&<span style={{marginLeft:8,fontSize:11,color:'#1E6B50',background:'#EAF5F0',padding:'2px 6px',borderRadius:8}}>客户已反馈 · 待你核实</span>}
                {isReadOnlyExpertSupervision && <span style={{ marginLeft: 8, fontSize: 11, color: '#1E6B50', background: '#EAF5F0', padding: '2px 6px', borderRadius: 8 }}>只读督办</span>}
                {progress && <span style={{ marginLeft: 8, fontSize: 11, color: '#1E6B50', background: '#EAF5F0', padding: '2px 6px', borderRadius: 8 }}>进度 {progress.step}/{progress.total || 5}</span>}
                {service.totalSteps > 1 && <span style={{ marginLeft: 8, fontSize: 11, color: '#1E6B50', background: '#EAF5F0', padding: '2px 6px', borderRadius: 8 }}>当前环节 · 共{service.totalSteps}环节</span>}
                {isWaitingPrevious
                  ? <span style={{ marginLeft: 8, fontSize: 11, color: isOutpatientEscortProgress ? '#1E6B50' : '#667085', background: isOutpatientEscortProgress ? '#EAF5F0' : '#F2F4F7', padding: '2px 6px', borderRadius: 8 }}>{isOutpatientReportAuditWait ? '等待资料审核' : isOutpatientEscortProgress ? '陪诊及资料闭环进行中' : '等待上一环节'}</span>
                  : isDueNow ? <span style={{ marginLeft: 8, fontSize: 11, color: dueBucket === 'overdue' ? '#B42318' : '#8A6A20', background: dueBucket === 'overdue' ? '#FEF3F2' : '#FFF4D6', padding: '2px 6px', borderRadius: 8 }}>{dueBucket === 'overdue' ? '已逾期，优先处理' : '今天办理'}</span>
                  : isFuture && <span style={{ marginLeft: 8, fontSize: 11, color: '#8A6A20', background: '#FFF4D6', padding: '2px 6px', borderRadius: 8 }}>待开始</span>}
              </div>
              <div style={{ fontSize: 12, color: '#8AA89C', marginTop: 2 }}>
                {task.patientId?.name || '未知'}{isOutpatientReportAuditWait ? ' · 等待健管专员审核病历与检验检查单' : isWaitingPrevious && task.dependsOnTaskId?.assignedTo?.name ? ` · 当前执行：${task.dependsOnTaskId.assignedTo.name}` : task.assignedTo?.name ? ` · ${planner ? (service.superviseOnly ? '督办人' : '办理人') : '负责人'}：${task.assignedTo.name}` : ''}
              </div>
              {task.taskRole === 'supervisor' && <div style={{ fontSize: 12, color: '#52685D', marginTop: 5 }}>
                <div>已生成执行任务：完成 {task.supervisionProgress?.completed ?? 0} / {task.supervisionProgress?.total ?? 0}（非服务完成率）</div>
                {(task.supervisionProgress?.current || []).map(row => <div key={row.id}>当前环节：<b>{row.label}</b> · 处理人：{row.assignee}{row.blocked ? ' · 等待解锁' : ''}</div>)}
                <div>{task.supervisionProgress?.message || '进度待核对，未推断服务已完成'}</div>
                {isReadOnlyExpertSupervision && <button type="button" className="btn btn-secondary btn-sm" style={{ marginTop: 7 }} onClick={event => { event.stopPropagation(); openTask(task) }}>查看服务记录与结案状态</button>}
              </div>}
              <MedicalAssistClosureAction task={task} onConfirmed={refreshTasks} />
              {task.feedbackReview&&<div style={{marginTop:8,padding:10,borderRadius:8,background:'#EAF5F0',color:'#274838',fontSize:12}}><div style={{fontWeight:600,marginBottom:6}}>客户提交：{formatChineseDateTime(task.feedbackReview.submittedAt)||'时间未记录'}</div><div>{task.feedbackReview.label}</div>{task.feedbackReview.note&&<div style={{whiteSpace:'pre-wrap',marginTop:4}}>补充：{task.feedbackReview.note}</div>}<button type="button" className="btn btn-primary btn-sm" style={{marginTop:8}} onClick={e=>{e.stopPropagation();openTask(task)}}>查看反馈并核实</button></div>}
              {progress && <div style={{ fontSize: 12, color: '#52685D', marginTop: 3 }}>当前阶段：<b>{progress.label}</b>　下一步：{progress.next}</div>}
              {progress?.steps && <div style={{ marginTop: 7, maxWidth: 680 }}>
                <div style={{ height: 7, borderRadius: 99, background: '#E3ECE7', overflow: 'hidden' }}>
                  <div style={{ width: `${Math.max(0, Math.min(100, ((progress.step - 1) / Math.max(1, progress.total - 1)) * 100))}%`, height: '100%', borderRadius: 99, background: '#1E6B50', transition: 'width .2s ease' }} />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: `repeat(${progress.steps.length}, minmax(0, 1fr))`, gap: 4, marginTop: 4 }}>
                  {progress.steps.map((label, stepIndex) => <span key={label} style={{ fontSize: 10, color: stepIndex + 1 <= progress.step ? '#1E6B50' : '#9AA9A2', textAlign: stepIndex === 0 ? 'left' : stepIndex === progress.steps.length - 1 ? 'right' : 'center', fontWeight: stepIndex + 1 === progress.step ? 700 : 400 }}>{label}</span>)}
                </div>
              </div>}
              <div style={{ fontSize: 11, color: '#9AA9A2', marginTop: 2 }}>创建：{new Date(task.createdAt).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })}</div>
            </div>
            {!isWaitingPrevious && <span style={{ fontSize: 11, color: '#8AA89C' }}>{service.superviseOnly ? '督办日期' : '计划执行'}：{formatChineseDate(task.date, false)}</span>}
          </div>
          )
        })}
      </div>
      {pageCount > 1 && <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8, padding: '4px 20px 14px', borderTop: '1px solid #F3EFE8' }}>
        <span style={{ fontSize: 12, color: '#667085' }}>第 {currentPage} / {pageCount} 页</span>
        <button type="button" aria-label="上一页" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)} style={{ border: '1px solid #DDD7CD', background: '#fff', color: '#1E6B50', borderRadius: 6, padding: '3px 9px', cursor: currentPage === 1 ? 'not-allowed' : 'pointer', opacity: currentPage === 1 ? 0.45 : 1 }}>上一页</button>
        <button type="button" aria-label="下一页" disabled={currentPage === pageCount} onClick={() => setPage(currentPage + 1)} style={{ border: '1px solid #DDD7CD', background: '#fff', color: '#1E6B50', borderRadius: 6, padding: '3px 9px', cursor: currentPage === pageCount ? 'not-allowed' : 'pointer', opacity: currentPage === pageCount ? 0.45 : 1 }}>下一页</button>
      </div>}
      {historyOpen && <div style={{ borderTop: '1px solid #E3ECE7', padding: '12px 20px 18px' }}>
        <div style={{ fontWeight: 600, marginBottom: 8 }}>过往已处理服务（只读）</div>
        {historyLoading ? <div>正在加载…</div> : !historyGroups.length ? <div style={{ color: '#667085' }}>暂无已处理记录</div> : historyGroups.map(service => <div key={service.key} style={{ borderBottom: '1px solid #F0EDE8', padding: '9px 0' }}>
          <button type="button" onClick={() => setHistorySelected(historySelected === service.key ? '' : service.key)} style={{ border: 0, background: 'transparent', color: '#1E6B50', cursor: 'pointer', textAlign: 'left', fontWeight: 600 }}>
            {service.tasks[0]?.patientId?.name || '未知客户'} · {serviceTaskTitle(service.tasks[0])} · 已处理 {service.tasks.length} 项 · {service.lastAt ? new Date(service.lastAt).toLocaleDateString('zh-CN') : '日期待核对'} {historySelected === service.key ? '收起' : '查看'}
          </button>
          {historySelected === service.key && <div style={{ padding: '8px 12px', color: '#52685D', lineHeight: 1.7 }}>
            {service.tasks.map(task => <div key={task._id} style={{ marginBottom: 10 }}><b>{serviceTaskTitle(task)}</b> · {task.completedAt ? new Date(task.completedAt).toLocaleString('zh-CN') : '已处理'}<div style={{ whiteSpace: 'pre-wrap' }}>{task.executedContent || task.content || task.plannedContent || '无补充记录'}</div></div>)}
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => nav(`/patients/${service.tasks[0]?.patientId?._id}?tab=followups`)}>查看客户服务档案</button>
          </div>}
        </div>)}
      </div>}
      {dispatchTask && <div className="modal-overlay"><div className="modal" style={{ maxWidth: 780 }}>
        <div className="modal-header"><h3>{dispatchTask.feedbackReview ? '核实客户就医反馈' : dispatchTask.formData?.careFlowMode==='reminder' ? '就医提醒 · 资料与随访审核' : dispatchTask.careFlowId ? '就医协助 · 当前事项' : annualDispatch.isExecution(dispatchTask) ? '就医协助 · 办理记录' : '就医协助 · 派单安排'}</h3><button className="modal-close" onClick={() => setDispatchTask(null)}>×</button></div>
        <div className="modal-body"><AnnualDispatchCard key={dispatchTask._id} task={dispatchTask} staff={staff} onLinked={updated => { setDispatchTask(updated); staffAPI.getServiceTasks({ status: 'active', includeFuture: '1', limit: 100 }).then(r => setItems(r.data || [])) }} /></div>
        <div className="modal-footer"><button className="btn btn-secondary" onClick={() => setDispatchTask(null)}>返回工作台</button></div>
      </div></div>}
      {initialAssignment && <div className="modal-overlay"><div className="modal" style={{ maxWidth: 520 }}>
        <div className="modal-header"><h3>接收门诊一站式服务并分配负责人</h3><button className="modal-close" onClick={() => setInitialAssignment(null)}>×</button></div>
        <div className="modal-body" style={{ display: 'grid', gap: 12 }}>
          <div>健康顾问已提交{initialAssignment.patientId?.name || '客户'}的服务方案。请指定本次“资料收集与核对”的健管专员，确认后任务进入该专员工作台。</div>
          <label className="form-group"><span className="form-label">资料收集负责人 *</span><select className="form-input" value={managerId} onChange={event => setManagerId(event.target.value)}><option value="">请选择健管专员</option>{managerOptions.map(person => <option key={person._id} value={person._id}>{person.name}</option>)}</select></label>
          {assignmentError && <div role="alert" style={{ color: '#B42318' }}>{assignmentError}</div>}
        </div>
        <div className="modal-footer"><button className="btn btn-secondary" onClick={() => setInitialAssignment(null)}>取消</button><button className="btn btn-primary" disabled={!managerId || assignmentBusy} onClick={async () => {
          const planId = initialAssignment.sourceHealthPlanId?._id || initialAssignment.sourceHealthPlanId
          setAssignmentBusy(true); setAssignmentError('')
          try { await staffAPI.assignOutpatientInitialManager(planId, managerId); await refreshTasks(); setInitialAssignment(null) }
          catch (error) { setAssignmentError(error.message || '分配失败，请刷新后重试') }
          finally { setAssignmentBusy(false) }
        }}>{assignmentBusy ? '分配中…' : '确认分配'}</button></div>
      </div></div>}
    </div>
  )
}
