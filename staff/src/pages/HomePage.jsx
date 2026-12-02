import TravelActivitySummary from '../components/TravelActivitySummary'
import { useEntryView } from '../../../shared/useEntryView'
import { groupPurchasedItems } from '../../../shared/groupPurchasedItems.cjs'
import ExpertConsultationTasksPanel from '../components/ExpertConsultationTasksPanel'
import { isServiceActionable } from '../utils/workbenchReminder.mjs'
import { HospitalMailInbox } from '../components/HospitalMail'
import CheckupProgressPanel from '../components/CheckupProgressPanel'
import GeoReviewPanel, { canShowGeoReview } from '../components/GeoReviewPanel'
import useWorkbenchResource from '../hooks/useWorkbenchResource'
import { getToken } from '../api'
import { loadFollowUpPages } from '../utils/loadFollowUpPages.mjs'
import { useWorkbenchReminder } from '../components/WorkbenchReminder'
import ConsultationTodosPanel from '../components/ConsultationTodosPanel'
import ServiceNeedsPanel from '../components/ServiceNeedsPanel'
import { hasModulePermission } from '../modulePermission'
import OrderShipmentsPanel from '../components/OrderShipmentsPanel'
import InventoryDispatchPanel from '../components/InventoryDispatchPanel'
import orderShipping from '../../../shared/orderShipping.cjs'
import { useNotificationSummary } from '../components/NotificationSummary'
import React, { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { staffAPI } from '../api'
import { useStaff } from '../App'
import AiTodosPanel from '../components/AiTodosPanel'
import ClinicalStandardReviewPanel from '../components/ClinicalStandardReviewPanel'
import SymptomTodosPanel from '../components/SymptomTodosPanel'
import FollowUpsPanel from '../components/FollowUpsPanel'
import ServiceTasksPanel from '../components/ServiceTasksPanel'
import MedicalAssistClosureAction from '../components/MedicalAssistClosureAction'
import ServiceSupervisionPanel from '../components/ServiceSupervisionPanel'
import MedicalAssistProgressPanel from '../components/MedicalAssistProgressPanel'
import NutritionAssessmentPanel from '../components/NutritionAssessmentPanel'
import MonthlyReviewWorkbench from '../components/MonthlyReviewWorkbench'
import Pagination from '../components/Pagination'
import { decisionReferralProgress, isCustomerOrder, plannerOrderRows } from '../utils/plannerOrderProgress.mjs'
import { serviceTaskTitle } from '../utils/serviceTaskTitle.mjs'
import { planningAdviceFromTask, hasPlanningAdvice } from '../utils/medicalPlanningAdvice'

const ISSUED_STATUS = { planned: '待执行', in_progress: '进行中', missed: '待跟进', completed: '已完成', cancelled: '已取消', pending: '待接收', accepted: '已接收', rejected: '已退回' }
function issuedSummary(items) {
  if (!items?.length) return ''
  const completed = items.filter(item => item.status === 'completed').length
  const closed = items.filter(item => ['cancelled', 'rejected'].includes(item.status)).length
  return [`未完成 ${items.length - completed - closed}`, `已完成 ${completed}`, ...(closed ? [`已取消或退回 ${closed}`] : [])].join(' · ')
}
function issuedStatusLabel(item) {
  if (item.kind === 'serviceNeeds') {
    return { completed: '跟进已完成', in_progress: '跟进中', pending: '待联系' }[item.status] || item.status
  }
  return ISSUED_STATUS[item.status] || item.status
}

const issuedTime = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const scheduledDate = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'numeric', day: 'numeric' })
const ORDERS_PER_PAGE = 5
const WORKBENCH_ROLES = new Set(['familyDoctor', 'healthPlanner', 'healthManager', 'nutritionist', 'medicalAssistant', 'psychologist', 'rehabSpecialist', 'tcmDoctor', 'specialist', 'superadmin'])
const ORDER_PROGRESS_ROLES = new Set(['familyDoctor', 'healthPlanner', 'healthManager', 'medicalAssistant', 'superadmin'])
const SERVICE_PROGRESS_ROLES = new Set(['familyDoctor'])

const DISEASE_COLOR = {
  '高血压': '#e74c3c', '糖尿病': '#e67e22', '高血脂': '#f39c12',
  '冠心病': '#c0392b', '慢阻肺': '#8e44ad', '骨质疏松': '#27ae60',
}

const officialWebsite = 'https://www.jiaycare.com/'

function WebsiteShare() {
  const [message, setMessage] = useState('')

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(officialWebsite)
      setMessage('官网链接已复制，可以粘贴给对方。')
    } catch {
      setMessage('请长按或右键官网网址，复制链接。')
    }
  }

  async function shareLink() {
    setMessage('')
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: '嘉医汇｜个人、家庭与企业健康管理', url: officialWebsite })
        return
      } catch (error) {
        if (error.name === 'AbortError') return
      }
    }
    await copyLink()
  }

  return (
    <section className="card" aria-label="官网分享" style={{ padding: '12px 16px', marginBottom: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <strong>嘉医汇官网</strong>
        <a href={officialWebsite} target="_blank" rel="noopener noreferrer">www.jiaycare.com</a>
        <button type="button" className="btn btn-secondary btn-sm" onClick={shareLink}>分享官网</button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={copyLink}>复制网址</button>
      </div>
      <span role="status">{message}</span>
    </section>
  )
}

export default function HomePage() {
  const { staff } = useStaff()
  const nav = useNavigate()
  const location = useLocation()
  const [reports, setReports] = useState(null)
  const [loading, setLoading] = useState(true)
  const notification = useNotificationSummary()
  const [registrationError, setRegistrationError] = useState('')
  async function completeRegistration(id) {
    setRegistrationError('')
    try { await staffAPI.completeRegistrationTask(id) }
    catch (err) { setRegistrationError(err.message || '处理失败，请重试') }
    finally { window.dispatchEvent(new Event('notif-refresh')) }
  }
  const workbenchReminder = useWorkbenchReminder()
  const issuedTasks = useWorkbenchResource(async () => (await staffAPI.getTodayIssuedTasks()).data, getToken(), null)
  const [issuedOpen, setIssuedOpen] = useEntryView('issuedOpen', false)
  const unreadMsgCount = notification.count ?? '—'
  const notificationSummary = notification.data?.summary || {}
  const notificationLandingTab = notificationSummary.serviceNeedsCount > 0 ? 'serviceNeeds' : notificationSummary.metabolicHelpCount > 0 ? 'pilotHelp'
    : notificationSummary.unreadMessageCount > 0 ? 'userMsgs'
      : notificationSummary.pendingReferralCount > 0 ? 'referrals'
        : notificationSummary.unreadRepliedCount > 0 ? 'sent' : 'referrals'
  const [checkinRecords, setCheckinRecords] = useState([])
  const expiringPatients = notification.data?.expiringPatients || []
  const ordersResource = useWorkbenchResource(async () => {
    const [pending, completed, supervision] = await Promise.all([
      loadFollowUpPages(staffAPI.getFollowUps, { status: 'active', sourceType: 'order', scope: 'assigned', includeFuture: '1' }),
      loadFollowUpPages(staffAPI.getFollowUps, { status: 'completed', sourceType: 'order', scope: 'assigned' }),
      staff?.role === 'familyDoctor' ? staffAPI.getServiceSupervision({ includeCompleted: '1' }) : Promise.resolve({ data: { completed: [] } }),
    ])
    return { pending, completed, completedServices: supervision.data?.completed || [] }
  }, getToken(), { pending: [], completed: [], completedServices: [] })
  const pendingOrders = ordersResource.data.pending
  const completedOrders = ordersResource.data.completed
  const [orderHistoryOpen, setOrderHistoryOpen] = useState(false)
  const [orderStatusFilter, setOrderStatusFilter] = useState('pending')
  const [orderPage, setOrderPage] = useState(1)
  const [orderHistoryPage, setOrderHistoryPage] = useState(1)
  const [serviceTasks, setServiceTasks] = useState([])
  const [advisorArea, setAdvisorArea] = useEntryView('advisorArea', 'todo')
  const requestedTodo = new URLSearchParams(location.search).get('todo')
  const initialTodo = ['all', 'followup', 'service', 'expert'].includes(requestedTodo) ? requestedTodo : 'all'
  const [advisorTodoView, setAdvisorTodoView] = useEntryView('advisorTodoView', initialTodo)
  const [roleTodoView, setRoleTodoView] = useEntryView('roleTodoView', initialTodo)
  const [geoCount, setGeoCount] = useState('加载中')
  const [advisorProgressView, setAdvisorProgressView] = useEntryView('advisorProgressView', 'overview')


  useEffect(() => { if (advisorArea === 'todo') { setOrderStatusFilter('pending'); setOrderPage(1) } }, [advisorArea])

  useEffect(() => {
    staffAPI.getReports2()
      .then(r => setReports(r.data))
      .catch(console.error)
      .finally(() => setLoading(false))

    staffAPI.getCheckinOverview({})
      .then(r => setCheckinRecords(r.data || []))
      .catch(() => {})

  }, [])

  if (loading) return <div className="page-loading">加载中...</div>

  const today = new Date().toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' })
  const allOrderRows = plannerOrderRows(pendingOrders, serviceTasks)
  const advisorTasksOnly = staff?.role === 'familyDoctor' && advisorArea === 'todo'
  const actionableRows = advisorTasksOnly ? allOrderRows.filter(row => row.pending || (row.action && isServiceActionable({ task: row.action })) || (row.supervisor && isServiceActionable({ task: row.supervisor }))) : allOrderRows
  const getRowOrder = row => (row.supervisor || row.task || row.pending)?.sourceOrderId
  const orderRows = groupPurchasedItems(actionableRows, getRowOrder)
  const completedServiceOrders = (ordersResource.data.completedServices || []).filter(item => item.key?.startsWith('order:'))
  const orderHistoryRows = staff?.role === 'healthManager' ? [] : [...new Map(completedOrders
    .filter(item => isCustomerOrder(item.sourceOrderId, item))
    .sort((a, b) => new Date(b.completedAt || 0) - new Date(a.completedAt || 0))
    .map(item => [String(item.sourceOrderId?._id || item._id), item])).values()]
  const orderPageCount = Math.max(1, Math.ceil(orderRows.length / ORDERS_PER_PAGE))
  const currentOrderPage = Math.min(orderPage, orderPageCount)
  const visibleOrderRows = orderRows.slice((currentOrderPage - 1) * ORDERS_PER_PAGE, currentOrderPage * ORDERS_PER_PAGE)
  const completedServiceOrderPageCount = Math.max(1, Math.ceil(completedServiceOrders.length / ORDERS_PER_PAGE))
  const visibleCompletedServiceOrders = completedServiceOrders.slice((Math.min(orderPage, completedServiceOrderPageCount) - 1) * ORDERS_PER_PAGE, Math.min(orderPage, completedServiceOrderPageCount) * ORDERS_PER_PAGE)
  const orderHistoryPageCount = Math.max(1, Math.ceil(orderHistoryRows.length / ORDERS_PER_PAGE))
  const currentOrderHistoryPage = Math.min(orderHistoryPage, orderHistoryPageCount)
  const visibleOrderHistoryRows = orderHistoryRows.slice((currentOrderHistoryPage - 1) * ORDERS_PER_PAGE, currentOrderHistoryPage * ORDERS_PER_PAGE)
  const isAdvisor = staff?.role === 'familyDoctor'
  const hasWorkbenchNav = WORKBENCH_ROLES.has(staff?.role)
  const selectedTodoView = isAdvisor ? advisorTodoView : roleTodoView
  const showWorkbenchView = (area, view) => !hasWorkbenchNav || (advisorArea === area && (!view || (area === 'todo' ? selectedTodoView === 'all' || selectedTodoView === view : advisorProgressView === view || !isAdvisor && advisorProgressView === 'overview')))
  const progressTabs = isAdvisor
    ? [['overview', '全部进度'], ['orders', '订单预约'], ['medical', '就医协助'], ['checkup', '体检方案']]
    : []

  return (
    <div className="page">
      {/* 问候语 */}
      <div className="page-header" style={{ marginBottom: 24 }}>
        <div>
          <h1 className="page-title">你好，{staff?.name} {staff?.roleLabel && `· ${staff.roleLabel}`}</h1>
          <p className="page-subtitle">{today}</p>
        </div>
        <button className="btn btn-primary" onClick={() => nav('/patients/new')}>
          ＋ 新增会员
        </button>
      </div>

      <WebsiteShare />
      {staff?.role === 'healthPlanner' && <HospitalMailInbox />}
      {workbenchReminder.error && <div role="alert" className="workbench-reminder-error">部分待办未能刷新{workbenchReminder.failedSources?.length ? `（${workbenchReminder.failedSources.join('、')}）` : ''}，已保留上次结果。<button className="btn btn-secondary btn-sm" onClick={workbenchReminder.refresh}>刷新待办</button></div>}
      {/* 数据卡片 */}
      <div className="stats-grid home-stats">
        <StatCard icon="📞" label="今日随访" value={reports?.today ? <FollowUpStatValue {...reports.today} /> : '-'} color="#0077B6" compact />
        <StatCard icon="📅" label="本月随访" value={reports?.month ? <FollowUpStatValue {...reports.month} /> : '-'} color="#22A06B" compact />
        <StatCard icon="⏰" label="逾期随访" value={reports?.overdue ?? '-'} color="#DC3545" />
        <StatCard icon="📥" label="今日新增任务" detail={issuedSummary(issuedTasks.data?.items)} value={issuedTasks.data?.items.length ?? '—'} color="#1E6B50" expanded={issuedOpen} onClick={() => setIssuedOpen(open => !open)} />
        <StatCard icon="✅" label="今日健康监测" value={checkinRecords.length} color="#D97706" onClick={() => nav('/daily-checkin')} />
        <StatCard icon="🔔" label="消息通知" value={unreadMsgCount} color="#DC3545" onClick={() => nav('/notifications', { state: { tab: notificationLandingTab } })} />
        {notification.error && <span role="alert" style={{ color: '#B42318', fontSize: 12 }}>通知更新失败，显示上次结果 <button onClick={() => window.dispatchEvent(new Event('notif-refresh'))}>重试</button></span>}
      </div>

      {issuedOpen && <section className="card issued-tasks" aria-label="今日新任务">
        <div className="card-header"><strong>今日新增任务</strong><button className="btn btn-secondary btn-sm" onClick={() => setIssuedOpen(false)}>收起</button></div>
        <div className="card-body">
          {issuedTasks.loading && <p role="status">正在加载今日下达的任务…</p>}
          {issuedTasks.error && <p role="alert">新任务刷新失败 <button className="btn btn-secondary btn-sm" onClick={issuedTasks.refresh}>重试</button></p>}
          {issuedTasks.data?.items.length === 0 && !issuedTasks.error && <p>今天还没有下达给你的新任务。</p>}
          {issuedTasks.data?.items.map(item => <article key={item.kind + item.id}>
            <div className="issued-task-title"><strong>{item.patient && item.patient + ' · '}{item.title}</strong>
              <span className={'issued-status issued-status-' + item.status}>{issuedStatusLabel(item)}</span></div>
            <div className="issued-task-meta">{item.kind === 'registration' ? '客户注册' : item.kind === 'serviceNeeds' ? '客户提交问卷' : item.kind === 'referral' ? '岗位转介' : '指派任务'} · {issuedTime.format(new Date(item.issued))} 下达
              {item.scheduled && ' · 计划执行 ' + scheduledDate.format(new Date(item.scheduled))}</div>
            {item.kind === 'serviceNeeds' && <button className="btn btn-secondary btn-sm" onClick={() => nav('/notifications', {state:{tab:'serviceNeeds'}})}>查看需求答卷</button>}{item.details && <div className="issued-task-details">{item.details}</div>}
          </article>)}
        </div>
      </section>}

      {hasWorkbenchNav && <nav className="advisor-workbench-nav" aria-label={isAdvisor ? '健康顾问工作台' : '岗位工作台'}>
        {[
          ['todo', '待我处理'], ...(SERVICE_PROGRESS_ROLES.has(staff?.role) ? [['progress', '我关注的服务']] : []), ['data', '数据概览'],
        ].map(([key, label]) => <button key={key} type="button" className={advisorArea === key ? 'btn btn-primary' : 'btn btn-secondary'} aria-pressed={advisorArea === key} onClick={() => setAdvisorArea(key)}>{label}</button>)}
      </nav>}
      {hasWorkbenchNav && advisorArea === 'todo' && <div className="advisor-workbench-filter" role="group" aria-label="待我处理筛选">
        {[
          ['all', '全部待办'],
          ['review', '审核与异常'], ['expert', '专家咨询与 MDT'],
          ...(staff?.role === 'healthManager' ? [['checkup', '体检服务'], ['appointment', '预约服务']] : []),
          ['service', '服务事项'], ['followup', '随访'],
          ...(canShowGeoReview(staff) ? [['geo', `GEO 审核 · ${geoCount}`]] : []),
        ].map(([key, label]) => <button key={key} type="button" className={selectedTodoView === key ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'} aria-pressed={selectedTodoView === key} onClick={() => isAdvisor ? setAdvisorTodoView(key) : setRoleTodoView(key)}>{label}</button>)}
      </div>}
      {hasWorkbenchNav && advisorArea === 'progress' && progressTabs.length > 1 && <div className="advisor-workbench-filter" role="group" aria-label="服务进度筛选">
        {progressTabs.map(([key, label]) => <button key={key} type="button" className={advisorProgressView === key ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'} aria-pressed={advisorProgressView === key} onClick={() => setAdvisorProgressView(key)}>{label}</button>)}
      </div>}

      {showWorkbenchView('todo', 'service') && staff?.role === 'healthPlanner' && <>
        {registrationError && <p role="alert">{registrationError}</p>}
        {!!workbenchReminder.registrations?.length && <section className="card issued-tasks" aria-label="新客户注册待办">
          <div className="card-header"><strong>新客户注册待办（{workbenchReminder.registrations.length}）</strong></div>
          <div className="card-body">{workbenchReminder.registrations.map(row => <article key={row._id}>
            <strong>{row.name}</strong> · {new Date(row.createdAt).toLocaleString('zh-CN')} 注册
            <div>{row.assignedHealthPlanner ? <button className="btn btn-secondary btn-sm" onClick={() => nav(`/patients/${row._id}`)}>查看客户档案</button> : <span>待分配健康规划师 · </span>}
              <button className="btn btn-primary btn-sm" onClick={() => completeRegistration(row._id)}>标记已处理</button></div>
          </article>)}</div>
        </section>}
      </>}
      {showWorkbenchView('todo', 'service') && staff?.role === 'healthPlanner' && hasModulePermission(staff, 'followups', 'view') && <ServiceNeedsPanel planner workbench />}
      <GeoReviewPanel compact={hasWorkbenchNav && !showWorkbenchView('todo', 'geo')} onCountChange={setGeoCount} onOpen={() => { setAdvisorArea('todo'); setAdvisorTodoView('geo') }} />

      <div style={{ display: showWorkbenchView('todo', 'review') ? undefined : 'none' }}><SymptomTodosPanel /></div>
      {isAdvisor && <div style={{ display: showWorkbenchView('progress', 'overview') ? undefined : 'none' }}><ServiceSupervisionPanel /></div>}
      <div style={{ display: showWorkbenchView('todo', 'service') ? undefined : 'none' }}>
        <ServiceSupervisionPanel pendingOnly={isAdvisor} />
        {['healthPlanner', 'nutritionist', 'superadmin'].includes(staff?.role) && <NutritionAssessmentPanel compact workbench hideWhenEmpty />}
        {staff?.role === 'superadmin' && <CheckupProgressPanel taskMode />}
        {['nutritionist', 'superadmin'].includes(staff?.role) && <InventoryDispatchPanel />}
        {['healthPlanner', 'superadmin'].includes(staff?.role) && <ConsultationTodosPanel />}
        {['healthManager', 'healthPlanner', 'superadmin'].includes(staff?.role) && <OrderShipmentsPanel />}
      </div>
      {staff?.role === 'healthManager' && <div style={{ display: showWorkbenchView('todo', 'checkup') ? undefined : 'none' }}><CheckupProgressPanel taskMode /></div>}
      {staff?.role === 'healthManager' && <div style={{ display: showWorkbenchView('todo', 'appointment') ? undefined : 'none' }}><NutritionAssessmentPanel compact workbench hideWhenEmpty /></div>}

      {/* 用户端购买的服务单独展示；医护端发起的服务只在下方任务区出现。 */}
      <div style={{ display: showWorkbenchView('progress', 'orders') || (ORDER_PROGRESS_ROLES.has(staff?.role) && showWorkbenchView('todo', staff?.role === 'healthManager' ? 'appointment' : 'service')) ? undefined : 'none' }}>
      {(ordersResource.loading || ordersResource.error || orderRows.length > 0 || (!advisorTasksOnly && (orderHistoryRows.length > 0 || completedServiceOrders.length > 0))) && (
        <div className="card" style={{ marginBottom: 20, border: '1.5px solid #22A06B40' }}>
          <div className="card-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span>🛍 用户下单服务进程</span>
              <span style={{ fontSize: 12, fontWeight: 600, color: '#22A06B', background: '#22A06B18', padding: '2px 8px', borderRadius: 99 }}>{orderRows.length}</span>
            </div>
            {hasWorkbenchNav && !advisorTasksOnly && staff?.role !== 'healthManager' && <div role="group" aria-label="用户下单服务状态筛选" style={{ display: 'flex', gap: 6 }}>{[['pending', '待完成', orderRows.length], ['completed', '已完成', completedServiceOrders.length], ['all', '全部', orderRows.length + completedServiceOrders.length]].map(([key, label, count]) => <button key={key} type="button" className={orderStatusFilter === key ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'} aria-pressed={orderStatusFilter === key} onClick={() => { setOrderStatusFilter(key); setOrderPage(1) }}>{label} {count}</button>)}</div>}
            {!advisorTasksOnly && orderHistoryRows.length > 0 && orderStatusFilter !== 'completed' && <button type="button" className="btn btn-secondary btn-sm" onClick={() => setOrderHistoryOpen(value => !value)}>{orderHistoryOpen ? '收起已处理预约' : `查看已处理预约 ${orderHistoryRows.length}`}</button>}
          </div>
          <div className="card-body" style={{ padding: '8px 20px' }}>
            {ordersResource.loading && <div role="status">正在加载服务预约…</div>}
            {ordersResource.error && <div role="alert" style={{ color: '#B42318', padding: 12 }}>服务预约未完整加载：{ordersResource.error} <button onClick={ordersResource.refresh}>重试</button></div>}
            {orderStatusFilter !== 'completed' && visibleOrderRows.map(group => {
              const renderItem = ({ id, pending: f, supervisor, task: serviceTask, action }, i) => {
              const task = supervisor || serviceTask
              const order = task?.sourceOrderId || f?.sourceOrderId
              const openTarget = task?.workflowKey === 'medical_assist:closure' ? null : action || (supervisor && !/专家约诊/.test(supervisor.theme || '') ? supervisor : null) || (!task ? f : null)
              const planningReady = supervisor?.workflowKey === 'medical_proxy:supervise'
                && /就医规划/.test(order?.serviceName || supervisor.theme || '')
                && ['planned', 'in_progress'].includes(supervisor.status)
                && hasPlanningAdvice(planningAdviceFromTask(supervisor))
                && (staff?.role === 'superadmin' || String(supervisor.assignedTo?._id || supervisor.assignedTo) === String(staff?._id))
              return <div key={id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 0', borderBottom: i < visibleOrderRows.length - 1 ? '1px solid #f0ede8' : 'none', cursor: openTarget ? 'pointer' : 'default' }} onClick={() => { if (openTarget) nav(`/patients/${openTarget.patientId?._id}?tab=followups`, { state: { openFollowUp: openTarget } }) }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                  <span style={{ fontWeight: 600, fontSize: 14, color: '#1A2B24', minWidth: 60, flexShrink: 0 }}>{(task || f)?.patientId?.name || '未知'}</span>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, color: '#1A2B24', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{order?.serviceName || (f && serviceTaskTitle(f)) || (task && serviceTaskTitle(task))}{order?.quantity > 1 && <strong> × {order.quantity} 件</strong>}{order && <span style={{ color: '#D97706', marginLeft: 8 }}>支付 ¥{(Number(order.paidAmount || 0) + Number(order.healthFundAmount || 0)).toFixed(2)}</span>}</div>
                    {(order?.scheduledAt || order?.note || f?.content) && <div style={{ fontSize: 12, color: '#8AA89C', marginTop: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{order?.scheduledAt && `预约时间：${new Date(order.scheduledAt).toLocaleString('zh-CN')} · `}备注：{order?.note || f?.content || '未填写，请联系客户确认时间'}</div>}
                    <div style={{ fontSize: 12, color: '#1E6B50', marginTop: 5 }}>
                      {planningReady ? '顾问建议已提交，待健康规划师确认客户意向并结案' : decisionReferralProgress(order) || (task ? (supervisor?.supervisionProgress?.current?.length
                        ? supervisor.supervisionProgress.current.map(step => <div key={step.id}>当前环节：{step.label} · 处理人：{step.assignee}{step.blocked ? ' · 等待前置环节' : ''}</div>)
                        : task.supervisionProgress?.message || `当前环节：${serviceTaskTitle(task) || '待核对'} · 处理人：${task.assignedTo?.name || '待分配'}`)
                        : orderShipping.shippingProgress(order) || '待健康规划师确认客户需求并转交下一环节')}
                    </div>
                    <MedicalAssistClosureAction task={task} onConfirmed={() => {
                      setServiceTasks(current => current.filter(item => String(item.sourceOrderId?._id || item.sourceOrderId) !== id))
                      ordersResource.refresh()
                    }} />
                    {staff?.role === 'healthPlanner' && /^\s*(?:单次)?营养评估(?:服务)?\s*$/.test(order?.serviceName || '') && <button type="button" className="btn btn-primary btn-sm" style={{ marginTop: 6 }} onClick={event => { event.stopPropagation(); nav(`/patients/${(task || f)?.patientId?._id}?tab=plans&serviceView=nutrition`) }}>办理营养评估</button>}
                  </div>
                </div>
                {planningReady
                  ? <button type="button" className="btn btn-primary btn-sm" style={{ flexShrink: 0, marginLeft: 12 }} onClick={event => { event.stopPropagation(); nav(`/patients/${supervisor.patientId?._id}?tab=followups`, { state: { openFollowUp: supervisor } }) }}>去确认结案</button>
                  : <span style={{ fontSize: 12, color: '#aaa', flexShrink: 0, marginLeft: 12 }}>{task?.workflowKey === 'medical_assist:closure' ? '待确认结案' : action ? '待我办理' : task ? '流程进行中' : `下单 ${new Date(order?.createdAt || f.createdAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`}</span>}
              </div>
              }
              if (group.length === 1) return renderItem(group[0], 0)
              const order = getRowOrder(group[0])
              return <details key={group[0].id}><summary style={{padding:'12px 0',cursor:'pointer'}}>
                {group[0].pending?.patientId?.name || (group[0].supervisor || group[0].task)?.patientId?.name} · {order.serviceName} × {group.length} 件
                · 合计 ¥{group.reduce((sum,row)=>sum+Number(getRowOrder(row).servicePrice || 0),0).toFixed(2)}
              </summary>{group.map(renderItem)}</details>
            })}
            {orderStatusFilter !== 'completed' && orderRows.length > ORDERS_PER_PAGE && <nav aria-label="用户下单服务进程分页" style={{ paddingBottom: 8 }}>
              <Pagination compact page={currentOrderPage} totalPages={orderPageCount} onChange={setOrderPage} />
            </nav>}
            {orderStatusFilter !== 'pending' && visibleCompletedServiceOrders.map(item => <div key={item.key} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, padding: '10px 0', borderBottom: '1px solid #F0EDE8' }}><div><b>{item.patientName} · {item.title}</b><div style={{ fontSize: 12, color: '#718578', marginTop: 4 }}>服务已完成 · {item.updatedAt ? new Date(item.updatedAt).toLocaleString('zh-CN') : ''}</div></div><button type="button" className="btn btn-secondary btn-sm" onClick={() => nav(item.href)}>查看详情</button></div>)}
            {orderStatusFilter !== 'pending' && completedServiceOrders.length > ORDERS_PER_PAGE && <Pagination compact page={Math.min(orderPage, completedServiceOrderPageCount)} totalPages={completedServiceOrderPageCount} onChange={setOrderPage} />}
            {orderStatusFilter !== 'completed' && orderHistoryOpen && <div style={{ borderTop: '1px solid #E3ECE7', marginTop: 8, paddingTop: 10 }}>
              <div style={{ fontWeight: 600, color: '#52685D', marginBottom: 6 }}>过往已处理预约（不代表服务已结束）</div>
              {visibleOrderHistoryRows.map(item => <div key={item._id} onClick={() => nav(`/patients/${item.patientId?._id}?tab=followups`)} style={{ padding: '9px 0', borderBottom: '1px solid #F0EDE8', cursor: 'pointer' }}>
                <b>{item.patientId?.name || '未知客户'}</b> · {item.sourceOrderId?.serviceName || serviceTaskTitle(item)} · {item.completedAt ? new Date(item.completedAt).toLocaleString('zh-CN') : '已处理'}
                <div style={{ color: '#667085', fontSize: 12, whiteSpace: 'pre-wrap' }}>{item.executedContent || item.content || '点击查看客户服务档案'}</div>
              </div>)}
              {orderHistoryRows.length > ORDERS_PER_PAGE && <nav aria-label="已处理预约分页" style={{ paddingBottom: 8 }}>
                <Pagination compact page={currentOrderHistoryPage} totalPages={orderHistoryPageCount} onChange={setOrderHistoryPage} />
              </nav>}
            </div>}
          </div>
        </div>
      )}

      </div>

      {/* 临时服务方案产生的岗位任务优先处理，固定显示在 AI 审核任务上方。 */}
      <div style={{ display: showWorkbenchView('todo', 'service') ? undefined : 'none' }}><MonthlyReviewWorkbench /><ServiceTasksPanel onTasksLoaded={setServiceTasks} /></div>
      <div style={{ display: showWorkbenchView('todo', 'review') ? undefined : 'none' }}><ClinicalStandardReviewPanel /></div>
      {staff?.role === 'familyDoctor' && <div style={{ display: showWorkbenchView('progress', 'medical') ? undefined : 'none' }}><MedicalAssistProgressPanel /></div>}

      {/* AI 待审核任务面板 */}
      <div style={{ display: showWorkbenchView('todo', 'expert') ? undefined : 'none' }}><ExpertConsultationTasksPanel /></div>
      <div style={{ display: showWorkbenchView('todo', 'review') ? undefined : 'none' }}><AiTodosPanel hideConsultations hideGeo={hasWorkbenchNav && canShowGeoReview(staff)} /></div>

      {/* 待随访任务面板 */}
      <div style={{ display: showWorkbenchView('todo', 'followup') ? undefined : 'none' }}><FollowUpsPanel /></div>


      {/* 即将到期客户（30天内，提前一月提醒续约） */}
      <div style={{ display: showWorkbenchView('todo', 'service') ? undefined : 'none' }}>
      {expiringPatients.length > 0 && (
        <div className="card" style={{ marginBottom: 20 }}>
          <div className="card-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span>⏰ 即将到期客户</span>
              <span style={{ fontSize: 12, fontWeight: 600, color: '#DC3545', background: '#DC354518', padding: '2px 8px', borderRadius: 99 }}>
                {expiringPatients.length}
              </span>
            </div>
            <button className="btn btn-secondary btn-sm" onClick={() => nav('/notifications')}>查看全部</button>
          </div>
          <div className="card-body" style={{ padding: '8px 20px' }}>
            {expiringPatients.slice(0, 5).map((p, i) => {
              const daysLeft = Math.ceil((new Date(p.serviceExpiry) - new Date()) / 86400000)
              return (
                <div key={p._id}
                  style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                    padding: '10px 0',
                    borderBottom: i < Math.min(expiringPatients.length, 5) - 1 ? '1px solid #f0ede8' : 'none',
                    cursor: 'pointer',
                  }}
                  onClick={() => nav(`/patients/${p._id}`)}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <span style={{ fontWeight: 600, fontSize: 14, color: '#1A2B24', minWidth: 60 }}>{p.name}</span>
                    <span style={{ fontSize: 12, color: '#8AA89C' }}>{p.phone}</span>
                    <span style={{ fontSize: 12, color: '#aaa' }}>{p.servicePackage}</span>
                  </div>
                  <span style={{
                    fontSize: 12, fontWeight: 600, padding: '2px 8px', borderRadius: 99,
                    color: daysLeft <= 7 ? '#DC3545' : '#D97706',
                    background: daysLeft <= 7 ? '#DC354518' : '#D9780618',
                  }}>
                    {daysLeft} 天后到期
                  </span>
                </div>
              )
            })}
            {expiringPatients.length > 5 && (
              <div style={{ textAlign: 'center', padding: '10px 0 2px', fontSize: 13, color: '#8AA89C', cursor: 'pointer' }}
                onClick={() => nav('/notifications')}>
                还有 {expiringPatients.length - 5} 位客户 →
              </div>
            )}
          </div>
        </div>
      )}

      </div>

      {/* 今日健康数据记录 */}
      <div style={{ display: showWorkbenchView('data') ? undefined : 'none' }}>
      <div className="card" style={{ marginBottom: 20 }}>
        <div className="card-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div className="card-title">今日健康数据记录</div>
          <button className="btn btn-secondary btn-sm" onClick={() => nav('/daily-checkin')}>查看全部</button>
        </div>
        <div className="card-body" style={{ padding: checkinRecords.length === 0 ? '20px 20px' : '8px 20px' }}>
          {checkinRecords.length === 0 ? (
            <div style={{ color: '#aaa', textAlign: 'center', fontSize: 14 }}>今日暂无客户记录</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
              {checkinRecords.slice(0, 5).map((r, i) => (
                <div key={String(r.patientId)}
                  style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                    padding: '10px 0',
                    borderBottom: i < Math.min(checkinRecords.length, 5) - 1 ? '1px solid #f0ede8' : 'none',
                    cursor: 'pointer',
                  }}
                  onClick={() => nav(`/patients/${r.patientId}?tab=monitoring`)}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <span style={{ fontWeight: 600, fontSize: 14, color: '#1A2B24', minWidth: 60 }}>{r.patientName}</span>
                    <span style={{ fontSize: 12, color: '#8AA89C' }}>{r.patientPhone}</span>
                    <span style={{ fontSize: 12, color: '#aaa' }}>
                      {r.latestRecordAt && new Date(r.latestRecordAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <TravelActivitySummary activity={r.travelActivity} />
                    <span style={{ fontSize: 12, color: '#22A06B', background: '#22A06B18', padding: '2px 8px', borderRadius: 99 }}>
                      已打 {r.doneItems.length} 项
                    </span>
                  </div>
                </div>
              ))}
              {checkinRecords.length > 5 && (
                <div style={{ textAlign: 'center', padding: '10px 0 2px', fontSize: 13, color: '#8AA89C', cursor: 'pointer' }}
                  onClick={() => nav('/daily-checkin')}>
                  还有 {checkinRecords.length - 5} 位客户 →
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      </div>

      {isAdvisor && <div style={{ display: showWorkbenchView('progress', 'checkup') ? undefined : 'none' }}><CheckupProgressPanel /></div>}

      {/* 慢病分布 */}
      <div style={{ display: showWorkbenchView('data') ? undefined : 'none' }}>
      <div className="card">
        <div className="card-header">
          <div className="card-title">慢病分布</div>
        </div>
        <div className="card-body">
          {reports?.diseaseDistribution?.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {reports.diseaseDistribution.map(d => (
                <div key={d.disease} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <span style={{
                    background: DISEASE_COLOR[d.disease] || '#8AA89C',
                    color: '#fff', padding: '2px 10px', borderRadius: 99, fontSize: 12, minWidth: 60, textAlign: 'center'
                  }}>{d.disease}</span>
                  <div style={{ flex: 1, height: 8, background: '#f0f0f0', borderRadius: 4 }}>
                    <div style={{
                      width: `${Math.min(100, (d.count / (reports.totalPatients || 1)) * 100)}%`,
                      height: '100%',
                      background: DISEASE_COLOR[d.disease] || '#1E6B50',
                      borderRadius: 4,
                    }} />
                  </div>
                  <span style={{ fontSize: 13, color: '#666', minWidth: 30, textAlign: 'right' }}>{d.count}人</span>
                </div>
              ))}
            </div>
          ) : (
            <div style={{ color: '#aaa', textAlign: 'center', padding: '20px 0', fontSize: 14 }}>暂无慢病数据</div>
          )}
        </div>
      </div>
      </div>
    </div>
  )
}

function FollowUpStatValue({ pending, completed }) {
  return (
    <span className="followup-stat-value">
      <span className="followup-stat-link" title="待随访数量">
        <span className="followup-stat-label">待</span>
        <strong>{pending}</strong>
      </span>
      <span className="followup-stat-separator">·</span>
      <span className="followup-stat-link" title="已完成随访数量">
        <span className="followup-stat-label">已</span>
        <strong>{completed}</strong>
      </span>
    </span>
  )
}

function StatCard({ icon, label, value, detail, color, compact = false, onClick, expanded }) {
  return (
    <div
      className="stat-card"
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      aria-expanded={expanded}
      onKeyDown={onClick ? event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onClick() } } : undefined}
      onClick={onClick}
      style={{ cursor: onClick ? 'pointer' : 'default' }}
    >
      <div className="stat-card-icon" style={{ background: color + '15', color }}>
        {icon}
      </div>
      <div>
        <div className={`stat-card-value${compact ? ' stat-card-value-compact' : ''}`} style={{ color }}>{value}</div>
        <div className="stat-card-label">{label}</div>
        {detail && <div className="issued-card-summary">{detail}</div>}
      </div>
    </div>
  )
}
