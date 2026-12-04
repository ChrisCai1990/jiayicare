import ChatVoicePlayer from '../components/ChatVoicePlayer';
import {AudioLines, Keyboard, Smile, CirclePlus, Image as ImageIcon, FileText} from 'lucide-react';
import { useGroupReminders, useNotificationSummary } from '../components/NotificationSummary'
import ConsultationReadStatus from '../components/ConsultationReadStatus'
import ReferralScreeningList, { ScreeningResult } from '../components/ReferralScreeningList'
import DateField from '../../../shared/DateField.jsx'
import React, { useEffect, useState, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { staffAPI, API_ORIGIN } from '../api'
import { useToast } from '../App'
import { reconcileConversationMessages } from '../utils/conversationMessages'
import { referralDateTime } from '../utils/decisionReferralForm.mjs'
import { nativeRecorder, nativeRecorderAvailable } from '../components/groupRecorder'
import { readChatFile } from '../utils/chatFile'

const PUSH_TYPE_LABEL = { knowledge:'科普', questionnaire:'问卷', plan:'方案', product:'产品', supplement:'营养素', notice:'通知' }
const PUSH_TYPE_COLOR = { knowledge:'#22A06B', questionnaire:'#0077B6', plan:'#D97706', product:'#1E6B50', supplement:'#8e44ad', notice:'#666' }
const REFERRAL_STATUS_LABEL = { pending:'待处理', accepted:'处理中', completed:'已反馈', rejected:'已退回' }
const REFERRAL_STATUS_COLOR = { pending:'#D97706', accepted:'#0077B6', completed:'#22A06B', rejected:'#DC3545' }

const referralMonthKey = value => {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '日期待补充' : `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
}

const referralMonthLabel = key => key === '日期待补充' ? key : `${Number(key.slice(0, 4))}年${Number(key.slice(5))}月`

function ReferralGroupedList({ referrals, priorityStatuses = [], priorityPredicate, priorityLabel = '需要我处理', children }) {
  const hasSubmittedFeedback = item => !!(item.responseAnalysis || item.responseOpinion || item.response)
  const effectiveStatus = item => item.status === 'accepted' && hasSubmittedFeedback(item) ? 'completed' : item.status
  const isPriority = item => priorityStatuses.includes(effectiveStatus(item)) || !!priorityPredicate?.(item)
  const priority = referrals.filter(isPriority)
  const archived = referrals.filter(item => !isPriority(item))
  const groups = archived.reduce((result, item) => {
    const key = referralMonthKey(item.createdAt)
    if (!result[key]) result[key] = []
    result[key].push(item)
    return result
  }, {})
  const currentMonth = referralMonthKey(new Date())
  const renderStats = items => Object.entries(items.reduce((result, item) => {
    const status = effectiveStatus(item)
    result[status] = (result[status] || 0) + 1
    return result
  }, {})).map(([status, count]) => `${REFERRAL_STATUS_LABEL[status] || status}${count}`).join('｜')

  return <>
    {priority.length > 0 && <section>
      <div style={{ padding:'10px 16px', background:'#FFF8E8', borderBottom:'1px solid #F1E2BC', color:'#8A5A00', fontSize:13, fontWeight:800 }}>
        {priorityLabel} · {priority.length} 条
      </div>
      {priority.map((item, index) => children(item, index, priority))}
    </section>}
    {Object.entries(groups).sort(([a], [b]) => b.localeCompare(a)).map(([month, items], groupIndex) => (
      <details key={month} open={month === currentMonth} style={{ borderTop: priority.length || groupIndex ? '8px solid #F4F6F5' : 'none' }}>
        <summary style={{ listStyle:'none', cursor:'pointer', padding:'12px 16px', background:'#F8FAF9', borderBottom:'1px solid #E7ECE9', display:'flex', justifyContent:'space-between', alignItems:'center', gap:12 }}>
          <span style={{ color:'#294D40', fontWeight:800 }}>{referralMonthLabel(month)} <span style={{ color:'#789087', fontWeight:500 }}>· {items.length} 次转介</span></span>
          <span style={{ color:'#789087', fontSize:12 }}>{renderStats(items)}　展开／收起</span>
        </summary>
        {items.map((item, index) => children(item, index, items))}
      </details>
    ))}
  </>
}

export default function NotificationsPage() {
  const groupReminders = useGroupReminders()
  const liveSummary = useNotificationSummary()
  const nav = useNavigate()
  const location = useLocation()
  const toast = useToast()
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [tab, setTab] = useState(new URLSearchParams(location.search).get('tab') === 'userMsgs'
    ? 'userMsgs' : (location.state?.tab || 'referrals'))
  useEffect(() => {
    if (new URLSearchParams(location.search).get('tab') === 'userMsgs') setTab('userMsgs')
  }, [location.search])
  const [metabolicPage,setMetabolicPage]=useState(1)
  const [respondModal, setRespondModal] = useState(null)
  const [memberModal, setMemberModal] = useState(null)
  const [detailModal, setDetailModal] = useState(null)   // push 消息详情
  const [sentReferrals, setSentReferrals] = useState([])
  const [allReceivedReferrals, setAllReceivedReferrals] = useState([])
  const [userMessages, setUserMessages] = useState([])
  const [replyModal, setReplyModal] = useState(null)   // { userId, userName, roleKey }
  const [threadModal, setThreadModal] = useState(null) // { userId, userName, roleKey }
  const [editReferral, setEditReferral] = useState(null)
  const [editReferralSaving, setEditReferralSaving] = useState(false)
  const [editReferralError, setEditReferralError] = useState('')

  const pendingReferralCount = liveSummary.data?.summary?.pendingReferralCount ?? data?.summary?.pendingReferralCount ?? 0
  const consultationReminders = liveSummary.data?.consultationReminders ?? data?.consultationReminders ?? []
  const load = async (page = metabolicPage) => {
    setLoading(true)
    try {
      const [notifRes, sentRes, receivedRes, msgRes] = await Promise.allSettled([
        staffAPI.getNotifications(page),
        staffAPI.getSentReferrals(),
        staffAPI.getReferrals({ direction: 'received', limit: 50 }),
        staffAPI.getUserMessages(),
      ])
      if (notifRes.status === 'fulfilled') setData(notifRes.value.data)
      if (sentRes.status === 'fulfilled') setSentReferrals(sentRes.value.data?.referrals || [])
      if (receivedRes.status === 'fulfilled') setAllReceivedReferrals(receivedRes.value.data?.referrals || [])
      if (msgRes.status === 'fulfilled') setUserMessages(msgRes.value.data || [])
    }
    catch (err) { toast(err.message) }
    finally { setLoading(false) }
  }

  useEffect(() => { load() }, [])

  const refreshUserMessages = async () => {
    try {
      const res = await staffAPI.getUserMessages()
      if (res.data) setUserMessages(res.data)
    } catch {}
    // 通知侧边栏重新计算红点（读完留言后未读数应立即下降）
    window.dispatchEvent(new Event('notif-refresh'))
  }

  const handleRespond = async (id, status, responseAnalysis, responseOpinion, consultation = {}) => {
    try {
      await staffAPI.updateReferral(id, { status, responseAnalysis, responseOpinion, consultation })
      toast(status === 'accepted' ? '已接受转介' : status === 'rejected' ? '已退回转介' : '转介反馈已提交')
      setRespondModal(null); load()
      window.dispatchEvent(new Event('notif-refresh'))
    } catch (err) { toast(err.message) }
  }

  const handleViewSent = () => {
    setTab('sent')
    staffAPI.markSentReferralsRead()
      .then(() => window.dispatchEvent(new Event('notif-refresh')))
      .catch(() => {})
  }

  const openReferralEditor = referral => {
    setEditReferral({ referral, reason: referral.reason || '', content: referral.content || '', questionList: referral.questionList || '', urgency: referral.urgency || 'normal' })
    setEditReferralError('')
  }

  const saveAndResubmitReferral = async () => {
    if (!editReferral?.reason.trim()) { setEditReferralError('请填写转介原因'); return }
    setEditReferralSaving(true); setEditReferralError('')
    try {
      await staffAPI.resubmitReferral(editReferral.referral._id, { reason: editReferral.reason, content: editReferral.content, questionList: editReferral.questionList, urgency: editReferral.urgency })
      toast('已修订并重新发送，对方将在消息通知中看到')
      setEditReferral(null)
      await load()
      window.dispatchEvent(new Event('notif-refresh'))
    } catch (err) { setEditReferralError(err.message || '重新发送失败') }
    finally { setEditReferralSaving(false) }
  }

  if (loading) return <div className="page-loading">加载中...</div>

  const { recentPushes = [], pendingReferrals = [], expiringPatients = [], metabolicHelps = [], summary = {} } = data || {}

  const daysLeft = (dateStr) => {
    const diff = new Date(dateStr) - new Date()
    return Math.max(0, Math.ceil(diff / (1000 * 60 * 60 * 24)))
  }

  const unreadPushes = recentPushes.filter(p => !p.readAt)
  const userMessageGroups = Object.values(userMessages.reduce((acc, m) => {
    const roleKey = m.channelRole || (['doctor', 'nutritionist', 'planner', 'medicalAssistant'].includes(m.recipient) ? m.recipient : 'manager')
    const key = `${m.user}_${roleKey}`
    if (!acc[key]) acc[key] = { ...m, roleKey, messageCount: 0, unreadCount: 0, hasUnread: false }
    acc[key].messageCount += 1
    if (m.staffUnread) acc[key].unreadCount += 1
    acc[key].hasUnread = acc[key].unreadCount > 0
    if (new Date(m.createdAt) > new Date(acc[key].createdAt)) {
      acc[key] = { ...m, roleKey, messageCount: acc[key].messageCount, unreadCount: acc[key].unreadCount, hasUnread: acc[key].hasUnread }
    }
    return acc
  }, {})).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
  const unreadUserMessageGroups = userMessageGroups.filter(m => m.hasUnread)

  return (
    <div className="page notifications-page">
      <div className="page-header">
        <h1 className="page-title">消息通知</h1>
        {tab === 'pushes' && unreadPushes.length > 0 && (
          <button className="btn btn-secondary btn-sm"
            onClick={() => toast('批量已读功能需后端支持，即将上线')}>
            全部标为已读（{unreadPushes.length}）
          </button>
        )}
      </div>

      {groupReminders.total > 0 && <button className="btn btn-secondary group-reminder-link" style={{ color: '#B42318', borderColor: '#DC3545', marginBottom: 16 }} onClick={() => nav('/in-app-service-groups?scope=pending')}>● 服务群待人工回复 {groupReminders.total} 个（我的服务 {groupReminders.pending} · 团队监管 {groupReminders.supervised}） · 查看</button>}
      {groupReminders.error && <p role="alert">服务群提醒更新失败，保留上次结果</p>}
      {/* 汇总徽章 */}
      <div className="notification-stats">
        {[
          { key: 'referrals', icon: '🔀', label: '待处理转介', value: pendingReferralCount, color: '#D97706', urgent: pendingReferralCount > 0 },
          { key: 'pushes',    icon: '📤', label: '推送记录',   value: summary.pushCount || 0,           color: '#1E6B50', urgent: false },
          { key: 'expiring',  icon: '⏰', label: '即将到期',   value: summary.expiringCount || 0,       color: '#DC3545', urgent: (summary.expiringCount || 0) > 0 },
        ].map(c => (
          <div key={c.key} className="card notification-stat" style={{ border: tab === c.key ? `2px solid ${c.color}` : '1px solid #E0D9CE' }}
            onClick={() => setTab(c.key)}>
            {c.urgent && c.value > 0 && (
              <div style={{ position: 'absolute', top: 10, right: 10, width: 8, height: 8, borderRadius: '50%', background: '#DC3545' }} />
            )}
            <div className="notification-stat-content">
              <span style={{ fontSize: 22 }}>{c.icon}</span>
              <div>
                <div style={{ fontSize: 22, fontWeight: 800, color: c.color }}>{c.value}</div>
                <div style={{ fontSize: 12, color: '#8AA89C' }}>{c.label}</div>
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Tab 标签 */}
      <div className="tabs notification-tabs" role="group" aria-label="消息类型">
        <button className={`tab-btn ${tab === 'referrals' ? 'active' : ''}`} onClick={() => setTab('referrals')}>
          🔀 收到的转介
          {pendingReferralCount > 0 && (
            <span style={{ marginLeft: 4, background: '#D97706', color: '#fff', borderRadius: 99, padding: '0 6px', fontSize: 11 }}>{pendingReferralCount}</span>
          )}
        </button>
        <button className={`tab-btn ${tab === 'pushes' ? 'active' : ''}`} onClick={() => setTab('pushes')}>
          📤 推送状态
          {unreadPushes.length > 0 && (
            <span style={{ marginLeft: 4, background: '#1E6B50', color: '#fff', borderRadius: 99, padding: '0 6px', fontSize: 11 }}>{unreadPushes.length}未读</span>
          )}
        </button>
        <button className={`tab-btn ${tab === 'expiring' ? 'active' : ''}`} onClick={() => setTab('expiring')}>
          ⏰ 到期提醒
          {summary.expiringCount > 0 && (
            <span style={{ marginLeft: 4, background: '#DC3545', color: '#fff', borderRadius: 99, padding: '0 6px', fontSize: 11 }}>{summary.expiringCount}</span>
          )}
        </button>
        <button className={`tab-btn ${tab === 'sent' ? 'active' : ''}`} onClick={handleViewSent}>
          📨 我发出的转介
          {(data?.summary?.unreadRepliedCount || 0) > 0 && (
            <span style={{ marginLeft: 4, background: '#DC3545', color: '#fff', borderRadius: 99, padding: '0 6px', fontSize: 11 }}>{data.summary.unreadRepliedCount} 新回复</span>
          )}
        </button>
        <button className={`tab-btn ${tab === 'userMsgs' ? 'active' : ''}`} onClick={() => setTab('userMsgs')}>
          💬 用户留言
          {unreadUserMessageGroups.length > 0 && (
            <span style={{ marginLeft: 4, background: '#0077B6', color: '#fff', borderRadius: 99, padding: '0 6px', fontSize: 11 }}>{unreadUserMessageGroups.length}位未读</span>
          )}
        </button>
        <button className={`tab-btn ${tab === 'pilotHelp' ? 'active' : ''}`} onClick={() => setTab('pilotHelp')}>
          🙋 体重管理求助
          {summary.metabolicHelpCount > 0 && <span style={{ marginLeft: 4, background: '#DC3545', color: '#fff', borderRadius: 99, padding: '0 6px', fontSize: 11 }}>{summary.metabolicHelpCount}待处理</span>}
        </button>
      </div>

      {tab === 'pilotHelp' && <div className="card" style={{padding:20}}>
        {!metabolicHelps.length ? <div style={{color:'#789087'}}>当前没有分配给你的体重管理求助。</div> : metabolicHelps.map(item => <div key={item.patientId} style={{padding:'14px 0',borderBottom:'1px solid #edf1ed'}}>
          <strong>{item.patientName} · 待你处理</strong>
          <div style={{margin:'8px 0',whiteSpace:'pre-wrap'}}>{item.message}</div>
          <small>{item.requestedAt ? new Date(item.requestedAt).toLocaleString('zh-CN') : ''}</small>
          <div><button className="btn btn-primary btn-sm" onClick={()=>nav(`/metabolic-pilot?customer=${encodeURIComponent(item.patientId)}`)}>查看并回复</button></div>
        </div>)}
        {summary.metabolicHelpCount > 50 && <div style={{display:'flex',gap:12,alignItems:'center',paddingTop:12}}><button disabled={metabolicPage===1} onClick={()=>{const page=metabolicPage-1;setMetabolicPage(page);load(page)}}>上一页</button><span>第 {metabolicPage} / {Math.ceil(summary.metabolicHelpCount/50)} 页</span><button disabled={metabolicPage*50>=summary.metabolicHelpCount} onClick={()=>{const page=metabolicPage+1;setMetabolicPage(page);load(page)}}>下一页</button></div>}
      </div>}

      {/* ── 收到的转介 ── */}
      {tab === 'referrals' && (
        <div className="card">
          {consultationReminders.map(row => <button key={row._id} type="button" className="btn btn-secondary"
            style={{ display:'block', margin:12 }} onClick={() => nav('/expert-consultations?caseId=' + row._id)}>
            {row.patientId?.name} · {row.type === 'mdt' ? 'MDT' : '专家咨询'} · {row.label || '待回复　查看转介信'}
          </button>)}
          {allReceivedReferrals.length === 0 ? (!consultationReminders.length &&
            <div style={{ padding: 40, textAlign: 'center', color: '#aaa' }}>暂无收到的转介 ✓</div>
          ) : <ReferralGroupedList referrals={allReceivedReferrals} priorityStatuses={['pending', 'accepted']} priorityPredicate={item => item.feedbackRevisionRequest?.pending}>
            {(r, i, group) => (
            <div key={r._id} style={{ padding: '16px', borderBottom: i < group.length - 1 ? '1px solid #f5f2ec' : 'none' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                    {r.urgency === 'urgent' && (
                      <span style={{ fontSize: 11, background: '#DC3545', color: '#fff', padding: '1px 8px', borderRadius: 99, fontWeight: 600 }}>紧急</span>
                    )}
                    <span style={{ fontWeight: 600, fontSize: 15 }}>{r.reason}</span>
                    <span style={{ fontSize: 12, color: REFERRAL_STATUS_COLOR[r.status], fontWeight: 600 }}>· {r.status === 'accepted' && (r.responseAnalysis || r.responseOpinion || r.response) ? '已反馈' : REFERRAL_STATUS_LABEL[r.status]}</span>
                  </div>
                  <div style={{ fontSize: 13, color: '#4A6558', marginBottom: 4 }}>
                    会员：<strong style={{ cursor: r.canViewPatient ? 'pointer' : 'default', color: '#1E6B50' }} onClick={() => r.canViewPatient && nav(`/patients/${r.patientId?._id}`)}>{r.patientId?.name}</strong>
                    <span style={{ color: '#aaa', marginLeft: 6 }}>{r.patientId?.phone}</span>
                  </div>
                  <div style={{ whiteSpace:'pre-wrap', marginBottom:8 }}><b>转介原因：</b>{r.reason || '未填写'}<br /><b>需要解决的问题：</b>{r.questionList || '未填写'}</div>
                  <div style={{ marginBottom:8 }}><b>关联专病档案：</b>{r.linkedDiseaseName || '本次未关联专病档案'}</div>
                  {(r.linkedDiseaseSnapshots?.length ? r.linkedDiseaseSnapshots : r.linkedDiseaseSnapshot ? [r.linkedDiseaseSnapshot] : []).map((disease, index) => <div key={index}><b>{disease.name}</b><AttachedHealthInfoView info={{ diseaseSummary: disease.summary, diseaseCourse: disease.recentCourseEntries }} /></div>)}
                  {r.content && <div style={{ fontSize: 13, color: '#666', marginBottom: 4 }}>{r.content}</div>}
                  {r.consultationType === 'multidisciplinary' && <div style={{ fontSize: 12, color: '#315C4D', background: '#F0F8F4', padding: 9, borderRadius: 6, marginBottom: 6 }}>
                    <b>一份多学科会诊转介 · {r.consultationMembers.length} 位专家</b><br />
                    牵头：{r.consultationMembers[0].hospital} · {r.consultationMembers[0].department}<br />
                    {r.consultationSchedule?.at && <div>统一会诊：{new Date(r.consultationSchedule.at).toLocaleString('zh-CN')} · {r.consultationSchedule.leadCampus || '院区待确认'}</div>}
                    {r.consultationMembers.map((member, index) => <div key={index}>{index + 1}. {member.hospital} · {member.department} · {member.expert}{member.focusQuestion && `；重点：${member.focusQuestion}`}</div>)}
                    院方整理／回复：{r.coordinatorSnapshot?.name || r.toStaffId?.name || '待确认'}
                  </div>}
                  {r.bookingSnapshot?.slots?.length > 0 && <div style={{ fontSize: 12, color: '#315C4D', marginBottom: 6 }}>
                    <b>健管确认的牵头科室接入安排</b>
                    {r.bookingSnapshot.slots.map((slot, index) => <div key={index}>{slot.department} · {slot.expert}：{slot.actualAt ? new Date(slot.actualAt).toLocaleString('zh-CN') : '牵头科室接入，待协调统一时间'} · {slot.appointmentNote}</div>)}
                  </div>}
                  <div style={{ fontSize:12, color:'#65776F', marginBottom:5 }}>关联专病：<strong>{r.linkedDiseaseName || '待明确'}</strong>{r.referralPurpose ? ` · 目的：${r.referralPurpose}` : ''}</div>
                  {r.questionList && <div style={{ fontSize:12, color:'#65776F', marginBottom:5 }}>需解决问题：{r.questionList}</div>}
                  {r.feedbackRevisionRequest?.pending && <div style={{ fontSize:12, color:'#9A5B13', background:'#FFF9ED', padding:'7px 10px', borderRadius:6, marginBottom:6 }}>健康顾问请补充反馈：{r.feedbackRevisionRequest.note}</div>}
                  {!r.canViewPatient && <div style={{ fontSize:12, color:'#8A5A00', background:'#FFF8E8', padding:'6px 9px', borderRadius:6, marginBottom:6 }}>有限授权视图：仅展示发起方在本次转介中提供的信息。</div>}
                  {(r.linkedDiseaseSnapshots?.length ? r.linkedDiseaseSnapshots : r.linkedDiseaseSnapshot ? [r.linkedDiseaseSnapshot] : []).map((disease, index) => <div key={index}><b>{disease.name}</b><AttachedHealthInfoView info={{ diseaseSummary: disease.summary, diseaseCourse: disease.recentCourseEntries }} /></div>)}
                  {r.expertConsultationCaseId && <ConsultationReadStatus consultation={r.expertConsultationCaseId} referral={r} />}{r.attachedHealthInfo && <AttachedHealthInfoView info={r.attachedHealthInfo} />}
                  {!!r.sourceReports?.length && <div style={{ margin: '8px 0', padding: 10, background: '#F5F9FC', borderRadius: 8 }}>
                    <b>本次转介报告</b>
                    {r.sourceReports.map(report => <div key={report.reportId} style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span>{report.title || '报告'}{report.checkDate ? ` · ${String(report.checkDate).slice(0, 10)}` : ''}</span>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={async () => {
                        const preview = window.open('', '_blank')
                        try {
                          const result = await staffAPI.getDecisionReferralReport(r._id, report.reportId)
                          const value = result.data || {}
                          const url = value.url
                          if (!url) throw new Error('报告未关联可查看的原件')
                          const resolved = url.startsWith('/') ? `${API_ORIGIN}${url}` : url
                          if (preview) { preview.opener = null; preview.location.href = resolved }
                          else window.location.href = resolved
                        } catch (e) { preview?.close(); toast(e.message || '报告打开失败') }
                      }}>查看原报告</button>
                    </div>)}
                  </div>}
                  <div style={{ fontSize: 12, color: '#aaa' }}>
                    来自：{r.fromStaffId?.name} · {new Date(r.createdAt).toLocaleDateString('zh-CN')}
                  </div>
                  {(r.responseAnalysis || r.responseOpinion || r.response) && (
                    <div style={{ marginTop: 8, padding: '10px 12px', background: '#f0faf5', borderRadius: 6, borderLeft: '3px solid #22A06B', display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div style={{ fontSize: 11, color: '#8AA89C' }}>我的回复 · {r.respondedAt ? new Date(r.respondedAt).toLocaleDateString('zh-CN') : ''}{r.responseSubmittedBy?.name ? ` · 录入人：${r.responseSubmittedBy.name}` : ''}</div>
                      {r.responseAnalysis && (
                        <div>
                          <div style={{ fontSize: 11, color: '#4A6558', fontWeight: 600, marginBottom: 2 }}>信息整理</div>
                          <div style={{ fontSize: 13, color: '#1A2B24' }}>{r.responseAnalysis}</div>
                        </div>
                      )}
                      {r.responseOpinion && (
                        <div>
                          <div style={{ fontSize: 13, color: '#176B4D', fontWeight: 800, marginBottom: 4 }}>转介意见／建议</div>
                          <div style={{ fontSize: 13, color: '#1A2B24' }}>{r.responseOpinion}</div>
                        </div>
                      )}
                      {r.response && !r.responseAnalysis && !r.responseOpinion && (
                        <div style={{ fontSize: 13, color: '#1A2B24' }}>{r.response}</div>
                      )}
                    </div>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 6, marginLeft: 12, flexDirection: 'column', alignItems: 'flex-end' }}>
                  {r.status === 'pending' && <>
                    <button className="btn btn-primary btn-sm" onClick={() => setRespondModal({ ...r, action: 'accept' })}>接受</button>
                    <button className="btn btn-danger btn-sm" onClick={() => setRespondModal({ ...r, action: 'reject' })}>拒绝</button>
                  </>}
                  {r.status === 'accepted' && !(r.responseAnalysis || r.responseOpinion || r.response) && (
                    <>
                      {r.consultationType === 'multidisciplinary' && <button className="btn btn-secondary btn-sm" onClick={() => setMemberModal(r)}>整理会诊专家</button>}
                      <button className="btn btn-primary btn-sm" onClick={() => setRespondModal({ ...r, action: 'feedback' })}>填写并提交转介反馈</button>
                    </>
                  )}
                  {(r.status === 'completed' || (r.status === 'accepted' && (r.responseAnalysis || r.responseOpinion || r.response))) && (
                    <button className="btn btn-secondary btn-sm" onClick={() => setRespondModal({ ...r, action: 'editFeedback' })}>修改已提交反馈</button>
                  )}
                </div>
              </div>
            </div>
          )}
          </ReferralGroupedList>}
        </div>
      )}

      {/* ── 推送状态 ── */}
      {tab === 'pushes' && (
        <div className="card">
          {recentPushes.length === 0 ? (
            <div style={{ padding: 40, textAlign: 'center', color: '#aaa' }}>暂无推送记录</div>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>推送内容</th><th>类型</th><th>接收会员</th><th>阅读状态</th><th>推送时间</th><th>操作</th>
                </tr>
              </thead>
              <tbody>
                {recentPushes.map(r => (
                  <tr key={r._id} style={{ cursor: 'pointer' }} onClick={() => setDetailModal(r)}>
                    <td style={{ maxWidth: 200 }}>
                      <span style={{ fontWeight: 500, color: '#1A2B24' }}>{r.title}</span>
                    </td>
                    <td>
                      <span style={{ padding: '2px 10px', borderRadius: 99, fontSize: 12,
                        background: (PUSH_TYPE_COLOR[r.type] || '#666') + '15', color: PUSH_TYPE_COLOR[r.type] || '#666' }}>
                        {PUSH_TYPE_LABEL[r.type] || r.type}
                      </span>
                    </td>
                    <td style={{ color: '#666' }}>{r.patientId?.name || '-'}</td>
                    <td>
                      {r.readAt
                        ? <span style={{ color: '#22A06B', fontSize: 13 }}>✓ 已读 <span style={{ color: '#aaa', fontSize: 11 }}>{new Date(r.readAt).toLocaleDateString('zh-CN')}</span></span>
                        : <span style={{ color: '#D97706', fontSize: 13, fontWeight: 500 }}>● 未读</span>}
                    </td>
                    <td style={{ fontSize: 12, color: '#aaa' }}>{new Date(r.createdAt).toLocaleDateString('zh-CN')}</td>
                    <td onClick={e => e.stopPropagation()}>
                      <button className="btn btn-secondary btn-sm" onClick={() => setDetailModal(r)}>查看详情</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* ── 到期提醒 ── */}
      {tab === 'expiring' && (
        <div className="card">
          {expiringPatients.length === 0 ? (
            <div style={{ padding: 40, textAlign: 'center', color: '#aaa' }}>近30天内无即将到期会员 🎉</div>
          ) : (
            <table className="table">
              <thead>
                <tr><th>会员</th><th>会员类型</th><th>到期日期</th><th>剩余天数</th><th>操作</th></tr>
              </thead>
              <tbody>
                {expiringPatients.map(p => {
                  const left = daysLeft(p.serviceExpiry)
                  return (
                    <tr key={p._id}>
                      <td>
                        <strong style={{ cursor: 'pointer', color: '#1E6B50' }} onClick={() => nav(`/patients/${p._id}`)}>{p.name}</strong>
                        <div style={{ fontSize: 12, color: '#aaa' }}>{p.phone}</div>
                      </td>
                      <td><span className="badge badge-success">{p.servicePackage || '-'}</span></td>
                      <td style={{ color: '#666', fontSize: 13 }}>{new Date(p.serviceExpiry).toLocaleDateString('zh-CN')}</td>
                      <td>
                        <span style={{ fontWeight: 700, fontSize: 15, color: left <= 7 ? '#DC3545' : left <= 14 ? '#D97706' : '#22A06B' }}>{left}</span>
                        <span style={{ color: '#aaa', fontSize: 12 }}> 天</span>
                      </td>
                      <td>
                        <button className="btn btn-secondary btn-sm" onClick={() => nav(`/patients/${p._id}`)}>查看档案</button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* ── 我发出的转介 ── */}
      {tab === 'sent' && (
        <div className="card">
          {sentReferrals.length === 0 ? (
            <div style={{ padding: 40, textAlign: 'center', color: '#aaa' }}>暂无发出的转介记录</div>
          ) : <ReferralGroupedList referrals={sentReferrals} priorityStatuses={['rejected']} priorityPredicate={item => item.fromStaffUnread} priorityLabel="需要我跟进">
            {(r, i, group) => (
            <div key={r._id} style={{ padding: '16px', borderBottom: i < group.length - 1 ? '1px solid #f5f2ec' : 'none' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                    <span style={{ fontWeight: 600, fontSize: 15 }}>{r.reason}</span>
                    <span style={{ fontSize: 12, color: r.expertConsultationCaseId ? (r.expertConsultationCaseId.status === 'completed' ? '#22A06B' : '#0077B6') : REFERRAL_STATUS_COLOR[r.status], fontWeight: 600 }}>
                      · {r.expertConsultationCaseId ? (r.expertConsultationCaseId.status === 'completed' ? '专家咨询已完成' : '专家咨询处理中') : REFERRAL_STATUS_LABEL[r.status]}
                    </span>
                  </div>
                  <div style={{ fontSize: 13, color: '#4A6558', marginBottom: 4 }}>
                    会员：<strong style={{ cursor: 'pointer', color: '#1E6B50' }} onClick={() => nav(`/patients/${r.patientId?._id}`)}>{r.patientId?.name}</strong>
                    <span style={{ color: '#aaa', marginLeft: 6 }}>{r.patientId?.phone}</span>
                  </div>
                  <div style={{ whiteSpace:'pre-wrap', marginBottom:8 }}><b>转介原因：</b>{r.reason || '未填写'}<br /><b>需要解决的问题：</b>{r.questionList || '未填写'}</div>
                  <div style={{ marginBottom:8 }}><b>关联专病档案：</b>{r.linkedDiseaseName || '本次未关联专病档案'}</div>
                  {(r.linkedDiseaseSnapshots?.length ? r.linkedDiseaseSnapshots : r.linkedDiseaseSnapshot ? [r.linkedDiseaseSnapshot] : []).map((disease, index) => <div key={index}><b>{disease.name}</b><AttachedHealthInfoView info={{ diseaseSummary: disease.summary, diseaseCourse: disease.recentCourseEntries }} /></div>)}
                  {r.content && <div style={{ fontSize: 13, color: '#666', marginBottom: 4 }}>{r.content}</div>}
                  {r.consultationType === 'multidisciplinary' && <div style={{ fontSize: 12, color: '#315C4D', background: '#F0F8F4', padding: 9, borderRadius: 6, marginBottom: 6 }}>
                    <b>一份多学科会诊转介 · {r.consultationMembers.length} 位专家</b><br />
                    牵头：{r.consultationMembers[0].hospital} · {r.consultationMembers[0].department}<br />
                    {r.consultationSchedule?.at && <div>统一会诊：{new Date(r.consultationSchedule.at).toLocaleString('zh-CN')} · {r.consultationSchedule.leadCampus || '院区待确认'}</div>}
                    {r.consultationMembers.map((member, index) => <div key={index}>{index + 1}. {member.hospital} · {member.department} · {member.expert}{member.focusQuestion && `；重点：${member.focusQuestion}`}</div>)}
                  </div>}
                  {r.expertConsultationCaseId && <ConsultationReadStatus consultation={r.expertConsultationCaseId} referral={r} />}{r.attachedHealthInfo && <AttachedHealthInfoView info={r.attachedHealthInfo} />}
                  <div style={{ fontSize: 12, color: '#aaa' }}>
                    接收方：{r.toStaffId?.name || r.medicalExpertSnapshot?.name || '外部医疗机构'} · {new Date(r.createdAt).toLocaleDateString('zh-CN')}
                  </div>
                  {r.expertConsultationCaseId && <button type="button" className="btn btn-secondary btn-sm" style={{ marginTop: 8 }} onClick={() => nav(`/expert-consultations?caseId=${r.expertConsultationCaseId?._id || r.expertConsultationCaseId}`)}>查看专家咨询进度</button>}
                  {(r.responseAnalysis || r.responseOpinion || r.response) ? (
                    <div style={{ marginTop: 8, padding: '10px 12px', background: '#f0faf5', borderRadius: 6, borderLeft: '3px solid #22A06B', display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div style={{ fontSize: 11, color: '#8AA89C' }}>对方回复 · {r.respondedAt ? new Date(r.respondedAt).toLocaleDateString('zh-CN') : ''}{r.responseSubmittedBy?.name ? ` · 录入人：${r.responseSubmittedBy.name}` : ''}</div>
                      {r.responseAnalysis && (
                        <div>
                          <div style={{ fontSize: 11, color: '#4A6558', fontWeight: 600, marginBottom: 2 }}>信息整理</div>
                          <div style={{ fontSize: 13, color: '#1A2B24' }}>{r.responseAnalysis}</div>
                        </div>
                      )}
                      {r.responseOpinion && (
                        <div>
                          <div style={{ fontSize: 13, color: '#176B4D', fontWeight: 800, marginBottom: 4 }}>转介意见／建议</div>
                          <div style={{ fontSize: 13, color: '#1A2B24' }}>{r.responseOpinion}</div>
                        </div>
                      )}
                      {r.response && !r.responseAnalysis && !r.responseOpinion && (
                        <div style={{ fontSize: 13, color: '#1A2B24' }}>{r.response}</div>
                      )}
                    </div>
                  ) : r.expertConsultationCaseId ? null : r.status === 'completed' ? (
                    <div style={{ marginTop: 6, fontSize: 12, color: '#22A06B' }}>✓ 已完成，对方未填写回复说明</div>
                  ) : r.status === 'accepted' ? (
                    <div style={{ marginTop: 6, fontSize: 12, color: '#0077B6' }}>已接受，等待完成...</div>
                  ) : r.status === 'rejected' ? (
                    <div style={{ marginTop: 6, fontSize: 12, color: '#DC3545' }}>已退回，可修改后重新发送</div>
                  ) : (
                    <div style={{ marginTop: 6, fontSize: 12, color: '#aaa' }}>等待对方回复...</div>
                  )}
                </div>
                {['pending', 'rejected'].includes(r.status) && <button className="btn btn-primary btn-sm" style={{ marginLeft: 12 }} onClick={() => nav(`/patients/${r.patientId?._id}`, { state: { editReferral: r } })}>{r.status === 'pending' ? '修改／补充资料' : '编辑并重新发送'}</button>}
              </div>
            </div>
          )}
          </ReferralGroupedList>}
        </div>
      )}

      {/* ── 用户留言（会话模式）── */}
      {tab === 'userMsgs' && (
        <div className="card notification-conversations">
          {userMessageGroups.length === 0 ? (
            <div style={{ padding: 40, textAlign: 'center', color: '#aaa' }}>暂无用户留言</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
              {userMessageGroups.map((m, i, arr) => {
                const roleKey = m.roleKey
                return (
                  <div key={`${m.user}_${roleKey}`} className="notification-conversation-row" style={{ padding: '14px 20px', borderBottom: i < arr.length - 1 ? '1px solid #f5f2ec' : 'none',
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
                    cursor: 'pointer', transition: 'background 0.1s',
                    background: m.hasUnread ? '#FFFBF5' : '' }}
                    onClick={() => setThreadModal({ userId: m.user, userName: m.patientName, roleKey })}
                    onMouseEnter={e => e.currentTarget.style.background = '#faf9f6'}
                    onMouseLeave={e => e.currentTarget.style.background = m.hasUnread ? '#FFFBF5' : ''}>
                    <div className="notification-conversation-main" style={{ display: 'flex', alignItems: 'center', gap: 12, flex: 1, minWidth: 0 }}>
                      <div style={{ position: 'relative', flexShrink: 0 }}>
                        <div style={{ width: 40, height: 40, borderRadius: '50%', background: '#1E6B5018', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 16 }}>
                          {m.patientName?.[0] || '?'}
                        </div>
                        {m.hasUnread && <div style={{ position: 'absolute', top: 0, right: 0, width: 10, height: 10, borderRadius: '50%', background: '#DC3545', border: '2px solid #fff' }} />}
                      </div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="notification-conversation-meta" style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 3 }}>
                          <span style={{ fontWeight: m.hasUnread ? 700 : 600, fontSize: 14 }}>{m.patientName}</span>
                          <span className="notification-conversation-phone" style={{ fontSize: 11, color: '#aaa' }}>{m.patientPhone}</span>
                          <span style={{ fontSize: 11, color: '#0077B6', background: '#E8F4FB', padding: '1px 7px', borderRadius: 99 }}>共 {m.messageCount} 条{m.unreadCount > 0 ? ` · ${m.unreadCount} 条未读` : ''}</span>
                          <span className="notification-conversation-role" style={{ fontSize: 11, background: '#f0f0f0', color: '#666', padding: '1px 7px', borderRadius: 99 }}>
                            {roleKey === 'doctor' ? '健康顾问' : roleKey === 'nutritionist' ? '营养师' : roleKey === 'planner' ? '健康规划师' : roleKey === 'medicalAssistant' ? '就医专员' : '健管师'}
                          </span>
                        </div>
                        <div style={{ fontSize: 13, color: '#4A6558', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.content}</div>
                      </div>
                    </div>
                    <div className="notification-conversation-actions" style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                      <span style={{ fontSize: 11, color: '#aaa' }}>{new Date(m.createdAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                      <button className="btn btn-primary btn-sm" onClick={e => { e.stopPropagation(); setThreadModal({ userId: m.user, userName: m.patientName, roleKey }) }}>查看对话</button>
                      <button className="btn btn-secondary btn-sm notification-conversation-record" onClick={e => { e.stopPropagation(); nav(`/patients/${m.user}`) }}>档案</button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* 转介回复弹窗 */}
      {respondModal && (
        <RespondModal referral={respondModal} onClose={() => setRespondModal(null)} onRespond={handleRespond} />
      )}
      {memberModal && <ConsultationMembersModal referral={memberModal} onClose={() => setMemberModal(null)}
        onSaved={() => { setMemberModal(null); load() }} />}

      {editReferral && (
        <div className="modal-overlay" onMouseDown={event => { if (event.target === event.currentTarget && !editReferralSaving) setEditReferral(null) }}>
          <div className="modal" style={{ maxWidth: 620 }}>
            <div className="modal-header"><div><h3 className="modal-title">编辑并重新发送转介</h3><div style={{ fontSize:12, color:'#8AA89C', marginTop:4 }}>接收方不变；原退回意见和本次修订会保留在历史记录中。</div></div><button className="modal-close" disabled={editReferralSaving} onClick={() => setEditReferral(null)}>×</button></div>
            <div className="modal-body" style={{ display:'flex', flexDirection:'column', gap:12 }}>
              {editReferralError && <div className="login-err">⚠️ {editReferralError}</div>}
              <div className="form-group"><label className="form-label">转介原因 *</label><input className="form-input" value={editReferral.reason} onChange={event => setEditReferral(value => ({ ...value, reason:event.target.value }))} /></div>
              <div className="form-group"><label className="form-label">需要接收方解决的问题</label><textarea className="form-input" rows={3} value={editReferral.questionList} onChange={event => setEditReferral(value => ({ ...value, questionList:event.target.value }))} /></div>
              <div className="form-group"><label className="form-label">详细说明</label><textarea className="form-input" rows={5} value={editReferral.content} onChange={event => setEditReferral(value => ({ ...value, content:event.target.value }))} /></div>
              <label style={{ display:'flex', alignItems:'center', gap:8, fontSize:13 }}><input type="checkbox" checked={editReferral.urgency === 'urgent'} onChange={event => setEditReferral(value => ({ ...value, urgency:event.target.checked ? 'urgent':'normal' }))} />标记为紧急</label>
            </div>
            <div className="modal-footer"><button className="btn btn-secondary" disabled={editReferralSaving} onClick={() => setEditReferral(null)}>取消</button><button className="btn btn-primary" disabled={editReferralSaving} onClick={saveAndResubmitReferral}>{editReferralSaving ? '发送中…':'保存并重新发送'}</button></div>
          </div>
        </div>
      )}

      {/* 推送消息详情弹窗 */}
      {detailModal && (
        <PushDetailModal push={detailModal} onClose={() => setDetailModal(null)} onNavigate={nav} />
      )}

      {/* 对话线程弹窗 */}
      {threadModal && (
        <ThreadModal
          userId={threadModal.userId}
          userName={threadModal.userName}
          roleKey={threadModal.roleKey}
          onClose={() => { setThreadModal(null); refreshUserMessages() }}
          onSent={() => { toast('回复已发送'); /* 不关闭，线程会自动刷新 */ }}
          onNavigate={nav}
        />
      )}

      {/* 回复用户留言弹窗（保留备用） */}
      {replyModal && (
        <ReplyModal
          userId={replyModal.userId}
          userName={replyModal.userName}
          onClose={() => setReplyModal(null)}
          onSent={() => { setReplyModal(null); toast('回复已发送') }}
        />
      )}
    </div>
  )
}

// ── 转介回复弹窗 ──
function ConsultationMembersModal({ referral, onClose, onSaved }) {
  const toast = useToast()
  const initial = (referral.consultationMembers || []).slice(1)
  const scheduled = referral.consultationSchedule?.at || referral.consultationMembers?.[0]?.actualAt || referral.consultationMembers?.[0]?.expectedAt
  const local = scheduled ? new Date(scheduled).toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai', hour12: false }) : ''
  const [schedule, setSchedule] = useState({ meetingDate: local.slice(0, 10), meetingTime: local.slice(11, 16),
    method: referral.consultationSchedule?.method || referral.consultationMembers?.[0]?.method || '',
    leadCampus: referral.consultationSchedule?.leadCampus || referral.consultationMembers?.[0]?.campus || '' })
  const [members, setMembers] = useState(initial.length ? initial : [{}])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const update = (index, key) => event => setMembers(rows => rows.map((row, rowIndex) =>
    rowIndex === index ? { ...row, [key]: event.target.value } : row))
  const save = async event => {
    event.preventDefault()
    setSaving(true); setError('')
    try {
      const consultationAt = referralDateTime(schedule.meetingDate, schedule.meetingTime)
      if (!consultationAt || !schedule.method || (schedule.method === 'outpatient' && !schedule.leadCampus.trim()))
        throw new Error('请填写统一会诊日期、时间、方式及门诊院区')
      const payload = members.map((member, index) => {
        if (!member.hospital?.trim() || !member.department?.trim() || !member.expert?.trim())
          throw new Error(`请补全第 ${index + 2} 位专家的医院、科室和姓名`)
        return { hospital: member.hospital, campus: member.campus || '', department: member.department,
          expert: member.expert, focusQuestion: member.focusQuestion || '' }
      })
      await staffAPI.saveDecisionReferralMembers(referral._id, { consultationAt, method: schedule.method,
        leadCampus: schedule.leadCampus, members: payload })
      toast('统一会诊时间及专家已保存到原转介')
      onSaved()
    } catch (err) { setError(err.message || '保存失败') }
    finally { setSaving(false) }
  }
  return <div className="modal-overlay" onMouseDown={event => { if (event.target === event.currentTarget && !saving) onClose() }}>
    <div className="modal" style={{ maxWidth: 680 }}>
      <div className="modal-header"><h3 className="modal-title">整理多学科会诊专家</h3><button className="modal-close" disabled={saving} onClick={onClose}>×</button></div>
      <form noValidate onSubmit={save}>
        <div className="modal-body" style={{ display: 'grid', gap: 12, maxHeight: '65vh', overflowY: 'auto' }}>
          <div style={{ background: '#F0F8F4', padding: 10, borderRadius: 8 }}>
            <b>牵头方（健康顾问已确认）</b><br />
            {referral.consultationMembers?.[0]?.hospital} · {referral.consultationMembers?.[0]?.department} · {referral.consultationMembers?.[0]?.expert}
          </div>
          <small>由牵头科室统一协调院区、会诊日期、时间和方式；所有专家使用同一次会诊安排。</small>
          <label>牵头院区{schedule.method === 'outpatient' ? ' *' : ''}<input className="form-input" value={schedule.leadCampus} onChange={event => setSchedule(value => ({ ...value, leadCampus: event.target.value }))} /></label>
          <label>统一会诊日期 *<DateField className="form-input" type="date" value={schedule.meetingDate} onChange={event => setSchedule(value => ({ ...value, meetingDate: event.target.value }))} /></label>
          <label>统一会诊时间 *<input className="form-input" type="time" value={schedule.meetingTime} onChange={event => setSchedule(value => ({ ...value, meetingTime: event.target.value }))} /></label>
          <label>统一会诊方式 *<select className="form-input" value={schedule.method} onChange={event => setSchedule(value => ({ ...value, method: event.target.value }))}><option value="">请选择</option><option value="remote">远程</option><option value="outpatient">医院门诊</option><option value="other">其他方式</option></select></label>
          {members.map((member, index) => <fieldset key={index} style={{ border: '1px solid #DCE8E3', borderRadius: 8, display: 'grid', gap: 8 }}>
            <legend>会诊专家 {index + 2}</legend>
            {[['hospital', '医院'], ['department', '科室'], ['expert', '专家姓名']].map(([key, label]) =>
              <label key={key}>{label} *<input className="form-input" value={member[key] || ''} onChange={update(index, key)} /></label>)}
            <label>本专家院区（如与牵头院区不同）<input className="form-input" value={member.campus || ''} onChange={update(index, 'campus')} /></label>
            <label>本专科重点问题<textarea className="form-input" rows={2} value={member.focusQuestion || ''} onChange={update(index, 'focusQuestion')} /></label>
            {members.length > 1 && <button type="button" className="btn btn-secondary btn-sm" onClick={() => setMembers(rows => rows.filter((_, rowIndex) => rowIndex !== index))}>移除</button>}
          </fieldset>)}
          {members.length < 7 && <button type="button" className="btn btn-secondary" onClick={() => setMembers(rows => [...rows, {}])}>添加会诊专家</button>}
          {error && <p role="alert" style={{ color: '#B42318', margin: 0 }}>{error}</p>}
        </div>
        <div className="modal-footer"><button type="button" className="btn btn-secondary" onClick={onClose}>取消</button><button className="btn btn-primary" disabled={saving}>{saving ? '保存中…' : '保存到这份转介'}</button></div>
      </form>
    </div>
  </div>
}

function RespondModal({ referral, onClose, onRespond }) {
  const toast = useToast()
  const [responseAnalysis, setResponseAnalysis] = useState('')
  const [responseOpinion, setResponseOpinion] = useState('')
  const [rejectReason, setRejectReason] = useState('')
  const [summary, setSummary] = useState('')   // 接收人填写的处理概要，供AI扩写
  const [consultation, setConsultation] = useState({ feedbackType:referral.referralType === 'external_medical' ? 'external_medical_record' : 'internal_collaboration', sourceInstitution:referral.medicalExpertSnapshot?.institutionName || '', sourceDepartment:referral.medicalExpertSnapshot?.departmentName || '', sourceDoctor:referral.consultationType === 'multidisciplinary' ? `${referral.medicalExpertSnapshot?.departmentName || '牵头科室'}多学科会诊` : referral.medicalExpertSnapshot?.name || '', sourceDate:'', verificationStatus:'pending_verification', diagnosis:'', diagnosisChanged:false, examinationAdvice:'', treatmentAdvice:'', medicationAdvice:'', riskWarning:'', nextPlan:'', noMedicalConclusion:false })
  const [submitting, setSubmitting] = useState(false)
  const [aiDrafting, setAiDrafting] = useState(false)
  const [recordExtracting, setRecordExtracting] = useState(false)
  const [recordProgress, setRecordProgress] = useState('')
  const isAccept = referral.action === 'accept'
  const isFeedback = referral.action === 'feedback' || referral.action === 'editFeedback'
  const isEditFeedback = referral.action === 'editFeedback'
  const isReject = referral.action === 'reject'

  const nextStatus = isAccept ? 'accepted' : isFeedback ? 'completed' : 'rejected'
  const expert = referral.medicalExpertSnapshot || {}

  useEffect(() => {
    if (!isEditFeedback) return
    setResponseAnalysis(referral.responseAnalysis || '')
    setResponseOpinion(referral.responseOpinion || referral.response || '')
    if (referral.consultation) setConsultation(current => ({ ...current, ...referral.consultation, sourceDate: referral.consultation.sourceDate ? String(referral.consultation.sourceDate).slice(0, 10) : '' }))
  }, [isEditFeedback, referral])

  const handleAiDraft = async () => {
    setAiDrafting(true)
    try {
      const r = await staffAPI.generateAIReferralResponseDraft(referral._id, summary)
      setResponseAnalysis(r.data.responseAnalysis || '')
      setResponseOpinion(r.data.responseOpinion || '')
    } catch (err) { toast(err.message || 'AI生成失败') }
    finally { setAiDrafting(false) }
  }

  const waitForReportParse = async reportId => {
    for (let attempt = 0; attempt < 90; attempt += 1) {
      const latest = await staffAPI.getReport(reportId)
      if (latest.data?.aiStatus !== 'processing') return latest.data
      setRecordProgress(`AI正在识别病历…${attempt ? `（已等待${attempt * 2}秒）` : ''}`)
      await new Promise(resolve => setTimeout(resolve, 2000))
    }
    throw new Error('病历识别仍在进行，请稍后重新打开本转介继续提取')
  }

  const handleMedicalRecordUpload = async event => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setRecordExtracting(true)
    try {
      setRecordProgress('正在上传病历…')
      const uploaded = await staffAPI.uploadReportFile(file, progress => setRecordProgress(`正在上传病历…${progress}%`))
      const created = await staffAPI.uploadReport({
        patientId: referral.patientId?._id || referral.patientId,
        title: `转介病历-${referral.patientId?.name || '客户'}-${file.name.replace(/\.[^.]+$/, '')}`,
        type: 'other', documentCategory: 'outpatient_record', hospital: expert.institutionName || '', date: '',
        note: `来源：转介反馈 ${referral.reason || ''}`, fileUrl: uploaded.url, fileUrls: [uploaded.url],
        ossKey: uploaded.ossKey || '', ossKeys: uploaded.ossKey ? [uploaded.ossKey] : [], mimeType: uploaded.mimeType, fileSize: String(uploaded.fileSize || ''),
      })
      const reportId = created.data?._id
      if (!reportId) throw new Error('病历保存失败')
      setRecordProgress('已上传，正在启动AI识别…')
      await staffAPI.parseReportAI(reportId)
      await waitForReportParse(reportId)
      setRecordProgress('正在整理转介反馈草稿…')
      const extracted = await staffAPI.extractReferralMedicalRecord(referral._id, reportId)
      const d = extracted.data || {}
      setResponseAnalysis(d.responseAnalysis || '')
      setResponseOpinion(d.responseOpinion || '')
      setConsultation(current => ({ ...current, ...d, feedbackType:'external_medical_record', sourceReportId:reportId, noMedicalConclusion:false }))
      setRecordProgress('AI已回填，请对照病历原件逐项核对后提交')
      toast('病历信息已自动提取，请人工核对')
    } catch (err) {
      setRecordProgress('')
      toast(err.message || '病历上传或识别失败')
    } finally { setRecordExtracting(false) }
  }

  const handleSubmit = async () => {
    if (isFeedback && referral.consultationType === 'multidisciplinary' && (referral.consultationMembers?.length || 0) < 2) {
      toast('请先返回转介卡片整理至少两位实际会诊专家')
      return
    }
    if (isFeedback && referral.requiresConclusion !== false && !responseOpinion.trim()) {
      toast('请填写转介意见／建议')
      return
    }
    if (isFeedback && consultation.feedbackType === 'external_medical_record' && !consultation.noMedicalConclusion && !consultation.sourceInstitution.trim()) {
      toast('归档外部医疗信息时，请填写来源医疗机构')
      return
    }
    setSubmitting(true)
    try {
      await onRespond(
        referral._id,
        nextStatus,
        isReject ? rejectReason : responseAnalysis,
        isReject ? '' : responseOpinion,
        isFeedback ? consultation : {},
      )
    }
    finally { setSubmitting(false) }
  }

  return (
    <div className="modal-overlay" onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal" style={{ maxWidth: 480 }}>
        <div className="modal-header">
          <h3 className="modal-title">
            {isAccept ? '✓ 接受转介' : isEditFeedback ? '✎ 修改已提交反馈' : isFeedback ? '提交转介反馈' : '✗ 退回转介'}
          </h3>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>
        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ padding: '12px', background: '#f9f7f3', borderRadius: 8 }}>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>{referral.reason}</div>
            <div style={{ fontSize: 13, color: '#666' }}>会员：{referral.patientId?.name}</div>
            <div style={{ whiteSpace:'pre-wrap', marginTop:8 }}><b>需要解决的问题：</b>{referral.questionList || '未填写'}</div>
            {referral.content && <div style={{ fontSize: 13, color: '#666', marginTop: 4 }}>{referral.content}</div>}
            {referral.consultationType === 'multidisciplinary' && <div style={{ fontSize: 12, color: '#315C4D', marginTop: 8 }}>
              <b>牵头科室：{referral.consultationMembers[0].hospital} · {referral.consultationMembers[0].department}</b>
              {referral.consultationSchedule?.at && <div>统一会诊：{new Date(referral.consultationSchedule.at).toLocaleString('zh-CN')} · {referral.consultationSchedule.leadCampus || '院区待确认'}</div>}
              {referral.consultationMembers.map((member, index) => <div key={index}>{index + 1}. {member.hospital} · {member.department} · {member.expert}{member.focusQuestion ? `；重点：${member.focusQuestion}` : ''}</div>)}
              请汇总院方会诊结果后在这同一份转介中回复。
            </div>}
            {referral.bookingSnapshot?.slots?.length > 0 && <div style={{ fontSize: 12, color: '#315C4D', marginTop: 8 }}>
              <b>健管确认的安排</b>{referral.bookingSnapshot.slots.map((slot, index) => <div key={index}>{slot.department} · {slot.expert}：{slot.actualAt ? new Date(slot.actualAt).toLocaleString('zh-CN') : '牵头科室接入，待协调统一时间'} · {slot.appointmentNote}</div>)}
            </div>}
            {referral.attachedHealthInfo && <AttachedHealthInfoView info={referral.attachedHealthInfo} />}
            {(referral.linkedDiseaseSnapshots?.length ? referral.linkedDiseaseSnapshots : referral.linkedDiseaseSnapshot ? [referral.linkedDiseaseSnapshot] : []).map((disease, index) => <div key={index}><b>{disease.name}</b><AttachedHealthInfoView info={{ diseaseSummary: disease.summary, diseaseCourse: disease.recentCourseEntries }} /></div>)}
          </div>
          {isReject ? (
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">拒绝原因 *</label>
              <textarea className="form-input" rows={3} value={rejectReason} onChange={e => setRejectReason(e.target.value)}
                placeholder="请说明拒绝原因..." />
            </div>
          ) : isAccept ? (
            <div style={{ padding:'12px 14px', background:'#F0F8F4', color:'#315C4D', borderRadius:8, fontSize:13, lineHeight:1.7 }}>
              接受仅表示确认接单，本次转介将进入“处理中”。整理好正式意见后，通过“填写并提交转介反馈”发送给发起方；提交后状态变为“已反馈”。
            </div>
          ) : (
            <>
              {referral.referralType !== 'external_medical' && <div className="form-group" style={{ marginBottom: 0, background: '#F7F9FC', borderRadius: 8, padding: '10px 12px' }}>
                <label className="form-label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span>📝 协作概要</span>
                  <span style={{ fontSize: 11, color: '#8AA89C', fontWeight: 400 }}>写下已知事实和协作事项，AI 仅据此整理草稿</span>
                </label>
                <textarea className="form-input" rows={2} value={summary} onChange={e => setSummary(e.target.value)}
                  placeholder="例：已联系客户确认近期记录，建议携带资料至医疗机构复诊；待回收就诊结果。" />
                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 8 }}>
                  <button type="button" className="btn btn-primary btn-sm" disabled={aiDrafting} onClick={handleAiDraft}>
                    {aiDrafting ? 'AI生成中…' : (summary.trim() ? '✨ 按概要生成草稿' : '✨ AI生成草稿')}
                  </button>
                </div>
              </div>}
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">信息整理</label>
                <textarea className="form-input" rows={3} value={responseAnalysis} onChange={e => setResponseAnalysis(e.target.value)}
                  placeholder="归纳已知事实、信息来源和待核实事项，不作诊疗判断..." />
              </div>
              <>
                <div style={{padding:'9px 12px',background:'#FFF8E8',borderRadius:8,fontSize:12,color:'#74520B'}}>健康管理团队不形成诊断、治疗或用药决策。只有确有医疗机构来源时，才在下方归档医疗信息。</div>
                {referral.referralType !== 'external_medical' && <div className="form-group" style={{marginBottom:0}}><label className="form-label">反馈类型 *</label><select className="form-input" value={consultation.feedbackType} onChange={e=>setConsultation(c=>({...c,feedbackType:e.target.value}))}><option value="internal_collaboration">内部专业协作反馈</option><option value="external_medical_record">外部医疗机构信息归档</option></select></div>}
                {consultation.feedbackType === 'external_medical_record' && <>
                  <div style={{padding:'11px 12px',background:'#EFF7FC',borderLeft:'3px solid #0077B6',borderRadius:7,fontSize:13,lineHeight:1.7}}><div style={{fontWeight:800,color:'#006AA3'}}>本次转介对象（不可修改）</div><div>{[expert.institutionName, expert.campus, expert.departmentName, expert.name && `${expert.name}${expert.title ? `（${expert.title}）` : ''}`].filter(Boolean).join(' · ') || '转介对象信息待补充'}</div></div>
                  <div style={{padding:'12px',border:'1px solid #DCE8E3',borderRadius:8,background:'#FAFCFB'}}><div style={{fontWeight:700,marginBottom:7}}>上传病历并智能提取</div><div style={{fontSize:12,color:'#65776F',marginBottom:9}}>支持图片或PDF。AI只按病历原文回填，提交前必须人工核对。</div><label className="btn btn-secondary btn-sm" style={{display:'inline-block',cursor:recordExtracting?'not-allowed':'pointer'}}>{recordExtracting?'识别中…':'选择病历文件'}<input type="file" accept="image/*,application/pdf" disabled={recordExtracting} onChange={handleMedicalRecordUpload} style={{display:'none'}} /></label>{recordProgress && <div style={{fontSize:12,color:recordProgress.startsWith('AI已')?'#1E6B50':'#0077B6',marginTop:8}}>{recordProgress}</div>}</div>
                  <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:8}}><div><label className="form-label">发生/就诊日期</label><DateField type="date" className="form-input" value={consultation.sourceDate} onChange={e=>setConsultation(c=>({...c,sourceDate:e.target.value}))}/></div><div><label className="form-label">核验状态</label><select className="form-input" value={consultation.verificationStatus} onChange={e=>setConsultation(c=>({...c,verificationStatus:e.target.value}))}><option value="pending_verification">待人工核验</option><option value="source_verified">已核对病历原件</option></select></div></div>
                  {[['diagnosis','医疗机构诊断归档'],['examinationAdvice','医疗机构检查意见归档'],['treatmentAdvice','医疗机构治疗意见归档'],['medicationAdvice','医疗机构用药医嘱归档']].map(([key,label]) => <div className="form-group" style={{ marginBottom:0 }} key={key}><label className="form-label">{label}</label><textarea className="form-input" rows={2} value={consultation[key]} onChange={e => setConsultation(c => ({...c,[key]:e.target.value}))} placeholder="上传病历后由AI自动回填，请人工核对" /></div>)}
                  <label style={{ display:'flex', alignItems:'center', gap:7, fontSize:13 }}><input type="checkbox" checked={consultation.diagnosisChanged} onChange={e => setConsultation(c => ({...c,diagnosisChanged:e.target.checked}))} />医疗机构诊断有更新，建议人工修订健康信息摘要</label>
                </>}
                {[['riskWarning','需关注事项'],['nextPlan','后续协作事项']].map(([key,label]) => <div className="form-group" style={{ marginBottom:0 }} key={key}><label className="form-label">{label}</label><textarea className="form-input" rows={2} value={consultation[key]} onChange={e => setConsultation(c => ({...c,[key]:e.target.value}))} /></div>)}
                <label style={{ display:'flex', alignItems:'center', gap:7, fontSize:13 }}><input type="checkbox" checked={consultation.noMedicalConclusion} onChange={e => setConsultation(c => ({...c,noMedicalConclusion:e.target.checked}))} />本次仅完成咨询／协调，无外部医疗信息归档</label>
              </>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">转介意见／建议{referral.requiresConclusion !== false ? ' *' : ''}</label>
                <textarea className="form-input" rows={3} value={responseOpinion} onChange={e => setResponseOpinion(e.target.value)}
                  placeholder="已完成的协调、信息反馈及下一步服务安排..." />
              </div>
            </>
          )}
        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose}>取消</button>
          <button className={`btn ${isReject ? 'btn-danger' : 'btn-primary'}`}
            onClick={handleSubmit} disabled={submitting || recordExtracting || (isReject && !rejectReason)}>
            {submitting ? '提交中...' : isAccept ? '确认接受并开始处理' : isEditFeedback ? '保存修改并重新通知' : isFeedback ? '提交转介反馈' : '确认退回'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ── 推送消息详情弹窗 ──
function PushDetailModal({ push, onClose, onNavigate }) {
  const typeColor = PUSH_TYPE_COLOR[push.type] || '#666'
  const typeLabel = PUSH_TYPE_LABEL[push.type] || push.type

  return (
    <div className="modal-overlay" onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal" style={{ maxWidth: 480 }}>
        <div className="modal-header">
          <h3 className="modal-title">消息详情</h3>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>
        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* 类型 + 阅读状态 */}
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <span style={{ padding: '3px 12px', borderRadius: 99, fontSize: 12, fontWeight: 600,
              background: typeColor + '15', color: typeColor }}>{typeLabel}</span>
            {push.readAt
              ? <span style={{ fontSize: 12, color: '#22A06B' }}>✓ 已读 · {new Date(push.readAt).toLocaleDateString('zh-CN')}</span>
              : <span style={{ fontSize: 12, color: '#D97706', fontWeight: 500 }}>● 未读</span>}
          </div>

          {/* 标题 */}
          <div>
            <div style={{ fontSize: 11, color: '#8AA89C', marginBottom: 4 }}>推送标题</div>
            <div style={{ fontSize: 16, fontWeight: 700, color: '#1A2B24' }}>{push.title}</div>
          </div>

          {/* 内容 */}
          {push.content && (
            <div>
              <div style={{ fontSize: 11, color: '#8AA89C', marginBottom: 4 }}>推送内容</div>
              <div style={{ fontSize: 14, color: '#4A6558', lineHeight: 1.7, whiteSpace: 'pre-wrap',
                background: '#f9f7f3', borderRadius: 8, padding: '10px 14px' }}>{push.content}</div>
            </div>
          )}

          {/* 会员信息 */}
          {push.patientId && (
            <div style={{ background: '#f0f9f5', borderRadius: 8, padding: '10px 14px' }}>
              <div style={{ fontSize: 11, color: '#8AA89C', marginBottom: 4 }}>接收会员</div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <span style={{ fontWeight: 600, color: '#1A2B24' }}>{push.patientId.name}</span>
                  <span style={{ fontSize: 12, color: '#8AA89C', marginLeft: 8 }}>{push.patientId.phone}</span>
                </div>
                <button className="btn btn-secondary btn-sm"
                  onClick={() => { onNavigate(`/patients/${push.patientId._id}`); onClose() }}>
                  查看档案
                </button>
              </div>
            </div>
          )}

          {/* 推送时间 */}
          <div style={{ fontSize: 12, color: '#aaa' }}>
            推送时间：{new Date(push.createdAt).toLocaleString('zh-CN')}
          </div>

          {/* 产品/服务推送：跳转商城 */}
          {(push.type === 'product' || push.type === 'supplement') && push.linkUrl && (
            <a href={push.linkUrl} target="_blank" rel="noopener noreferrer"
              style={{ display: 'block', textAlign: 'center', padding: '10px', background: '#1E6B50',
                color: '#fff', borderRadius: 8, textDecoration: 'none', fontSize: 14, fontWeight: 500 }}>
              🛍 查看商品详情
            </a>
          )}
        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  )
}

// ── 回复用户留言弹窗 ──
function ReplyModal({ userId, userName, onClose, onSent }) {
  const [content, setContent] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [err, setErr] = useState('')

  const handleSubmit = async () => {
    if (!content.trim()) { setErr('请输入回复内容'); return }
    setSubmitting(true)
    try {
      await staffAPI.replyToUser(userId, content.trim())
      onSent()
    } catch (e) {
      setErr(e.message || '发送失败')
    } finally { setSubmitting(false) }
  }

  return (
    <div className="modal-overlay" onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal" style={{ maxWidth: 440 }}>
        <div className="modal-header">
          <h3 className="modal-title">回复 {userName}</h3>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>
        <div className="modal-body">
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">回复内容</label>
            <textarea className="form-input" rows={4} value={content}
              onChange={e => { setContent(e.target.value); setErr('') }}
              placeholder="输入回复内容，用户将在消息中心收到您的回复..." />
          </div>
          {err && <div style={{ color: '#DC3545', fontSize: 13, marginTop: 6 }}>{err}</div>}
        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose}>取消</button>
          <button className="btn btn-primary" onClick={handleSubmit} disabled={submitting}>
            {submitting ? '发送中...' : '发送回复'}
          </button>
        </div>
      </div>
    </div>
  )
}

function ThreadVoiceMessage({ message, userId, roleKey }) {
  const [text, setText] = useState(message.audioTranscript || '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { if (message.audioTranscript) setText(message.audioTranscript) }, [message.audioTranscript])
  const convert = async () => {
    if (busy) return
    setBusy(true); setError('')
    try {
      const result = await staffAPI.transcribeUserVoice(userId, message._id, roleKey)
      setText(result.data.text)
    } catch (e) { setError(e.message || '转文字失败，原语音仍可播放') }
    finally { setBusy(false) }
  }
  return <div className="staff-thread-voice-message">
    <ChatVoicePlayer src={message.audioUrl.startsWith('/') ? `${API_ORIGIN}${message.audioUrl}` : message.audioUrl} duration={message.audioDuration}/>
    {text ? <p className="staff-thread-transcript">转写：{text}</p> : <button type="button" disabled={busy} onClick={convert}>{busy ? '正在转文字…' : '转文字'}</button>}
    {error && <p role="alert">{error}</p>}
  </div>
}

// ── 对话线程弹窗 ──
function ThreadModal({ userId, userName, roleKey, onClose, onSent, onNavigate }) {
  const androidStaff = navigator.userAgent.includes('JiayiCareStaffAndroid/')
  const staffId = (() => { try { return String(JSON.parse(localStorage.getItem('jy_staff_info'))?._id || '') } catch { return '' } })()
  const tapVoice = window.matchMedia?.('(pointer: coarse)').matches || false
  const toast = useToast()
  const [previewImageUrl, setPreviewImageUrl] = useState('')
  const [messages, setMessages] = useState([])
  const [proxyOrders, setProxyOrders] = useState([])
  const [loading, setLoading] = useState(true)
  const [content, setContent] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [err, setErr] = useState('')
  const [replyImages, setReplyImages] = useState([])
  const [replyFile, setReplyFile] = useState(null)
  const [recording, setRecording] = useState(false)
  const [recordSeconds, setRecordSeconds] = useState(0)
  const [recordCancelling, setRecordCancelling] = useState(false)
  const [voiceMode, setVoiceMode] = useState(false)
  const [emojiOpen, setEmojiOpen] = useState(false)
  const [threadMenuOpen, setThreadMenuOpen] = useState(false)
  const [attachmentOpen,setAttachmentOpen]=useState(false)
  const [humanActive, setHumanActive] = useState(false)
  const scrollRef = useRef(null)
  const recorderRef = useRef(null)
  const recordStreamRef = useRef(null)
  const recordStartedRef = useRef(0)
  const cancelledRecordingRef = useRef(false)
  const recordPointerYRef = useRef(0)
  const recordCancelRef = useRef(false)
  const presenceSessionRef = useRef(`staff-${Date.now()}-${Math.random().toString(36).slice(2)}`)

  const ROLE_LABEL = { doctor: '健康顾问', nutritionist: '营养师', manager: '健管师', planner: '健康规划师', medicalAssistant: '就医专员' }
  const selectReplyImages = event => {
    Array.from(event.target.files || []).slice(0, 9 - replyImages.length).forEach(file => {
      const reader = new FileReader()
      reader.onload = () => setReplyImages(value => [...value, { data: reader.result, mimeType: file.type || 'image/jpeg' }].slice(0, 9))
      reader.readAsDataURL(file)
    })
    event.target.value = ''
    setThreadMenuOpen(false)
    setVoiceMode(false)
  }
  const selectReplyFile = async event => {
    const file = event.target.files?.[0]
    event.target.value = ''
    setThreadMenuOpen(false)
    if (!file) return
    try { setReplyFile(await readChatFile(file)); setErr(''); setVoiceMode(false) }
    catch (error) { setErr(error.message) }
  }

  useEffect(() => {
    if (roleKey !== 'planner') return
    let active = true
    staffAPI.getPatientOrders(userId).then(res => {
      const current = (res.data || []).filter(order => /医疗代诊/.test(order.serviceName || '')
        && order.paymentStatus === 'paid'
        && ['paid', 'fulfilling', 'partially_refunded'].includes(order.tradeStatus)
        && ['pending', 'scheduled'].includes(order.status))
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      if (active) setProxyOrders(current)
    }).catch(() => { if (active) setProxyOrders([]) })
    return () => { active = false }
  }, [userId, roleKey])

  useEffect(() => {
    let active = true
    const sessionId = presenceSessionRef.current
    const heartbeat = () => staffAPI.setChatHumanActive(userId, true, roleKey, { sessionId, heartbeat: true }).then(res => { if (active) setHumanActive(!!res.humanActive) }).catch(() => {})
    staffAPI.setChatHumanActive(userId, true, roleKey, { sessionId }).then(res => { if (active) setHumanActive(!!res.humanActive) }).catch(() => {})
    const timer = setInterval(heartbeat, 30000)
    return () => {
      active = false
      clearInterval(timer)
      staffAPI.setChatHumanActive(userId, false, roleKey, { sessionId }).catch(() => {})
    }
  }, [userId, roleKey])

  const loadThread = async () => {
    try {
      const res = await staffAPI.getUserMessageThread(userId, roleKey)
      setMessages(previous => reconcileConversationMessages(previous, res.data || []))
      setHumanActive(!!res.humanActive)
    } catch { /* ignore */ }
    finally { setLoading(false) }
  }

  useEffect(() => { loadThread() }, [userId, roleKey])
  useEffect(() => {
    const timer = setInterval(loadThread, 3000)
    return () => clearInterval(timer)
  }, [userId, roleKey])
  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages])
  useEffect(() => () => { recorderRef.current?.state === 'recording' && recorderRef.current.stop(); recordStreamRef.current?.getTracks?.().forEach(track => track.stop()) }, [])
  useEffect(() => {
    if (!recording) return
    setRecordSeconds(0)
    const timer = setInterval(() => setRecordSeconds(Math.min(60, Math.floor((Date.now() - recordStartedRef.current) / 1000))), 250)
    return () => clearInterval(timer)
  }, [recording])

  const startVoice = async () => {
    if (recording || submitting) return
    cancelledRecordingRef.current = false
    try {
      if (nativeRecorderAvailable()) {
        const native = nativeRecorder(async audio => {
          setRecording(false)
          if (audio.duration < 0.6) { setErr('说话时间太短'); return }
          setSubmitting(true)
          try {
            await staffAPI.replyToUser(userId, '', [], audio)
            setHumanActive(true)
            onSent(); await loadThread()
          } catch (e) { setErr(e.message || '语音发送失败') }
          finally { setSubmitting(false) }
        })
        recorderRef.current = { state: 'recording', stop: () => native.stop(false), cancel: () => native.stop(true) }
        recordStartedRef.current = Date.now()
        setRecording(true)
        setTimeout(() => { if (recorderRef.current?.state === 'recording') stopVoice() }, 60000)
        return
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find(type => window.MediaRecorder?.isTypeSupported?.(type)) || ''
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
      const chunks = []
      recorder.ondataavailable = event => { if (event.data?.size) chunks.push(event.data) }
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop())
        setRecording(false)
        if (cancelledRecordingRef.current) return
        const duration = Math.max(1, Math.min(60, Math.ceil((Date.now() - recordStartedRef.current) / 1000)))
        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' })
        const reader = new FileReader()
        reader.onload = async () => {
          setSubmitting(true)
          try {
            await staffAPI.replyToUser(userId, '', [], { data: reader.result, mimeType: blob.type || 'audio/webm', duration })
            setHumanActive(true)
            onSent(); await loadThread()
          } catch (e) { setErr(e.message || '语音发送失败') }
          finally { setSubmitting(false) }
        }
        reader.readAsDataURL(blob)
      }
      recorderRef.current = recorder; recordStreamRef.current = stream; recordStartedRef.current = Date.now()
      recorder.start(); setRecording(true)
      setTimeout(() => { if (recorder.state === 'recording') recorder.stop() }, 60000)
    } catch (error) { setErr(error.message || '无法使用麦克风，请检查浏览器权限') }
  }

  const stopVoice = () => {
    if (recorderRef.current?.state === 'recording') {
      const recorder = recorderRef.current
      recorderRef.current = null
      Promise.resolve(recorder.stop()).catch(error => setErr(error.message || '语音发送失败'))
      setRecording(false)
    }
  }

  const cancelVoice = () => {
    if (recorderRef.current?.state !== 'recording') return
    const recorder = recorderRef.current
    recorderRef.current = null
    cancelledRecordingRef.current = true
    Promise.resolve(recorder.cancel ? recorder.cancel() : recorder.stop()).catch(() => {})
    setRecording(false)
  }

  const toggleHumanMode = async () => {
    try {
      const res = await staffAPI.setChatHumanActive(userId, !humanActive, roleKey)
      setHumanActive(!!res.humanActive)
      toast(res.humanActive ? '已接手，AI助理暂停回复' : '已退出接手，AI助理恢复承接')
    } catch (e) { toast(e.message || '切换失败') }
  }

  const handleSend = async () => {
    if (!content.trim() && !replyImages.length && !replyFile) { setErr('请输入回复内容或选择文件'); return }
    setSubmitting(true); setErr('')
    try {
      await staffAPI.replyToUser(userId, content.trim(), replyImages.map(({data,mimeType})=>({data,mimeType})), null, replyFile)
      setHumanActive(true)
      setContent('')
      setReplyImages([])
      setReplyFile(null)
      onSent()
      await loadThread()
    } catch (e) { setErr(e.message || '发送失败') }
    finally { setSubmitting(false) }
  }

  const recallMessage = async message => {
    if (submitting || !window.confirm('确定撤回这条消息吗？')) return
    setSubmitting(true); setErr('')
    try {
      await staffAPI.recallChatMessage(message._id)
      setMessages(rows => rows.filter(row => String(row._id) !== String(message._id)))
      onSent(); await loadThread()
    } catch (error) { setErr(error.message || '撤回失败') }
    finally { setSubmitting(false) }
  }

  const fmtTime = t => new Date(t).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

  const reviewAI = async (message, action) => {
    try {
      await staffAPI.reviewNutritionAIMessage(message._id, action, message.content)
      await loadThread()
      toast(action === 'approve' ? '审核通过，已推送给客户' : '已驳回AI草稿')
    } catch (e) { toast(e.message || '审核失败') }
  }

  return (
    <div className="modal-overlay" onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal staff-thread-modal" style={{ width: 'min(860px, 94vw)', maxWidth: 860, height: '78vh', display: 'flex', flexDirection: 'column' }}>
        {androidStaff && <div className="staff-thread-mobile-header">
          <button type="button" className="staff-thread-back" aria-label="返回用户留言" onClick={onClose}>‹</button>
          <div className="staff-thread-mobile-heading"><strong>与 {userName} 的对话</strong><small>{ROLE_LABEL[roleKey] || roleKey} · {humanActive ? '人工沟通' : 'AI助理承接'}</small></div>
          <button type="button" className="staff-thread-more" aria-label="更多会话操作" onClick={() => setThreadMenuOpen(value => !value)}>…</button>
          {threadMenuOpen && <div className="staff-thread-menu">
            {onNavigate && <button type="button" onClick={() => { onNavigate(`/patients/${userId}?tab=reports`); onClose() }}>查看原始资料</button>}
            {proxyOrders.map(order => onNavigate && <button key={order._id} type="button" onClick={() => { onNavigate(`/patients/${userId}?openChat=1`, { state: { serviceBooking: { sourceOrderId: order } } }); onClose() }}>确认代诊订单{proxyOrders.length > 1 ? ` ${order.orderNo || String(order._id).slice(-6)}` : ''}</button>)}
          </div>}
        </div>}
        <div className="modal-header staff-thread-desktop-header" style={{ flexShrink: 0 }}>
          <div>
            <h3 className="modal-title">与 {userName} 的对话</h3>
            <div style={{ fontSize: 12, color: humanActive ? '#D97706' : '#22A06B', marginTop: 2 }}>频道：{ROLE_LABEL[roleKey] || roleKey} · {roleKey === 'medicalAssistant' ? '人工沟通' : humanActive ? '人工已接手，AI静默' : 'AI助理承接中'}</div>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            {proxyOrders.map(order => onNavigate && <button key={order._id} className="btn btn-primary btn-sm" onClick={() => { onNavigate(`/patients/${userId}?openChat=1`, { state: { serviceBooking: { sourceOrderId: order } } }); onClose() }}>确认代诊订单{proxyOrders.length > 1 ? ` ${order.orderNo || String(order._id).slice(-6)}` : ''}</button>)}
            {onNavigate && <button className="btn btn-secondary btn-sm" onClick={() => { onNavigate(`/patients/${userId}?tab=reports`); onClose() }}>查看原始资料</button>}
            <button className="modal-close" onClick={onClose}>✕</button>
          </div>
        </div>

        <div ref={scrollRef} style={{ flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', padding: '16px 20px 36px', display: 'flex', flexDirection: 'column', gap: 12, background: '#faf9f6', scrollPaddingBottom: 36 }}>
          {loading ? (
            <div style={{ textAlign: 'center', color: '#aaa', padding: 40 }}>加载中...</div>
          ) : messages.length === 0 ? (
            <div style={{ textAlign: 'center', color: '#aaa', padding: 40 }}>暂无消息记录</div>
          ) : messages.map(m => {
            const isUser = m.type === 'user'
            return (
              <div key={m._id} style={{ display: 'flex', flexDirection: isUser ? 'row' : 'row-reverse', alignItems: 'flex-end', gap: 8 }}>
                <div style={{ width: 32, height: 32, borderRadius: '50%', background: isUser ? '#E0D9CE' : '#1E6B5020',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 600,
                  color: isUser ? '#4A6558' : '#1E6B50', flexShrink: 0 }}>
                  {isUser ? (userName?.[0] || '?') : '医'}
                </div>
                <div style={{ maxWidth: '72%' }}>
                  <div style={{ fontSize: 11, color: '#aaa', marginBottom: 3, textAlign: isUser ? 'left' : 'right', display: 'flex', alignItems: 'center', gap: 4, justifyContent: isUser ? 'flex-start' : 'flex-end' }}>
                    <span>{isUser ? userName : m.sender} · {fmtTime(m.createdAt)}</span>
                    {m.isAI && (
                      <span style={{ fontSize: 10, fontWeight: 700, color: '#D97706', background: '#D9780618', padding: '1px 6px', borderRadius: 99 }}>AI已代答</span>
                    )}
                  </div>
                  <div className={`staff-thread-bubble ${isUser?'is-incoming':'is-own'}`} style={{
                    padding: '10px 14px', borderRadius: isUser ? '4px 16px 16px 16px' : '16px 4px 16px 16px',
                    background: isUser ? '#fff' : (m.isAI ? '#D97706' : '#1E6B50'), color: isUser ? '#1A2B24' : '#fff',
                    fontSize: 14, lineHeight: 1.6, whiteSpace: 'pre-wrap',
                    boxShadow: '0 1px 3px rgba(0,0,0,0.08)',
                  }}>
                    {(m.imageUrls?.length ? m.imageUrls : (m.imageUrl ? [m.imageUrl] : [])).map(url => <img key={url} src={url} alt="沟通图片" onClick={() => setPreviewImageUrl(url)} style={{ display: 'block', maxWidth: '100%', maxHeight: 220, borderRadius: 8, marginBottom: 6, cursor: 'zoom-in' }} />)}
                    {m.audioUrl && <ThreadVoiceMessage message={m} userId={userId} roleKey={roleKey} />}
                    {m.fileUrl && (m.fileMimeType?.startsWith('image/')
                      ? <img src={m.fileUrl} alt={m.fileName || '沟通图片'} onClick={() => setPreviewImageUrl(m.fileUrl)} style={{display:'block',maxWidth:'100%',maxHeight:220,borderRadius:8,marginBottom:6,cursor:'zoom-in'}} />
                      : <a href={m.fileUrl} target="_blank" rel="noreferrer" download={m.fileName} style={{display:'block',color:isUser?'#1e6b50':'#fff',fontWeight:700,overflowWrap:'anywhere'}}>📎 {m.fileName || '查看文件'}</a>)}
                    {(!m.audioUrl || m.content !== '[语音消息]') && (!m.fileUrl || m.content !== '[文件]') && m.content}
                  </div>
                  {!isUser && String(m.senderStaffId || '') === staffId && Date.now() - new Date(m.createdAt).getTime() <= 120000 &&
                    <button type="button" className="btn btn-secondary btn-sm" disabled={submitting} onClick={() => recallMessage(m)} style={{display:'block',marginTop:4,marginLeft:'auto'}}>撤回</button>}
                  {roleKey === 'nutritionist' && m.aiGenerated && m.aiReviewStatus === 'pending' && (
                    <div style={{ display: 'flex', gap: 6, marginTop: 6, justifyContent: 'flex-end' }}>
                      <button className="btn btn-secondary btn-sm" onClick={() => reviewAI(m, 'reject')}>驳回</button>
                      <button className="btn btn-primary btn-sm" onClick={() => reviewAI(m, 'approve')}>审核并推送</button>
                    </div>
                  )}
                </div>
              </div>
            )
          })}
          <div aria-hidden="true" style={{ height: 8, flexShrink: 0 }} />
        </div>

        <div className="staff-thread-composer-wrap" style={{ flexShrink: 0, padding: '12px 20px', borderTop: '1px solid #f0ede8', background: '#fff' }}>
          {replyImages.length > 0 && <div style={{display:'flex',gap:8,marginBottom:8,flexWrap:'wrap'}}>{replyImages.map((img,i)=><div key={i} style={{position:'relative'}}><img src={img.data} alt="待发送" style={{width:58,height:58,objectFit:'cover',borderRadius:8}}/><button type="button" onClick={()=>setReplyImages(v=>v.filter((_,x)=>x!==i))} style={{position:'absolute',right:-4,top:-4,border:0,borderRadius:10,background:'#DC3545',color:'#fff'}}>×</button></div>)}</div>}
          {replyFile && <div style={{display:'flex',alignItems:'center',gap:8,marginBottom:8,fontSize:13}}>📎 {replyFile.name}<button type="button" onClick={()=>setReplyFile(null)} aria-label="移除文件">×</button></div>}
          {androidStaff && <div className="staff-thread-mobile-composer">
            {recording && <div className={`staff-thread-voice-status${recordCancelling ? ' is-cancelling' : ''}`} role="status"><strong>● {recordSeconds} 秒</strong><span>{recordCancelling ? '松开取消' : '正在录音 · 上滑取消'}</span></div>}
            <button type="button" aria-label={voiceMode ? '切换到文字' : '切换到语音'} onClick={() => { if (!recording) { setVoiceMode(value => !value); setEmojiOpen(false);setAttachmentOpen(false) } }}>{voiceMode ? <Keyboard size={28}/> : <AudioLines size={28}/>}</button>
            {voiceMode
              ? <button type="button" className={`staff-thread-record-button${recording ? ' is-recording' : ''}`} disabled={submitting} onPointerDown={event => { recordPointerYRef.current = event.clientY; recordCancelRef.current = false; setRecordCancelling(false); try { event.currentTarget.setPointerCapture?.(event.pointerId) } catch { /* gesture can continue without capture */ } void startVoice() }} onPointerMove={event => { if (recording) { recordCancelRef.current = recordPointerYRef.current - event.clientY > 60; setRecordCancelling(recordCancelRef.current) } }} onPointerUp={() => recordCancelRef.current ? cancelVoice() : stopVoice()} onPointerCancel={cancelVoice}>{recording ? '松开发送，上滑取消' : '按住说话'}</button>
              : <textarea className="form-input" rows={1} aria-label="输入回复" value={content} onChange={event => { setContent(event.target.value); setErr('') }} placeholder="给客户发送消息…" />}
            <div className="staff-thread-emoji-control"><button type="button" aria-label="选择表情" disabled={recording} onClick={() => { setVoiceMode(false); setEmojiOpen(value => !value);setAttachmentOpen(false) }}><Smile size={28}/></button>
              {emojiOpen && <div className="staff-thread-emoji-list">{['😊','🙂','🙏','👍','❤️','🌹','💪','✅'].map(emoji => <button key={emoji} type="button" onClick={() => { setContent(value => value + emoji); setEmojiOpen(false) }}>{emoji}</button>)}</div>}
            </div>
            {!voiceMode && (content.trim() || replyImages.length || replyFile) ? <button type="button" className="staff-thread-mobile-send" disabled={submitting || (!content.trim() && !replyImages.length && !replyFile)} onClick={handleSend}>{submitting ? '…' : '发送'}</button> : <button type='button' aria-label='添加图片或文件' onClick={()=>{setAttachmentOpen(v=>!v);setEmojiOpen(false)}}><CirclePlus size={28}/></button>}
          </div>}
          {androidStaff&&attachmentOpen&&<div className='chat-attachment-panel'><label><ImageIcon size={28}/><span>图片</span><input type='file' accept='image/*' multiple hidden onChange={selectReplyImages}/></label><label><FileText size={28}/><span>文件</span><input type='file' accept='.pdf,.docx,.xlsx,.pptx' hidden onChange={selectReplyFile}/></label></div>}
          {!androidStaff && <div className="staff-thread-composer" style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
            <label className="btn btn-secondary" style={{alignSelf:'stretch',display:'flex',alignItems:'center',cursor:'pointer'}}>图片<input type="file" accept="image/*" multiple hidden onChange={e=>{Array.from(e.target.files||[]).slice(0,9-replyImages.length).forEach(file=>{const reader=new FileReader();reader.onload=()=>setReplyImages(v=>[...v,{data:reader.result,mimeType:file.type||'image/jpeg'}].slice(0,9));reader.readAsDataURL(file)});e.target.value='' }}/></label>
            <label className="btn btn-secondary" style={{alignSelf:'stretch',display:'flex',alignItems:'center',cursor:'pointer'}}>文件<input type="file" accept=".pdf,.docx,.xlsx,.pptx" hidden onChange={selectReplyFile} /></label>
            <button type="button" className={recording ? 'btn btn-danger staff-thread-voice' : 'btn btn-secondary staff-thread-voice'} onClick={tapVoice ? () => recording ? stopVoice() : startVoice() : undefined} onMouseDown={tapVoice ? undefined : startVoice} onMouseUp={tapVoice ? undefined : stopVoice} onMouseLeave={tapVoice ? undefined : stopVoice} disabled={submitting} style={{ alignSelf: 'stretch' }}>{recording ? (tapVoice ? '点此发送语音' : '松开发送') : (tapVoice ? '点此录音' : '按住说话')}</button>
            <textarea className="form-input" rows={2} value={content}
              onChange={e => { setContent(e.target.value); setErr('') }}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend() } }}
              placeholder="输入回复，Enter 发送，Shift+Enter 换行..."
              style={{ flex: 1, resize: 'none', fontSize: 13 }} />
            <button className="btn btn-primary" onClick={handleSend} disabled={submitting} style={{ alignSelf: 'stretch' }}>
              {submitting ? '…' : '发送'}
            </button>
          </div>}
          {err && <div className="staff-thread-error" role="alert" style={{ color: '#DC3545', fontSize: 12, marginTop: 4 }}>{err}</div>}
        </div>
      </div>
      {previewImageUrl && <div role="dialog" aria-label="查看会话图片" onClick={() => setPreviewImageUrl('')} style={{ position: 'fixed', inset: 0, zIndex: 10001, background: 'rgba(0,0,0,.82)', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'zoom-out' }}><img src={previewImageUrl} alt="会话原图" onClick={event => event.stopPropagation()} style={{ maxWidth: '94vw', maxHeight: '88vh', objectFit: 'contain' }} /><button type="button" onClick={() => setPreviewImageUrl('')} aria-label="关闭图片" style={{ position: 'absolute', top: 16, right: 20, fontSize: 28, color: '#fff', background: 'none', border: 0, cursor: 'pointer' }}>×</button></div>}
    </div>
  )
}

// ── 附带健康档案展示组件 ──
const HEALTH_SECTION_LABELS = {
  basicInfo:       '基本信息',
  foodAllergy:     '食物过敏',
  drugAllergy:     '药物过敏',
  medicalHistory:  '既往病史',
  specialDiseases: '既往病史／慢病记录（非专病档案）',
  familyHistory:   '家族史',
  longTermMeds:    '长期用药',
  longTermSups:    '长期营养补剂',
  dietSummary:     '膳食调查概述',
  latestVitals:    '近期健康数据记录',
  allergies:       '过敏史',
  medications:     '当前用药',
  surgeries:       '手术史',
  recentSymptoms:  '近期症状',
  currentMedications: '当前用药',
  currentSupplements: '当前营养素补充',
  screeningRecords: '专项筛查项目与结果',
  diseaseHistory: '疾病史与当前状态',
  medicationRecords: '用药记录（含状态与时间）',
  supplementRecords: '营养补充记录（含状态与时间）',
  diseaseSummary: '首次健康信息摘要',
  diseaseCourse: '后续健康变化与医疗机构诊疗归档',
}

const DISEASE_FIELD_LABELS = {
  chiefComplaint:'主诉／主要健康诉求', presentIllness:'首次发病与既往经过', physicalExam:'医疗机构检查信息',
  epidemiologicalHistory:'相关接触／流行病学信息', initialDiagnosis:'医疗机构诊断归档', currentMedication:'医疗机构治疗及用药信息',
  content:'健康及症状变化', examination:'医疗机构检查信息', diagnosis:'医疗机构诊断归档', medicationChange:'用药医嘱变化',
  treatmentResponse:'治疗后反馈', nextPlan:'后续安排', sourceInstitution:'来源医疗机构',
}

const formatDate = value => value ? new Date(value).toLocaleDateString('zh-CN') : '日期未记录'

const HEALTH_SECTION_ORDER = [
  'basicInfo', 'allergies', 'foodAllergy', 'drugAllergy', 'medicalHistory', 'specialDiseases',
  'familyHistory', 'surgeries', 'diseaseSummary', 'diseaseCourse', 'recentSymptoms',
  'medicationRecords', 'supplementRecords', 'medications', 'longTermMeds', 'longTermSups',
  'latestVitals', 'dietSummary',
]

const formatHealthValue = value => {
  if (Array.isArray(value)) return value.map(item => typeof item === 'object'
    ? Object.values(item).filter(Boolean).join(' · ')
    : item).join('；')
  if (typeof value === 'object') return Object.entries(value).filter(([, item]) => item)
    .map(([key, item]) => `${key}：${Array.isArray(item) ? item.join('、') : item}`).join('；')
  return String(value)
}

function HealthRecordList({ records, supplement = false }) {
  const active = records.filter(item => item?.状态 !== '已停用')
  const stopped = records.filter(item => item?.状态 === '已停用')
  const renderGroup = (title, items, stoppedGroup) => items.length > 0 && (
    <div style={{ marginTop: 7 }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: stoppedGroup ? '#8A6B61' : '#1E6B50', marginBottom: 5 }}>
        {title}（{items.length}）
      </div>
      <div style={{ display: 'grid', gap: 6 }}>
        {items.map((item, index) => (
          <div key={index} style={{ padding: '8px 10px', background: stoppedGroup ? '#FAF8F7' : '#FFFFFF', border: `1px solid ${stoppedGroup ? '#E8DFDB' : '#D8E8E1'}`, borderRadius: 7 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <strong style={{ color: '#173B2E', fontSize: 12 }}>{item?.药品 || item?.名称 || (supplement ? '未命名补充剂' : '未命名药品')}</strong>
              <span style={{ padding: '2px 7px', borderRadius: 10, fontSize: 10, fontWeight: 700, color: stoppedGroup ? '#8A4B3D' : '#176B4D', background: stoppedGroup ? '#F5E8E4' : '#E7F5EF' }}>{item?.状态 || '状态未记录'}</span>
            </div>
            <div style={{ color: '#60756B', fontSize: 11, lineHeight: 1.65, marginTop: 4 }}>
              <span>时间：{item?.开始时间 || '未记录'} → {item?.结束或停用时间 || '—'}</span>
              {item?.用法 && <span style={{ marginLeft: 12 }}>用法：{item.用法}</span>}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
  return <>{renderGroup(supplement ? '补充中／待审核' : '使用中／待审核', active, false)}{renderGroup('已停用', stopped, true)}</>
}

function AttachedHealthInfoView({ info }) {
  const [expanded, setExpanded] = useState(false)
  if (!info) return null
  const sections = Object.keys(info).filter(k => {
    const v = info[k]
    return v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0)
  }).sort((a, b) => {
    const ai = HEALTH_SECTION_ORDER.indexOf(a); const bi = HEALTH_SECTION_ORDER.indexOf(b)
    return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi)
  })
  if (sections.length === 0) return null
  const medicationCount = ['medicationRecords', 'supplementRecords'].reduce((total, key) => total + (Array.isArray(info[key]) ? info[key].length : 0), 0)

  return (
    <div style={{ marginTop: 10, padding: expanded ? '12px 14px' : '9px 14px', background: '#F5F9FC', borderRadius: 9, borderLeft: '4px solid #0077B6' }}>
      <button type="button" onClick={() => setExpanded(value => !value)} style={{ width:'100%', border:0, padding:0, background:'transparent', display:'flex', alignItems:'center', justifyContent:'space-between', gap:12, cursor:'pointer', textAlign:'left' }}>
        <span style={{ fontSize: 13, color: '#006EAA', fontWeight: 700 }}>附带健康档案 <span style={{ color:'#7895A3', fontWeight:500 }}>· {sections.length} 项{medicationCount ? ` · ${medicationCount} 条用药/补充记录` : ''}</span></span>
        <span style={{ color:'#0077B6', fontSize:12, fontWeight:700, whiteSpace:'nowrap' }}>{expanded ? '收起 ▲' : '展开查看 ▼'}</span>
      </button>
      {expanded && <div style={{ marginTop:9 }}>{sections.map(k => {
        const v = info[k]
        const label = HEALTH_SECTION_LABELS[k] || k
        if (k === 'screeningRecords' && Array.isArray(v)) return <ReferralScreeningList key={k} records={v} />
        if ((k === 'medicationRecords' || k === 'supplementRecords') && Array.isArray(v)) {
          return <div key={k} style={{ padding: '9px 10px', background: '#EDF5F1', borderRadius: 8, marginBottom: 8 }}><div style={{ color:'#355E4F', fontSize:12, fontWeight:700 }}>{label}</div><HealthRecordList records={v} supplement={k === 'supplementRecords'} /></div>
        }
        if (k === 'diseaseSummary' && typeof v === 'object') {
          const rows = Object.entries(v).filter(([key, value]) => DISEASE_FIELD_LABELS[key] && String(value || '').trim())
          return <div key={k} style={{ padding:'9px 10px', background:'#FFFFFF', border:'1px solid #DCE8E3', borderRadius:8, marginBottom:8 }}><div style={{ color:'#355E4F', fontSize:12, fontWeight:700, marginBottom:6 }}>{label}</div>{rows.map(([key,value]) => <div key={key} style={{ fontSize:12, color:'#1A2B24', lineHeight:1.65, marginBottom:4 }}><span style={{ color:'#60756B', fontWeight:600 }}>{DISEASE_FIELD_LABELS[key]}：</span>{String(value)}</div>)}</div>
        }
        if (k === 'diseaseCourse' && Array.isArray(v)) {
          return <div key={k} style={{ padding:'9px 10px', background:'#FFFFFF', border:'1px solid #DCE8E3', borderRadius:8, marginBottom:8 }}><div style={{ color:'#355E4F', fontSize:12, fontWeight:700, marginBottom:4 }}>{label}</div>{v.map((entry,index) => <div key={index} style={{ padding:'7px 0', borderTop:index ? '1px solid #DCE8E3':'none', fontSize:12, lineHeight:1.65 }}><div style={{ color:'#60756B', fontWeight:600, marginBottom:3 }}>{formatDate(entry.occurredAt)}{entry.sourceInstitution ? ` · ${entry.sourceInstitution}` : ''}</div>{Object.entries(entry).filter(([key,value]) => DISEASE_FIELD_LABELS[key] && String(value || '').trim()).map(([key,value]) => <div key={key}><span style={{ color:'#60756B' }}>{DISEASE_FIELD_LABELS[key]}：</span>{String(value)}</div>)}</div>)}</div>
        }
        return (
          <div key={k} style={{ padding: '7px 9px', background: '#FFFFFF', border: '1px solid #E1EAE6', borderRadius: 7, fontSize: 12, color: '#1A2B24', lineHeight: 1.65, marginBottom: 6 }}>
            <div style={{ color: '#4A6558', fontWeight: 700, marginBottom: 2 }}>{label}</div>
            <div>{formatHealthValue(v)}</div>
          </div>
        )
      })}</div>}
    </div>
  )
}
