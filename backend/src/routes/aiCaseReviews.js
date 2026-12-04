const express = require('express');
const mongoose = require('mongoose');
const { isEvidenceConcern, clinicalType } = require('../utils/annualConcernTypes');
const { isActiveAnnualConcern, latestSourceApproval, retireAnnualConcerns } = require('../utils/annualConcernRetirement');
const router = express.Router();
const staffAuth = require('../middleware/staffAuth');
const User = require('../models/User');
const MedicalReport = require('../models/MedicalReport');
const AiCaseReview = require('../models/AiCaseReview');
const PhaseAssessment = require('../models/PhaseAssessment');
const PlanTemplate = require('../models/PlanTemplate');
const AnnualPlan = require('../models/AnnualPlan');
const HealthPlan = require('../models/HealthPlan');
const { toStructuredAssessment, assessmentToPlainText, detectClinicalReview, nextAssessmentStatus } = require('../utils/phaseAssessment');
const { createAssessment, intensiveNutritionCheckpoint, periodFor } = require('../utils/phaseAssessmentScheduler');
const { buildContext, buildStageAssessmentContext } = require('../utils/aiCaseReviewContext');
const providerAdapter = require('../utils/aiCaseReviewProvider');
const { acceptSend, finishSend } = require('../utils/aiCaseReviewSend');
const { completePhaseAssessmentArchive } = require('../utils/phaseAssessmentArchive');
const { ROLE_FIELDS, ROLE_LABELS, DOMAIN_ROLES, primaryRole, currentReviewer, initialReviewStatus, isAssignedPhaseReviewer } = require('../utils/phaseAssessmentRouting');
const { DEFAULT_SCOPES, ensureAiCaseReviewTemplates } = require('../utils/aiCaseReviewTemplates');

const VALID_SCOPES = new Set(DEFAULT_SCOPES);
const VALID_REVIEW_TYPES = new Set(['checkup', 'nutrition', 'annual', 'assessment', 'medical', 'daily', 'specialty', 'custom']);
const ROLE_LABEL = { superadmin: '超级管理员', familyDoctor: '健康顾问', nutritionist: '营养师', healthManager: '健管专员', healthPlanner: '健康规划师', medicalAssistant: '就医专员', psychologist: '心理咨询师', rehabSpecialist: '运动复健师', tcmDoctor: '中医师', specialist: '专科医师' };
const AUTO_REVIEW_MESSAGE = '【系统自动启动研判】优先核对最近一次已审核体检报告（如有），结合健康顾问纳入的问题和已审核的5年健康趋势，提出待研判问题、专科或营养师评估去向、待核实目标及初步分析。';
const PHYSICAL_EXAM_FILTER = { $or: [
  { documentCategory: 'physical_exam' },
  { documentCategory: null, type: { $in: ['annual', 'general_exam'] } },
] };
const latestExam = patientId => MedicalReport.findOne({ user: patientId, audit_status: 'audited', ...PHYSICAL_EXAM_FILTER })
  .sort({ checkDate: -1, createdAt: -1 }).select('title type documentCategory reportYear checkDate institution examConclusion reportItems aiSummary').lean();

async function annualSpecialtySummary(patientId, year) {
  const end = new Date(`${Number(year) + 1}-01-01T00:00:00+08:00`);
  const rows = await AiCaseReview.find({ user: patientId, reviewType: 'specialty', issueKey: { $ne: '' }, status: { $ne: 'archived' }, createdAt: { $lt: end } })
    .sort({ lastActivityAt: -1 }).limit(20).select('title sourceLinks conclusion.content conclusion.status conclusion.confirmedAt').lean();
  return rows.map(row => ({ issue: row.title,
    sources: (row.sourceLinks || []).slice(0, 4).map(link => `${link.source?.checkDate || link.source?.year || '日期待核实'}：${link.title}`),
    status: row.conclusion?.status === 'confirmed' ? '健康顾问已确认' : '尚未确认，不能作为确定结论',
    conclusion: row.conclusion?.status === 'confirmed' ? String(row.conclusion.content || '').slice(0, 900) : '',
  }));
}

function sanitizeScopes(scopes) {
  return [...new Set((Array.isArray(scopes) ? scopes : DEFAULT_SCOPES).filter(item => VALID_SCOPES.has(item)))];
}

function invalidateCustomerDiscussion(topic) {
  if (topic.customerDiscussion?.status && topic.customerDiscussion.status !== 'pending') {
    topic.customerDiscussionHistory.push(topic.customerDiscussion);
  }
  topic.customerDiscussion = { status: 'pending' };
  topic.markModified?.('customerDiscussion');
}

const CONCERN_SECTIONS = new Set(['medical_priority', 'tumor_risk', 'cardiovascular_risk', 'chronic_disease', 'checkup_completeness']);
function latestDoctorRecord(user, year) {
  const root = user.aiHealthSummary || {};
  const entry = root.byYear?.[String(year)] || (!root.byYear && root.sections ? root : null);
  const records = Array.isArray(entry?.records) ? entry.records : entry?.sections ? [entry] : [];
  return records.find(row => row.scope === 'doctor' || row.scope === 'all' || !row.scope) || null;
}
function approvedDoctorRecord(user, year) {
  const latest = latestDoctorRecord(user, year);
  return latest && (latest.doctorApprovedAt || latest.approvedAt) ? latest : null;
}

async function concernSource(user, input) {
  if (input.kind === 'screening_report') {
    if (!mongoose.isValidObjectId(input.reportId)) throw Object.assign(new Error('报告来源无效'), { status: 400 });
    const report = await MedicalReport.findOne({ _id: input.reportId, user: user._id, audit_status: 'audited' }).lean();
    if (!report) throw Object.assign(new Error('请先完成该报告审核，再发起专病研判'), { status: 409 });
    return { key: `screening_report:${report._id}`, kind: 'screening', title: report.title || '专项筛查报告',
      evidence: [report.note, report.examConclusion, ...(report.reportItems || []).filter(row => row.status === 'abnormal' || row.status === 'attention').slice(0, 8).map(row => `${row.name}：${row.conclusion || row.diagnosis || row.value || ''}`)].filter(Boolean).join('；').slice(0, 800),
      source: { reportId: String(report._id), reportTitle: report.title, checkDate: report.checkDate || '' } };
  }
  if (input.kind === 'ai_risk') {
    const year = Number(input.year);
    const root = user.aiRiskAssessment || {};
    const record = root.byYear?.[String(year)] || (!root.byYear && root.dimensions ? root : null);
    if (!Number.isInteger(year) || !record?.approvedAt) throw Object.assign(new Error('请先审核该年度AI风险提示，再纳入关注'), { status: 409 });
    const dimension = (record.dimensions || []).find(row => row.key === input.dimensionKey);
    if (!dimension) throw Object.assign(new Error('风险提示已变化，请刷新后重试'), { status: 409 });
    return { key: `ai_risk:${year}:${dimension.key}`, kind: 'ai_risk_scan', title: String(dimension.label || dimension.key),
      evidence: [dimension.level, ...(dimension.factors || []), dimension.advice].filter(Boolean).join('；').slice(0, 600),
      source: { year, dimensionKey: dimension.key, approvedAt: record.approvedAt } };
  }
  if (input.kind === 'screening') {
    if (!mongoose.isValidObjectId(input.reportId)) throw Object.assign(new Error('报告来源无效'), { status: 400 });
    const report = await MedicalReport.findOne({ _id: input.reportId, user: user._id, audit_status: 'audited' }).lean();
    if (!report) throw Object.assign(new Error('请先完成该报告审核，再纳入关注'), { status: 409 });
    const item = (report.reportItems || []).find(row => String(row.itemId || '') === String(input.itemId || '') || (!input.itemId && row.name === input.itemName));
    if (!item) throw Object.assign(new Error('报告项目已变化，请刷新后重试'), { status: 409 });
    const title = String(item.name || '').trim();
    return { key: `screening:${report._id}:${item.itemId || title}`, kind: 'screening', title,
      evidence: [item.value, item.unit, item.conclusion || item.diagnosis || item.findings].filter(Boolean).join(' · ').slice(0, 600),
      source: { reportId: String(report._id), itemId: item.itemId || '', reportTitle: report.title, checkDate: report.checkDate || '' } };
  }
  if (input.kind === 'ai_health') {
    const year = Number(input.year);
    if (!Number.isInteger(year) || !CONCERN_SECTIONS.has(input.sectionKey)) throw Object.assign(new Error('健康趋势来源无效'), { status: 400 });
    const record = latestDoctorRecord(user, year);
    const sectionReview = record?.sectionReviews?.[input.sectionKey];
    const wholeApproved = record?.doctorApprovedAt || record?.approvedAt;
    const sectionApproved = sectionReview?.status === 'approved' && (sectionReview.approvedAt || wholeApproved);
    if (!record) throw Object.assign(new Error('健康信息整理项目已变化，请刷新后重试'), { status: 409 });
    const section = record.sections?.[input.sectionKey] || {};
    const rows = section.items || section.topics || section.cancers || [];
    const row = rows.find(item => item.name === input.itemName);
    if (!row) throw Object.assign(new Error('健康信息整理项目已变化，请刷新后重试'), { status: 409 });
    const title = String(row.name || '').trim();
    if (!sectionApproved && (!wholeApproved || sectionReview)) {
      // An unreviewed AI card is only a locator. Use audited original reports as
      // evidence so the concern can be discussed without approving the AI text.
      const links = (row.sourceEvidence || []).filter(link => link.reportId && Array.isArray(link.items) && link.items.length);
      const ids = [...new Set(links.map(link => String(link.reportId)).filter(id => mongoose.isValidObjectId(id)))];
      const reports = ids.length ? await MedicalReport.find({ _id: { $in: ids }, user: user._id, audit_status: 'audited' }).lean() : [];
      const byId = new Map(reports.map(report => [String(report._id), report]));
      const evidence = links.flatMap(link => {
        const report = byId.get(String(link.reportId));
        if (!report) return [];
        return link.items.map(item => report.reportItems?.[item.itemIndex])
          .filter((item, index) => item && (!link.items[index].name || item.name === link.items[index].name))
          .map(item => `${report.checkDate || report.reportYear || '日期待核对'} ${item.name || ''}：${item.conclusion || item.diagnosis || item.findings || [item.value, item.unit].filter(Boolean).join(' ')}`);
      }).filter(Boolean);
      if (!evidence.length) throw Object.assign(new Error('请先审核该板块，或关联已审核的原始报告后再纳入年度研判'), { status: 409 });
      return { key: `ai_health:${year}:${input.sectionKey}:${title}`, kind: 'screening', title,
        evidence: evidence.join('；').slice(0, 600),
        source: { year, sectionKey: input.sectionKey, reportIds: reports.map(report => String(report._id)), evidenceType: 'audited_reports' } };
    }
    return { key: `ai_health:${year}:${input.sectionKey}:${title}`, kind: input.sectionKey === 'medical_priority' ? 'ai_risk_scan' : 'ai_health_trend', title,
      evidence: [row.latest || row.current, row.trend, ...(row.keyChanges || []), row.meaning || row.riskBasis].filter(Boolean).join('；').slice(0, 600),
      source: { year, sectionKey: input.sectionKey, approvedAt: sectionApproved || wholeApproved,
        reportIds: [...new Set([row.sourceReportId, ...(section.sourceReportIds || [])].filter(Boolean).map(String))] } };
  }
  throw Object.assign(new Error('关注来源类型无效'), { status: 400 });
}

async function caseReviewPatientOr404(req, res) {
  if (!mongoose.isValidObjectId(req.params.patientId)) { res.status(400).json({ success: false, message: '客户ID无效' }); return null; }
  const user = await User.findById(req.params.patientId);
  if (!user) { res.status(404).json({ success: false, message: '客户不存在' }); return null; }
  return user;
}

async function patientOr404(req, res) {
  const user = await caseReviewPatientOr404(req, res);
  if (!user) return null;
  if (!user.assignedFamilyDoctor) {
    res.status(403).json({ success: false, message: '阶段性评估与复盘须先分配健康顾问' }); return null;
  }
  const assignedFields = [...Object.values(ROLE_FIELDS), 'assignedHealthManager', 'assignedHealthPlanner', 'assignedSpecialist', 'assignedMedicalAssistant', 'assignedPsychologist'];
  if (req.staff.role !== 'superadmin' && !assignedFields.some(field => user[field] && String(user[field]) === String(req.staff._id))) {
    res.status(403).json({ success: false, message: '无权访问该客户的阶段评估' }); return null;
  }
  const rights = await require('../utils/packageFeatureEntitlements').getAiEntitlements(
    user, await require('../utils/serviceAccess').resolveServiceAccess(user)
  );
  if (!rights.phaseAssessment) {
    res.status(403).json({ success: false, message: '该客户服务包未配置“阶段性评估”权益' });
    return null;
  }
  return user;
}

function forClient(doc) {
  const data = doc.toObject ? doc.toObject() : doc;
  if (data.generation) delete data.generation.token;
  data.messages = (data.messages || []).map(message => ({
    ...message,
    contextSnapshot: message.contextSnapshot ? {
      capturedAt: message.contextSnapshot.capturedAt,
      sources: message.contextSnapshot.sources || [],
    } : null,
  }));
  return data;
}

router.get('/ai-case-review/providers', staffAuth, (req, res) => {
  res.json({ success: true, data: providerAdapter.availableProviders() });
});

router.get('/ai-case-review/templates', staffAuth, async (req, res) => {
  try {
    await ensureAiCaseReviewTemplates();
    const [templates, settings] = await Promise.all([
      PlanTemplate.find({ type: 'ai_case_review', status: 'active', 'content.kind': { $ne: 'settings' } }).lean(),
      PlanTemplate.findOne({ type: 'ai_case_review', 'content.kind': 'settings' }).lean(),
    ]);
    templates.sort((a, b) => (a.content?.sortOrder ?? 999) - (b.content?.sortOrder ?? 999));
    res.json({ success: true, data: templates.map(item => ({
      key: String(item._id), label: item.name, title: item.content?.title || item.name,
      description: item.content?.description || '', scopes: sanitizeScopes(item.content?.contextScopes),
      target: item.content?.target || '研判结论', reviewType: VALID_REVIEW_TYPES.has(item.content?.templateKey) ? item.content.templateKey : 'specialty', outputGuide: item.content?.outputGuide || '',
    })), settings: { allowCustomTopic: settings?.content?.allowCustomTopic !== false } });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

router.get('/patients/:patientId/phase-metric-references', staffAuth, async (req,res) => {
  try {
    const user=await patientOr404(req,res); if(!user)return;
    const period=String(req.query.period||'');
    if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(period))return res.status(400).json({success:false,message:'阶段月份无效'});
    const reports=await MedicalReport.find({user:user._id,audit_status:'audited',checkDate:{$lt:period+'-01',$gt:''}})
      .sort({checkDate:-1,createdAt:-1}).select('checkDate reportItems.name reportItems.unit reportItems.referenceRange').lean();
    const byName=new Map();
    for(const report of reports)for(const item of report.reportItems||[]){
      if(item.name && !byName.has(item.name))byName.set(item.name,{metric:item.name,unit:item.unit,range:item.referenceRange,date:report.checkDate});
    }
    res.json({success:true,data:[...byName.values()]});
  } catch(error){res.status(500).json({success:false,message:'阶段指标参考值读取失败'});}
});

router.get('/patients/:patientId/phase-assessments', staffAuth, async (req, res) => {
  try {
    const user = await patientOr404(req, res); if (!user) return;
    // 被新结构替代的试跑草稿保留审计，但不再混入当前工作界面。
    const data = await PhaseAssessment.find({ patientId: user._id, periodKey: { $not: /-legacy-/ } }).sort({ createdAt: -1 }).limit(20).lean();
    const targetId = req.query.assessmentId;
    if (targetId) {
      if (!mongoose.isValidObjectId(targetId)) return res.status(400).json({ success: false, message: '评估ID无效' });
      if (!data.some(item => String(item._id) === targetId)) {
        const target = await PhaseAssessment.findOne({ _id: targetId, patientId: user._id, periodKey: { $not: /-legacy-/ } }).lean();
        if (target) data.unshift(target);
      }
    }
    const { prematureCalendarQuarter } = require('../utils/phaseAssessmentPeriodDisplay');
    const snapshots=await PhaseAssessment.find({patientId:user._id,assessmentMode:'routine','nextPhaseTargets.periodKey':{$exists:true}}).select('nextPhaseTargets').lean();
    res.json({ success: true, targetHistory:snapshots.map(r=>r.nextPhaseTargets), data: data.map(item => ({ ...item, ...(prematureCalendarQuarter(item) || {}) })), healthManagementEnabled: require('../utils/healthManagementRollout').enabledForPatient(user._id) });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

function isAssignedReviewer(user, staff, role) {
  return isAssignedPhaseReviewer(user, staff, role);
}

router.post('/patients/:patientId/phase-assessments/generate', staffAuth, async (req, res) => {
  try {
    if (![...Object.keys(ROLE_FIELDS), 'superadmin'].includes(req.staff.role)) return res.status(403).json({ success: false, message: '仅对应专业人员或健康顾问可发起阶段性评估' });
    const user = await patientOr404(req, res); if (!user) return;
    if (req.staff.role !== 'superadmin' && !isAssignedReviewer(user, req.staff, req.staff.role)) return res.status(403).json({ success: false, message: '仅该客户当前绑定的专业人员或健康顾问可发起评估' });
    const closedLoop = require('../utils/healthManagementRollout').enabledForPatient(user._id);
    if (!closedLoop && !['nutritionist', 'familyDoctor', 'superadmin'].includes(req.staff.role)) return res.status(403).json({ success: false, message: '仅营养师或健康顾问可发起阶段性评估' });
    const assessmentMode = req.body.mode === 'intensive_nutrition' ? 'intensive_nutrition' : 'routine';
    if (assessmentMode === 'routine' && user.phaseAssessmentPausedAt) return res.status(409).json({ success: false, message: '该客户的常规阶段性评估已暂停' });
    if(assessmentMode==='routine' && require('../utils/managementReviewPolicy').enabled(user._id))return res.status(409).json({success:false,message:'请进入新的月度、季度、年度复盘入口'});
    const isAnnualReview = closedLoop && assessmentMode === 'routine' && req.body.frequency === 'yearly';
    const plan = isAnnualReview || assessmentMode === 'intensive_nutrition'
      ? await AnnualPlan.findOne({ patientId: user._id, confirmedAt: { $ne: null } }).sort({ confirmedAt: -1 }).lean() : null;
    if ((isAnnualReview || assessmentMode === 'intensive_nutrition') && !plan) return res.status(409).json({ success: false, message: '该专项评估尚无已确认的来源方案' });
    const assessmentDomain = assessmentMode === 'intensive_nutrition' ? 'nutrition' : 'comprehensive';
    if (!DOMAIN_ROLES[assessmentDomain]) return res.status(400).json({ success: false, message: '评估领域无效' });
    if (!['superadmin', 'familyDoctor', DOMAIN_ROLES[assessmentDomain]].includes(req.staff.role)) return res.status(403).json({ success: false, message: '请由对应专业人员或健康顾问发起该领域评估' });
    if (isAnnualReview && !['familyDoctor', 'superadmin'].includes(req.staff.role)) return res.status(403).json({ success: false, message: '年度总评由健康顾问负责' });
    // 手动新周期与自动扫描使用同一可信服务期；审核/归档旧记录不加此门槛。
    const access = await require('../utils/serviceAccess').resolveServiceAccess(user);
    const gate = isAnnualReview || assessmentMode === 'intensive_nutrition' && closedLoop
      ? await require('../utils/annualPeriodicGate').annualPeriodicGate(plan, user)
      : { allowed: access.active, anchor: access.startDate || user.serviceStartDate, access, reason: access.reason };
    if (!gate.allowed) return res.status(409).json({ success: false, message: gate.reason || '当前服务期未生效，不能启动新评估' });
    const packageRights = await require('../utils/packageFeatureEntitlements').getAiEntitlements(user, access);
    if (!packageRights.phaseAssessment) return res.status(403).json({ success: false, message: '当前服务权益不含阶段性评估' });
    const frequency = isAnnualReview ? 'yearly' : 'monthly';
    if (isAnnualReview && !periodFor('yearly', new Date(), gate.anchor)) return res.status(409).json({ success: false, message: '尚未进入本年度有效执行起点后的第11个月' });
    const templateFrequencies = frequency === 'biweekly' ? ['biweekly', 'monthly', 'quarterly'] : [frequency];
    const template = await PlanTemplate.findOne({ type: 'phase_assessment', status: 'active', 'content.frequency': { $in: templateFrequencies }, $and: [
      { $or: [{ clientBrand: user.clientBrand || '' }, { clientBrand: '' }] },
      { $or: [{ 'content.assessmentDomain': assessmentDomain }, { 'content.assessmentDomain': { $exists: false } }] },
    ] }).sort({ 'content.assessmentDomain': -1, clientBrand: -1, updatedAt: -1 }).lean();
    if (!template) return res.status(409).json({ success: false, message: 'Admin尚未启用本次适用的评估模板（季度/年度总评/强化营养）' });
    let periodOverride = null; let sourceNutritionPlanId = null; let interventionWeek = null;
    if (assessmentMode === 'intensive_nutrition') {
      const nutritionPlan = await HealthPlan.findOne({ patientId: user._id, type: 'nutrition', confirmedAt: { $ne: null }, status: { $in: ['active', 'draft'] } }).sort({ confirmedAt: -1 }).lean();
      if (!nutritionPlan) return res.status(409).json({ success: false, message: '客户尚无已确认的强化营养干预方案' });
      const startedAt = new Date(nutritionPlan.startDate || nutritionPlan.confirmedAt);
      if (!Number.isFinite(startedAt.getTime()) || startedAt.getTime() > Date.now()) return res.status(409).json({ success: false, message: '强化营养干预尚未开始或开始日期无效' });
      if (nutritionPlan.endDate && require('../utils/serviceAccess').dayOf(nutritionPlan.endDate) < require('../utils/serviceAccess').chinaDay(new Date())) return res.status(409).json({ success: false, message: '本轮强化营养干预已结束' });
      const elapsedDays = Math.max(0, Math.floor((Date.now() - startedAt.getTime()) / 86400000));
      const elapsedWeek = Math.floor(elapsedDays / 7) + 1;
      interventionWeek = intensiveNutritionCheckpoint(elapsedWeek);
      if (!interventionWeek || elapsedWeek > 12) return res.status(409).json({ success: false, message: elapsedWeek > 12 ? '本轮12周强化干预已结束' : '尚未到第1周评估节点' });
      periodOverride = { key: `nutrition-${nutritionPlan._id}-W${interventionWeek}`, label: `强化营养干预第${interventionWeek}周` };
      sourceNutritionPlanId = nutritionPlan._id;
      template.content = { ...template.content, windowDays: interventionWeek <= 4 ? 7 : 14 };
    }
    if (assessmentMode === 'routine' && !isAnnualReview) {
      const completed = require('../utils/phaseAssessmentScheduler').completedCalendarPeriod('monthly', new Date(), gate.anchor);
      if (!completed) return res.status(409).json({ success: false, message: '尚无已完成的服务月份可供评估' });
      periodOverride = { key: completed.key, label: completed.label };
    }
    const item = await createAssessment({ plan, user, template, periodOverride, assessmentMode, assessmentDomain, sourceNutritionPlanId, interventionWeek, assessmentAnchor: gate.anchor, frequencyOverride: frequency,
      contextWindow: assessmentMode === 'routine' && !isAnnualReview ? (() => { const completed = require('../utils/phaseAssessmentScheduler').completedCalendarPeriod('monthly', new Date(), gate.anchor); return { start: completed.start, end: completed.end }; })() : null });
    if (!item) {
      const existing = await PhaseAssessment.findOne({ ...(isAnnualReview ? { annualPlanId: plan._id } : { patientId: user._id }), periodKey: periodOverride?.key || periodFor(frequency, new Date(), gate.anchor)?.key, assessmentMode }).sort({ createdAt: -1 }).lean();
      return res.status(409).json({ success: false, message: '本周期已经生成阶段性评估', data: existing });
    }
    res.status(201).json({ success: true, data: item });
  } catch (err) { res.status(err.statusCode || 500).json({ success: false, message: err.message }); }
});

router.patch('/patients/:patientId/phase-assessments/:assessmentId', staffAuth, async (req, res) => {
  try {
    const user = await patientOr404(req, res); if (!user) return;
    const item = await PhaseAssessment.findOne({ _id: req.params.assessmentId, patientId: user._id });
    if (!item) return res.status(404).json({ success: false, message: '阶段性评估不存在' });
    if(item.assessmentMode!=='intensive_nutrition' && require('../utils/managementReviewPolicy').enabled(user._id))return res.status(409).json({success:false,message:'历史记录已保留，请在新的持续管理复盘入口接续'});
    if (item.status === 'team_review') {
      if (req.body.revision !== item.__v) return res.status(409).json({ success: false, message: '其他岗位已更新复盘，请刷新后继续' });
      const role = req.staff.role;
      if (['save_next_targets','save_quarter_targets'].includes(req.body.action)) {
        if(item.reviewWorkflow!=='advisor_nutrition' || !/^\d{4}-\d{2}$/.test(item.periodKey) || item.assessmentMode!=='routine')return res.status(409).json({success:false,message:'仅用于常规月度复盘'});
        if(role!=='superadmin' && (role!=='familyDoctor'||!isAssignedReviewer(user,req.staff,role)))return res.status(403).json({success:false,message:'请由所属健康顾问保存目标'});
        const rows=req.body.rows;
        if(!Array.isArray(rows)||rows.length>20||rows.some(r=>!r||['metric','goal','frequency','range'].some(k=>typeof r[k]!=='string'||r[k].length>160)||['metric','goal','frequency'].some(k=>!r[k].trim())))return res.status(400).json({success:false,message:'请填写指标、目标、记录频率，最多20项'});
        const [y,m]=item.periodKey.split('-').map(Number);
        const periodKey=new Date(Date.UTC(y,m,1)).toISOString().slice(0,7);
        const quarterly=req.body.action==='save_quarter_targets';
        if(!quarterly && item.nextPhaseTargets?.quarterKey)return res.status(409).json({success:false,message:'目标已按季度管理，请刷新后编辑'});
        if(quarterly && rows.some(r=>!['行为习惯','指标','症状'].includes(r.dimension)))return res.status(400).json({success:false,message:'请选择目标维度'});
        item.nextPhaseTargets={periodKey,quarterKey:quarterly?require('../../../shared/phaseTargetQuarter.cjs').quarterOf(periodKey):undefined,updatedAt:new Date(),rows:rows.map(({dimension,metric,goal,range,frequency})=>({dimension:quarterly?dimension:undefined,metric:metric.trim(),goal:goal.trim(),range:range.trim(),frequency:frequency.trim()}))};
        await item.save();
        return res.json({success:true,data:item});
      }
      if (req.body.action === 'preview_four_sections') {
        if (item.reviewWorkflow !== 'advisor_nutrition' || !/^\d{4}-\d{2}$/.test(item.periodKey)) return res.status(409).json({success:false,message:'仅用于原月度综合复盘'});
        const currentRole = item.teamReviews?.nutritionist?.status === 'approved' ? 'familyDoctor' : 'nutritionist';
        if (role !== 'superadmin' && (role !== currentRole || !isAssignedReviewer(user, req.staff, currentRole))) return res.status(403).json({success:false,message:'请由当前待核对岗位生成修订草稿'});
        const start = new Date(item.periodKey+'-01T00:00:00+08:00');
        const [year,month]=item.periodKey.split('-').map(Number);
        const end = new Date(Date.UTC(year,month,1)-8*3600000-1);
        if(end>=new Date())return res.status(409).json({success:false,message:'本月尚未结束'});
        const draft = await require('../utils/phaseFourDimensionDraft').generate(user,{start,end});
        return res.json({success:true,data:{...draft,revision:item.__v,assessmentId:item._id,serviceRequest:{kind:'authenticated_phase_preview',actorId:req.staff._id,tenantId:req.staff.tenantId,at:new Date()}}});
      }
      const canInvite = role === 'superadmin' || (role === 'familyDoctor' && isAssignedReviewer(user, req.staff, 'familyDoctor'));
      if (req.body.action === 'include_role') {
        if (item.reviewWorkflow === 'single_owner') return res.status(409).json({ success: false, message: '常规阶段性复盘由单一岗位负责，不增加其他岗位待办' });
        if (!canInvite) return res.status(403).json({ success: false, message: '请由该客户的团队协调岗位邀请其他服务成员参与复盘' });
        const addedRole = String(req.body.role || '');
        if (item.reviewWorkflow === 'advisor_nutrition' && addedRole !== 'rehabSpecialist') return res.status(400).json({ success: false, message: '常规复盘仅可按需转交已分配的运动复健师参与' });
        if (!['psychologist', 'rehabSpecialist', 'tcmDoctor'].includes(addedRole) || !user[ROLE_FIELDS[addedRole]]) return res.status(400).json({ success: false, message: '该岗位尚未加入本客户服务团队，请先完成服务人员分配' });
        if (item.teamReviews?.familyDoctor?.status === 'approved') return res.status(409).json({ success: false, message: '健康顾问已完成总复盘，不能再增加参与岗位' });
        item.teamRoles = [...new Set([...(item.teamRoles || []), addedRole])];
        item.auditLog.push({ action: 'include_role', fromStatus: item.status, toStatus: item.status, note: ROLE_LABELS[addedRole], staffId: req.staff._id, staffName: req.staff.name || '', staffRole: role });
        await item.save();
        return res.json({ success: true, data: item });
      }
      if (req.body.action !== 'approve') return res.status(400).json({ success: false, message: '请提交本岗位复盘核对' });
      if (!(item.teamRoles || []).includes(role) && role !== 'superadmin') return res.status(403).json({ success: false, message: '您不在本次评估复盘团队中' });
      const reviewerRole = role === 'superadmin' ? String(req.body.role || (item.teamRoles || []).find(value => item.teamReviews?.[value]?.status !== 'approved') || '') : role;
      if (!(item.teamRoles || []).includes(reviewerRole) || !isAssignedReviewer(user, req.staff, reviewerRole)) return res.status(403).json({ success: false, message: '当前岗位未参与该客户的本次评估复盘' });
      if (item.teamReviews?.[reviewerRole]?.status === 'approved') return res.status(409).json({ success: false, message: '本岗位已核对，请刷新查看最新进度' });
      if (reviewerRole === 'familyDoctor' && (item.teamRoles || []).some(value => value !== 'familyDoctor' && item.teamReviews?.[value]?.status !== 'approved')) return res.status(409).json({ success: false, message: item.reviewWorkflow === 'advisor_nutrition' ? '请先等待营养师及受邀运动复健师完成核对' : '请先等待其他参与岗位完成各自核对' });
      const note = String(req.body.reviewNote || '').trim();
      if (!note && item.reviewWorkflow !== 'advisor_nutrition') return res.status(400).json({ success: false, message: '请填写本岗位的情况与问题；没有问题请填写“没有问题”' });
      const reviewedContent = String(req.body.content ?? item.content).trim();
      if (!reviewedContent || reviewedContent.length > 20000) return res.status(400).json({ success: false, message: '请核对评估内容，正文不能空白或超过20000字' });
      if (reviewerRole === 'familyDoctor' && item.goalReviews?.length) {
        try { item.goalReviews = require('../utils/managementReviewGoals').reviewedGoals(item.goalReviews, req.body.goalReviews); }
        catch (error) { return res.status(400).json({ success: false, message: error.message }); }
      }
      const now = new Date();
      item.content = reviewedContent;
      item.teamReviews = { ...(item.teamReviews || {}), [reviewerRole]: { status: 'approved', note: note.slice(0, 5000), ...(item.reviewWorkflow === 'advisor_nutrition' ? { content: reviewedContent } : {}), reviewedBy: req.staff._id, reviewedByName: req.staff.name || '', reviewedAt: now } };
      item.markModified('teamReviews');
      const complete = (item.teamRoles || []).every(value => item.teamReviews[value]?.status === 'approved');
      if (complete) {
        item.status = 'archive_pending'; item.finalizedAt = now; item.finalizedBy = req.staff._id;
        item.finalReviewRole = reviewerRole; item.finalizedByName = req.staff.name || ''; item.finalizedByRole = req.staff.role;
        item.reviewedAt = now; item.reviewedBy = req.staff._id; item.reviewNote = note;
      }
      item.auditLog.push({ action: 'team_review', fromStatus: 'team_review', toStatus: item.status, note, staffId: req.staff._id, staffName: req.staff.name || '', staffRole: reviewerRole, at: now });
      await item.save();
      if (complete) {
        const result = await completePhaseAssessmentArchive(item, user, req.staff);
        return res.status(result.data?.status === 'finalized' ? 200 : 202).json({ success: true, ...result });
      }
      return res.json({ success: true, data: item });
    }
    const current = item.status === 'pending' ? 'nutrition_review' : item.status;
    const expectedRole = currentReviewer(item);
    const actorRole = req.staff.role === 'superadmin' ? expectedRole : req.staff.role;
    if (!expectedRole || actorRole !== expectedRole || !isAssignedReviewer(user, req.staff, expectedRole)) return res.status(403).json({ success: false, message: `当前应由该客户的${ROLE_LABELS[expectedRole] || '对应岗位'}处理` });
    if (current === 'archive_pending') {
      if (req.body.action !== 'retry_archive') return res.status(409).json({ success: false, message: '评估已审核，请重试归档；不能修改已审核内容' });
      const result = await completePhaseAssessmentArchive(item, user, req.staff);
      return res.status(result.data?.status === 'finalized' ? 200 : 202).json({ success: true, ...result });
    }
    if (req.body.revision !== item.__v) return res.status(409).json({ success: false, message: '评估已更新，请刷新后审核' });
    if (req.body.action === 'regenerate') {
      if (actorRole !== primaryRole(item) || current !== 'rejected') return res.status(403).json({ success: false, message: '仅当前初审岗位可对退回的评估重新生成' });
      const snapshot = await buildStageAssessmentContext(user, item.templateSnapshot?.windowDays || 30);
      const note = String(req.body.reviewNote || item.doctorReview?.note || item.professionalReview?.note || item.nutritionReview?.note || '').trim();
      const prompt = `请重新生成${item.periodLabel}阶段性健康评估，审核岗位为${ROLE_LABELS[primaryRole(item)]}。主线是“阶段变化→生活方式关联→问题分析→下一步规划”。参考审核人退回意见，不得诊断、处方、辨证施治、补造事实或把相关性写成因果。健康风险交健康顾问综合复核。\n【日常管理的证据解释规则】${require('../utils/phaseAssessmentEvidenceRules').PHASE_ASSESSMENT_EVIDENCE_RULES}\n【退回意见】${note || '请核对资料与结论'}\n【原草稿】${item.content}\n【最新资料】${JSON.stringify(snapshot).slice(0, 45000)}\n阶段变化优先写可比指标的日期、数值和变化幅度，特别核对comparableChanges.weight；生活关联只依据同期记录，规划要针对已写出的变化与缺口，写明核对人和复评安排。记录总数不能代替指标变化。使用四个栏目：${require('../utils/reviewFourSections').headings.join('；')}。每栏最多6条。`;
      const result = await providerAdapter.reply({ subjectId: user._id, preferred: 'qwen', sessionId: String(item._id), prompt, context: snapshot, attachments: [], history: [] });
      if (!result.content) throw new Error('AI未返回阶段评估草稿');
      item.content = result.content; item.evidenceSources = snapshot.sources || []; item.status = initialReviewStatus(primaryRole(item));
      item[actorRole === 'nutritionist' ? 'nutritionReview' : actorRole === 'familyDoctor' ? 'doctorReview' : 'professionalReview'] = { status: 'pending', note, reviewedBy: req.staff._id, reviewedByName: req.staff.name || '', reviewedAt: new Date() };
      item.auditLog.push({ action: 'regenerate', fromStatus: current, toStatus: item.status, note, staffId: req.staff._id, staffName: req.staff.name || '', staffRole: actorRole, at: new Date() });
      await item.save();
      return res.json({ success: true, data: item });
    }
    const actionMap = { approve: 'approve', reject: 'return', return: 'return', escalate: 'escalate' };
    const action = actionMap[req.body.action];
    const reviewedContent = String(req.body.content ?? item.content).trim();
    if (!reviewedContent) return res.status(400).json({ success: false, message: '评估内容不能为空' });
    const ruleReasons = detectClinicalReview(reviewedContent);
    const clinicalRequired = ruleReasons.length > 0 || req.body.clinicalRequired === true || action === 'escalate';
    const nextStatus = nextAssessmentStatus({ currentStatus: current, actorRole, action, clinicalRequired, primaryReviewRole: primaryRole(item) });
    if (!nextStatus) return res.status(403).json({ success: false, message: '当前岗位或状态不允许该审核操作' });
    const note = String(req.body.reviewNote || '').trim();
    if ((action === 'return' || action === 'escalate') && !note) return res.status(400).json({ success: false, message: '退回或转健康顾问综合复核必须填写说明' });
    const now = new Date();
    item.status = nextStatus;
    item.content = reviewedContent;
    if (actorRole !== 'familyDoctor') {
      item[actorRole === 'nutritionist' ? 'nutritionReview' : 'professionalReview'] = { status: nextStatus === 'doctor_review' ? 'escalated' : nextStatus === 'finalized' ? 'approved' : 'returned', note, reviewedBy: req.staff._id, reviewedByName: req.staff.name || '', reviewedAt: now };
      item.clinicalReview = { required: nextStatus === 'doctor_review', reasons: [...new Set([...ruleReasons, ...(Array.isArray(req.body.clinicalReasons) ? req.body.clinicalReasons : [])])], forcedByRule: ruleReasons.length > 0, escalatedByNutritionist: action === 'escalate' || req.body.clinicalRequired === true };
      if (nextStatus === 'doctor_review') item.doctorReview = { status: 'pending', note: '', reviewedBy: null, reviewedByName: '', reviewedAt: null };
    } else {
      item.doctorReview = { status: nextStatus === 'finalized' ? 'approved' : 'returned', note, reviewedBy: req.staff._id, reviewedByName: req.staff.name || '', reviewedAt: now };
    }
    if (nextStatus === 'finalized') {
      item.status = 'archive_pending'; item.finalizedAt = now; item.finalizedBy = req.staff._id;
      item.finalReviewRole = expectedRole; item.finalizedByName = req.staff.name || ''; item.finalizedByRole = req.staff.role;
      item.reviewedAt = now; item.reviewedBy = req.staff._id; item.reviewNote = note;
    }
    item.auditLog.push({ action, fromStatus: current, toStatus: item.status, note, staffId: req.staff._id, staffName: req.staff.name || '', staffRole: actorRole, at: now });
    await item.save();
    if (nextStatus === 'finalized') {
      const result = await completePhaseAssessmentArchive(item, user, req.staff);
      return res.status(result.data?.status === 'finalized' ? 200 : 202).json({ success: true, ...result });
    }
    res.json({ success: true, data: item, serviceRecordId: null });
  } catch (err) { res.status(err.name === 'VersionError' ? 409 : 500).json({ success: false, message: err.name === 'VersionError' ? '评估已更新，请刷新后审核' : err.message }); }
});

router.get('/patients/:patientId/ai-case-reviews', staffAuth, async (req, res) => {
  try {
    const user = await caseReviewPatientOr404(req, res); if (!user) return;
    const topics = await AiCaseReview.find({ user: user._id, status: { $ne: 'archived' } }).sort({ lastActivityAt: -1 });
    res.json({ success: true, data: topics.map(forClient) });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

router.post('/patients/:patientId/ai-case-reviews/specialty-from-source', staffAuth, async (req, res) => {
  try {
    const user = await caseReviewPatientOr404(req, res); if (!user) return;
    if (!['familyDoctor', 'superadmin'].includes(req.staff.role) || (req.staff.role !== 'superadmin' && String(user.assignedFamilyDoctor) !== String(req.staff._id)))
      return res.status(403).json({ success: false, message: '仅该客户健康顾问可纳入专病研判' });
    const issueTitle = String(req.body.issueTitle || '').trim();
    if (issueTitle.length < 2 || issueTitle.length > 60) return res.status(400).json({ success: false, message: '请填写2至60字的具体健康问题，例如肺结节' });
    const issueKey = issueTitle.toLocaleLowerCase().replace(/[\s，。；：、]+/g, '');
    const source = await concernSource(user, req.body || {});
    const existing = await AiCaseReview.findOne({ user: user._id, reviewType: 'specialty', issueKey, status: { $ne: 'archived' } });
    if (existing) {
      if (!existing.sourceLinks.some(row => row.key === source.key)) {
        if (existing.generation?.status === 'running') return res.status(409).json({ success: false, message: '该专病正在AI分析，请稍后再补充来源' });
        existing.sourceLinks.push({ ...source, linkedAt: new Date(), linkedByName: req.staff.name || '' });
        reopenAfterConcernChange(existing);
        existing.status = 'active';
        await existing.save();
      }
      return res.json({ success: true, data: forClient(existing), reused: true });
    }
    const topic = await AiCaseReview.create({ user: user._id, tenantId: user.tenantId || null,
      title: `${issueTitle}专项研判`, description: `围绕“${issueTitle}”核对已审核资料和历年变化，判断是否需要专科评估或就医、营养师评估及随访复评。`,
      reviewType: 'specialty', issueKey, sourceLinks: [{ ...source, linkedAt: new Date(), linkedByName: req.staff.name || '' }],
      contextScopes: ['basic', 'healthProfile', 'reports', 'healthRecords', 'medications', 'followups', 'plans', 'aiAnalysis'],
      preferredProvider: 'qwen', createdBy: req.staff._id, createdByName: req.staff.name || '' });
    return res.status(201).json({ success: true, data: forClient(topic), reused: false });
  } catch (error) { return res.status(error.status || (error.name === 'VersionError' ? 409 : 500)).json({ success: false, message: error.message }); }
});

function reopenAfterConcernChange(topic) {
  topic.concernsUpdatedAt = new Date();
  if (topic.conclusion?.status === 'confirmed') {
    topic.conclusionHistory.push({ content: topic.conclusion.content, managementTargets: topic.conclusion.managementTargets || [],
      confirmedAt: topic.conclusion.confirmedAt, confirmedBy: topic.conclusion.confirmedBy,
      confirmedByName: topic.conclusion.confirmedByName, reason: '待研判问题发生变化' });
    topic.conclusion.status = 'draft';
    topic.conclusion.confirmedAt = null;
    topic.conclusion.confirmedBy = null;
    topic.conclusion.confirmedByName = '';
  }
  if (topic.annualPlanYear) topic.conclusion.managementTargets = require('../utils/caseReviewManagementTargets')
    .targetsFromIncludedConcerns(topic.concerns, '', topic.conclusion?.managementTargets || []);
  invalidateCustomerDiscussion(topic);
  topic.lastActivityAt = new Date();
}

router.post('/patients/:patientId/ai-case-reviews/:topicId/sync-chronic-concerns', staffAuth, async (req, res) => {
  try {
    const user = await caseReviewPatientOr404(req, res); if (!user) return;
    if (!['familyDoctor', 'superadmin'].includes(req.staff.role) || (req.staff.role !== 'superadmin' && String(user.assignedFamilyDoctor) !== String(req.staff._id)))
      return res.status(403).json({ success: false, message: '仅该客户健康顾问可同步慢病线索' });
    const topic = await AiCaseReview.findOne({ _id: req.params.topicId, user: user._id, reviewType: 'annual', status: { $ne: 'archived' } });
    if (!topic) return res.status(404).json({ success: false, message: '年度研判不存在' });
    if (topic.generation?.status === 'running') return res.status(409).json({ success: false, message: 'AI正在分析，请等待完成后同步' });
    const standard = require('../utils/annualComprehensiveReview');
    const auditedGlucose = await require('../utils/annualAuditedGlucose').latestAuditedGlucose(user._id, topic.annualPlanYear);
    const chronic = standard.reviewedChronicConcerns(user.aiHealthSummary, topic.annualPlanYear, user.healthRiskTags, auditedGlucose);
    const cardiovascular = standard.reviewedCardiovascularConcerns(user.aiHealthSummary, topic.annualPlanYear, user.healthRiskTags, auditedGlucose);
    const tumor = standard.reviewedTumorConcerns(topic.annualPlanYear, user.healthRiskTags);
    const reviewed = [chronic, cardiovascular, tumor].filter(result => result.sourceStatus === 'reviewed');
    const retirement = retireAnnualConcerns(topic.concerns || [], {
      isGlucoseSuperseded: row => standard.reviewedNormalGlucoseAfter(user.aiHealthSummary, topic.annualPlanYear, latestSourceApproval(row), auditedGlucose),
    });
    const { reconcileReviewedConcerns } = require('../utils/annualConcernReconcile');
    const incoming = reviewed.flatMap(result => result.concerns).map(row => ({ ...row, id: new mongoose.Types.ObjectId().toString() }));
    const reconciled = reconcileReviewedConcerns(retirement.rows, incoming);
    if (reconciled.rows.length > 100) return res.status(409).json({ success: false, message: '本年度关注问题已达上限，请先整理研判' });
    if (reconciled.changed || retirement.changed) {
      topic.concerns = reconciled.rows;
      if (retirement.retired.length) topic.retiredConcerns.push(...retirement.retired);
      topic.markModified('concerns');
      reopenAfterConcernChange(topic);
      await topic.save();
    }
    const sourceStatus = reviewed.length ? 'reviewed' : chronic.sourceStatus === 'unreviewed' && cardiovascular.sourceStatus === 'unreviewed' && tumor.sourceStatus === 'unreviewed' ? 'unreviewed' : 'missing';
    return res.json({ success: true, data: forClient(topic), added: reconciled.added, merged: reconciled.merged, retired: retirement.retired.length, sourceStatus, reviewedCount: reviewed.reduce((count, result) => count + result.concerns.length, 0) });
  } catch (error) { return res.status(error.name === 'VersionError' ? 409 : 500).json({ success: false, message: error.message }); }
});

router.post('/patients/:patientId/ai-case-reviews/:topicId/concerns', staffAuth, async (req, res) => {
  try {
    const user = await caseReviewPatientOr404(req, res); if (!user) return;
    if (!['familyDoctor', 'superadmin'].includes(req.staff.role) || (req.staff.role !== 'superadmin' && String(user.assignedFamilyDoctor) !== String(req.staff._id)))
      return res.status(403).json({ success: false, message: '仅该客户健康顾问可纳入关注' });
    const topic = await AiCaseReview.findOne({ _id: req.params.topicId, user: user._id, reviewType: 'annual', status: { $ne: 'archived' } });
    if (!topic) return res.status(404).json({ success: false, message: '年度研判不存在' });
    if (topic.generation?.status === 'running') return res.status(409).json({ success: false, message: 'AI正在分析，请等待完成后纳入关注' });
    if (req.body?.kind === 'ai_risk') return res.status(409).json({ success: false, message: '泛化AI风险扫描仅作历史参考；请从已审核趋势或报告纳入具体问题' });
    const source = await concernSource(user, req.body || {});
    if (req.body.issueTitle !== undefined) {
      const issueTitle = String(req.body.issueTitle || '').trim();
      if (issueTitle.length < 2 || issueTitle.length > 60) return res.status(400).json({ success: false, message: '请填写2至60字的具体问题' });
      source.key += `:issue:${issueTitle.toLocaleLowerCase().replace(/[\s，。；：、]+/g, '')}`;
      source.title = issueTitle;
    }
    const existing = (topic.concerns || []).find(row => row.key === source.key);
    if (existing) {
      if (existing.evidence === source.evidence && JSON.stringify(existing.source) === JSON.stringify(source.source))
        return res.json({ success: true, data: forClient(topic), reused: true });
      Object.assign(existing, { evidence: source.evidence, source: source.source, status: 'suggested', pathway: 'undecided', note: '', sourceUpdatedAt: new Date() });
      topic.markModified('concerns');
      reopenAfterConcernChange(topic);
      await topic.save();
      return res.json({ success: true, data: forClient(topic), updated: true });
    }
    if ((topic.concerns || []).length >= 100) return res.status(409).json({ success: false, message: '本年度关注问题已达上限，请先整理研判' });
    topic.concerns.push({ id: new mongoose.Types.ObjectId().toString(), ...source,
      status: source.kind === 'ai_risk_scan' ? 'suggested' : 'included', pathway: 'undecided',
      includedBy: req.staff._id, includedByName: req.staff.name || '', includedAt: new Date() });
    reopenAfterConcernChange(topic);
    await topic.save();
    return res.status(201).json({ success: true, data: forClient(topic), reused: false });
  } catch (error) { return res.status(error.status || (error.name === 'VersionError' ? 409 : 500)).json({ success: false, message: error.message }); }
});

router.post('/patients/:patientId/ai-case-reviews/:topicId/import-specialty', staffAuth, async (req, res) => {
  try {
    const user = await caseReviewPatientOr404(req, res); if (!user) return;
    if (!['familyDoctor', 'superadmin'].includes(req.staff.role) || (req.staff.role !== 'superadmin' && String(user.assignedFamilyDoctor) !== String(req.staff._id)))
      return res.status(403).json({ success: false, message: '仅该客户健康顾问可整合年度研判' });
    const topic = await AiCaseReview.findOne({ _id: req.params.topicId, user: user._id, reviewType: 'annual', status: { $ne: 'archived' } });
    if (!topic) return res.status(404).json({ success: false, message: '年度研判不存在' });
    if (topic.generation?.status === 'running') return res.status(409).json({ success: false, message: 'AI正在分析，请等待完成后整合问题' });
    const end = new Date(`${Number(topic.annualPlanYear) + 1}-01-01T00:00:00+08:00`);
    const specialty = await AiCaseReview.find({ user: user._id, reviewType: 'specialty', issueKey: { $ne: '' }, status: { $ne: 'archived' }, createdAt: { $lt: end } }).sort({ createdAt: 1 }).limit(100).lean();
    const existingKeys = new Set((topic.concerns || []).map(row => row.key));
    const additions = specialty.filter(row => !existingKeys.has(`legacy_specialty:${row._id}`)).map(row => ({
      id: new mongoose.Types.ObjectId().toString(), key: `legacy_specialty:${row._id}`, kind: 'specialty_issue',
      title: String(row.title || '').replace(/专项研判$/, ''),
      evidence: (row.sourceLinks || []).map(link => `${link.source?.checkDate || link.source?.year || '日期待核实'}：${link.title}${link.evidence ? `；${link.evidence}` : ''}`).join('\n').slice(0, 1600),
      source: { topicId: String(row._id), links: row.sourceLinks || [] }, status: 'included', pathway: 'undecided',
      note: row.conclusion?.status === 'confirmed' ? `原单项研判已确认，请在综合研判中复核：${String(row.conclusion.content || '').slice(0, 400)}` : '原单项研判尚未确认，请结合其他问题及五年趋势重新核对',
      includedByName: '既有单项主题', includedAt: new Date(),
    }));
    if ((topic.concerns || []).length + additions.length > 100) return res.status(409).json({ success: false, message: '本年度关注问题已达上限，请先整理研判' });
    if (additions.length) {
      topic.concerns.push(...additions);
      topic.markModified('concerns');
      reopenAfterConcernChange(topic);
      await topic.save();
    }
    return res.json({ success: true, data: forClient(topic), added: additions.length });
  } catch (error) { return res.status(error.name === 'VersionError' ? 409 : 500).json({ success: false, message: error.message }); }
});

router.patch('/patients/:patientId/ai-case-reviews/:topicId/concerns/:concernId', staffAuth, async (req, res) => {
  try {
    const user = await caseReviewPatientOr404(req, res); if (!user) return;
    if (!['familyDoctor', 'superadmin'].includes(req.staff.role) || (req.staff.role !== 'superadmin' && String(user.assignedFamilyDoctor) !== String(req.staff._id)))
      return res.status(403).json({ success: false, message: '仅该客户健康顾问可整理关注问题' });
    const topic = await AiCaseReview.findOne({ _id: req.params.topicId, user: user._id, reviewType: 'annual', status: { $ne: 'archived' } });
    if (!topic) return res.status(404).json({ success: false, message: '年度研判不存在' });
    if (topic.generation?.status === 'running') return res.status(409).json({ success: false, message: 'AI正在分析，请等待完成后调整问题去向' });
    const index = (topic.concerns || []).findIndex(row => row.id === req.params.concernId);
    if (index < 0) return res.status(404).json({ success: false, message: '关注问题不存在' });
    const status = req.body.status;
    const pathway = req.body.pathway;
    if (!['suggested', 'included', 'watch', 'excluded', 'duplicate'].includes(status) || !['undecided', 'specialist', 'nutrition', 'both', 'followup'].includes(pathway))
      return res.status(400).json({ success: false, message: '研判去向无效' });
    const note = String(req.body.note || '').trim();
    if (note.length > 500 || (['excluded', 'duplicate'].includes(status) && !note)) return res.status(400).json({ success: false, message: '排除或合并重复问题时请填写原因（500字以内）' });
    const title = req.body.title === undefined ? topic.concerns[index].title : String(req.body.title || '').trim();
    if (title.length < 2 || title.length > 60) return res.status(400).json({ success: false, message: '请填写2至60字的具体问题' });
    topic.concerns[index] = { ...topic.concerns[index], title, status, pathway, note, reviewedBy: req.staff._id,
      reviewedByName: req.staff.name || '', reviewedAt: new Date() };
    topic.markModified('concerns');
    reopenAfterConcernChange(topic);
    await topic.save();
    return res.json({ success: true, data: forClient(topic) });
  } catch (error) { return res.status(error.name === 'VersionError' ? 409 : 500).json({ success: false, message: error.message }); }
});

router.post('/patients/:patientId/ai-case-reviews', staffAuth, async (req, res) => {
  try {
    const user = await caseReviewPatientOr404(req, res); if (!user) return;
    await ensureAiCaseReviewTemplates();
    const settings = await PlanTemplate.findOne({ type: 'ai_case_review', 'content.kind': 'settings' }).lean();
    const selectedTemplate = mongoose.isValidObjectId(req.body.templateId)
      ? await PlanTemplate.findOne({ _id: req.body.templateId, type: 'ai_case_review', status: 'active', 'content.kind': { $ne: 'settings' } }).lean()
      : null;
    if (!selectedTemplate && settings?.content?.allowCustomTopic === false) return res.status(400).json({ success: false, message: '请选择专项研判主题' });
    const title = String(req.body.title || '').trim();
    if (!title) return res.status(400).json({ success: false, message: '请输入研判主题' });
    if (req.body.reviewType === 'annual') {
      const eligibility = await require('../utils/annualReviewEligibility').checkForAnnualPlan(user._id,
        Number(req.body.annualPlanYear || req.body.year) || new Date().getFullYear(), { lookbackMonths: 12 });
      if (!eligibility.allowed) return res.status(409).json({ success: false, code: 'RECENT_CHECKUP_REQUIRED', message: eligibility.message });
    }
    let proposedTargets;
    try { proposedTargets = require('../utils/caseReviewManagementTargets').normalizeTargets(req.body.managementTargets || []); }
    catch (error) { return res.status(400).json({ success: false, message: error.message }); }
    const topic = await AiCaseReview.create({
      user: user._id, tenantId: user.tenantId || null, title,
      description: String(req.body.description || '').trim(),
      reviewType: VALID_REVIEW_TYPES.has(req.body.reviewType) ? req.body.reviewType : 'custom',
      requiresCustomerDiscussion: req.body.reviewType === 'annual',
      templateId: selectedTemplate?._id || null,
      templateSnapshot: selectedTemplate ? { name: selectedTemplate.name, target: selectedTemplate.content?.target || '研判结论', outputGuide: selectedTemplate.content?.outputGuide || '' } : null,
      contextScopes: sanitizeScopes(req.body.contextScopes),
      preferredProvider: 'qwen',
      conclusion: { status: 'draft', managementTargets: proposedTargets },
      createdBy: req.staff._id, createdByName: req.staff.name || '',
    });
    res.status(201).json({ success: true, data: forClient(topic) });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

router.patch('/patients/:patientId/ai-case-reviews/:topicId', staffAuth, async (req, res) => {
  try {
    const user = await caseReviewPatientOr404(req, res); if (!user) return;
    const topic = await AiCaseReview.findOne({ _id: req.params.topicId, user: user._id });
    if (!topic) return res.status(404).json({ success: false, message: '研判主题不存在' });
    if (topic.generation?.status === 'running') return res.status(409).json({ success: false, message: 'AI正在回复，请等待本轮完成后修改' });
    if (topic.annualPlanYear && ['title', 'description', 'reviewType', 'contextScopes', 'status'].some(key => req.body[key] !== undefined)) return res.status(409).json({ success: false, message: '年度综合研判固定议题和资料范围不可修改' });
    if (req.body.title !== undefined) topic.title = String(req.body.title).trim();
    if (req.body.description !== undefined) topic.description = String(req.body.description).trim();
    if (req.body.reviewType === 'annual' && topic.reviewType !== 'annual') {
      const eligibility = await require('../utils/annualReviewEligibility').checkForAnnualPlan(user._id,
        Number(topic.annualPlanYear || req.body.annualPlanYear || req.body.year) || new Date().getFullYear(), { lookbackMonths: 12 });
      if (!eligibility.allowed) return res.status(409).json({ success: false, code: 'RECENT_CHECKUP_REQUIRED', message: eligibility.message });
    }
    if (req.body.reviewType !== undefined && VALID_REVIEW_TYPES.has(req.body.reviewType)) topic.reviewType = req.body.reviewType;
    if (req.body.contextScopes !== undefined) topic.contextScopes = sanitizeScopes(req.body.contextScopes);
    if (req.body.managementTargets !== undefined) {
      let targets;
      try { targets = require('../utils/caseReviewManagementTargets').normalizeTargets(req.body.managementTargets); }
      catch (error) { return res.status(400).json({ success: false, message: error.message }); }
      const changed = JSON.stringify(targets) !== JSON.stringify((topic.conclusion?.managementTargets || []).map(row => ({ goal: row.goal, focus: row.focus, nutritionRelevant: row.nutritionRelevant === true,
        ...(row.issueId ? { issueId: row.issueId } : {}) })));
      if (topic.conclusion?.status === 'confirmed' && changed) {
        if (!['familyDoctor', 'superadmin'].includes(req.staff.role)) return res.status(403).json({ success: false, message: '仅健康顾问可调整已确认目标' });
        const note = String(req.body.targetChangeNote || '').trim();
        if (!note || note.length > 500) return res.status(400).json({ success: false, message: '修改已确认目标时，请填写500字以内的沟通调整说明' });
        topic.conclusionHistory.push({ content: topic.conclusion.content,
          managementTargets: topic.conclusion.managementTargets || [], confirmedAt: topic.conclusion.confirmedAt,
          confirmedBy: topic.conclusion.confirmedBy, confirmedByName: topic.conclusion.confirmedByName,
          targetChangeNote: topic.conclusion.targetChangeNote || '' });
        topic.conclusion.managementTargets = targets;
        topic.conclusion.targetChangeNote = note;
        topic.conclusion.confirmedAt = new Date();
        topic.conclusion.confirmedBy = req.staff._id;
        topic.conclusion.confirmedByName = req.staff.name || '';
        invalidateCustomerDiscussion(topic);
      }
      if (topic.conclusion?.status !== 'confirmed') topic.conclusion.managementTargets = targets;
    }
    // 测试阶段固定走通义千问，防止旧客户端或历史专题切回其他供应商。
    topic.preferredProvider = 'qwen';
    if (req.body.status !== undefined) topic.status = req.body.status;
    topic.lastActivityAt = new Date();
    await topic.save();
    res.json({ success: true, data: forClient(topic) });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

router.delete('/patients/:patientId/ai-case-reviews/:topicId', staffAuth, async (req, res) => {
  try {
    const user = await caseReviewPatientOr404(req, res); if (!user) return;
    const topic = await AiCaseReview.findOne({ _id: req.params.topicId, user: user._id });
    if (!topic) return res.status(404).json({ success: false, message: '研判主题不存在' });
    if (topic.generation?.status === 'running') return res.status(409).json({ success: false, message: 'AI正在回复，请等待本轮完成后修改' });
    if (topic.annualPlanYear) return res.status(409).json({ success: false, message: '年度综合研判不能删除' });
    topic.status = 'archived';
    topic.lastActivityAt = new Date();
    await topic.save();
    res.json({ success: true });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

router.post('/patients/:patientId/ai-case-reviews/:topicId/messages', staffAuth, async (req, res) => {
  try {
    const user = await caseReviewPatientOr404(req, res); if (!user) return;
    const autoStart = req.body.autoStart === true;
    let exam = null;
    if (autoStart) {
      const candidate = await AiCaseReview.findOne({ _id: req.params.topicId, user: user._id, status: { $ne: 'archived' } });
      if (!candidate) return res.status(404).json({ success: false, message: '研判主题不存在' });
      const existingStart = candidate.messages.find(item => item.role === 'staff' && item.requestId === req.body.requestId && item.content === AUTO_REVIEW_MESSAGE);
      if (!['annual', 'checkup'].includes(candidate.reviewType) || (candidate.messages.length && !existingStart) || !candidate.contextScopes.includes('reports'))
        return res.status(409).json({ success: false, message: '自动首轮研判仅用于尚未讨论且包含体检报告的年度或体检主题' });
      exam = await latestExam(user._id);
      if (!exam && candidate.reviewType !== 'annual') return res.status(409).json({ success: false, message: '尚无已审核的体检报告；请先核实报告，或手动输入研判问题' });
    }
    const accepted = await acceptSend(AiCaseReview, {
      patientId: user._id, topicId: req.params.topicId,
      staff: { _id: req.staff._id, name: req.staff.name, role: req.staff.role, roleLabel: ROLE_LABEL[req.staff.role] },
      content: autoStart ? AUTO_REVIEW_MESSAGE : req.body.content,
      attachments: autoStart ? [] : req.body.attachments, requestId: req.body.requestId,
    });
    const { topic } = accepted;
    const legacy = req.body.requestId === undefined || req.body.requestId === null || req.body.requestId === '';
    if (!legacy || !accepted.claimed) {
      res.status(topic.generation?.status === 'running' ? 202 : 200).json({ success: true, data: forClient(topic) });
      if (!accepted.claimed) return;
    }
    // New clients poll persisted state; already-open legacy pages still expect the reply in this response.
    const completion = finishSend(AiCaseReview, topic, async () => {
      const message = topic.messages.find(item => item.role === 'staff' && item.requestId === topic.generation.requestId);
      const { content, attachments } = message;
      const snapshot = await buildContext(user, topic.contextScopes, { annual: topic.reviewType === 'annual' });
      if (topic.reviewType === 'annual' && snapshot.aiAnalysis) {
        const approved = approvedDoctorRecord(user, topic.annualPlanYear);
        snapshot.aiAnalysis = { approvedHealthSummary: approved ? { year: topic.annualPlanYear,
          approvedAt: approved.doctorApprovedAt || approved.approvedAt, sections: approved.sections } : null };
        snapshot.sources = snapshot.sources.filter(source => source !== '已保存的AI健康信息整理与风险评估');
        snapshot.sources.push('已审核健康信息整理；旧版泛化AI风险扫描不作当前研判依据');
      }
      if (topic.reviewType === 'annual' && Array.isArray(snapshot.basic?.chronicDiseases)
          && require('../utils/annualComprehensiveReview').reviewedNormalGlucoseAfter(user.aiHealthSummary, topic.annualPlanYear, user.healthRiskTags?.reviewedAt,
            await require('../utils/annualAuditedGlucose').latestAuditedGlucose(user._id, topic.annualPlanYear))) {
        snapshot.basic.chronicDiseases = snapshot.basic.chronicDiseases.filter(name => !/^(糖代谢异常|糖尿病前期|糖耐量受损|空腹血糖受损|血糖异常)$/.test(String(name || '').trim()));
      }
      const linkedReportIds = [...new Set((topic.sourceLinks || []).flatMap(row => [row.source?.reportId, ...(row.source?.reportIds || [])]).filter(id => mongoose.isValidObjectId(id)).map(String))];
      if (linkedReportIds.length) {
        const linkedReports = await MedicalReport.find({ _id: { $in: linkedReportIds }, user: user._id, audit_status: 'audited' })
          .select('title reportYear checkDate institution examConclusion reportItems aiSummary').lean();
        snapshot.reports = [...linkedReports, ...(snapshot.reports || []).filter(row => !linkedReportIds.includes(String(row._id)))].slice(0, 30);
      }
      const automatic = content === AUTO_REVIEW_MESSAGE;
      if (automatic) {
        exam ||= await latestExam(user._id);
        if (exam) {
          snapshot.reports = [exam, ...(snapshot.reports || []).filter(item => String(item._id) !== String(exam._id))].slice(0, 30);
          snapshot.sources.unshift(`优先分析最近一次已审核体检报告：${exam.checkDate || exam.reportYear || '日期待核实'} · ${exam.title}`);
        } else if (topic.reviewType === 'annual') {
          snapshot.sources.unshift('暂无已审核的体检报告；仅依据已审核资料和已纳入问题提出待核实判断，不编造体检所见');
        } else throw new Error('已审核体检报告已不可用，请核实后重试');
      }
      const isSupplement = topic.messages.length > 1;
      let history = topic.messages.slice(isSupplement ? -7 : -13, -1).map(item => ({ role: item.role === 'ai' ? 'assistant' : 'user', content: item.content }));
      const proposedTargets = topic.conclusion?.managementTargets || [];
      const activeConcerns = (topic.concerns || []).filter(row => isActiveAnnualConcern(row) && !['excluded', 'duplicate'].includes(row.status));
      const concerns = activeConcerns.filter(row => !isEvidenceConcern(row));
      const supportingEvidence = activeConcerns.filter(isEvidenceConcern);
      snapshot.reviewConcerns = concerns;
      snapshot.supportingEvidence = supportingEvidence;
      if (concerns.length) snapshot.sources.push(`年度待研判问题：${concerns.length}项（逐项保留报告或已审趋势来源）`);
      if (topic.sourceLinks?.length) {
        snapshot.specialtySources = topic.sourceLinks;
        snapshot.sources.push(...topic.sourceLinks.map(row => `专病问题来源：${row.source?.checkDate || row.source?.year || '日期待核实'} · ${row.title}`));
      }
      const topicGuide = [topic.title, topic.description, topic.templateSnapshot?.outputGuide ? `固定研判输出：${topic.templateSnapshot.outputGuide}` : '',
        topic.sourceLinks?.length ? `健康顾问选定的单个专病问题及来源（优先核对，不可将报告所见直接当诊断）：${JSON.stringify(topic.sourceLinks.map(row => ({ title: row.title, evidence: row.evidence, source: row.source })))}` : '',
        concerns.length ? `健康顾问纳入的具体待研判问题（均须核实，不能当作已确诊；按已标注去向讨论）：${JSON.stringify(concerns.map(row => ({ title: row.title, clinicalType: clinicalType(row), evidence: row.evidence, kind: row.kind, status: row.status, pathway: row.pathway, note: row.note, source: row.source })))}` : '',
        supportingEvidence.length ? `以下是检查与指标依据，不是独立诊断或待研判问题。提取其中有来源的异常结果并关联到相关问题，不要以检查名称创建问题卡：${JSON.stringify(supportingEvidence.map(row => ({ title: row.title, clinicalType: clinicalType(row), evidence: row.evidence, source: row.source })))}` : '',
        proposedTargets.length ? `创建主题时填写的拟管理目标和干预重点（尚未核实，只作为研判方向，不能当作已确认事实）：${JSON.stringify(proposedTargets)}` : ''].filter(Boolean).join('\n');
      const isAnnualReview = topic.reviewType === 'annual' && !!topic.annualPlanYear;
      const reframeAnnual = isAnnualReview && content.startsWith('【按问题重整年度研判】');
      if (reframeAnnual) history = [];
      const specialtySummary = isAnnualReview ? await annualSpecialtySummary(user._id, topic.annualPlanYear) : [];
      const annualBoundary = isAnnualReview ? '年度研判以最新已审核的具体健康问题、检查发现和五年趋势为准。旧版泛化AI风险扫描仅保留历史，不作为当前判断依据；若旧分析与新资料冲突，以新资料为准。检查项目和检验指标仅作为相关问题的依据，不能作为独立诊断。先核实来源，再分析问题之间有证据支持的关联、时间变化和共同影响，最后形成优先级、医疗管理目标及专业去向。不得把共存当作因果，必要的专科意见未取得时标记待确认。营养干预具体方案由营养师独立制定和发出。' : '';
      const issueCardGuide = '以问题为阅读单位，不按“来源、筛选、去向、目标”横向分栏。每个纳入的问题或风险维度单独输出一张卡，相关问题可合并，但标题须列出被合并的名称。严格使用纯文本格式：每张卡以独占一行的“【问题：具体名称】”开头，然后各占一行写“依据与趋势：…”“当前判断：…”“与其他问题的关联：…”“专业去向：…”“管理目标：…；干预重点：…”“沟通与待补：…”。证据、时间和来源写在该问题卡内；缺乏依据的目标只写“管理目标：待确认”，不要编造干预重点。每张卡最多260个汉字，全文不超过2000个汉字；只保留关键证据，不堆砌检查清单。所有问题卡之后独占一行写“【综合关联与优先级】”，再按行写“共同关联：…”“优先级：…”“年度方案衔接：…”。不要重复长篇病史、不要输出六议题总表；关系仅在有证据时提出，推测标明待核实。既有主题说明若要求六议题输出，以本格式为准。';
      const incrementalGuide = reframeAnnual
        ? `这是基于当前清单和已审核资料的完整重新整理，不是只分析新增变化。旧回复仅供比对，不可作为独立证据。${issueCardGuide}`
        : isSupplement
        ? '这是一次补充讨论。只回答本轮新增信息，严禁重述既往完整病史、检查清单、管理方案或原分析。输出最多3个短段：1.新增信息解读；2.修订说明（没有则写“无修订”）；3.对阶段性结论的影响。全文控制在300个中文字以内，每段最多3点。最新更正信息优先于旧信息。'
        : isAnnualReview
          ? `这是年度综合研判首次讨论。逐个问题给出初步分析，优先列明有来源的关键事实、管理目标与待核实资料。${issueCardGuide}`
          : '这是本主题首次讨论，请围绕本轮问题形成初步分析，并标明待确认信息。';
      const autoGuide = automatic
        ? `${isAnnualReview ? `这是年度综合研判首次讨论。${issueCardGuide}` : '这是本主题首次讨论。'}${exam ? '优先核对最近一次已审核体检报告及其日期/项目依据' : '暂无已审核的体检报告，请依据已审核健康趋势、AI风险提示及已纳入问题，不得虚构体检所见'}。区分已确认事实与待核实信息，目标仅为草稿，须由健康顾问确认。`
        : incrementalGuide;
      const focusedGuide = !isAnnualReview && !isSupplement
        ? '本轮只分析当前主题，不逐项复述全部档案。按“关键依据、初步判断、待核实信息、下一步核对”四部分回答；每部分最多3点，全文控制在600个中文字以内。模板的栏目要求只保留与本主题有关的要点。'
        : '';
      const result = await providerAdapter.reply({ subjectId: user._id, preferred: topic.preferredProvider, sessionId: topic.providerSessionId || String(topic._id), prompt: `【专项研判主题与要求】\n${topicGuide}\n${annualBoundary}\n${isAnnualReview ? `\n【既有单项主题的历史资料】\n${specialtySummary.length ? JSON.stringify(specialtySummary) : '暂无。'}\n这些资料与年度问题清单一起综合分析；未确认的历史单项结论仅列为待核实。` : ''}\n\n【分析方式】\n${autoGuide}\n${focusedGuide}\n\n【本轮新增信息】\n${content || '请分析本轮上传的图文资料'}`, context: snapshot, attachments, history, maxTokens: isAnnualReview ? 5000 : isSupplement ? 900 : automatic ? 3200 : 1800, retryOnEmptyOrLength: true, retryMode: isAnnualReview ? 'annual' : 'topic' });
      if (isAnnualReview && (automatic || reframeAnnual)) {
        const targetLogic = require('../utils/caseReviewManagementTargets');
        const initialTargets = targetLogic.targetsFromIncludedConcerns(topic.concerns, result.content, proposedTargets);
        result.managementTargets = initialTargets;
        if (initialTargets.some(row => !row.goal || !row.focus)) {
          const included = (topic.concerns || []).filter(row => isActiveAnnualConcern(row) && !isEvidenceConcern(row) && row.status === 'included');
          try {
            const draftReply = await providerAdapter.reply({ subjectId: user._id, preferred: topic.preferredProvider,
              sessionId: String(topic._id), context: { sources: [] }, attachments: [], history: [], maxTokens: 2800,
              prompt: `请只为以下已纳入年度管理的问题逐项起草本年度管理目标和干预重点，供健康顾问核对。每个问题一条，issueId原样保留。合并讨论的卡片也须按问题拆开，不得把整段共同措施复制给各项；已有人工目标不得改写。目标写可核对的年度结果，干预重点写具体资料核对、监测、专科评估或复评动作。无充分证据时写核实基线与安排，不臆造诊断、数值、药物或复查频率。仅输出JSON：{"targets":[{"issueId":"原样ID","goal":"目标","focus":"干预重点"}]}。\n问题：${JSON.stringify(included.map(row => ({ issueId: String(row.id), title: row.title, evidence: row.evidence || '', pathway: row.pathway, note: row.note || '' })))}\n本轮完整研判：${String(result.content || '').slice(0, 12000)}` });
            const drafted = targetLogic.parseAnnualTargetDraft(draftReply.content, topic.concerns);
            result.managementTargets = initialTargets.map((row, index) => ({ ...row,
              goal: row.goal || drafted[index].goal, focus: row.focus || drafted[index].focus }));
          } catch (error) {
            // Keep the completed discussion and any existing staff targets if the
            // separate AI draft is incomplete. The explicit draft action can retry.
            console.warn('[ai-case-review] Annual target draft needs review:', error.message);
          }
        }
      } else if (automatic && !proposedTargets.length) {
        result.managementTargets = require('../utils/caseReviewManagementTargets').proposeTargetsFromActions(result.content.split(/\r?\n/));
      }
      return { result, snapshot: result.contextSnapshot || snapshot };
    });
    if (legacy) {
      await completion;
      const current = await AiCaseReview.findOne({ _id: topic._id, user: user._id });
      if (current?.generation?.status === 'failed') return res.status(500).json({ success: false,
        message: `提问已保存，AI回复失败：${current.generation.error}。请刷新页面后重试AI回复。` });
      res.json({ success: true, data: forClient(current) });
    } else {
      void completion.catch(err => console.error('[ai-case-review] Persisting reply state failed:', err.message));
    }
  } catch (err) { res.status(err.status || 500).json({ success: false, message: err.message }); }
});

router.patch('/patients/:patientId/ai-case-reviews/:topicId/messages/:messageId', staffAuth, async (req, res) => {
  try {
    const user = await caseReviewPatientOr404(req, res); if (!user) return;
    const topic = await AiCaseReview.findOne({ _id: req.params.topicId, user: user._id });
    if (!topic) return res.status(404).json({ success: false, message: '研判主题不存在' });
    if (topic.reviewType === 'annual') {
      const eligibility = await require('../utils/annualReviewEligibility').checkForAnnualPlan(user._id,
        Number(topic.annualPlanYear) || new Date().getFullYear(), { lookbackMonths: 12 });
      if (!eligibility.allowed) return res.status(409).json({ success: false, code: 'RECENT_CHECKUP_REQUIRED', message: eligibility.message });
    }
    if (topic.generation?.status === 'running') return res.status(409).json({ success: false, message: 'AI正在回复，请等待本轮完成后修改' });
    const message = topic.messages.id(req.params.messageId);
    if (!message) return res.status(404).json({ success: false, message: '讨论记录不存在' });
    const content = String(req.body.content || '').trim();
    if (!content) return res.status(400).json({ success: false, message: '讨论内容不能为空' });
    message.content = content;
    const messageIndex = topic.messages.findIndex(item => String(item._id) === req.params.messageId);
    if (message.role === 'staff' && topic.messages[messageIndex + 1]?.role === 'ai') topic.messages.splice(messageIndex + 1, 1);
    if (topic.conclusion?.status === 'confirmed') topic.conclusionHistory.push({
      content: topic.conclusion.content, managementTargets: topic.conclusion.managementTargets || [],
      confirmedAt: topic.conclusion.confirmedAt, confirmedBy: topic.conclusion.confirmedBy,
    });
    topic.conclusion = { content: '', structured: null, managementTargets: topic.conclusion?.managementTargets || [], status: 'draft' };
    invalidateCustomerDiscussion(topic);
    topic.status = 'active'; topic.lastActivityAt = new Date();
    await topic.save();
    res.json({ success: true, data: forClient(topic) });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

router.delete('/patients/:patientId/ai-case-reviews/:topicId/messages/:messageId', staffAuth, async (req, res) => {
  try {
    const user = await caseReviewPatientOr404(req, res); if (!user) return;
    const topic = await AiCaseReview.findOne({ _id: req.params.topicId, user: user._id });
    if (!topic) return res.status(404).json({ success: false, message: '研判主题不存在' });
    if (topic.generation?.status === 'running') return res.status(409).json({ success: false, message: 'AI正在回复，请等待本轮完成后修改' });
    const index = topic.messages.findIndex(item => String(item._id) === req.params.messageId);
    if (index < 0) return res.status(404).json({ success: false, message: '讨论记录不存在' });
    const deleteCount = topic.messages[index].role === 'staff' && topic.messages[index + 1]?.role === 'ai' ? 2 : 1;
    topic.messages.splice(index, deleteCount);
    if (topic.conclusion?.status === 'confirmed') topic.conclusionHistory.push({
      content: topic.conclusion.content, managementTargets: topic.conclusion.managementTargets || [],
      confirmedAt: topic.conclusion.confirmedAt, confirmedBy: topic.conclusion.confirmedBy,
    });
    topic.conclusion = { content: '', structured: null, managementTargets: topic.conclusion?.managementTargets || [], status: 'draft' };
    invalidateCustomerDiscussion(topic);
    topic.status = 'active'; topic.lastActivityAt = new Date();
    await topic.save();
    res.json({ success: true, data: forClient(topic) });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

router.post('/patients/:patientId/ai-case-reviews/:topicId/conclusion', staffAuth, async (req, res) => {
  try {
    const user = await caseReviewPatientOr404(req, res); if (!user) return;
    const topic = await AiCaseReview.findOne({ _id: req.params.topicId, user: user._id });
    if (!topic) return res.status(404).json({ success: false, message: '研判主题不存在' });
    if (topic.generation?.status === 'running') return res.status(409).json({ success: false, message: 'AI正在回复，请等待本轮完成后修改' });
    if (!topic.messages.length) return res.status(400).json({ success: false, message: '暂无讨论内容' });
    if (topic.annualPlanYear && topic.concernsUpdatedAt && !topic.messages.some(item => item.role === 'ai' && new Date(item.createdAt) > new Date(topic.concernsUpdatedAt)))
      return res.status(409).json({ success: false, message: '问题去向已调整，请先按当前问题更新完整年度研判，再整理目标' });
    const transcript = topic.messages.filter(item => !topic.annualPlanYear || !topic.concernsUpdatedAt || new Date(item.createdAt) > new Date(topic.concernsUpdatedAt))
      .map(item => `${item.role === 'ai' ? 'AI' : `${item.staffName}（${item.staffRole}）`}：${item.content}`).join('\n');
    const concernSummary = (topic.concerns || []).filter(row => isActiveAnnualConcern(row) && !isEvidenceConcern(row) && !['excluded', 'duplicate'].includes(row.status)).map(row => `${row.status} / ${row.pathway}：${row.title}；依据：${row.evidence || '待核实'}；说明：${row.note || '无'}`).join('\n');
    const approved = topic.annualPlanYear ? approvedDoctorRecord(user, topic.annualPlanYear) : null;
    const auditedGlucose = topic.annualPlanYear
      ? await require('../utils/annualAuditedGlucose').latestAuditedGlucose(user._id, topic.annualPlanYear) : null;
    const evidenceSummary = [
      ...(topic.concerns || []).filter(row => isActiveAnnualConcern(row) && isEvidenceConcern(row) && !['excluded', 'duplicate'].includes(row.status)).map(row => `${row.title}：${row.evidence || '待核对检查结果'}`),
      auditedGlucose ? `最新已审核糖化血红蛋白报告：${auditedGlucose.date}，HbA1c ${auditedGlucose.value}%；报告标记：${auditedGlucose.status || '未标记'}；不得沿用更早的矛盾风险扫描` : '',
    ].filter(Boolean).join('\n');
    const specialtySummary = topic.reviewType === 'annual' && topic.annualPlanYear ? await annualSpecialtySummary(user._id, topic.annualPlanYear) : [];
    const prompt = `请将以下医护团队专题研判整理为简明、可执行的阶段性结论。固定使用六个栏目：核心结论、已确认事实、阶段变化、重点风险、下一步行动、待补信息。年度研判须综合具体问题、五年趋势、慢病与重大疾病风险，说明有证据支持的问题间关联及共同管理优先级，不逐项割裂罗列，也不把共存当作因果。以时间较新的更正和补充为准，排除已被修订的信息，只把当前正确、有效的信息写入结论；若存在实质修订，在“阶段变化”中说明修订了什么。每栏最多5条，每条只表达一个要点；下一步行动必须写清事项、时间或频次、责任角色（资料不足写“待确认”）。涉及持续管理的行动请采用“目标：……；干预重点：……；时间/频次：……；责任角色：……”格式，目标仅来自已确认依据；单次就医或检查照常写行动，不强行编造管理目标。不要输出Markdown符号、横线、免责声明、生成时间或审核人；不得把AI推测写成已确认事实。营养相关事项只写转营养师评估，不代营养师制定具体干预方案。检查和指标只能作为相关问题的证据，不得作为独立诊断。${topic.templateSnapshot?.outputGuide ? `本主题重点输出范围：${topic.templateSnapshot.outputGuide}。` : ''}\n\n主题：${topic.title}\n待研判问题及人工分流：\n${concernSummary || '暂无结构化问题'}\n检查和指标依据（不要作为独立问题）：\n${evidenceSummary || '暂无'}\n${topic.annualPlanYear ? `既有单项主题历史资料（已确认的可引用，未确认的仅列待核实）：\n${specialtySummary.length ? JSON.stringify(specialtySummary) : '暂无'}\n` : ''}讨论记录：\n${transcript}`;
    const result = await providerAdapter.reply({ subjectId: user._id, preferred: topic.preferredProvider, sessionId: topic.providerSessionId || String(topic._id), prompt, context: { sources: [] }, attachments: [], history: [] });
    const structured = toStructuredAssessment(result.content, topic.title);
    if (topic.annualPlanYear && structured.missing?.length) {
      const { reconcileMissingInfo } = require('../utils/annualCaseReviewEvidence');
      const correction = await reconcileMissingInfo(user._id, structured.missing);
      structured.missing = correction.missing;
      if (correction.found.length) structured.facts.push(...correction.found);
      if (correction.actions.length) structured.actions.push(...correction.actions);
    }
    if (topic.conclusion?.status === 'confirmed') topic.conclusionHistory.push({
      content: topic.conclusion.content, managementTargets: topic.conclusion.managementTargets || [],
      confirmedAt: topic.conclusion.confirmedAt, confirmedBy: topic.conclusion.confirmedBy,
    });
    const targetLogic = require('../utils/caseReviewManagementTargets');
    let managementTargets = topic.conclusion?.managementTargets?.length ? topic.conclusion.managementTargets
      : targetLogic.proposeTargetsFromActions(structured.actions);
    if (topic.annualPlanYear) {
      const fullReview = [...topic.messages].reverse().find(item => item.role === 'ai'
        && (!topic.concernsUpdatedAt || new Date(item.createdAt) > new Date(topic.concernsUpdatedAt))
        && targetLogic.issueCards(item.content).length);
      const included = (topic.concerns || []).filter(row => isActiveAnnualConcern(row) && !isEvidenceConcern(row) && row.status === 'included');
      if (included.length) {
        const draftPrompt = `请根据本轮已审核资料和当前年度研判，给下列已确定纳入年度管理的问题逐项写管理目标与干预重点的AI初稿，供健康顾问修改确认。目标写本年度希望达到或明确的可核对结果；干预重点写为实现目标需做的监测、资料核对、专科评估或随访动作。每项一条，短句、具体、用词统一；同类动作允许协调，但每条必须只对应本问题。若讨论把多个问题合写在一张卡，必须拆成各自独立的目标，不得复制整段联合随访内容。不要引入清单外的问题，不要把待确认的诊断当成确诊，不要臆造检查结果、数值阈值、药物或复查频次。具体药物方案由专科医生确定，营养方案由营养师确定。证据不足时，目标可写成“核实本问题的基线与年度复评安排”，干预重点必须说明要核对的具体资料和责任去向，不得用空泛的“由健康顾问逐项确认”。只输出合法JSON，不要代码块或解释，格式严格为：{"targets":[{"issueId":"原样ID","goal":"管理目标","focus":"干预重点"}]}。每个ID恰好出现一次。\n已纳入问题及人工去向：${JSON.stringify(included.map(row => ({ issueId: String(row.id), title: row.title, pathway: row.pathway, evidence: row.evidence || '', note: row.note || '' })))}\n本轮完整研判：${String(fullReview?.content || '').slice(0, 12000)}\n本轮阶段性结论：${assessmentToPlainText(structured).slice(0, 6500)}`;
        const draftReply = await providerAdapter.reply({ subjectId: user._id, preferred: topic.preferredProvider, sessionId: String(topic._id),
          prompt: draftPrompt, context: { sources: [] }, attachments: [], history: [], maxTokens: 2800 });
        try { managementTargets = targetLogic.parseAnnualTargetDraft(draftReply.content, topic.concerns); }
        catch {
          // A combined analysis card can make the model copy one goal to several
          // organs. Retry separately with only the current problem as the output scope.
          const cards = targetLogic.issueCards(fullReview?.content || '');
          const individual = [];
          for (const concern of included) {
            const card = cards.find(item => item.title.includes(String(concern.title || '')));
            const relevantDiscussion = (card?.body || '').split(/\r?\n/).filter(line =>
              /^(依据与趋势|当前判断|专业去向|沟通与待补)[：:]/.test(line.trim())).join('\n').slice(0, 2200);
            const onePrompt = `只为这一个已纳入年度管理的问题起草目标，不得写入其他器官或其他问题的随访事项。即使讨论把多个问题合成一张卡，也只保留与本问题直接相关的事实和动作。目标写该问题本年度可核对的结果；干预重点写监测、资料核对、专科评估及复评动作。不得臆造数值、药物、诊断或复查频次。只输出合法JSON：{"targets":[{"issueId":"${String(concern.id)}","goal":"管理目标","focus":"干预重点"}]}。\n本问题：${JSON.stringify({ title: concern.title, evidence: concern.evidence || '', pathway: concern.pathway, note: concern.note || '' })}\n相关讨论资料：${relevantDiscussion}`;
            const oneReply = await providerAdapter.reply({ subjectId: user._id, preferred: topic.preferredProvider, sessionId: String(topic._id),
              prompt: onePrompt, context: { sources: [] }, attachments: [], history: [], maxTokens: 550 });
            individual.push(targetLogic.parseAnnualTargetDraft(oneReply.content, [concern])[0]);
          }
          managementTargets = targetLogic.parseAnnualTargetDraft(JSON.stringify({ targets: individual }), topic.concerns);
        }
      } else managementTargets = [];
    }
    topic.conclusion = { content: assessmentToPlainText(structured), structured, managementTargets,
      status: 'draft', generatedAt: new Date(), confirmedAt: null, confirmedBy: null, confirmedByName: '', serviceRecordId: null };
    topic.lastActivityAt = new Date();
    await topic.save();
    res.json({ success: true, data: forClient(topic) });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

router.patch('/patients/:patientId/ai-case-reviews/:topicId/conclusion', staffAuth, async (req, res) => {
  try {
    if (!['familyDoctor', 'superadmin'].includes(req.staff.role)) return res.status(403).json({ success: false, message: '仅健康顾问可确认研判结论' });
    const user = await caseReviewPatientOr404(req, res); if (!user) return;
    const topic = await AiCaseReview.findOne({ _id: req.params.topicId, user: user._id });
    if (!topic) return res.status(404).json({ success: false, message: '研判主题不存在' });
    if (topic.generation?.status === 'running') return res.status(409).json({ success: false, message: 'AI正在回复，请等待本轮完成后修改' });
    const pendingConcerns = topic.annualPlanYear ? (topic.concerns || []).filter(row => isActiveAnnualConcern(row) && !isEvidenceConcern(row)
      && (row.status === 'suggested' || (row.status === 'included' && (!row.pathway || row.pathway === 'undecided')))) : [];
    if (pendingConcerns.length) return res.status(409).json({ success: false,
      message: `还有${pendingConcerns.length}项年度问题待核实或待确定专业去向；请到上方“年度综合研判的问题与风险线索”逐项保存`,
      pendingConcernIds: pendingConcerns.map(row => row.id) });
    if (topic.annualPlanYear && topic.concernsUpdatedAt && !topic.messages.some(item => item.role === 'ai' && new Date(item.createdAt) > new Date(topic.concernsUpdatedAt)))
      return res.status(409).json({ success: false, message: '问题去向已调整，请先按当前问题更新完整年度研判' });
    const annualConclusionStale = !!topic.annualPlanYear && !!topic.concernsUpdatedAt
      && (!topic.conclusion?.generatedAt || new Date(topic.conclusion.generatedAt) < new Date(topic.concernsUpdatedAt));
    const suppliedContent = String(req.body.content ?? topic.conclusion?.content ?? '').trim();
    let managementTargets;
    const targetLogic = require('../utils/caseReviewManagementTargets');
    try { managementTargets = targetLogic.normalizeTargets(req.body.managementTargets ?? topic.conclusion?.managementTargets ?? []); }
    catch (error) { return res.status(400).json({ success: false, message: error.message }); }
    const skipAnnualTargets = topic.annualPlanYear && !managementTargets.length
      && !require('../../../shared/annualGoalRequirement.cjs').requiresAnnualGoals(user);
    if (topic.annualPlanYear && !skipAnnualTargets) {
      try { targetLogic.validateAnnualTargets(topic.concerns, managementTargets); }
      catch (error) { return res.status(409).json({ success: false, message: error.message }); }
    }
    // The current issue discussion and individually confirmed targets are enough
    // to build a fresh summary; an older or absent summary must not block approval.
    const content = annualConclusionStale && !skipAnnualTargets ? targetLogic.conclusionFromTargets(managementTargets)
      : suppliedContent || targetLogic.conclusionFromTargets(managementTargets);
    if (!content) return res.status(400).json({ success: false, message: '请填写阶段性结论，或至少一条完整的管理目标与干预重点' });
    const structured = toStructuredAssessment(content, topic.title);
    const shouldArchive = req.body.writeToPhaseAssessment === true
      || /阶段性.*评估/.test(`${topic.title} ${topic.description}`)
      || topic.messages.some(item => item.role === 'staff' && /写入.{0,8}阶段性健康评估|阶段性健康评估.{0,8}写入/.test(item.content));
    let serviceRecord = null;
    if (shouldArchive) {
      return res.status(409).json({ success: false, message: '阶段性健康评估必须先进入营养师初审，不能从AI辅助研判直接入档；请使用页面中的“生成阶段评估草稿”入口' });
    }
    const targetsChanged = topic.conclusion?.status === 'confirmed' && JSON.stringify(managementTargets) !== JSON.stringify((topic.conclusion.managementTargets || []).map(row => ({ goal: row.goal, focus: row.focus, nutritionRelevant: row.nutritionRelevant === true,
      ...(row.issueId ? { issueId: row.issueId } : {}) })));
    const targetChangeNote = String(req.body.targetChangeNote || '').trim();
    if (targetsChanged && (!targetChangeNote || targetChangeNote.length > 500)) return res.status(400).json({ success: false, message: '修改已确认目标时，请填写500字以内的沟通调整说明' });
    if (topic.conclusion?.status === 'confirmed') topic.conclusionHistory.push({
      content: topic.conclusion.content, managementTargets: topic.conclusion.managementTargets || [],
      confirmedAt: topic.conclusion.confirmedAt, confirmedBy: topic.conclusion.confirmedBy,
      confirmedByName: topic.conclusion.confirmedByName, targetChangeNote: topic.conclusion.targetChangeNote || '',
    });
    topic.conclusion = { content: assessmentToPlainText(structured), structured, managementTargets,
      status: 'confirmed', generatedAt: annualConclusionStale ? new Date() : topic.conclusion?.generatedAt || new Date(), confirmedAt: new Date(),
      confirmedBy: req.staff._id, confirmedByName: req.staff.name || '', targetChangeNote: targetsChanged ? targetChangeNote : topic.conclusion?.targetChangeNote || '',
      serviceRecordId: serviceRecord?._id || topic.conclusion?.serviceRecordId || null };
    invalidateCustomerDiscussion(topic);
    topic.status = 'concluded'; topic.lastActivityAt = new Date();
    await topic.save();
    res.json({ success: true, data: forClient(topic), archivedToPhaseAssessment: Boolean(serviceRecord), customerPushEligible: serviceRecord?.structuredContent?.customerPushEligible === true, serviceRecordId: serviceRecord?._id || null });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

router.post('/patients/:patientId/ai-case-reviews/:topicId/customer-discussion', staffAuth, async (req, res) => {
  try {
    if (!['familyDoctor', 'superadmin'].includes(req.staff.role)) return res.status(403).json({ success: false, message: '仅健康顾问可确认客户沟通结果' });
    const user = await caseReviewPatientOr404(req, res); if (!user) return;
    const topic = await AiCaseReview.findOne({ _id: req.params.topicId, user: user._id, status: { $ne: 'archived' } });
    if (!topic) return res.status(404).json({ success: false, message: '研判主题不存在' });
    if (topic.reviewType !== 'annual' || topic.conclusion?.status !== 'confirmed') return res.status(409).json({ success: false, message: '请先由健康顾问确认年度研判结论' });
    const laterSpecialty = topic.annualPlanYear ? await AiCaseReview.findOne({ user: user._id, reviewType: 'specialty', issueKey: { $ne: '' }, status: { $ne: 'archived' },
      createdAt: { $lt: new Date(`${Number(topic.annualPlanYear) + 1}-01-01T00:00:00+08:00`) },
      'conclusion.status': 'confirmed', 'conclusion.confirmedAt': { $gt: topic.conclusion.confirmedAt } }).select('title').lean() : null;
    if (laterSpecialty) return res.status(409).json({ success: false, message: `“${laterSpecialty.title}”的单项结论晚于年度综合结论，请先核对并重新确认年度研判` });
    const version = topic.conclusion.confirmedAt?.toISOString();
    if (!version || req.body.confirmedAt !== version) return res.status(409).json({ success: false, message: '研判目标已更新，请刷新后重新核对沟通结果' });
    const status = req.body.status;
    if (!['no_change', 'adjusted'].includes(status)) return res.status(400).json({ success: false, message: '请选择无调整或已调整并确认' });
    const note = String(req.body.note || '').trim();
    if (note.length > 1000 || (status === 'adjusted' && !note)) return res.status(400).json({ success: false, message: '已调整时请填写1000字以内的客户沟通说明' });
    if (topic.customerDiscussion?.status && topic.customerDiscussion.status !== 'pending') topic.customerDiscussionHistory.push(topic.customerDiscussion);
    topic.customerDiscussion = { status, note, confirmedAt: new Date(), confirmedBy: req.staff._id,
      confirmedByName: req.staff.name || '', conclusionConfirmedAt: topic.conclusion.confirmedAt };
    topic.markModified('customerDiscussion');
    topic.lastActivityAt = new Date();
    await topic.save();
    return res.json({ success: true, data: forClient(topic) });
  } catch (error) { return res.status(error.name === 'VersionError' ? 409 : 500).json({ success: false, message: error.name === 'VersionError' ? '研判已被更新，请刷新后重试' : error.message }); }
});

module.exports = router;
