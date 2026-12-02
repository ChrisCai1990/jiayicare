import { ensureAiDataConsent, manageAiDataConsent } from '../../utils/aiDataConsent';
import { openChatFile } from '../../utils/openChatFile';
import MedicalReferences from '../../components/MedicalReferences';
import React, { useState, useCallback, useRef, useEffect } from 'react';
import { View, Text, Input, ScrollView, Image } from '@tarojs/components';
import Taro, { useDidShow, useDidHide } from '@tarojs/taro';
import { colors, spacing, radius, shadow } from '../../theme';
import { inAppServiceGroupAPI, messagesAPI, pushRecordsAPI, questionnaireAPI, servicesAPI, userAPI, ttsAPI } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../i18n';
import useNavBar from '../../hooks/useNavBar';
import { storedArchiveId } from '../../hooks/useArchiveSubject';
import Icon from '../../components/Icon';
import { chooseBrowserFile } from '../../utils/chooseBrowserFile';
import { readChatFile } from '../../utils/readChatFile';
import ChatAttachment from '../../components/ChatAttachment';
import { chooseImageWithPrivacy, showImagePickerError } from '../../utils/imagePicker';
import { requestWechatPayment, waitForPayment } from '../../utils/wechatPay';
import { refreshUnreadBadge, withUnreadBadgeUpdate } from '../../utils/unreadBadge';
import { consumeManagerConversation } from '../../utils/managerConversation';
import { createRefreshController } from '../../utils/refreshController';
import { maxFundDeduction as maxSingleFundDeduction, maxGroupFundDeduction } from '../../utils/healthFundCheckout';

// 完整对齐 app/src/screens/messages/MessagesScreen.js 的固定角色分组方案。
// 简化点：
// - 小程序无 EventSource(SSE) 支持，会话内用 10 秒轮询代替实时推送（app端是SSE）
// - 小程序无 EventSource，但会话文字和语音均支持单播放器播放
const ROLE_DEFS = [
  { key: 'doctor', label: '健康顾问', icon: '🩺', color: colors.primary, aiEnabled: true },
  { key: 'manager', label: '健管专员', icon: '🧑‍💼', color: '#D97706', aiEnabled: true },
  { key: 'planner', label: '健康规划师', icon: '🗺️', color: '#2563EB', aiEnabled: true },
  { key: 'nutritionist', label: '营养师', icon: '🥗', color: '#059669', aiEnabled: true },
  { key: 'medicalAssistant', label: '就医专员', icon: '🏥', color: '#7C3AED', aiEnabled: false },
];

const EXTRA_TEAM_META = {
  specialist: { label: '专科医师', icon: '🏥', color: '#2563EB' },
  tcmDoctor: { label: '中医师', icon: '🌿', color: '#7C3AED' },
  psychologist: { label: '心理咨询师', icon: '💜', color: '#8A4AC7' },
  rehabSpecialist: { label: '运动复健师', icon: '🏃', color: '#0891B2' },
};

// 兼容数据库中已生成的旧角色名称，历史消息也统一使用当前人物定位。
const normalizeRoleSender = (sender = '') => sender
  .replace(/代家庭医师/g, '代健康顾问')
  .replace(/代健管师/g, '代健管专员');

const assistantName = (member, fallback) => {
  const title = String(member?.title || fallback).trim();
  const name = String(member?.name || '').trim().replace(new RegExp(`${title}$`), '');
  return name || title;
};
const visibleMessageContent = (message) => String(message?.content || '')
  .replace(/^\s*\[?\d{4}[/-]\d{1,2}[/-]\d{1,2}\s+\d{1,2}:\d{2}(?::\d{2})?\]?\s*/g, '')
  .replace(/\n?以上为AI初步回复，仅供参考，不构成医疗诊断或建议，您的专属医护人员会尽快跟进。/g, '')
  .replace(/\n?（AI回复，仅供参考）/g, '')
  .replace(/[^。！？\n]*医生目前正忙于诊疗[^。！？\n]*[。！？]?/g, '真人这会儿正在接待其他客户，您可以先和我聊聊，我会陪您一起梳理。')
  .replace(/[^。！？\n]*真人(?:这会儿|目前)?正在接待(?:其他)?客户[^。！？\n]*[。！？]?/g, '在的，怎么啦？您接着说就好。')
  .replace(/我们会尽快安排专属健康管理师为您跟进[。！？]?/g, '')
  .replace(/我马上帮您转给专属顾问跟进[～~。！？]?/g, '您接着说就好，我会认真听着。')
  .trim();

function policyLimit(type, value, amount) {
  if (type === 'percentage') return amount * Math.min(100, Math.max(0, Number(value) || 0)) / 100;
  if (type === 'fixedAmount') return Math.max(0, Number(value) || 0);
  return amount;
}


const PUSH_TYPES = new Set(['knowledge', 'plan', 'questionnaire', 'supplement', 'product', 'notice']);
const NOTIF_TYPES = new Set(['system', ...PUSH_TYPES]);

const NOTIF_TYPE_CONFIG = {
  system: { icon: '🔔', color: '#8A4AC7', label: '系统' },
  knowledge: { icon: '📖', color: '#22A06B', label: '科普' },
  plan: { icon: '📋', color: '#D97706', label: '方案' },
  questionnaire: { icon: '📝', color: '#0077B6', label: '问卷' },
  supplement: { icon: '🥗', color: '#8e44ad', label: '营养' },
  product: { icon: '🛍', color: '#1E6B50', label: '产品' },
  notice: { icon: '📣', color: '#666', label: '通知' },
};

const PUSH_TYPE_LABEL = {
  knowledge: '健康科普', plan: '健康方案', questionnaire: '问卷调查',
  supplement: '营养推荐', product: '产品推送', notice: '通知',
};

function normalizePushRecord(pr, beneficiaryUserId = '') {
  const pushContent = pr.type === 'plan'
    ? String(pr.content || '').replace(/请前往["“]?健康方案["”]?查看。?/, '点击通知即可查看完整方案。')
    : pr.content;
  return {
    _id: pr._id,
    isPushRecord: true,
    type: pr.type,
    sender: pr.staffId?.name || '健康管理团队',
    title: PUSH_TYPE_LABEL[pr.type] || '推送通知',
    content: `${beneficiaryUserId ? '家庭成员服务推荐 · ' : ''}${pr.title || ''}${pushContent ? `\n${pushContent}` : ''}`,
    coverUrl: pr.coverUrl || '',
    // Reading a family recommendation must not change the recipient's unread state.
    unread: !beneficiaryUserId && !pr.readAt,
    beneficiaryUserId,
    createdAt: pr.createdAt,
    price: pr.price || null,
    productName: pr.title || '',
    productId: pr.productId || null,
    products: pr.products || [],
    fundProduct: pr.fundProduct || null,
    questionnaireId: pr.questionnaireId?._id || pr.questionnaireId || null,
    planId: pr.planId?._id || pr.planId || null,
    sourceAnnualPlanId: pr.sourceAnnualPlanId?._id || pr.sourceAnnualPlanId || null,
    planYear: pr.type === 'plan' ? Number(String(pr.title || '').match(/^(\d{4})年度/)?.[1]) || null : null,
  };
}

function fmtMsgTime(t) {
  if (!t) return '';
  const d = new Date(t);
  const now = new Date();
  const diffMs = now - d;
  if (diffMs < 60000) return '刚刚';
  if (diffMs < 3600000) return `${Math.floor(diffMs / 60000)}分钟前`;
  const diffDays = Math.floor(diffMs / 86400000);
  if (diffDays === 0) return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (diffDays === 1) return '昨天';
  if (diffDays < 7) return `周${'日一二三四五六'[d.getDay()]}`;
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export default function MessagesPage({ embedded = false, active = true, refreshKey = 0, assistantConfig = {} }) {
  const { t, language } = useLanguage();
  const { statusBarHeight } = useNavBar();
  const { user } = useAuth();
  // Older production users can have careTeam saved as null/object. Keep render
  // code array-safe so one legacy record cannot blank the entire Taro page.
  const careTeam = Array.isArray(user?.careTeam) ? user.careTeam : [];
  const notices = user?.conversationNotices || {};
  const careTeamKinds = new Set(careTeam.map((m) => m?.kind).filter(Boolean));
  const careTeamMember = (key) => {
    const kind = { doctor: 'familyDoctor', nutritionist: 'nutritionist', manager: 'healthManager', planner: 'healthPlanner', medicalAssistant: 'medicalAssistant' }[key];
    return careTeam.find((m) => m?.kind === kind) || null;
  };
  const hasRole = (key) => {
    if (key === 'doctor') return careTeamKinds.has('familyDoctor');
    if (key === 'nutritionist') return careTeamKinds.has('nutritionist');
    if (key === 'manager') return careTeamKinds.has('healthManager');
    if (key === 'planner') return true;
    if (key === 'medicalAssistant') return careTeamKinds.has('medicalAssistant');
    return false;
  };

  const [messages, setMessages] = useState([]);
  const [serviceGroups, setServiceGroups] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [threadRole, setThreadRole] = useState(null);
  const [directMember, setDirectMember] = useState(null);
  const [pageVisible, setPageVisible] = useState(true);
  const conversationUserRef = useRef(user?._id);
  useEffect(() => {
    if (conversationUserRef.current !== user?._id) {
      conversationUserRef.current = user?._id;
      setThreadRole(null); setDirectMember(null); setMessages([]);
    }
  }, [user?._id]);
  const openRequestedConversation = () => {
    const requested = consumeManagerConversation(user?._id);
    if (requested) { setDirectMember(requested.member); setThreadRole(requested.role); }
  };
  useEffect(() => { openRequestedConversation(); }, [user?._id]);
  const [showNotif, setShowNotif] = useState(false);
  const [notifTab, setNotifTab] = useState('全部');
  const [detailMsg, setDetailMsg] = useState(null);
  const paymentActivityRef = useRef(false);
  const [pendingQuestionnaireIds, setPendingQuestionnaireIds] = useState(new Set());
  const [pendingQuestionnaireAssignmentIds, setPendingQuestionnaireAssignmentIds] = useState(new Set());
  const listPollRef = useRef(null);
  const listRequestRef = useRef(0);
  const listLoadingRef = useRef(false);

  const loadMessages = useCallback(async () => {
    const requestId = ++listRequestRef.current;
    listLoadingRef.current = true;
    try {
      inAppServiceGroupAPI.list().then(result => { if (requestId === listRequestRef.current && result.success) setServiceGroups(result.data || []); }).catch(() => {});
      const beneficiaryUserId = storedArchiveId(user?._id);
      setMessages(previous => previous.filter(message => !message.isPushRecord
        || (message.beneficiaryUserId || '') === beneficiaryUserId));
      const publish = (promise, push) => promise.then(result => {
        if (requestId === listRequestRef.current && result?.success && Array.isArray(result.data)) {
          setMessages(previous => [
            ...previous.filter(message => !!message.isPushRecord !== push),
            ...(push ? result.data.map(record => normalizePushRecord(record, beneficiaryUserId)) : result.data),
          ].sort((a,b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0)));
          setLoading(false);
        }
        return result;
      });
      const [msgRes, pushRes, pendingRes] = await Promise.allSettled([
        publish(messagesAPI.list(), false), publish(pushRecordsAPI.list(beneficiaryUserId), true), questionnaireAPI.pending(),
      ]);
      if (requestId !== listRequestRef.current) return;
      // Each source replaces only its own snapshot. A failed questionnaire
      // request must not hide successfully loaded conversations/notifications.
      const ok = result => result.status === 'fulfilled' && result.value?.success && Array.isArray(result.value.data);
      const failed = [[msgRes, '会话消息'], [pushRes, '推送通知'], [pendingRes, '待填问卷']]
        .filter(([result]) => !ok(result)).map(([, label]) => label);
      setLoadError(failed.length ? `${failed.join('、')}暂未完整加载，点击重试` : '');
      setMessages(previous => {
        const msgData = ok(msgRes) ? msgRes.value.data : previous.filter(m => !m.isPushRecord);
        const pushData = ok(pushRes) ? pushRes.value.data.map(record => normalizePushRecord(record, beneficiaryUserId))
          : previous.filter(m => m.isPushRecord && (m.beneficiaryUserId || '') === beneficiaryUserId);
        return [...msgData, ...pushData].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
      });
      if (ok(pendingRes)) {
        const pending = pendingRes.value.data;
        setPendingQuestionnaireIds(new Set(pending.map(item => String(item._id))));
        setPendingQuestionnaireAssignmentIds(new Set(pending.filter(item => item.assignmentId).map(item => String(item.assignmentId))));
      }
      refreshUnreadBadge();
    } catch {
      // A network failure is not an empty inbox.
      if (requestId === listRequestRef.current) setLoadError('消息暂未完整加载，点击重试');
    } finally {
      if (requestId === listRequestRef.current) {
        listLoadingRef.current = false;
        setLoading(false);
      }
    }
  }, [user?._id]);

  useDidShow(() => {
    if (embedded) return;
    setPageVisible(true);
    openRequestedConversation();
    loadMessages();
    clearInterval(listPollRef.current);
    // The request timeout is longer than the polling interval. Do not keep
    // superseding slow requests, otherwise none of them can ever render.
    listPollRef.current = setInterval(() => {
      if (!listLoadingRef.current) loadMessages();
    }, 5000);
  });
  useDidHide(() => {
    if (embedded) return;
    setPageVisible(false);
    listRequestRef.current += 1;
    listLoadingRef.current = false;
    clearInterval(listPollRef.current); listPollRef.current = null;
    if (!paymentActivityRef.current) { setShowNotif(false); setDetailMsg(null); }
  });
  // The tab page owns visibility in embedded mode. A child component can mount
  // after the tab's onShow (for example after a family link is removed), and
  // nested page lifecycle callbacks may otherwise cancel its only request.
  useEffect(() => {
    if (embedded && !active) {
      setPageVisible(false);
      return undefined;
    }
    setPageVisible(true);
    loadMessages();
    clearInterval(listPollRef.current);
    listPollRef.current = setInterval(() => {
      if (!listLoadingRef.current) loadMessages();
    }, 5000);
    return () => {
      clearInterval(listPollRef.current); listPollRef.current = null;
      listRequestRef.current += 1;
      listLoadingRef.current = false;
    };
  }, [loadMessages, embedded, active]);
  useEffect(() => { if (refreshKey) loadMessages(); }, [refreshKey, loadMessages]);

  // 系统消息有时也会携带 conversationId。它仍然属于用户通知，不能因为
  // 关联了会话就从“健康管家”入口消失。
  const groupNotices = messages.filter(m => m.action?.type === 'service_group');
  const groupUnread = groupNotices.filter(m => m.unread).length;
  const notifMessages = messages.filter((m) => NOTIF_TYPES.has(m.type));
  const questionnaireMessages = notifMessages.filter((m) => (
    m.type === 'questionnaire' && (
      pendingQuestionnaireAssignmentIds.has(String(m._id))
      || (!m.isPushRecord && m.questionnaireId && pendingQuestionnaireIds.has(String(m.questionnaireId)))
    )
  ));
  const careMessages = notifMessages.filter((m) => m.type === 'system' && /关怀|打卡|提醒/.test(`${m.title || ''}${m.content || ''}`));
  const systemMessages = notifMessages.filter((m) => m.type !== 'questionnaire' && !careMessages.includes(m));
  const familyProductCount = systemMessages.filter((m) => m.type === 'product' && m.beneficiaryUserId).length;

  const roleConvs = ROLE_DEFS.map((r) => {
    const msgs = messages.filter((m) => !NOTIF_TYPES.has(m.type) && (m.conversationId
      ? String(m.conversationId).endsWith(`_${r.key}`) : m.type === r.key));
    const last = msgs[0];
    const unread = msgs.filter((m) => m.type !== 'user' && m.unread).length;
    return { ...r, last, unread, lastTime: last ? new Date(last.createdAt).getTime() : 0, kind: 'role', assigned: hasRole(r.key), hasHistory: msgs.length > 0, member: careTeamMember(r.key) };
  });
  const extraTeamMembers = careTeam
    .filter((member) => EXTRA_TEAM_META[member?.kind])
    .map((member) => ({ ...EXTRA_TEAM_META[member.kind], key: member.kind, member, assigned: true, kind: 'profile' }));
  const assignedTeamCount = roleConvs.filter((conv) => conv.assigned).length + extraTeamMembers.length;

  const totalUnread = roleConvs.reduce((sum, conv) => sum + conv.unread, 0)
    + notifMessages.filter((m) => m.unread && (m.type !== 'questionnaire' || questionnaireMessages.includes(m))).length;

  const notificationsForTab = (tab) => notifMessages.filter((m) => {
    if (tab === '待填问卷') return m.type === 'questionnaire' && questionnaireMessages.includes(m);
    if (tab === '每日关怀') return careMessages.includes(m);
    if (tab === '系统通知') return systemMessages.includes(m);
    return m.type !== 'questionnaire' || questionnaireMessages.includes(m);
  });

  const openNotifications = async (tab) => {
    setDetailMsg(null);
    setNotifTab(tab);
    setShowNotif(true);
    // 进入通知分类即视为已经查看该分类；待填问卷必须提交后才消除，因此不在这里清除。
    if (tab === '待填问卷') return;
    const viewed = notificationsForTab(tab).filter((m) => m.type !== 'product' && m.unread && m._id && m.action?.type !== 'service_group');
    if (!viewed.length) return;
    const viewedIds = new Set(viewed.map((m) => String(m._id)));
    listRequestRef.current += 1;
    setMessages((prev) => prev.map((m) => viewedIds.has(String(m._id)) ? { ...m, unread: false, readAt: new Date().toISOString() } : m));
    const messageIds = viewed.filter((m) => !m.isPushRecord).map((m) => m._id);
    const pushRecordIds = viewed.filter((m) => m.isPushRecord).map((m) => m._id);
    try {
      await withUnreadBadgeUpdate(() => messagesAPI.markBatchRead(messageIds, pushRecordIds));
      await loadMessages();
    } catch {
      await loadMessages();
    }
  };

  const openConv = async (conv) => {
    if (notices[conv.key]) return Taro.showToast({ title: notices[conv.key], icon: 'none' });
    if (conv.kind === 'role' && conv.assigned === false && !conv.hasHistory) return;
    if (conv.kind === 'notif') { setShowNotif(true); return; }
    setDirectMember(null);
    setThreadRole(conv.key);
  };

  const markReadAndOpenDetail = async (msg) => {
    if (msg.action?.type === 'service_group') {
      Taro.navigateTo({ url: `/pages/messages/service-group/index?groupId=${encodeURIComponent(msg.action?.groupId || '')}` }).catch(() => Taro.showToast({ title: '服务群暂时无法打开', icon: 'none' }));
      return;
    }
    if (msg.type !== 'plan' && msg.action?.type !== 'service_group') setDetailMsg(msg);
    if (msg.unread) {
      listRequestRef.current += 1;
      setMessages((prev) => prev.map((m) => (m._id === msg._id ? { ...m, unread: false } : m)));
      try {
        await withUnreadBadgeUpdate(() => msg.isPushRecord ? pushRecordsAPI.markRead(msg._id) : messagesAPI.markRead(msg._id));
      } catch { /* Refresh below restores the server state if marking read failed. */ }
      finally { loadMessages(); }
    }
    if (msg.type === 'plan') {
      const planId = msg.planId || msg.sourceAnnualPlanId || '';
      const query = `direct=1&planId=${encodeURIComponent(String(planId))}&year=${encodeURIComponent(String(msg.planYear || ''))}`;
      Taro.navigateTo({ url: `/pages/services/plans/index?${query}` }).catch(() => {
        setDetailMsg(msg);
        Taro.showToast({ title: '方案暂时无法打开，请稍后重试', icon: 'none' });
      });
    }
    if (msg.action?.type === 'service_group') {
      Taro.navigateTo({ url: `/pages/messages/service-group/index?groupId=${encodeURIComponent(msg.action?.groupId || '')}` }).catch(() => {
        Taro.showToast({ title: '服务群暂时无法打开，请稍后重试', icon: 'none' });
      });
    }
  };

  if (threadRole && notices[threadRole]) {
    return <View style={{ padding: '24px' }}><Text>{notices[threadRole]}</Text>
      <View onClick={() => { setThreadRole(null); setDirectMember(null); }}>返回消息</View></View>;
  }
  if (threadRole) {
    return <ConversationThread key={`${user?._id}:${threadRole}`} role={threadRole} member={directMember || careTeamMember(threadRole)} active={pageVisible} embedded={embedded} assistantConfig={assistantConfig} closeLabel={directMember ? '返回首页' : '返回'} onClose={() => { if (directMember) { Taro.switchTab({ url: '/pages/home/index' }).then(() => { setThreadRole(null); setDirectMember(null); }).catch(() => Taro.showToast({ title: '返回失败，请点击底部首页', icon: 'none' })); } else { setThreadRole(null); loadMessages(); } }} />;
  }

  return (
    <View style={{ width: '100%', flex: embedded ? 1 : 'none', minHeight: embedded ? 'auto' : '100vh', boxSizing: 'border-box', backgroundColor: colors.background, paddingBottom: `${spacing.xl}px` }}>
      {!embedded && <View style={{ display: 'flex', alignItems: 'center', padding: `${statusBarHeight + 12}px ${spacing.lg}px ${spacing.sm}px` }}>
        <Text style={{ fontSize: '22px', fontWeight: 800, color: colors.textPrimary }}>{t('消息')}</Text>
        {totalUnread > 0 && (
          <View style={{ marginLeft: '8px', minWidth: '22px', height: '22px', borderRadius: '11px', backgroundColor: colors.danger, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 6px' }}>
            <Text style={{ fontSize: '12px', color: '#fff', fontWeight: 700 }}>{totalUnread > 99 ? '99+' : totalUnread}</Text>
          </View>
        )}
      </View>}

      {!!loadError && <Text onClick={loadMessages} style={{ display: 'block', padding: '10px 16px', color: colors.danger, fontSize: '13px' }}>{loadError}</Text>}
      {(serviceGroups.length ? serviceGroups : [{ id: '', name: '我的服务群', unreadCount: groupUnread, preview: groupNotices[0]?.content }]).map(item => <View key={item.id} onClick={() => Taro.navigateTo({ url: `/pages/messages/service-group/index?groupId=${encodeURIComponent(item.id)}` })}
        style={{ margin: `0 ${spacing.md}px ${spacing.md}px`, padding: '14px 16px', backgroundColor: '#fff', borderRadius: `${radius.md}px`, border: `1px solid ${colors.primary}30` }}>
        <Text style={{ display: 'block', fontSize: '16px', fontWeight: 700, color: colors.textPrimary }}>{item.name} › {item.unreadCount > 0 && <Text style={{ color: '#DC3545', fontSize: '14px' }}>● {item.unreadCount} 条未读</Text>}</Text>
        <Text style={{ display: 'block', marginTop: '4px', fontSize: '12px', color: colors.textMuted }}>{item.preview || '与当前服务团队沟通'}</Text>
      </View>)}
      {notifMessages.some(m => m.unread && m.action?.type !== 'service_group' && (m.type !== 'questionnaire' || questionnaireMessages.includes(m))) && <View onClick={() => { setNotifTab('全部'); setShowNotif(true); }} style={{ margin: '0 16px 12px', padding: '12px', backgroundColor: '#FFF4F3', borderRadius: '12px' }}><Text style={{ color: '#B42318' }}>● 您有未读通知，点击查看具体消息 ›</Text></View>}
      {loading ? (
        <Text style={{ fontSize: '13px', color: colors.textMuted, padding: `0 ${spacing.lg}px` }}>{t('加载中...')}</Text>
      ) : (
        <View style={{ width: '100%', boxSizing: 'border-box', padding: `0 ${spacing.sm}px` }}>
          <View style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', margin: `0 ${spacing.xs}px ${spacing.sm}px` }}>
            <View>
              <Text style={{ display: 'block', fontSize: '17px', fontWeight: 800, color: colors.textPrimary }}>{assistantConfig.teamName || t('健康服务团队')}</Text>
              <Text style={{ display: 'block', fontSize: '11px', color: colors.textMuted, marginTop: '2px' }}>{assignedTeamCount > 0 ? (language === 'en-US' ? `${assignedTeamCount} care team members assigned` : `已配置 ${assignedTeamCount} 位服务人员`) : t('开通相应服务后为您配置专属人员')}</Text>
            </View>
            {assignedTeamCount > 0 && <View style={{ padding: '4px 8px', borderRadius: `${radius.full}px`, backgroundColor: '#E8F5EF' }}><Text style={{ color: colors.primary, fontSize: '10px', fontWeight: 700 }}>{t('服务中')}</Text></View>}
          </View>
          <View style={{ display: 'flex', flexDirection: 'column', gap: `${spacing.sm}px`, margin: `0 0 ${spacing.lg}px` }}>
          {[...roleConvs, ...extraTeamMembers].map((conv) => {
            const closed = notices[conv.key];
            const unassigned = closed || (conv.kind === 'role' && conv.assigned === false && !conv.hasHistory);
            const preview = unassigned
              ? t('仅对年度会员开放，开通后为您配置专属服务团队')
              : visibleMessageContent(conv.last) || conv.last?.title || (conv.member ? (language === 'en-US' ? `Assigned: ${conv.member.name}` : `已配置：${conv.member.name}`) : t('暂无消息'));
            return (
                <View key={conv.key} onClick={() => conv.kind === 'role' && openConv(conv)} style={{ position: 'relative', display: 'flex', alignItems: 'center', width: '100%', minWidth: 0, height: '92px', overflow: 'hidden', padding: '12px 14px', boxSizing: 'border-box', backgroundColor: '#fff', borderRadius: `${radius.md}px`, border: `1px solid ${unassigned ? colors.border : `${conv.color}30`}`, boxShadow: shadow.xs }}>
                  <View style={{
                    position: 'relative', width: '44px', height: '44px', borderRadius: '14px', marginRight: '12px',
                    backgroundColor: unassigned ? colors.border : conv.color, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                  }}>
                    <Icon name={conv.icon} size={20} color="#fff" />
                    {conv.unread > 0 && !unassigned && (
                      <View style={{ position: 'absolute', top: '-3px', right: '-3px', minWidth: '16px', height: '16px', borderRadius: '8px', backgroundColor: colors.danger, border: `1.5px solid ${colors.background}`, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 3px' }}>
                        <Text style={{ fontSize: '9px', color: '#fff', fontWeight: 700 }}>{conv.unread > 99 ? '99+' : conv.unread}</Text>
                      </View>
                    )}
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <View style={{ display: 'flex', alignItems: 'center', gap: '7px' }}>
                      <Text style={{ fontSize: '14px', fontWeight: 750, color: unassigned ? colors.textMuted : colors.textPrimary }}>{conv.member?.name || t(conv.label)}</Text>
                      {!!conv.member?.name && <Text style={{ fontSize: '10px', color: conv.color, backgroundColor: `${conv.color}14`, borderRadius: `${radius.full}px`, padding: '2px 6px' }}>{t(conv.member.role || conv.label)}</Text>}
                    </View>
                    <Text style={{ display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, overflow: 'hidden', marginTop: '5px', fontSize: '11px', color: colors.textMuted, lineHeight: '16px', maxHeight: '32px', wordBreak: 'break-all' }}>{closed ? closed : conv.member?.name ? (visibleMessageContent(conv.last) || conv.last?.title || t('已加入您的服务团队，可在这里查看沟通与服务消息')) : preview}</Text>
                  </View>
                  {conv.kind === 'role' && !unassigned && <Text style={{ fontSize: '18px', color: colors.textMuted, marginLeft: '8px' }}>›</Text>}
                </View>
            );
          })}
          </View>

          <Text style={{ display: 'block', fontSize: '15px', fontWeight: 700, color: colors.textPrimary, margin: `0 ${spacing.xs}px ${spacing.sm}px` }}>{t('消息与提醒')}</Text>
          <View style={{ display: 'flex', width: '100%', gap: `${spacing.sm}px`, marginBottom: `${spacing.md}px` }}>
            {[
              { label: '待填问卷', icon: '📝', color: '#0077B6', count: questionnaireMessages.length, tab: '待填问卷' },
              { label: '每日关怀', icon: '💜', color: '#8A4AC7', count: careMessages.filter((m) => m.unread).length, tab: '每日关怀' },
              { label: '系统通知', icon: '🔔', color: colors.primary, count: systemMessages.filter((m) => m.unread).length, tab: '系统通知' },
            ].map((item) => (
              <View key={item.label} onClick={() => openNotifications(item.tab)} style={{ position: 'relative', flex: 1, width: 0, minWidth: 0, height: '92px', overflow: 'hidden', padding: '11px 5px 9px', boxSizing: 'border-box', textAlign: 'center', backgroundColor: '#fff', borderRadius: `${radius.md}px`, boxShadow: shadow.xs }}>
                <View style={{ width: '34px', height: '34px', borderRadius: '11px', margin: '0 auto 7px', backgroundColor: `${item.color}20`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Icon name={item.icon} size={16} color={item.color} /></View>
                <Text style={{ fontSize: '12px', fontWeight: 650, color: colors.textPrimary }}>{t(item.label)}</Text>
                {item.tab === '系统通知' && familyProductCount > 0 && <Text style={{ display: 'block', fontSize: '10px', color: colors.primary }}>家人推荐 {familyProductCount}</Text>}
                {item.count > 0 && <View style={{ position: 'absolute', top: '7px', right: '12px', minWidth: '17px', height: '17px', borderRadius: '9px', padding: '0 3px', backgroundColor: colors.danger, display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: '#fff', fontSize: '9px', fontWeight: 700 }}>{item.count > 99 ? '99+' : item.count}</Text></View>}
              </View>
            ))}
          </View>
        </View>
      )}

      {showNotif && (
        <NotifModal
          messages={[...questionnaireMessages, ...notifMessages.filter((m) => m.type !== 'questionnaire')]}
          systemUnread={systemMessages.filter(m => m.unread).length}
          tab={notifTab}
          setTab={openNotifications}
          loadError={loadError}
          onRetry={loadMessages}
          onClose={() => { setShowNotif(false); setDetailMsg(null); }}
          onPress={(m) => { setShowNotif(false); markReadAndOpenDetail(m); }}
        />
      )}

      {detailMsg && (
        <MessageDetailModal key={detailMsg._id} msg={detailMsg} paymentActivityRef={paymentActivityRef} onClose={() => { setDetailMsg(null); setShowNotif(true); }} />
      )}
    </View>
  );
}

function NotifModal({ messages, systemUnread, tab, setTab, onClose, onPress, loadError, onRetry }) {
  const { t } = useLanguage();
  const { statusBarHeight } = useNavBar();
  const filtered = messages.filter((m) => {
    if (tab === '待填问卷') return m.type === 'questionnaire';
    if (tab === '每日关怀') return m.type === 'system' && /关怀|打卡|提醒/.test(`${m.title || ''}${m.content || ''}`);
    if (tab === '系统通知') return !(m.type === 'questionnaire' || (m.type === 'system' && /关怀|打卡|提醒/.test(`${m.title || ''}${m.content || ''}`)));
    return true;
  });

  return (
    <View style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: colors.background, zIndex: 100, display: 'flex', flexDirection: 'column' }}>
      <View style={{ display: 'flex', alignItems: 'center', padding: `${statusBarHeight + 8}px ${spacing.lg}px ${spacing.sm}px` , backgroundColor: '#fff', borderBottom: `1px solid ${colors.border}` }}>
        <Text onClick={onClose} style={{ fontSize: '14px', color: colors.primary, marginRight: '12px' }}>‹ {t('返回')}</Text>
        <Text style={{ flex: 1, fontSize: '16px', fontWeight: 700, color: colors.textPrimary, textAlign: 'center', marginRight: '40px' }}>{t(tab)}</Text>
      </View>
      <View style={{ display: 'flex', margin: `${spacing.sm}px ${spacing.lg}px`, backgroundColor: '#EEEAE3', borderRadius: `${radius.sm}px`, padding: '3px' }}>
        {['全部', '待填问卷', '每日关怀', '系统通知'].map((tabName) => (
          <View key={tabName} onClick={() => setTab(tabName)} style={{ flex: 1, textAlign: 'center', padding: '7px 0', borderRadius: `${radius.xs}px`, backgroundColor: tab === tabName ? '#fff' : 'transparent' }}>
            <Text style={{ fontSize: '13px', color: tab === tabName ? colors.textPrimary : colors.textMuted, fontWeight: tab === tabName ? 600 : 500 }}>{t(tabName)}{tabName === '系统通知' && systemUnread > 0 && <Text style={{marginLeft:'3px',backgroundColor:'#D83243',color:'#fff',borderRadius:'10px',padding:'1px 4px',fontSize:'10px'}}>{systemUnread > 99 ? '99+' : systemUnread}</Text>}</Text>
          </View>
        ))}
      </View>
      <ScrollView scrollY enhanced showScrollbar style={{ flex: 1, height: 0 }}>
        {!!loadError && <Text onClick={onRetry} style={{ display: 'block', padding: '10px 16px', color: colors.danger, fontSize: '13px' }}>{loadError}</Text>}
        {filtered.length === 0 ? (
          <View style={{ textAlign: 'center', padding: '60px 0' }}>
            <Text style={{ fontSize: '14px', color: colors.textMuted }}>{loadError ? '部分消息加载失败，请点击上方重试' : '暂无通知'}</Text>
          </View>
        ) : (
          <View style={{ backgroundColor: '#fff', margin: `${spacing.xs}px ${spacing.md}px 96px`, borderRadius: `${radius.md}px`, overflow: 'hidden' }}>
            {filtered.map((msg, i) => {
              const conf = NOTIF_TYPE_CONFIG[msg.type] || NOTIF_TYPE_CONFIG.system;
              return (
                <View key={msg._id || i}>
                  <View onClick={() => onPress(msg)} style={{ display: 'flex', alignItems: 'flex-start', padding: `${spacing.md}px`, backgroundColor: msg.unread ? '#FAFFFE' : '#fff' }}>
                    <View style={{ position: 'relative', width: '42px', height: '42px', borderRadius: '10px', backgroundColor: conf.color + '30', display: 'flex', alignItems: 'center', justifyContent: 'center', marginRight: `${spacing.sm}px`, flexShrink: 0 }}>
                      <Icon name={conf.icon} size={18} color={conf.color} />
                      {msg.unread && <View style={{ position: 'absolute', top: '-2px', right: '-2px', width: '8px', height: '8px', borderRadius: '4px', backgroundColor: colors.danger, border: `1.5px solid #fff` }} />}
                    </View>
                    <View style={{ flex: 1 }}>
                      <View style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                        <Text style={{ fontSize: '14px', fontWeight: msg.unread ? 600 : 500, color: colors.textPrimary }}>{normalizeRoleSender(msg.sender) || msg.title || conf.label}</Text>
                        <Text style={{ fontSize: '11px', color: colors.textMuted }}>{fmtMsgTime(msg.createdAt)}</Text>
                      </View>
                      <Text style={{ fontSize: '13px', color: colors.textSecondary }} numberOfLines={3}>{msg.content}</Text>
                    </View>
                  </View>
                  {i < filtered.length - 1 && <View style={{ height: '1px', backgroundColor: colors.borderLight, marginLeft: '58px' }} />}
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

function MessageDetailModal({ msg, onClose, paymentActivityRef }) {
  if (msg.type === 'product') {
    return <ProductPushDetail msg={msg} onClose={onClose} paymentActivityRef={paymentActivityRef} />;
  }
  const conf = NOTIF_TYPE_CONFIG[msg.type] || { icon: '💬', color: colors.primary };
  const openQuestionnaire = () => {
    const questionnaireId = msg.questionnaireId ? `?id=${encodeURIComponent(msg.questionnaireId)}` : '';
    onClose();
    Taro.navigateTo({ url: `/pages/questionnaire/index${questionnaireId}` });
  };
  return (
    <View style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'flex-end' }} onClick={onClose}>
      <View onClick={(e) => e.stopPropagation && e.stopPropagation()} style={{ backgroundColor: '#fff', borderRadius: '28px 28px 0 0', padding: `${spacing.lg}px`, width: '100%', maxHeight: '75%', boxSizing: 'border-box', display: 'flex', flexDirection: 'column' }}>
        <View style={{ width: '36px', height: '4px', borderRadius: '2px', backgroundColor: colors.border, margin: '0 auto 16px' }} />
        <View style={{ display: 'flex', alignItems: 'center', marginBottom: `${spacing.md}px` }}>
          <View style={{ width: '44px', height: '44px', borderRadius: '14px', backgroundColor: conf.color + '30', display: 'flex', alignItems: 'center', justifyContent: 'center', marginRight: `${spacing.sm}px` }}>
            <Icon name={conf.icon} size={20} color={conf.color} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: '16px', fontWeight: 700, color: colors.textPrimary, display: 'block' }}>{normalizeRoleSender(msg.sender)}</Text>
            <Text style={{ fontSize: '12px', color: colors.textMuted }}>{fmtMsgTime(msg.createdAt)}</Text>
          </View>
        </View>
        {!!msg.title && <Text style={{ fontSize: '17px', fontWeight: 700, color: colors.textPrimary, marginBottom: `${spacing.sm}px`, display: 'block' }}>{msg.title}</Text>}
        <ScrollView scrollY style={{ flex: 1, marginBottom: `${spacing.md}px` }}>
          <Text style={{ fontSize: '15px', color: colors.textSecondary, lineHeight: '24px' }}>{msg.content || '（暂无详细内容）'}</Text>
        </ScrollView>
        <View style={{ display: 'flex', gap: `${spacing.sm}px` }}>
          <View onClick={onClose} style={{ flex: 1, border: `1.5px solid ${colors.primary}`, borderRadius: `${radius.md}px`, padding: '14px', textAlign: 'center' }}>
            <Text style={{ color: colors.primary, fontSize: '16px', fontWeight: 700 }}>关闭</Text>
          </View>
          {msg.type === 'questionnaire' && (
            <View onClick={openQuestionnaire} style={{ flex: 2, backgroundColor: '#0077B6', borderRadius: `${radius.md}px`, padding: '14px', textAlign: 'center' }}>
              <Text style={{ color: '#fff', fontSize: '16px', fontWeight: 700 }}>填写问卷</Text>
            </View>
          )}
        </View>
      </View>
    </View>
  );
}

function ProductPushDetail({ msg, onClose, paymentActivityRef = { current: false } }) {
  const familyPayment = !!msg.beneficiaryUserId;
  const { user, updateUser } = useAuth();
  const productList = (msg.products && msg.products.length > 0)
    ? msg.products
    : (msg.productId ? [{ productId: msg.productId, name: msg.productName, price: msg.price, category: '', icon: '🛍', fundProduct: msg.fundProduct }] : []);

  const [checkedIds, setCheckedIds] = useState(() => productList.map(p => p.productId));
  const [combinedIds, setCombinedIds] = useState([]);
  const [quantity, setQuantity] = useState(1);
  const [combinedLoading, setCombinedLoading] = useState(productList.length === 1);
  const [combinedError, setCombinedError] = useState('');
  useEffect(() => {
    if (productList.length !== 1) return;
    let live = true;
    setCombinedLoading(true);
    setCombinedError('');
    pushRecordsAPI.combinedOptions(msg._id, msg.beneficiaryUserId || '').then(result => {
      if (live && result.success) {
        const ids = result.data?.recordIds || [];
        setCombinedIds(ids);
        setQuantity(Math.max(ids.length, 1));
        if (!ids.length) setCombinedError('这次推荐已有订单，请前往“我的订单”查看');
      } else if (live) setCombinedError('暂时无法核对可购买数量，请关闭后重试');
    }).catch(() => { if (live) setCombinedError('暂时无法核对可购买数量，请关闭后重试'); })
      .finally(() => { if (live) setCombinedLoading(false); });
    return () => { live = false; };
  }, [msg._id, msg.beneficiaryUserId]);
  const payingRef = useRef(false);
  const [checkoutQuote, setCheckoutQuote] = useState(null);
  const [pendingOrderId, setPendingOrderId] = useState('');
  const [paying, setPaying] = useState(false);
  const [paid, setPaid] = useState(false);
  const [payError, setPayError] = useState('');
  const [checkoutUser, setCheckoutUser] = useState(user);
  const fundBalance = checkoutUser?.healthFund?.total || 0;
  const fundRuleDescription = checkoutUser?.healthFund?.rule?.description || '';
  const [useFund, setUseFund] = useState(false);
  const [useSharedFund, setUseSharedFund] = useState(false);
  const [sharedQuote, setSharedQuote] = useState(0);
  const [fundAmountInput, setFundAmountInput] = useState('');
  const [coupons, setCoupons] = useState([]);
  const [couponId, setCouponId] = useState(null);

  useEffect(() => {
    if (familyPayment) return;
    Promise.all([servicesAPI.coupons(), userAPI.getMe()]).then(([couponRes, userRes]) => {
      if (couponRes.success) setCoupons(couponRes.data || []);
      if (userRes.success) { setCheckoutUser(userRes.data); updateUser(userRes.data); }
    }).catch(() => setPayError('优惠权益加载失败，请检查网络后重试'));
  }, []);

  const toggleItem = (id) => {
    if (payingRef.current) return;
    setCheckoutQuote(null);
    setCheckedIds(prev => prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]);
  };
  const checkedItems = productList.filter((p) => checkedIds.includes(p.productId));
  const selectedRecordIds = productList.length === 1 && (combinedIds.length > 1 ||
    (combinedIds.length === 1 && String(combinedIds[0]) !== String(msg._id)))
    ? combinedIds.slice(0, quantity) : [];
  const total = checkedItems.reduce((s, p) => s + (p.price || 0), 0)
    * (checkedItems.length === 1 && selectedRecordIds.length ? quantity : 1);

  const selectedCoupon = coupons.find((c) => c._id === couponId) || null;
  const couponDiscount = selectedCoupon
    ? Math.min(selectedCoupon.type === 'amount' ? selectedCoupon.value : Math.round(total * (100 - selectedCoupon.value)) / 100, total)
    : 0;
  const priceAfterCoupon = Math.max(0, Math.round((total - couponDiscount) * 100) / 100);
  useEffect(() => {
    if (familyPayment) { setSharedQuote(0); return; }
    if (!checkedIds.length) { setSharedQuote(0); return; }
    let live = true;
    setSharedQuote(0);
    pushRecordsAPI.sharedFundQuote(msg._id, checkedIds, couponId, selectedRecordIds).then(r => { if (live) setSharedQuote(Number(r.data?.enterpriseSharedFundUsed || 0)); }).catch(() => { if (live) setSharedQuote(0); });
    return () => { live = false; };
  }, [msg._id, checkedIds.join(','), couponId, selectedRecordIds.join(',')]);
  const fundMaximum = checkedItems.length === 1
    ? (checkedItems[0].fundProduct ? maxSingleFundDeduction(checkoutUser?.healthFund, priceAfterCoupon, checkedItems[0].fundProduct) : 0)
    : maxGroupFundDeduction(checkoutUser?.healthFund, priceAfterCoupon, checkedItems);
  const fundApplied = !familyPayment && useFund ? Math.min(Number(fundAmountInput) || 0, fundBalance, fundMaximum) : 0;
  const sharedApplied = !familyPayment && useSharedFund ? sharedQuote : 0;
  const finalPrice = checkoutQuote?.finalPrice ?? Math.max(0, Math.round((priceAfterCoupon - fundApplied - sharedApplied) * 100) / 100);

  const handlePay = async () => {
    if (!checkedIds.length || payingRef.current || combinedLoading || combinedError) return;
    if (pendingOrderId) { Taro.navigateTo({ url: '/pages/orders/index?tab=payment' }); return; }
    payingRef.current = true;
    paymentActivityRef.current = true;
    setPaying(true); setPayError('');
    try {
      const body = { selectedProductIds: checkedIds, beneficiaryUserId: msg.beneficiaryUserId || '', useHealthFund: fundApplied, useEnterpriseSharedFund: !familyPayment && useSharedFund, couponId: familyPayment ? null : couponId, paymentMethod: 'wechat', paymentCapability: 'wechat_jsapi_v1', expectedAmount: finalPrice };
      const result = selectedRecordIds.length > 0
        ? await pushRecordsAPI.payCombined(msg._id, { ...body, recordIds: selectedRecordIds })
        : await pushRecordsAPI.pay(msg._id, body);
      if (result.code === 'CHECKOUT_QUOTE_CHANGED') { setCheckoutQuote(result.summary); throw new Error(result.message); }
      if (!result.success) throw new Error(result.message || '下单失败，请稍后重试');
      if (result.summary) setCheckoutQuote(result.summary);
      if (result.data?.orderId) setPendingOrderId(result.data.orderId);
      if (result.data?.paymentParams) {
        await requestWechatPayment(result.data.paymentParams);
        await waitForPayment(result.data.orderId);
      } else if (result.data?.paymentStatus !== 'paid') {
        throw new Error('支付信息未返回，请前往“我的订单”查看后继续支付');
      }
      setPaid(true);
    } catch (e) {
      setPayError(e.message || '下单失败，请稍后重试');
    } finally {
      payingRef.current = false;
      paymentActivityRef.current = false;
      setPaying(false);
    }
  };

  if (paid) {
    return (
      <View style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'flex-end' }}>
        <View style={{ backgroundColor: '#fff', borderRadius: '28px 28px 0 0', width: '100%', boxSizing: 'border-box', padding: '40px 20px', textAlign: 'center' }}>
          <View style={{ display: 'flex', justifyContent: 'center', marginBottom: '16px' }}>
            <Icon name="✅" size={40} color={colors.primary} />
          </View>
          <Text style={{ fontSize: '20px', fontWeight: 800, color: colors.textPrimary, display: 'block', marginBottom: '8px' }}>支付已完成</Text>
          <Text style={{ fontSize: '14px', color: colors.textMuted, display: 'block', marginBottom: '8px' }}>共 {selectedRecordIds.length || checkedItems.length} 件，实付 ¥{finalPrice}</Text>
          <Text style={{ fontSize: '13px', color: colors.textMuted, display: 'block', marginBottom: '32px' }}>健管师将尽快与您确认并安排后续服务</Text>
          <View onClick={onClose} style={{ backgroundColor: colors.primary, borderRadius: `${radius.md}px`, padding: '14px 40px', display: 'inline-block' }}>
            <Text style={{ color: '#fff', fontSize: '15px', fontWeight: 700 }}>完成</Text>
          </View>
        </View>
      </View>
    );
  }

  return (
    <View style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'flex-end' }}>
      <View style={{ backgroundColor: '#fff', borderRadius: '28px 28px 0 0', padding: `${spacing.lg}px`, width: '100%', height: '85%', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <View style={{ width: '36px', height: '4px', borderRadius: '2px', backgroundColor: colors.border, margin: '0 auto 16px' }} />
        <View style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: `${spacing.sm}px` }}>
          <Text style={{ fontSize: '16px', fontWeight: 700, color: colors.textPrimary }}>{familyPayment ? '为家庭成员推荐以下产品' : '为您推荐以下产品'}</Text>
          {productList.length > 1 && <Text onClick={() => {
            if (payingRef.current) return;
            setCheckoutQuote(null);
            setCheckedIds(checkedIds.length === productList.length ? [] : productList.map(p => p.productId));
          }} style={{ fontSize: '12px', color: colors.primary }}>{checkedIds.length === productList.length ? '取消全选' : '全选'}</Text>}
        </View>
        <ScrollView scrollY style={{ flex: 1, height: 0, minHeight: 0, width: '100%', marginBottom: `${spacing.sm}px` }}>
          {productList.map((p) => {
            const isChecked = checkedIds.includes(p.productId);
            return (
              <View key={p.productId} onClick={() => toggleItem(p.productId)} style={{
                display: 'flex', alignItems: 'center', padding: `${spacing.sm}px`, marginBottom: '8px', borderRadius: `${radius.sm}px`,
                border: `1.5px solid ${isChecked ? colors.primary : colors.border}`, backgroundColor: isChecked ? colors.primary10 : '#fff',
              }}>
                <View style={{
                  width: '22px', height: '22px', borderRadius: '6px', marginRight: `${spacing.sm}px`, flexShrink: 0,
                  border: `2px solid ${isChecked ? colors.primary : '#ccc'}`, backgroundColor: isChecked ? colors.primary : '#fff',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                }}>
                  {isChecked && <Icon name="✓" size={12} color="#fff" />}
                </View>
                <View style={{ width: '40px', height: '40px', borderRadius: '10px', marginRight: `${spacing.sm}px`, flexShrink: 0, backgroundColor: colors.primary10, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <Icon name={p.icon || '🛍'} size={18} color={colors.primary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: '14px', fontWeight: 600, color: colors.textPrimary, display: 'block' }}>{p.name}</Text>
                  {!!p.category && <Text style={{ fontSize: '11px', color: colors.primary }}>{p.category}</Text>}
                </View>
                <Text style={{ fontSize: '16px', fontWeight: 800, color: colors.primary, marginLeft: `${spacing.sm}px` }}>¥{p.price}</Text>
              </View>
            );
          })}
        {productList.length === 1 && combinedIds.length > 1 && <View style={{ padding: '10px 12px', marginBottom: `${spacing.sm}px`, border: `1px solid ${colors.border}`, borderRadius: `${radius.sm}px` }}>
          <Text style={{ fontSize: '13px', color: colors.textPrimary, display: 'block', marginBottom: '8px' }}>同款推荐共 {combinedIds.length} 瓶，可减少购买数量</Text>
          <View style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
            <Text onClick={() => { if (!payingRef.current) { setCheckoutQuote(null); setQuantity(Math.max(1, quantity - 1)); } }} style={{ fontSize: '22px', color: colors.primary, padding: '0 8px' }}>−</Text>
            <Text style={{ fontSize: '16px', fontWeight: 700 }}>{quantity} 瓶</Text>
            <Text onClick={() => { if (!payingRef.current) { setCheckoutQuote(null); setQuantity(Math.min(combinedIds.length, quantity + 1)); } }} style={{ fontSize: '22px', color: colors.primary, padding: '0 8px' }}>＋</Text>
          </View>
        </View>}
        {combinedLoading && <Text style={{ fontSize: '12px', color: colors.textMuted }}>正在核对可购买数量…</Text>}
        {!!combinedError && <Text style={{ fontSize: '12px', color: colors.danger }}>{combinedError}</Text>}
        {!familyPayment && (
          <View style={{ marginBottom: `${spacing.sm}px` }}>
            <Text style={{ fontSize: '12px', fontWeight: 600, color: colors.textPrimary, display: 'block', marginBottom: '6px' }}>抵用券</Text>
            {coupons.length === 0 && <Text style={{ fontSize: '12px', color: colors.textMuted, display: 'block', marginBottom: '6px' }}>当前账户暂无可用抵用券</Text>}
            <ScrollView scrollX style={{ whiteSpace: 'nowrap' }}>
              <View onClick={() => { if (payingRef.current) return; setCheckoutQuote(null); setCouponId(null); }} style={{ display: 'inline-block', padding: '8px 12px', borderRadius: `${radius.md}px`, marginRight: '8px', border: `1.5px solid ${!couponId ? colors.primary : colors.border}`, backgroundColor: !couponId ? colors.primary10 : '#fff' }}>
                <Text style={{ fontSize: '12px', color: !couponId ? colors.primary : colors.textMuted, fontWeight: !couponId ? 700 : 500 }}>不使用</Text>
              </View>
              {coupons.map((c) => (
                <View key={c._id} onClick={() => { if (payingRef.current) return; setCheckoutQuote(null); setCouponId(c._id); }} style={{ display: 'inline-block', padding: '8px 12px', borderRadius: `${radius.md}px`, marginRight: '8px', border: `1.5px solid ${couponId === c._id ? colors.primary : colors.border}`, backgroundColor: couponId === c._id ? colors.primary10 : '#fff' }}>
                  <Text style={{ fontSize: '12px', color: couponId === c._id ? colors.primary : colors.textMuted, fontWeight: couponId === c._id ? 700 : 500 }}>
                    {c.title || (c.type === 'amount' ? `¥${c.value}抵用券` : `${c.value / 10}折优惠券`)}
                  </Text>
                </View>
              ))}
            </ScrollView>
          </View>
        )}

        {!familyPayment && fundBalance > 0 && fundMaximum > 0 && (
          <View style={{ marginBottom: `${spacing.sm}px` }}>
            <View style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ fontSize: '12px', fontWeight: 600, color: colors.textPrimary }}>健康基金抵扣（余额¥{fundBalance.toFixed(2)}）</Text>
              <View onClick={() => {
                if (payingRef.current) return;
                setCheckoutQuote(null);
                const next = !useFund;
                setUseFund(next);
                if (next) setUseSharedFund(false);
                if (next) setFundAmountInput(String(fundMaximum));
              }} style={{ padding: '6px 12px', borderRadius: `${radius.full}px`, border: `1.5px solid ${useFund ? colors.primary : colors.border}`, backgroundColor: useFund ? colors.primary : '#fff' }}>
                <Text style={{ fontSize: '12px', fontWeight: 600, color: useFund ? '#fff' : colors.textMuted }}>{useFund ? '已启用' : '使用基金'}</Text>
              </View>
            </View>
            {useFund && !!fundRuleDescription && <Text style={{ fontSize: '11px', color: colors.textSecondary, lineHeight: '17px', display: 'block', marginTop: '6px' }}>使用规则：{fundRuleDescription}</Text>}
          </View>
        )}

        {!familyPayment && sharedQuote > 0 && <View onClick={() => { if (payingRef.current) return; setCheckoutQuote(null); const next = !useSharedFund; setUseSharedFund(next); if (next) setUseFund(false); }} style={{ padding: '10px 12px', marginBottom: `${spacing.sm}px`, border: `1px solid ${useSharedFund ? colors.primary : colors.border}`, borderRadius: `${radius.md}px` }}>
          <Text style={{ fontSize: '12px', color: colors.textPrimary }}>企业共享基金可抵 ¥{sharedQuote.toFixed(2)} · {useSharedFund ? '已启用' : '点击使用'}（最高 50%）</Text>
        </View>}

        {!!payError && <Text style={{ fontSize: '12px', color: colors.danger, textAlign: 'center', marginBottom: '6px' }}>{payError}</Text>}

        <View style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
          <Text style={{ fontSize: '13px', color: colors.textMuted }}>
            {selectedRecordIds.length ? `已选 ${selectedRecordIds.length} 瓶` : `已选 ${checkedIds.length}/${productList.length} 项`}{(couponDiscount > 0 || fundApplied > 0 || sharedApplied > 0) ? `（原价¥${total}，企业基金抵扣¥${sharedApplied.toFixed(2)}）` : ''}
          </Text>
          <Text style={{ fontSize: '18px', fontWeight: 800, color: colors.primary }}>合计 ¥{finalPrice}</Text>
        </View>
        </ScrollView>
        <View style={{ display: 'flex', flexShrink: 0, gap: `${spacing.sm}px` }}>
          <View onClick={paying ? undefined : onClose} style={{ flex: 1, textAlign: 'center', padding: '14px', borderRadius: `${radius.md}px`, backgroundColor: colors.primary }}>
            <Text style={{ color: '#fff', fontSize: '16px', fontWeight: 700 }}>关闭</Text>
          </View>
          <View onClick={!checkedIds.length || paying || combinedLoading || !!combinedError ? undefined : handlePay} style={{ flex: 2, textAlign: 'center', padding: '14px', borderRadius: `${radius.md}px`, backgroundColor: colors.primary, opacity: (!checkedIds.length || paying || combinedLoading || !!combinedError) ? 0.5 : 1 }}>
            <Text style={{ color: '#fff', fontSize: '15px', fontWeight: 700 }}>{paying ? '正在发起微信支付...' : pendingOrderId ? '查看待支付订单' : `微信支付 ¥${finalPrice}${selectedRecordIds.length > 1 ? `（合并${selectedRecordIds.length}瓶）` : checkedIds.length > 1 ? `（合并${checkedIds.length}项）` : ''}`}</Text>
          </View>
        </View>
      </View>
    </View>
  );
}

const ROLE_META = Object.fromEntries(ROLE_DEFS.map((role) => [role.key, role]));

function ConversationThread({ role, member, onClose, closeLabel = '返回', embedded = false, active = true }) {
  const { statusBarHeight } = useNavBar();
  const [msgs, setMsgs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [transcribingId, setTranscribingId] = useState('');
  const [humanActive, setHumanActive] = useState(false);
  const [threadError, setThreadError] = useState('');
  const [sendError, setSendError] = useState('');
  const [unreadAnchorId, setUnreadAnchorId] = useState('');
  const [scrollTarget, setScrollTarget] = useState('');
  const [scrollTop, setScrollTop] = useState(0);
  const [attachment, setAttachment] = useState(null);
  const [foodImages, setFoodImages] = useState([]);
  const [recording, setRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [recordingCancelling, setRecordingCancelling] = useState(false);
  const [voiceMode, setVoiceMode] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const meta = ROLE_META[role] || ROLE_META.manager;
  const aiAssistantName = assistantName(member, meta.label);
  const pollRef = useRef(null);
  const recorderRef = useRef(null);
  const recordingTimerRef = useRef(null);
  const recordingStartYRef = useRef(0);
  const recordingCancelledRef = useRef(false);
  const audioPlayerRef = useRef(null);
  const [playingMessageId, setPlayingMessageId] = useState('');
  const [voiceLoadingId, setVoiceLoadingId] = useState('');
  const [visibleTranscriptIds, setVisibleTranscriptIds] = useState(() => new Set());
  const [waveFrame, setWaveFrame] = useState(0);
  const [playedVoiceIds, setPlayedVoiceIds] = useState(() => {
    try { return new Set(Taro.getStorageSync('jy_played_voice_ids') || []); } catch { return new Set(); }
  });
  const playedVoiceIdsRef = useRef(playedVoiceIds);
  const initialPositionedRef = useRef(false);
  const latestMessageIdRef = useRef('');
  const messageSignatureRef = useRef('');
  const bottomScrollRef = useRef(100000);

  const scrollToThreadBottom = useCallback(() => {
    setScrollTarget('');
    bottomScrollRef.current += 100000;
    const nextTop = bottomScrollRef.current;
    // 真机需等待消息气泡完成布局；再补一次定位可覆盖长文本高度变化。
    Taro.nextTick(() => {
      setScrollTop(nextTop);
      setTimeout(() => setScrollTop(nextTop + 1), 80);
    });
  }, []);

  useEffect(() => () => {
    audioPlayerRef.current?.destroy?.();
    recorderRef.current?.stop?.();
    clearInterval(recordingTimerRef.current);
  }, []);

  useEffect(() => {
    if (!playingMessageId) return undefined;
    const timer = setInterval(() => setWaveFrame((value) => (value + 1) % 3), 260);
    return () => clearInterval(timer);
  }, [playingMessageId]);

  const applyThread = useCallback((res) => {
      if (!res?.success || !Array.isArray(res.data)) throw new Error('会话暂未加载，请重试');
      setThreadError('');
      setLoading(false);
      const nextMessages = res.data || [];
      const signature = nextMessages.map((message) => `${message._id}:${message.updatedAt || message.createdAt}:${message.recalled ? 1 : 0}`).join('|');
      if (signature !== messageSignatureRef.current) {
        messageSignatureRef.current = signature;
        setMsgs(nextMessages);
      }
      setHumanActive(!!res.humanActive);
      // Threads are a rolling window of the latest 100 messages. Once full, the
      // count stays at 100 even when a new message replaces the oldest one, so
      // compare the newest message identity instead of the array length.
      const latestMessageId = String(nextMessages[nextMessages.length - 1]?._id || '');
      const hasNewMessage = !!latestMessageId && latestMessageId !== latestMessageIdRef.current;
      latestMessageIdRef.current = latestMessageId;
      if (!initialPositionedRef.current) {
        setUnreadAnchorId('');
        scrollToThreadBottom();
        initialPositionedRef.current = true;
      } else if (!unreadAnchorId && hasNewMessage) {
        scrollToThreadBottom();
      }
  }, [role, unreadAnchorId, scrollToThreadBottom]);

  const loadThread = () => pollRef.current?.refresh();
  const refreshAfterSend = () => {
    pollRef.current?.refresh();
  };

  useEffect(() => {
    const controller = createRefreshController({
      request: () => withUnreadBadgeUpdate(() => messagesAPI.getThread(role)),
      onData: applyThread,
      onError: error => { setThreadError(error.message || '会话暂未加载，请重试'); setLoading(false); },
    });
    pollRef.current = controller;
    if (active) controller.start();
    return () => { controller.stop(); if (pollRef.current === controller) pollRef.current = null; };
  }, [role, applyThread]);
  useEffect(() => {
    if (active) pollRef.current?.start();
    else { pollRef.current?.stop(); audioPlayerRef.current?.stop?.(); }
  }, [active]);

  const send = async () => {
    const text = input.trim();
    if ((!text && !foodImages.length && !attachment) || sending) return;
    setSending(true);
    setSendError('');
    setInput('');
    try {
      const allowAI = !attachment && meta.aiEnabled && !humanActive ? await ensureAiDataConsent('assistant', { cancelText: '不用AI' }) : false;
      let extra = { suppressAI: !allowAI, file:attachment };
      if (foodImages.length) {
        extra = { ...extra, images: foodImages.map(({ data, mimeType }) => ({ data, mimeType })) };
      }
      const res = await messagesAPI.send(role, text || (attachment ? '[文件]' : '图片记录'), extra);
      if (!res?.success) throw new Error(res?.message || '消息未发送成功');
      if (attachment && !res.data?.fileUrl) throw new Error('服务器未确认收到文件，请重试');
      if (foodImages.length && (res.data?.imageUrls?.length || 0) !== foodImages.length) {
        throw new Error('服务端未确认全部照片，请勿认为已发送成功');
      }
      pollRef.current?.invalidate();
      if (res?.data) setMsgs((prev) => (prev.some((m) => m._id === res.data._id) ? prev : [...prev, res.data]));
      setUnreadAnchorId('');
      scrollToThreadBottom();
      setFoodImages([]);
      setAttachment(null);
      // 服务团队频道只负责沟通，不把每轮问答自动写成“日常健康打卡”。
      // 用户需要形成饮食记录时，应从专门的营养记录入口明确提交餐食/照片。
      refreshAfterSend();
    } catch (error) {
      setInput(text);
      const message = foodImages.length
        ? `照片未发送成功，已保留待发送图片。${error.message || '请稍后重试'}`
        : (error.message || '发送失败，内容已保留，请重试');
      setSendError(message);
      if (foodImages.length) Taro.showToast({ title: '照片发送失败，请重试', icon: 'none' });
    } finally {
      setSending(false);
    }
  };

  const choosePdf = async () => {
    try {
      const browser = process.env.TARO_ENV === 'h5';
      const file = browser ? await chooseBrowserFile({accept:'application/pdf,.pdf'})
        : (await Taro.chooseMessageFile({count:1,type:'file',extension:['pdf']})).tempFiles?.[0];
      if (!file) return;
      if (file.size > 10 * 1024 * 1024) throw new Error('PDF不能超过10MB');
      const data = await readChatFile(file.path || file.tempFilePath, browser ? file : null, true);
      setAttachment({name:file.name || '资料.pdf', mimeType:'application/pdf',data:data.replace(/^data:[^;]*;/,'data:application/pdf;')});
      setMoreOpen(false);
    } catch (error) {
      if (!/cancel/i.test(error.errMsg || error.message || '')) Taro.showModal({title:'无法读取文件',content:error.message || error.errMsg || '请重新选择',showCancel:false});
    }
  };

  const chooseFoodImage = async (source) => {
    try {
      const result = await chooseImageWithPrivacy({ count: Math.max(1, 9 - foodImages.length), sizeType: ['compressed'], sourceType: [source] });
      const next = [];
      for (const [index, path] of result.tempFilePaths.entries()) {
        const data = await readChatFile(path, result.tempFiles?.[index]?.originalFileObj);
        next.push({path, mimeType: data.slice(5, data.indexOf(';')), data});
      }
      setFoodImages((prev) => [...prev, ...next].slice(0, 9));
    } catch (err) {
      showImagePickerError(err);
    }
  };

  const sendVoiceFile = async ({ tempFilePath, duration = 0 }) => {
    if (!tempFilePath || sending) return;
    setSending(true);
    try {
      const base64 = Taro.getFileSystemManager().readFileSync(tempFilePath, 'base64');
      const res = await messagesAPI.send(role, '', {
        suppressAI: true,
        audio: { data: `data:audio/mpeg;base64,${base64}`, mimeType: 'audio/mpeg', duration: Math.max(1, Math.ceil(duration / 1000)) },
      });
      if (!res?.success) throw new Error(res?.message || '语音发送失败');
      pollRef.current?.invalidate();
      if (res?.data) setMsgs((prev) => [...prev, res.data]);
      setUnreadAnchorId('');
      scrollToThreadBottom();
      refreshAfterSend();
    } catch (err) {
      Taro.showToast({ title: err?.message || '语音发送失败', icon: 'none' });
    } finally { setSending(false); }
  };

  const startRecording = (event) => {
    if (sending || recording) return;
    recordingStartYRef.current = event?.touches?.[0]?.clientY || 0;
    recordingCancelledRef.current = false;
    setRecordingCancelling(false);
    setRecordingSeconds(0);
    const recorder = recorderRef.current || Taro.getRecorderManager();
    recorderRef.current = recorder;
    recorder.offStart?.(); recorder.offError?.();
    recorder.onStart(() => {
      setRecording(true);
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = setInterval(() => setRecordingSeconds((value) => Math.min(60, value + 1)), 1000);
    });
    recorder.onError(() => {
      clearInterval(recordingTimerRef.current);
      setRecording(false);
      Taro.showToast({ title: '请允许使用麦克风', icon: 'none' });
    });
    recorder.start({ duration: 60000, format: 'mp3', sampleRate: 16000, numberOfChannels: 1, encodeBitRate: 48000 });
  };

  const stopRecording = (cancel = false) => {
    const recorder = recorderRef.current;
    if (!recorder || !recording) return;
    recordingCancelledRef.current = cancel;
    clearInterval(recordingTimerRef.current);
    recorder.offStop?.();
    recorder.onStop((result) => {
      setRecording(false);
      setRecordingCancelling(false);
      if (recordingCancelledRef.current) {
        Taro.showToast({ title: '已取消发送', icon: 'none' });
        return;
      }
      if ((result?.duration || 0) < 600) {
        Taro.showToast({ title: '说话时间太短', icon: 'none' });
        return;
      }
      sendVoiceFile(result);
    });
    recorder.stop();
  };

  const moveRecording = (event) => {
    const currentY = event?.touches?.[0]?.clientY || recordingStartYRef.current;
    const cancelling = recordingStartYRef.current - currentY > 60;
    recordingCancelledRef.current = cancelling;
    setRecordingCancelling(cancelling);
  };

  const stopPlayback = () => {
    audioPlayerRef.current?.stop?.();
    audioPlayerRef.current?.destroy?.();
    audioPlayerRef.current = null;
    setPlayingMessageId('');
    setVoiceLoadingId('');
  };

  const rememberVoicePlayed = (messageId) => {
    const next = new Set(playedVoiceIdsRef.current);
    next.add(messageId);
    // 只保留最近 300 条，避免本地缓存无限增长。
    const compact = Array.from(next).slice(-300);
    const compactSet = new Set(compact);
    playedVoiceIdsRef.current = compactSet;
    setPlayedVoiceIds(compactSet);
    try { Taro.setStorageSync('jy_played_voice_ids', compact); } catch {}
    return compactSet;
  };

  const playUrl = (messageId, url, sourceMessage = null) => {
    if (!url) return;
    if (playingMessageId === messageId) { stopPlayback(); return; }
    stopPlayback();
    const player = Taro.createInnerAudioContext();
    audioPlayerRef.current = player;
    player.onPlay?.(() => { setVoiceLoadingId(''); setPlayingMessageId(messageId); });
    player.onEnded?.(() => {
      const heard = sourceMessage?._id ? rememberVoicePlayed(sourceMessage._id) : playedVoiceIdsRef.current;
      stopPlayback();
      if (!sourceMessage?._id) return;
      const currentIndex = msgs.findIndex((item) => item._id === sourceMessage._id);
      const nextVoice = msgs.slice(currentIndex + 1).find((item) => item.type !== 'user' && item.audioUrl && !heard.has(item._id));
      if (nextVoice) setTimeout(() => playUrl(`audio-${nextVoice._id}`, nextVoice.audioUrl, nextVoice), 220);
    });
    player.onStop?.(() => { setPlayingMessageId(''); setVoiceLoadingId(''); });
    player.onError?.(() => { stopPlayback(); Taro.showToast({ title: '语音播放失败，请稍后重试', icon: 'none' }); });
    player.src = url;
    player.play();
  };

  const transcribeVoice = async (message) => {
    if (transcribingId || message.type !== 'user') return;
    setTranscribingId(message._id);
    try {
      if (!await ensureAiDataConsent('speech')) return;
      const decision = await Taro.showModal({ title: '转写这条录音', content: '仅将这条录音交给已说明的阿里云语音服务转成文字；结果仅供查看，不自动用于 AI 回复。', confirmText: '转文字' });
      if (!decision.confirm) return;
      const result = await messagesAPI.transcribe(message._id, 'voice-text-20261005');
      if (result.data?.audioTranscript) { pollRef.current?.invalidate(); setMsgs(rows => rows.map(row => row._id === message._id ? { ...row, ...result.data } : row)); }
    } catch (error) { Taro.showToast({ title: error.message || '转文字未完成', icon: 'none' }); }
    finally { setTranscribingId(''); }
  };

  const speakText = async (message) => {
    const messageId = `tts-${message._id}`;
    if (playingMessageId === messageId) { stopPlayback(); return; }
    if (voiceLoadingId) return;
    const text = visibleMessageContent(message).trim();
    if (!text) return;
    stopPlayback();
    setVoiceLoadingId(messageId);
    try {
      if (!await ensureAiDataConsent('speech')) { setVoiceLoadingId(''); return; }
      const res = await ttsAPI.synthesize(text, 'message');
      if (!res?.url) throw new Error('未生成语音');
      playUrl(messageId, res.url);
    } catch (err) {
      setVoiceLoadingId('');
      Taro.showToast({ title: err?.message || '语音生成失败', icon: 'none' });
    }
  };

  const waveLabel = (active) => active ? ['▷)', '▷))', '▷)))'][waveFrame] : '▶';

  const toggleTranscript = (messageId) => {
    setVisibleTranscriptIds((current) => {
      const next = new Set(current);
      if (next.has(messageId)) next.delete(messageId);
      else next.add(messageId);
      return next;
    });
  };

  return (
    <View style={{ display: 'flex', flexDirection: 'column', height: embedded ? 'auto' : '100vh', flex: 1, minHeight: 0, backgroundColor: colors.background }}>
      {recording && (
        <View style={{ position: 'fixed', left: '50%', top: '45%', transform: 'translate(-50%, -50%)', zIndex: 1000, width: '180px', padding: '22px 18px 18px', borderRadius: '18px', backgroundColor: recordingCancelling ? 'rgba(190,45,45,.94)' : 'rgba(26,43,36,.92)', textAlign: 'center', boxShadow: '0 10px 30px rgba(0,0,0,.22)' }}>
          <Text style={{ display: 'block', color: '#fff', fontSize: '34px', marginBottom: '8px' }}>{recordingCancelling ? '↥' : '🎙️'}</Text>
          <Text style={{ display: 'block', color: '#fff', fontSize: '18px', fontWeight: 700, marginBottom: '7px' }}>00:{String(recordingSeconds).padStart(2, '0')}</Text>
          <Text style={{ display: 'block', color: '#fff', fontSize: '13px' }}>{recordingCancelling ? '松开取消' : '正在录音 · 松开发送'}</Text>
          {!recordingCancelling && <Text style={{ display: 'block', color: 'rgba(255,255,255,.72)', fontSize: '11px', marginTop: '6px' }}>上滑取消</Text>}
        </View>
      )}
      <View style={{ display: 'flex', alignItems: 'center', flexShrink: 0, position: 'relative', zIndex: 20, padding: `${embedded ? 10 : statusBarHeight + 8}px ${spacing.lg}px ${spacing.sm}px`, backgroundColor: '#fff', borderBottom: `1px solid ${colors.border}` }}>
        <View onClick={onClose} style={{ minWidth: '64px', padding: '8px 0', marginRight: '8px' }}><Text style={{ fontSize: '14px', color: colors.primary, fontWeight: 600 }}>‹ {closeLabel}</Text></View>
        <View style={{ flex: 1, textAlign: 'center' }}>
          <Text style={{ fontSize: '16px', fontWeight: 600, color: colors.textPrimary, display: 'block' }}>{member?.name ? `${member.name} · ${meta.label}` : meta.label}</Text>
          <Text style={{ fontSize: '11px', color: !meta.aiEnabled || humanActive ? '#D97706' : colors.success }}>● {!meta.aiEnabled ? '人工服务' : humanActive ? '人工服务中' : '人工沟通 · AI需授权'}</Text>
        </View>
        <View style={{ width: '20px' }} />
      </View>

      <Text onClick={manageAiDataConsent} style={{ padding: '9px 16px', color: colors.primary, fontSize: '13px', backgroundColor: '#fff' }}>AI与语音授权 · 查看或撤回</Text>
      {!!threadError && <Text onClick={loadThread} style={{padding:'10px 16px',fontSize:'13px',color:colors.danger}}>{threadError} · 点击重试</Text>}
      {!!sendError && <Text style={{padding:'10px 16px',fontSize:'13px',color:colors.danger}}>{sendError}</Text>}
      <ScrollView scrollY scrollTop={scrollTop} scrollIntoView={scrollTarget} scrollAnchoring scrollWithAnimation style={{ flex: 1, height: 0, minHeight: 0, padding: `${spacing.lg}px`, boxSizing: 'border-box' }}>
        {loading ? (
          <Text style={{ fontSize: '13px', color: colors.textMuted }}>加载中...</Text>
        ) : msgs.length === 0 ? (threadError ? null : (
          <View style={{ textAlign: 'center', padding: '60px 0' }}>
            <View style={{ width: '64px', height: '64px', borderRadius: '32px', backgroundColor: meta.color + '30', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 16px' }}>
              <Icon name={meta.icon} size={28} color={meta.color} />
            </View>
            <Text style={{ fontSize: '16px', fontWeight: 700, color: colors.textPrimary, display: 'block', marginBottom: '8px' }}>{meta.label}</Text>
            <Text style={{ fontSize: '13px', color: colors.textMuted }}>发送消息，您的{meta.label}会在工作时间内回复您</Text>
          </View>
        )) : (
          msgs.map((m, i) => {
            const isMine = m.type === 'user';
            const currentDate = new Date(m.createdAt);
            const previousDate = i > 0 ? new Date(msgs[i - 1].createdAt) : null;
            const gapMinutes = previousDate ? (currentDate - previousDate) / 60000 : Infinity;
            const showDate = !previousDate || currentDate.toDateString() !== previousDate.toDateString() || gapMinutes >= 5;
            const now = new Date();
            const dayDiff = Math.floor((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(currentDate.getFullYear(), currentDate.getMonth(), currentDate.getDate())) / 86400000);
            const dayLabel = dayDiff === 0 ? '' : dayDiff === 1 ? '昨天 ' : `${currentDate.getMonth() + 1}月${currentDate.getDate()}日 `;
            const dateLabel = `${dayLabel}${String(currentDate.getHours()).padStart(2, '0')}:${String(currentDate.getMinutes()).padStart(2, '0')}`;
            return (
              <View key={m._id} id={`thread-msg-${m._id}`}>
                {unreadAnchorId === String(m._id) && <View style={{ display: 'flex', alignItems: 'center', gap: '8px', margin: '12px 0' }}><View style={{ flex: 1, height: '1px', backgroundColor: '#D8B46A' }} /><Text style={{ fontSize: '11px', color: '#A26A00' }}>以下为未读消息</Text><View style={{ flex: 1, height: '1px', backgroundColor: '#D8B46A' }} /></View>}
                {showDate && <Text style={{ display: 'block', textAlign: 'center', fontSize: '11px', color: colors.textMuted, margin: '14px 0 6px' }}>{dateLabel}</Text>}
                <View style={{ display: 'flex', width: '100%', minWidth: 0, justifyContent: isMine ? 'flex-end' : 'flex-start', marginBottom: '10px', boxSizing: 'border-box' }}>
                  <View style={{
                    maxWidth: '78%', minWidth: 0, padding: '10px 14px', borderRadius: `${radius.md}px`, boxSizing: 'border-box', overflow: 'hidden',
                    backgroundColor: isMine ? colors.primary : '#fff', border: isMine ? 'none' : `1px solid ${colors.border}`,
                  }}>
                    {(m.imageUrls?.length ? m.imageUrls : (m.imageUrl ? [m.imageUrl] : [])).map((url) => <Image key={url} src={url} mode="aspectFill" onClick={() => Taro.previewImage({ current: url, urls: m.imageUrls?.length ? m.imageUrls : [url] }).catch(() => Taro.showToast({ title: '图片暂时无法查看', icon: 'none' }))} style={{ width: '190px', height: '140px', borderRadius: '8px', marginBottom: '6px', display: 'block' }} />)}
                    {m.fileUrl && <Text onClick={() => openChatFile(m)} style={{ display: 'block', color: isMine ? '#fff' : colors.primary, fontWeight: 700, wordBreak: 'break-all', padding: '4px 0' }}>📎 {m.fileName || '查看文件'}</Text>}
                    {!isMine && (
                      <Text style={{ fontSize: '11px', fontWeight: 700, color: meta.color, display: 'block', marginBottom: '4px' }}>
                        {m.isAI ? aiAssistantName : (normalizeRoleSender(m.sender) || meta.label)}
                      </Text>
                    )}
                    {m.audioUrl && <View onClick={() => playUrl(`audio-${m._id}`, m.audioUrl, m)} style={{ minWidth: '110px', padding: '5px 0' }}><Text style={{ fontSize: '14px', color: isMine ? '#fff' : colors.primary }}>{waveLabel(playingMessageId === `audio-${m._id}`)} {playingMessageId === `audio-${m._id}` ? '播放中' : '语音'} {Math.max(1, Math.round(m.audioDuration || 1))}″{!isMine && !playedVoiceIds.has(m._id) ? ' · 未听' : ''}</Text></View>}
                    {m.audioUrl && m.audioTranscript?.trim() && (
                      <View>
                        <Text onClick={() => toggleTranscript(m._id)} style={{ display: 'block', fontSize: '11px', color: isMine ? 'rgba(255,255,255,.82)' : colors.textMuted, paddingTop: '3px' }}>
                          {visibleTranscriptIds.has(m._id) ? '收起文字' : '转文字'}
                        </Text>
                        {visibleTranscriptIds.has(m._id) && <Text style={{ display: 'block', marginTop: '7px', paddingTop: '7px', borderTop: `1px solid ${isMine ? 'rgba(255,255,255,.25)' : colors.border}`, fontSize: '13px', lineHeight: '19px', color: isMine ? '#fff' : colors.textPrimary, whiteSpace: 'pre-wrap' }}>{m.audioTranscript}</Text>}
                      </View>
                    )}
                    {(!m.audioUrl || !/^\[语音消息\]$/.test(m.content || '')) && (!m.fileUrl || m.content !== '[文件]') && <Text style={{ display: 'block', width: '100%', fontSize: '14px', color: isMine ? '#fff' : colors.textPrimary, lineHeight: '20px', whiteSpace: 'pre-wrap', wordBreak: 'break-all', overflowWrap: 'anywhere' }}>{visibleMessageContent(m)}</Text>}
                    {isMine && m.audioUrl && !m.audioTranscript && <Text onClick={() => transcribeVoice(m)} style={{ display: 'block', fontSize: '13px', color: '#fff', textDecoration: 'underline', marginTop: '8px' }}>{transcribingId === m._id ? '正在转文字…' : '转文字（需授权）'}</Text>}
                    {!isMine && <MedicalReferences references={m.references || []} />}
                    {!isMine && !m.audioUrl && visibleMessageContent(m).trim() && (
                      <View onClick={() => speakText(m)} style={{ marginTop: '7px', display: 'flex', alignItems: 'center' }}>
                        <Text style={{ fontSize: '11px', color: playingMessageId === `tts-${m._id}` ? colors.primary : colors.textMuted }}>
                          {voiceLoadingId === `tts-${m._id}` ? '正在生成语音…' : playingMessageId === `tts-${m._id}` ? `${waveLabel(true)} 播放中，点击停止` : '🔊 朗读'}
                        </Text>
                      </View>
                    )}
                  </View>
                </View>
              </View>
            );
          })
        )}
        <View id="thread-bottom" style={{ height: '72px', flexShrink: 0 }} />
      </ScrollView>

      {!!unreadAnchorId && <View onClick={() => setScrollTarget(`thread-msg-${unreadAnchorId}`)} style={{ position: 'absolute', right: '14px', bottom: '78px', zIndex: 30, padding: '7px 12px', borderRadius: '16px', backgroundColor: '#fff', border: `1px solid ${colors.border}`, boxShadow: shadow.sm }}><Text style={{ fontSize: '11px', color: colors.primary }}>查看未读消息 ↑</Text></View>}

      {attachment && <View style={{padding:'8px 12px',background:'#fff'}}><Text>{attachment.name}　</Text><Text onClick={()=>setAttachment(null)}>移除</Text></View>}
      {foodImages.length > 0 && (
        <View style={{ padding: `8px ${spacing.lg}px`, backgroundColor: '#fff', display: 'flex', alignItems: 'center', gap: '8px' }}>
          {foodImages.map((img, index) => <View key={img.path} style={{ position: 'relative' }}><Image src={img.path} mode="aspectFill" style={{ width: '52px', height: '52px', borderRadius: '8px' }} /><Text onClick={() => setFoodImages((prev) => prev.filter((_, i) => i !== index))} style={{ position: 'absolute', right: 0, top: 0, color: '#fff', backgroundColor: colors.danger }}>×</Text></View>)}
        </View>
      )}
      <View style={{ flexShrink: 0, padding: `7px ${spacing.sm}px`, paddingBottom: `calc(7px + env(safe-area-inset-bottom))`, backgroundColor: '#F7F7F7', borderTop: `1px solid ${colors.border}` }}>
        <View style={{ display:'flex', alignItems:'center', gap:'8px' }}>
          <View onClick={() => { setVoiceMode(v=>!v); setEmojiOpen(false); setMoreOpen(false); }} style={{ width:'40px', height:'40px', flexShrink:0, display:'flex', alignItems:'center', justifyContent:'center' }}><Icon name={voiceMode ? 'keyboard' : 'audio-lines'} size={28} color={colors.textPrimary} /></View>
          {voiceMode ? <View onTouchStart={startRecording} onTouchMove={moveRecording} onTouchEnd={() => stopRecording(recordingCancelledRef.current)} onTouchCancel={() => stopRecording(true)} style={{ flex:1,height:'40px',borderRadius:'6px',backgroundColor:recording ? (recordingCancelling ? '#FDECEC' : '#E8F3EE') : '#fff',display:'flex',alignItems:'center',justifyContent:'center',border:`1px solid ${recording ? (recordingCancelling ? colors.danger : colors.primary) : colors.border}` }}><Text style={{fontWeight:700,color:recording?colors.danger:colors.textPrimary}}>{recording?(recordingCancelling?'松开取消':'松开发送'):'按住说话'}</Text></View> : <Input value={input} onInput={(e)=>setInput(e.detail.value)} placeholder={`发消息给${meta.label}`} confirmType="send" onConfirm={send} adjustPosition cursorSpacing={12} maxlength={500} style={{flex:1,height:'40px',minWidth:0,boxSizing:'border-box',backgroundColor:'#fff',borderRadius:'6px',padding:'0 10px',fontSize:'15px'}} />}
          <View onClick={() => { setEmojiOpen(v=>!v); setMoreOpen(false); setVoiceMode(false); }} style={{ width:'40px', height:'40px', flexShrink:0, display:'flex', alignItems:'center', justifyContent:'center' }}><Icon name="smile" size={28} color={colors.textPrimary} /></View>
          {(input.trim() || foodImages.length || attachment || sending) ? <Text onClick={send} style={{padding:'7px 10px',borderRadius:'5px',backgroundColor:colors.primary,color:'#fff',fontWeight:700}}>{sending ? (foodImages.length ? '照片上传中…' : '发送中…') : '发送'}</Text> : <View onClick={() => { setMoreOpen(v=>!v); setEmojiOpen(false); }} style={{ width:'40px', height:'40px', flexShrink:0, display:'flex', alignItems:'center', justifyContent:'center' }}><Icon name="circle-plus" size={28} color={colors.textPrimary} /></View>}
        </View>
        {emojiOpen && <View style={{display:'flex',flexWrap:'wrap',gap:'12px',padding:'12px 4px 4px'}}>{['😊','👍','🌙','❤️','谢谢','收到'].map(e=><Text key={e} onClick={()=>setInput(v=>`${v}${e}`)} style={{fontSize:'21px'}}>{e}</Text>)}</View>}
        {moreOpen && <View style={{display:'flex',padding:'12px 0'}}>
          <ChatAttachment icon="image" label="照片" onClick={()=>chooseFoodImage('album')}/>
          <ChatAttachment icon="camera" label="拍摄" onClick={()=>chooseFoodImage('camera')}/>
          <ChatAttachment icon="file-text" label="PDF 文件" onClick={choosePdf}/>
        </View>}
      </View>
    </View>
  );
}
