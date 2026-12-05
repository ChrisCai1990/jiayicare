const router = require('express').Router();
const mongoose = require('mongoose');
const userAuth = require('../middleware/auth');
const staffAuth = require('../middleware/staffAuth');
const Case = require('../models/ExpertConsultationCase');
const Order = require('../models/Order');
const Fulfillment = require('../models/Fulfillment');
const Admin = require('../models/Admin');
const User = require('../models/User');
const MedicalExpert = require('../models/MedicalExpert');
const StaffAvailability = require('../models/StaffAvailability');
const MedicalReport = require('../models/MedicalReport');
const Referral = require('../models/Referral');
const reportPreviewUrls = require('../utils/reportPreviewUrls');
const { signStoredUrl } = require('../utils/oss');

const id = value => String(value?._id || value || '');
const text = (value, max = 4000) => String(value || '').trim().slice(0, max);
const fail = (res, code, message) => res.status(code).json({ success: false, message });
const valid = value => mongoose.isValidObjectId(value);
const materialIds = value => Array.isArray(value) ? [...new Set(value.map(id))] : [];
const materialSelectionValid = ids => ids.length <= 30 && ids.every(valid);
const materialFields = '_id title checkDate documentCategory audit_status sourceOrderId fileUrl fileUrls ossKey ossKeys mimeType createdAt';
const materialCategories = ['prescription_order', 'lab_report', 'exam_report', 'physical_exam', 'outpatient_record', 'inpatient_record',
  'body_composition', 'functional_medicine', 'genetic_test', 'questionnaire', 'other_customer_material', null];
const paid = order => order?.paymentStatus === 'paid' && ['paid', 'fulfilling', 'completed', 'partially_refunded'].includes(order.tradeStatus);
const serviceType = order => ({ expert_consultation: 'single', mdt_consultation: 'mdt' })[order?.serviceWorkflowSnapshot?.key];
const activeOrder = order => paid(order) && order?.status !== 'cancelled' && !['requested', 'processing', 'refunded'].includes(order?.refundStatus);
const event = (row, action, actorId, note = '') => row.history.push({ action, actorId, at: new Date(), note: text(note, 500) });
const effectiveStatus = row => row.initiationSource === 'staff' && row.status === 'team_assignment' && row.managerId ? 'intake' : row.status;
const staffCanRead = (row, staff) => staff.role === 'superadmin'
  || (staff.role === 'healthPlanner' && row.initiationSource !== 'staff' && row.status === 'team_assignment' && !row.plannerId)
  || [row.initiatedByStaff, row.managerId, row.advisorId, row.plannerId, ...row.members.map(x => x.staffId)].some(x => id(x) === id(staff._id));
const assigned = (row, staff, field) => staff.role === 'superadmin' || id(row[field]) === id(staff._id);
const caseTeam = (row, staff) => assigned(row, staff, 'managerId') || assigned(row, staff, 'advisorId');
const visibleChecks = (row, staff) => (row.rechecks || []).filter(item => caseTeam(row, staff) || id(item.expertStaffId) === id(staff));
const availableReferral = row => ({ patientId: row.patientId,
  $and: [{ $or: [{ fromStaffId: row.advisorId }, { expertConsultationCaseId: row._id }] }],
  referralType: 'external_medical', status: { $in: ['pending', 'accepted'] },
  $or: [{ sourceOrderId: null }, ...(row.orderId ? [{ sourceOrderId: row.orderId }] : [])] });
const referralFields = 'clinicalLetter reason content referralPurpose questionList medicalExpertId medicalExpertSnapshot expertConsultationCaseId status createdAt contentVersion';
async function eligibleExpertRows(row) {
  const fee = row.type === 'mdt' ? 'mdtFee' : 'singleConsultationFee';
  const mode = row.type === 'mdt' ? 'mdt' : 'single_consultation';
  const experts = await MedicalExpert.find({ status: 'active', teamEligible: true, linkedStaffId: { $ne: null },
    serviceModes: mode, [fee]: { $lte: 200 } }).select('_id name title organizationName specialty campus expertise diseaseTags institutionId departmentId linkedStaffId serviceModes singleConsultationFee mdtFee').lean();
  const active = await Admin.find({ _id: { $in: experts.map(item => item.linkedStaffId) },
    tenantId: row.tenantId, staffStatus: 'active' }).select('_id').lean();
  const activeIds = new Set(active.map(item => id(item._id)));
  return experts.filter(item => activeIds.has(id(item.linkedStaffId)));
}
async function eligibleReferralExperts(row) { return new Set((await eligibleExpertRows(row)).map(item => id(item._id))); }

router.post('/mine', userAuth, async (req, res) => {
  if (!valid(req.body?.orderId)) return fail(res, 400, '订单编号无效');
  const order = await Order.findById(req.body.orderId);
  if (!order || id(order.user) !== id(req.user._id)) return fail(res, 404, '未找到本人服务订单');
  const type = serviceType(order);
  if (!type || !activeOrder(order)) return fail(res, 409, '请先完成对应咨询服务的订单支付');
  if (Number(order.totalUnits || 1) !== 1) return fail(res, 409, '咨询订单须为单次服务，请联系健康规划师核对商品规格');
  const user = await User.findById(order.user).select('assignedHealthManager assignedFamilyDoctor assignedHealthPlanner');
  const request = text(req.body?.request, 1500);
  if (!request) return fail(res, 400, '请简述本次希望咨询的问题');
  const desiredExpertId = valid(req.body?.desiredExpertId) ? req.body.desiredExpertId : null;
  if (desiredExpertId) {
    const desired = await MedicalExpert.findOne({ _id: desiredExpertId, status: 'active', teamEligible: true,
      serviceModes: type === 'mdt' ? 'mdt' : 'single_consultation',
      [type === 'mdt' ? 'mdtFee' : 'singleConsultationFee']: { $lte: 200 } }).select('linkedStaffId').lean();
    if (!desired?.linkedStaffId || !await Admin.exists({ _id: desired.linkedStaffId, tenantId: req.user.tenantId, staffStatus: 'active' }))
      return fail(res, 400, '指定专家不在可选专家库');
  }
  const existing = await Case.findOne({ orderId: order._id });
  if (existing) return res.json({ success: true, data: { id: existing._id, status: existing.status } });
  let row;
  try {
    row = await Case.create({ tenantId: req.user.tenantId, orderId: order._id, patientId: order.user, type,
      specificationLabel: order.specificationLabel || '',
      managerId: user?.assignedHealthManager, advisorId: user?.assignedFamilyDoctor, plannerId: user?.assignedHealthPlanner,
      status: 'team_assignment',
      clientRequest: request, desiredExpertId, history: [{ action: 'requested', actorId: req.user._id, at: new Date(), note: '' }] });
  } catch (error) {
    if (error.code !== 11000) throw error;
    row = await Case.findOne({ orderId: order._id });
  }
  res.status(201).json({ success: true, data: { id: row._id, status: row.status } });
});

async function consultationSelections(body, patient) {
  const selectedIds = body.linkedDiseaseRecordIds ?? [];
  if (!Array.isArray(selectedIds) || selectedIds.some(value => typeof value !== 'string' || !valid(value)))
    return { error: '请选择有效的专病档案' };
  const diseaseIds = new Set(selectedIds);
  const linkedDiseases = (patient.diseaseRecords || []).filter(record => diseaseIds.has(id(record)))
    .map(record => ({ recordId: record._id, name: record.name }));
  if (linkedDiseases.length !== diseaseIds.size) return { error: '所选专病档案不存在或不属于该客户' };
  const reportIds = materialIds(body.reportIds);
  if (!materialSelectionValid(reportIds)) return { error: '所选检查单或报告编号无效或数量过多' };
  if (reportIds.length && await MedicalReport.countDocuments({ _id: { $in: reportIds }, user: patient._id,
    documentCategory: { $in: materialCategories } }) !== reportIds.length)
    return { error: '所选检查单或报告不属于该客户' };
  return { reportIds, linkedDiseases };
}

async function plannedExpertsValid(ids, count, context) {
  if (ids === undefined) return true;
  if (!Array.isArray(ids) || ids.length > count || !ids.every(value => typeof value === 'string' && valid(value)) || new Set(ids).size !== ids.length) return false;
  if (!ids.length) return true;
  const eligible = await eligibleReferralExperts(context);
  return ids.every(value => eligible.has(value));
}

router.post('/staff', staffAuth, async (req, res) => {
  if (!['healthManager', 'familyDoctor', 'healthPlanner', 'superadmin'].includes(req.staff.role))
    return fail(res, 403, '仅健管专员、健康顾问或健康规划师可发起咨询');
  if (!valid(req.body?.patientId)) return fail(res, 400, '请选择客户');
  const type = req.body?.type;
  if (!['single', 'mdt'].includes(type)) return fail(res, 400, '请选择单次专家咨询或 MDT');
  const request = text(req.body?.request, 1500);
  if (!request) return fail(res, 400, '请填写本次咨询问题');
  const expertCount = type === 'mdt' ? Number(req.body?.expertCount) : 1;
  if (type === 'mdt' && ![2, 3].includes(expertCount)) return fail(res, 400, 'MDT 请选择 2 位或 3 位专家');
  const patient = await User.findOne({ _id: req.body.patientId, tenantId: req.staff.tenantId, isDeleted: { $ne: true } })
    .select('assignedHealthManager assignedFamilyDoctor assignedHealthPlanner diseaseRecords._id diseaseRecords.name');
  if (!patient) return fail(res, 404, '客户不存在或不属于本机构');
  if (req.staff.role !== 'superadmin' && ![patient.assignedHealthManager, patient.assignedFamilyDoctor,
    patient.assignedHealthPlanner].some(staffId => id(staffId) === id(req.staff._id)))
    return fail(res, 403, '只能为本人负责的客户发起咨询');
  const { linkedDiseases, reportIds, error } = await consultationSelections(req.body, patient);
  if (error) return fail(res, 400, error);
  if (!await plannedExpertsValid(req.body.plannedExpertIds, expertCount, { tenantId: req.staff.tenantId, type }))
    return fail(res, 400, '所选专家重复或当前不可接收本次咨询，请重新选择');
  const managerId = patient.assignedHealthManager;
  if (!managerId || !await Admin.exists({ _id: managerId, tenantId: req.staff.tenantId, role: 'healthManager', staffStatus: 'active' }))
    return fail(res, 409, '客户所属健管专员资料异常，请先修正客户归属后发起');
  const advisorId = patient.assignedFamilyDoctor;
  const plannerId = patient.assignedHealthPlanner;
  const row = await Case.create({ tenantId: req.staff.tenantId, patientId: patient._id, type,
    initiationSource: 'staff', initiatedByStaff: req.staff._id,
    specificationLabel: type === 'mdt' ? `${expertCount}位专家` : '', managerId, advisorId, plannerId,
    status: 'intake', intakeHealthInfo:req.body.attachedHealthInfo || undefined, plannedExpertIds: req.body.plannedExpertIds, clientRequest: request, letterDraft: req.body.letterDraft, materialReportIds: reportIds, linkedDiseases,
    history: [{ action: 'staff_requested', actorId: req.staff._id, at: new Date(), note: '' }] });
  res.status(201).json({ success: true, data: { id: row._id, status: row.status } });
});

router.post('/staff/dictation', staffAuth, async (req, res) => {
  const { patientId, caseId, audio } = req.body || {};
  if (!valid(patientId) || (caseId && !valid(caseId))) return fail(res, 400, '客户或咨询编号无效');
  const patient = await User.findOne({ _id: patientId, tenantId: req.staff.tenantId, isDeleted: { $ne: true } })
    .select('assignedHealthManager assignedFamilyDoctor assignedHealthPlanner').lean();
  if (!patient) return fail(res, 404, '客户不存在');
  if (caseId) {
    const row = await Case.findOne({ _id: caseId, tenantId: req.staff.tenantId, patientId, deletedAt: null });
    if (!row || !staffCanRead(row, req.staff)) return fail(res, 403, '无权为本次咨询录入语音');
  } else if (req.staff.role !== 'superadmin' && ![patient.assignedHealthManager, patient.assignedFamilyDoctor, patient.assignedHealthPlanner]
    .some(owner => id(owner) === id(req.staff._id))) return fail(res, 403, '仅可为本人负责的客户录入语音');
  try {
    const speech = require('../utils/groupAudio');
    const recording = speech.validate(audio);
    const transcript = await speech.transcribe(patientId, recording.buffer.toString('base64'), recording.mimeType);
    res.json({ success: true, data: { text: transcript } });
  } catch (error) {
    return fail(res, [400,403,422,503].includes(error.status) ? error.status : 502,
      error.status === 403 ? '客户尚未授权语音转文字' : error.status === 400 ? error.message : '本次语音未能转成文字，可重试或键入');
  }
});

router.get('/staff/material-options/:patientId', staffAuth, async (req, res) => {
  if (!valid(req.params.patientId)) return fail(res, 400, '客户编号无效');
  const patient = await User.findOne({ _id: req.params.patientId, tenantId: req.staff.tenantId, isDeleted: { $ne: true } })
    .select('assignedHealthManager assignedFamilyDoctor assignedHealthPlanner diseaseRecords._id diseaseRecords.name').lean();
  if (!patient) return fail(res, 404, '客户不存在或不属于本机构');
  if (req.staff.role !== 'superadmin' && ![patient.assignedHealthManager, patient.assignedFamilyDoctor, patient.assignedHealthPlanner]
    .some(staffId => id(staffId) === id(req.staff._id))) return fail(res, 403, '只能查看本人负责客户的检查资料');
  const reports = await MedicalReport.find({ user: patient._id,
    documentCategory: { $in: materialCategories } })
    .select('_id title checkDate documentCategory audit_status createdAt').sort({ createdAt: -1 }).lean();
  res.json({ success: true, diseases: patient.diseaseRecords || [], data: reports });
});

router.get('/mine/experts', userAuth, async (req, res) => {
  const type = req.query.type === 'mdt' ? 'mdt' : 'single';
  const rows = await MedicalExpert.find({ status: 'active', teamEligible: true, linkedStaffId: { $ne: null },
    serviceModes: type === 'mdt' ? 'mdt' : 'single_consultation',
    [type === 'mdt' ? 'mdtFee' : 'singleConsultationFee']: { $lte: 200 } })
    .select('_id name title introduction linkedStaffId').sort({ name: 1 }).limit(100).lean();
  const active = await Admin.find({ _id: { $in: rows.map(x => x.linkedStaffId) }, staffStatus: 'active' }).select('_id').lean();
  const activeIds = new Set(active.map(x => id(x)));
  res.json({ success: true, data: rows.filter(x => activeIds.has(id(x.linkedStaffId))).map(({ linkedStaffId, ...expert }) => expert) });
});

router.get('/mine', userAuth, async (req, res) => {
  const rows = await Case.find({ patientId: req.user._id, deletedAt: null }).sort({ createdAt: -1 }).limit(100).lean();
  res.json({ success: true, data: rows.map(row => ({ id: row._id, orderId: row.orderId, type: row.type, status: effectiveStatus(row),
    clientRequest: row.clientRequest, meetingUrl: row.meetingUrl, scheduledAt: row.members[0]?.startAt || null,
    managementPath: row.status === 'completed' ? row.reconciliation : '', followupPlan: row.status === 'completed' ? row.followupPlan : '' })) });
});

router.get('/staff', staffAuth, async (req, res) => {
  const filter = req.staff.role === 'superadmin' ? {} : { $or: [
    { initiatedByStaff: req.staff._id }, { managerId: req.staff._id }, { advisorId: req.staff._id },
    { plannerId: req.staff._id }, { 'members.staffId': req.staff._id },
    ...(req.staff.role === 'healthPlanner' ? [{ status: 'team_assignment', plannerId: null, initiationSource: { $ne: 'staff' } }] : []),
  ] };
  filter.deletedAt = null;
  if (req.query?.patientId) {
    if (!valid(req.query.patientId)) return fail(res, 400, '客户编号无效');
    filter.patientId = req.query.patientId;
  }
  if (req.query?.caseId) {
    if (!valid(req.query.caseId)) return fail(res, 400, '咨询编号无效');
    filter._id = req.query.caseId;
  }
  const rows = await Case.find(filter).sort({ createdAt: -1 }).limit(200).select('+rechecks')
    .populate('patientId', 'name phone').populate('referralId', referralFields)
    .populate('managerId advisorId plannerId', 'name role')
    .populate('confirmedExpertIds plannedExpertIds', 'name title')
    .populate('members.expertId', 'name title').lean();
  res.json({ success: true, data: rows.map(row => ({ ...row, rechecks: visibleChecks(row, req.staff), status: effectiveStatus(row) })) });
});

router.get('/staff/experts', staffAuth, async (req, res) => {
  if (!['healthManager', 'familyDoctor', 'healthPlanner', 'superadmin'].includes(req.staff.role)) return fail(res, 403, '无权查看咨询专家库');
  if (['single','mdt'].includes(req.query.type)) return res.json({ success: true, data: await eligibleExpertRows({ type:req.query.type, tenantId:req.staff.tenantId }) });
  const rows = await MedicalExpert.find({ status: 'active', teamEligible: true, linkedStaffId: { $ne: null } })
    .select('_id name title profileKind organizationName specialty institutionId departmentId linkedStaffId serviceModes singleConsultationFee mdtFee').lean();
  const active = await Admin.find({ _id: { $in: rows.map(x => x.linkedStaffId) }, staffStatus: 'active' }).select('_id').lean();
  const activeIds = new Set(active.map(x => id(x)));
  res.json({ success: true, data: rows.filter(x => activeIds.has(id(x.linkedStaffId))) });
});

router.get('/staff/:id/experts', staffAuth, async (req, res) => {
  const row = valid(req.params.id) && await Case.findById(req.params.id);
  if (!row) return fail(res, 404, '咨询服务不存在');
  if (!['advisorId', 'managerId', 'plannerId'].some(field => assigned(row, req.staff, field)))
    return fail(res, 403, '仅本次负责人员可查看可选专家');
  if (!['intake', 'advisor', 'planner'].includes(effectiveStatus(row))) return fail(res, 409, '当前阶段不能选择专家');
  res.json({ success: true, data: await eligibleExpertRows(row) });
});

// Loading the task list never marks a referral as viewed.
router.get('/staff/:id/referral-detail', staffAuth, async (req, res) => {
  const row = valid(req.params.id) && await Case.findById(req.params.id);
  if (!row || !staffCanRead(row, req.staff)) return fail(res, 403, '无权查看本次转介信');
  const referral = await Referral.findOne({ _id: row.referralId, patientId: row.patientId })
    .select('clinicalLetter reason questionList content urgency contentVersion attachedHealthInfo linkedDiseaseSnapshots linkedDiseaseSnapshot sourceReports').lean();
  if (!referral) return fail(res, 404, '尚未关联转介信');
  res.json({ success: true, data: { ...referral, contentVersion: referral.contentVersion || 0 } });
});

router.post('/staff/:id/referral-viewed', staffAuth, async (req, res) => {
  const row = valid(req.params.id) && await Case.findById(req.params.id);
  if (!row || !row.members.some(member => id(member.staffId) === id(req.staff._id)))
    return fail(res, 403, '仅本次已派发专家本人可记录查看');
  const referral = await Referral.findOne({ _id: row.referralId, patientId: row.patientId }).select('contentVersion').lean();
  if (!referral || id(referral) !== req.body.referralId || (referral.contentVersion || 0) !== req.body.contentVersion)
    return fail(res, 409, '转介资料已更新，请重新打开查看');
  const member = row.members.find(member => id(member.staffId) === id(req.staff._id));
  if (id(member.viewedReferralId) === id(referral) && member.viewedVersion === (referral.contentVersion || 0) && member.viewedAt)
    return res.json({ success: true, data: { viewedAt: member.viewedAt } });
  const viewedAt = new Date();
  const recorded = await Case.updateOne({ _id: row._id, __v: row.__v, referralId: referral._id, 'members.staffId': req.staff._id }, { $set: {
    'members.$.viewedAt': viewedAt, 'members.$.viewedReferralId': referral._id,
    'members.$.viewedVersion': referral.contentVersion || 0,
  }, $inc: { __v: 1 } });
  if (!recorded.modifiedCount) return fail(res, 409, '服务状态已更新，请重新打开转介信');
  res.json({ success: true, data: { viewedAt } });
});

async function initialMaterials(row, fields) {
  const selected = row.materialReportIds?.length ? await MedicalReport.find({ _id: { $in: row.materialReportIds }, user: row.patientId })
    .select(fields).lean() : [];
  const orderIds = selected.filter(report => report.documentCategory === 'prescription_order' && report.sourceOrderId)
    .map(report => report.sourceOrderId);
  const related = orderIds.length ? await MedicalReport.find({ user: row.patientId,
    sourceOrderId: { $in: orderIds }, documentCategory: { $in: ['lab_report', 'exam_report', 'physical_exam'] }, audit_status: 'audited' })
    .select(fields).sort({ createdAt: -1 }).limit(100).lean() : [];
  return { selected, related };
}
const answeredReportIds = row => (row.correspondence || []).flatMap(item => item.answers.flatMap(answer => (answer.reports || []).map(report => report.reportId)));
async function includedReportIds(row) {
  const { related } = await initialMaterials(row, '_id documentCategory sourceOrderId');
  const referral = row.referralId && await Referral.findOne({ _id: row.referralId, patientId: row.patientId })
    .select('attachedHealthInfo.screeningRecords.来源报告编号 clinicalLetter.reports').lean();
  const screeningIds = (referral?.attachedHealthInfo?.screeningRecords || []).map(item => item?.来源报告编号).filter(valid);
  return [...new Set([...(row.materialReportIds || []), ...related, ...(row.rechecks || []).flatMap(item => item.reports.map(r => r.reportId)), ...answeredReportIds(row), ...screeningIds, ...(referral?.clinicalLetter?.reports || []).map(r => r.reportId)].map(id))];
}
const supplementFilter = row => ({ user: row.patientId, documentCategory: { $in: materialCategories } });
router.get('/staff/:id/supplement-options', staffAuth, async (req, res) => {
  const row = valid(req.params.id) && await Case.findById(req.params.id).select('+rechecks');
  if (!row) return fail(res, 404, '咨询服务不存在');
  if (!(row.status === 'completed' ? caseTeam(row, req.staff) : assigned(row, req.staff, 'advisorId'))) return fail(res, 403, '无权为本次咨询选择资料');
  if (!['expert','completed'].includes(row.status)) return fail(res, 409, '当前阶段不能补充资料');
  const reports = await MedicalReport.find({ ...supplementFilter(row), _id: { $nin: await includedReportIds(row) } }).select('title checkDate createdAt audit_status documentCategory')
    .sort({ createdAt: -1 }).lean();
  res.json({ success: true, data: reports });
});

router.get('/staff/:id/materials', staffAuth, async (req, res) => {
  const row = valid(req.params.id) && await Case.findById(req.params.id).select('+rechecks');
  if (!row) return fail(res, 404, '咨询服务不存在');
  if (!staffCanRead(row, req.staff)) return fail(res, 403, '无权查看该服务资料');
  const { selected, related } = await initialMaterials(row, materialFields);
  const linked = row.referralId && await Referral.findOne({ _id: row.referralId, patientId: row.patientId }).select('clinicalLetter.reports').lean();
  const supplementIds = [...visibleChecks(row, req.staff).flatMap(item => item.reports.map(r => r.reportId)), ...answeredReportIds(row), ...(linked?.clinicalLetter?.reports || []).map(report => report.reportId)];
  const supplements = supplementIds.length ? await MedicalReport.find({ user: row.patientId, _id: { $in: supplementIds } })
    .select(materialFields + ' reportItems.name reportItems.value reportItems.unit reportItems.referenceRange reportItems.findings reportItems.diagnosis reportItems.conclusion').lean() : [];
  const sharedIds = new Set([...selected, ...related, ...supplements].map(id));
  const automaticIds = new Set(related.map(id));
  const explicitIds = new Set([...selected, ...supplements].map(id));
  const reportFilter = { user: row.patientId };
  if (!assigned(row, req.staff, 'managerId')) reportFilter._id = { $in: [...sharedIds] };
  const reports = await MedicalReport.find(reportFilter).select(materialFields).sort({ createdAt: -1 }).limit(100).lean();
  const consultation = assigned(row, req.staff, 'advisorId') ? {
    caseId: row._id, patientId: row.patientId, type: row.type,
    intakeHealthInfo: row.intakeHealthInfo, primaryExpertId: row.confirmedExpertIds?.[0] || row.plannedExpertIds?.[0] || row.desiredExpertId, clientRequest: row.clientRequest, letterDraft: row.letterDraft, materialSummary: row.materialSummary, linkedDiseases: row.linkedDiseases,
    referralPurpose: row.referralPurpose, referralQuestions: row.referralQuestions, referralContext: row.referralContext,
  } : undefined;
  const visible = new Map([...reports, ...selected, ...related, ...supplements].map(report => [id(report), report]));
  res.json({ success: true, consultation, data: [...visible.values()].map(report => {
    const urls = report.fileUrls?.length ? report.fileUrls : (report.fileUrl ? [report.fileUrl] : []);
    const keys = report.ossKeys?.length ? report.ossKeys : (report.ossKey ? [report.ossKey] : []);
    const { fileUrl, fileUrls, ossKey, ossKeys, ...details } = report;
    return { ...details, shared: sharedIds.has(id(report)), automaticallyIncluded: automaticIds.has(id(report)) && !explicitIds.has(id(report)),
      previewUrls: sharedIds.has(id(report)) ? reportPreviewUrls(report) : [],
      files: sharedIds.has(id(report)) ? urls.map((url, index) => signStoredUrl(url, keys[index] || '')) : [] };
  }) });
});

router.get('/staff/:id/referrals', staffAuth, async (req, res) => {
  const row = valid(req.params.id) && await Case.findById(req.params.id);
  if (!row) return fail(res, 404, '咨询服务不存在');
  if (!assigned(row, req.staff, 'advisorId')) return fail(res, 403, '仅负责健康顾问可选择转介');
  if (!['intake', 'advisor', 'planner'].includes(effectiveStatus(row))) return fail(res, 409, '当前阶段不能关联转介');
  const eligibleIds = await eligibleReferralExperts(row);
  const referrals = await Referral.find(availableReferral(row)).select(referralFields).sort({ createdAt: -1 }).limit(100).lean();
  res.json({ success: true, data: referrals.filter(item =>
    (!item.expertConsultationCaseId || id(item.expertConsultationCaseId) === id(row._id)) && eligibleIds.has(id(item.medicalExpertId))) });
});

const canEditCase = (row, staff) => assigned(row, staff, 'managerId') || assigned(row, staff, 'advisorId')
  || (row.initiationSource === 'staff' && id(row.initiatedByStaff) === id(staff._id));
const beforeDispatch = row => ['team_assignment', 'intake', 'advisor', 'planner'].includes(row.status) && !row.members?.length;

router.post('/staff/:id/delete', staffAuth, async (req, res) => {
  const row = valid(req.params.id) && await Case.findById(req.params.id);
  if (!row || row.deletedAt) return fail(res, 404, '咨询事项已删除或不存在');
  if (!canEditCase(row, req.staff)) return fail(res, 403, '仅发起人、负责健管专员或健康顾问可删除咨询');
  if (row.orderId || row.initiationSource !== 'staff' || !beforeDispatch(row)) return fail(res, 409, '仅可删除尚未推送专家的医护端自建咨询');
  if (req.body.expectedVersion !== row.__v) return fail(res, 409, '事项已有更新，请刷新核对后删除');
  row.status = 'cancelled';
  row.deletedAt = new Date();
  event(row, 'staff_deleted', req.staff._id);
  await row.save();
  res.json({ success: true });
});

router.post('/staff/:id/edit', staffAuth, async (req, res) => {
  const row = valid(req.params.id) && await Case.findById(req.params.id);
  if (!row) return fail(res, 404, '咨询服务不存在');
  if (!canEditCase(row, req.staff)) return fail(res, 403, '仅发起人、负责健管专员或健康顾问可修改咨询需求');
  if (!['team_assignment', 'intake', 'advisor', 'planner'].includes(row.status)) return fail(res, 409, '专家已派发，不能直接修改客户需求');
  const request = text(req.body?.request, 1500);
  if (!request) return fail(res, 400, '请填写本次咨询问题');
  const editDetails = req.body.type !== undefined;
  if (editDetails) {
    if (row.orderId || row.referralId || row.initiationSource !== 'staff' || !beforeDispatch(row)) return fail(res, 409, '当前阶段仅支持修改需求');
    if (req.body.expectedVersion !== row.__v) return fail(res, 409, '事项已有更新，请刷新后重试');
    if (!['single','mdt'].includes(req.body.type) || (req.body.type === 'mdt' && ![2,3].includes(Number(req.body.expertCount)))) return fail(res, 400, '咨询类型或专家人数无效');
    const patient = await User.findOne({ _id: row.patientId, tenantId: row.tenantId, isDeleted: { $ne: true } }).select('diseaseRecords._id diseaseRecords.name');
    if (!patient) return fail(res, 404, '客户不存在');
    const selections = await consultationSelections(req.body, patient);
    if (selections.error) return fail(res, 400, selections.error);
    if (!await plannedExpertsValid(req.body.plannedExpertIds, req.body.type === 'mdt' ? Number(req.body.expertCount) : 1, { tenantId: row.tenantId, type: req.body.type }))
      return fail(res, 400, '所选专家重复或当前不可接收本次咨询，请重新选择');
    if (req.body.plannedExpertIds !== undefined) row.plannedExpertIds = req.body.plannedExpertIds;
    if (req.body.letterDraft !== undefined) row.letterDraft = req.body.letterDraft;
    row.type = req.body.type;
    row.specificationLabel = row.type === 'mdt' ? Number(req.body.expertCount) + '位专家' : '';
    row.linkedDiseases = selections.linkedDiseases;
    row.materialReportIds = selections.reportIds;
  }
  if (editDetails || request !== row.clientRequest) {
    event(row, 'request_updated', req.staff._id, `原需求：${text(row.clientRequest, 220)}；新需求：${text(request, 220)}`);
    row.clientRequest = request;
    if (['advisor', 'planner'].includes(row.status)) {
      row.confirmedExpertIds = []; row.expertsConfirmedAt = null; row.status = 'advisor';
    }
    await row.save();
  }
  res.json({ success: true, data: row });
});

router.post('/staff/:id/team', staffAuth, async (req, res) => {
  const row = valid(req.params.id) && await Case.findById(req.params.id);
  if (!row) return fail(res, 404, '咨询服务不存在');
  if (req.staff.role !== 'superadmin' && id(row.plannerId) !== id(req.staff._id)
    && !(req.staff.role === 'healthPlanner' && !row.plannerId)) return fail(res, 403, '仅负责人可分配服务团队');
  if (row.status !== 'team_assignment') return fail(res, 409, '当前阶段不能分配团队');
  if (row.initiationSource === 'staff') return fail(res, 409, '医护端发起由客户所属健管专员直接承接，无需首次派单');
  const candidateId = req.body?.managerId || row.managerId;
  if (!valid(candidateId) || !await Admin.exists({ _id: candidateId, tenantId: row.tenantId, role: 'healthManager', staffStatus: 'active' }))
    return fail(res, 400, '请选择有效的健管专员');
  row.managerId = candidateId;
  const patient = await User.findById(row.patientId).select('assignedFamilyDoctor');
  row.advisorId = patient?.assignedFamilyDoctor || row.advisorId;
  if (!row.plannerId) row.plannerId = req.staff._id;
  row.status = 'intake'; event(row, 'team_assigned', req.staff._id);
  await row.save(); res.json({ success: true, data: row });
});

router.post('/staff/:id/intake', staffAuth, async (req, res) => {
  const row = valid(req.params.id) && await Case.findById(req.params.id);
  if (!row) return fail(res, 404, '咨询服务不存在');
  if (!assigned(row, req.staff, 'managerId')) return fail(res, 403, '仅负责健管专员可整理资料');
  if (effectiveStatus(row) !== 'intake') return fail(res, 409, '当前阶段不能提交资料');
  const patient = await User.findById(row.patientId).select('assignedFamilyDoctor');
  const advisorId = patient?.assignedFamilyDoctor || row.advisorId;
  if (!advisorId || !await Admin.exists({ _id: advisorId, tenantId: row.tenantId, role: 'familyDoctor', staffStatus: 'active' }))
    return fail(res, 409, '请先在客户档案确认有效的所属健康顾问，再提交资料');
  row.advisorId = advisorId;
  const summary = text(req.body?.summary);
  if (!summary) return fail(res, 400, '请填写已核实的资料摘要和待补资料');
  const reportIds = req.body?.reportIds === undefined ? row.materialReportIds.map(id) : materialIds(req.body.reportIds);
  if (!materialSelectionValid(reportIds)) return fail(res, 400, '关联报告编号无效或数量过多');
  if (reportIds.length && await MedicalReport.countDocuments({ _id: { $in: reportIds }, user: row.patientId }) !== reportIds.length)
    return fail(res, 400, '所选报告不属于该客户');
  row.materialSummary = summary;
  row.materialReportIds = reportIds;
  row.status = 'advisor'; event(row, 'intake_submitted', req.staff._id);
  await row.save(); res.json({ success: true, data: row });
});

router.post('/staff/:id/referral', staffAuth, async (req, res) => {
  const row = valid(req.params.id) && await Case.findById(req.params.id);
  if (!row) return fail(res, 404, '咨询服务不存在');
  if (!assigned(row, req.staff, 'advisorId')) return fail(res, 403, '仅负责健康顾问可关联转介信');
  if (!(req.body.submitToManager ? ['intake', 'advisor', 'planner'] : ['intake', 'advisor', 'planner']).includes(effectiveStatus(row))) return fail(res, 409, '专家派发后不能更换转介信');
  if (!valid(req.body?.referralId)) return fail(res, 400, '请先在客户档案中发起转介，再选择该转介记录');
  if (!req.body.submitToManager && id(row.referralId) === id(req.body.referralId)) return res.json({ success: true, data: row });
  const eligibleIds = await eligibleReferralExperts(row);
  const candidate = await Referral.findOne({ _id: req.body.referralId, ...availableReferral(row), expertConsultationCaseId: { $in:[null,row._id] } }).lean();
  if (!candidate) return fail(res, 409, '转介记录不存在、已结束、已关联其他咨询或不属于本次客户与健康顾问');
  if (!eligibleIds.has(id(candidate.medicalExpertId))) return fail(res, 409, '转介所选专家尚未开通本咨询类型、有效医护账号或符合报价，不能派发');
  let submittedIds = [];
  if (req.body.submitToManager) {
    if (req.body.materialsReviewed !== true) return fail(res, 400, '请确认已审核本次转介资料与会诊诉求');
    if (candidate.status !== 'pending') return fail(res, 409, '该转介已被接收，请先协调原转介，不可重复安排');
    if (!candidate.reason?.trim() || !candidate.questionList?.trim()) return fail(res, 400, '请补齐转介原因和需要解决的问题');
    if (!await Admin.exists({ _id:row.managerId, tenantId:row.tenantId, role:'healthManager', staffStatus:'active' })) return fail(res,409,'本次健管专员无效，请先确认客户负责人');
    submittedIds = Array.isArray(req.body.expertIds) && req.body.expertIds.length ? req.body.expertIds.map(id) : [id(candidate.medicalExpertId)];
    const count = row.type === 'mdt' ? Number(/^([2-8])位专家/.exec(row.specificationLabel || '')?.[1] || 2) : 1;
    if (submittedIds.length !== count || new Set(submittedIds).size !== count || submittedIds.some(x => !eligibleIds.has(x)) || !submittedIds.includes(id(candidate.medicalExpertId)) || (row.desiredExpertId && !submittedIds.includes(id(row.desiredExpertId)))) return fail(res,400,'请确认本次所需专家名单，包含转介信及客户指定的专家');
    const issue = await require('../utils/consultationMaterialGate')(row,candidate);
    if (issue) return fail(res,409,issue);
  }
  const referral = await Referral.findOneAndUpdate({ _id: req.body.referralId, ...availableReferral(row), ...(req.body.submitToManager ? {status:'pending'} : {}), expertConsultationCaseId: { $in:[null,row._id] } },
    { $set: { expertConsultationCaseId: row._id } }, { new: true });
  if (!referral) return fail(res, 409, '转介记录不存在、已结束、已关联其他咨询或不属于本次客户与健康顾问');
  const previousReferralId = row.referralId;
  row.referralId = referral._id;
  row.referralPreparedAt = new Date(); row.status = 'advisor';
  row.confirmedExpertIds = submittedIds; row.expertsConfirmedAt = req.body.submitToManager ? new Date() : null;
  if (req.body.submitToManager) { row.status='planner'; event(row,'advisor_submitted_to_manager',req.staff._id,'资料已审核，交专员协调预约'); }
  event(row, previousReferralId ? 'referral_replaced' : 'referral_prepared', req.staff._id);
  try { await row.save(); }
  catch (error) { await Referral.updateOne({ _id: referral._id, expertConsultationCaseId: row._id }, { $set: { expertConsultationCaseId: candidate.expertConsultationCaseId || null } }); throw error; }
  if (previousReferralId && id(previousReferralId) !== id(referral._id)) {
    await Referral.updateOne({ _id: previousReferralId, expertConsultationCaseId: row._id }, { $set: { expertConsultationCaseId: null } });
    const previous = await Referral.findById(previousReferralId);
    if (previous) await require('../utils/referralAssessmentWorkflow').createReferralWorkbenchTask(previous);
  }
  await require('../models/FollowUp').updateMany({ sourceType: 'professional_assessment', sourceId: referral._id,
    workflowKey: 'professional_assessment:professional_review', status: { $in: ['planned', 'in_progress', 'missed'] } },
  { $set: { status: 'cancelled', cancelReason: '已转入专家咨询服务处理' } });
  res.json({ success: true, data: row });
});

router.post('/staff/:id/confirm-experts', staffAuth, async (req, res) => {
  const row = valid(req.params.id) && await Case.findById(req.params.id);
  if (!row) return fail(res, 404, '咨询服务不存在');
  if (!assigned(row, req.staff, 'advisorId')) return fail(res, 403, '仅负责健康顾问可确认专家');
  if (!['advisor', 'planner'].includes(row.status)) return fail(res, 409, '当前阶段不能确认专家');
  const ids = Array.isArray(req.body?.expertIds) ? req.body.expertIds.map(id) : [];
  const count = row.type === 'mdt' ? Number(/^([2-8])位专家/.exec(row.specificationLabel || '')?.[1] || 2) : 1;
  if (ids.length !== count || new Set(ids).size !== count || ids.some(x => !valid(x))) return fail(res, 400, '请按咨询人数选择不同的专家');
  const eligible = await eligibleReferralExperts(row);
  if (ids.some(x => !eligible.has(x))) return fail(res, 409, '部分专家不符合本次服务类型、账号或报价要求');
  if (row.desiredExpertId && !ids.includes(id(row.desiredExpertId))) return fail(res, 409, '须包含客户指定的专家');
  if (row.referralId) {
    const referral = await Referral.findOne({ _id: row.referralId, ...availableReferral(row) });
    if (!referral || (referral.medicalExpertId && !ids.includes(id(referral.medicalExpertId)))) return fail(res, 409, '请核实转介信，并包含转介信所选专家');
  } else if (!row.referralPurpose || !row.referralQuestions) return fail(res, 409, '请先关联转介信');
  row.confirmedExpertIds = ids; row.expertsConfirmedAt = new Date(); row.expertChangeReason = '';
  row.status = 'planner'; event(row, 'advisor_confirmed_experts', req.staff._id);
  await row.save(); res.json({ success: true, data: row });
});

router.post('/staff/:id/request-expert-change', staffAuth, async (req, res) => {
  const row = valid(req.params.id) && await Case.findById(req.params.id);
  if (!row) return fail(res, 404, '咨询服务不存在');
  if (!assigned(row, req.staff, 'managerId')) return fail(res, 403, '仅负责健管专员可反馈预约问题');
  if (row.status !== 'planner') return fail(res, 409, '仅预约前可申请调整专家');
  const reason = text(req.body?.reason, 1000);
  if (!reason) return fail(res, 400, '请填写调整原因及建议');
  row.expertChangeReason = reason; row.confirmedExpertIds = []; row.expertsConfirmedAt = null;
  row.status = 'advisor'; event(row, 'expert_change_requested', req.staff._id, reason);
  await row.save(); res.json({ success: true, data: row });
});

router.post('/staff/:id/assign', staffAuth, async (req, res) => {
  const row = valid(req.params.id) && await Case.findById(req.params.id);
  if (!row) return fail(res, 404, '咨询服务不存在');
  const unscheduled = req.body.withoutSchedule === true;
  const direct = req.body.directConfirmed === true || (unscheduled && req.body.materialsReviewed === true);
  if (direct) {
    if (!assigned(row, req.staff, 'advisorId')) return fail(res, 403, '仅负责健康顾问可直接确认预约');
    if (!['intake', 'advisor', 'planner'].includes(effectiveStatus(row))) return fail(res, 409, '当前阶段不能重复预约或推送');
    if (req.body.materialsReviewed !== true || (!unscheduled && req.body.partiesConfirmed !== true)) return fail(res, 400, '请确认已审核资料，并已与客户及专家确认具体时间');
    if (!Array.isArray(req.body.members) || req.body.members.some(x => !x || !valid(x.expertId))) return fail(res, 400, '请选择有效的专家和时间');
    row.confirmedExpertIds = req.body.members.map(x => x.expertId);
    row.expertsConfirmedAt = new Date();
  } else {
    if (!assigned(row, req.staff, 'managerId')) return fail(res, 403, '仅负责健管专员可安排预约并推送转介信');
    if (row.status !== 'planner') return fail(res, 409, '当前阶段不能派发转介信');
    if (!row.expertsConfirmedAt || !row.confirmedExpertIds?.length) return fail(res, 409, '请先由健康顾问确认专家名单');
  }
  if (row.referralId) {
    const referral = await Referral.findOne({ _id: row.referralId, ...availableReferral(row) });
    if (!referral) return fail(res, 409, '关联转介已结束或变更，请由健康顾问核对');
    if (direct && (!referral.reason?.trim() || !referral.questionList?.trim())) return fail(res, 400, '请补齐转介原因和需要解决的问题');
    if (referral.medicalExpertId && !req.body?.members?.some(member => id(member.expertId) === id(referral.medicalExpertId)))
      return fail(res, 409, '派发专家须包含现有转介信所选专家');
  } else if (!row.referralPurpose || !row.referralQuestions) {
    return fail(res, 409, '请先关联客户已有转介信');
  }
  const order = row.initiationSource === 'staff' ? null : await Order.findById(row.orderId);
  if (row.initiationSource !== 'staff' && !activeOrder(order)) return fail(res, 409, '订单已进入退款或取消流程，不能派单');
  const choices = Array.isArray(req.body?.members) ? req.body.members : [];
  if (choices.some(member => !member || !valid(member.expertId))) return fail(res, 400, '请选择有效的专家');
  if (choices.length !== row.confirmedExpertIds.length || choices.some(x => !row.confirmedExpertIds.some(confirmed => id(confirmed) === id(x.expertId))))
    return fail(res, 409, '只能预约健康顾问已确认的专家，需要更换时请退回顾问确认');
  const requestedExpertCount = row.type === 'mdt' ? Number(/^([2-8])位专家/.exec(row.specificationLabel || order?.specificationLabel || '')?.[1] || 2) : 1;
  if (choices.length !== requestedExpertCount)
    return fail(res, 400, '请按咨询类型选择专家人数');
  if ((!unscheduled && choices.some(x => !valid(x.slotId))) || new Set(choices.map(x => id(x.expertId))).size !== choices.length)
    return fail(res, 400, '专家或空档时间重复、无效');
  const experts = await MedicalExpert.find({ _id: { $in: choices.map(x => x.expertId) }, status: 'active', teamEligible: true, linkedStaffId: { $ne: null },
    [row.type === 'mdt' ? 'mdtFee' : 'singleConsultationFee']: { $lte: 200 } }).lean();
  if (experts.length !== choices.length) return fail(res, 409, '部分专家不在可派发专家库');
  const activeStaffIds = await Admin.find({ _id: { $in: experts.map(x => x.linkedStaffId) }, staffStatus: 'active' }).select('_id').lean();
  if (activeStaffIds.length !== choices.length) return fail(res, 409, '部分专家医护端账号未启用');
  if (row.desiredExpertId && !choices.some(x => id(x.expertId) === id(row.desiredExpertId))) return fail(res, 409, '客户指定的专家未包含在安排中，请先与客户确认变更');
  const expertMap = new Map(experts.map(x => [id(x._id), x]));
  const selected = [];
  for (const choice of choices) {
    const expert = expertMap.get(id(choice.expertId));
    if (!expert?.serviceModes?.includes(row.type === 'mdt' ? 'mdt' : 'single_consultation')) return fail(res, 409, '专家未开通该咨询服务');
    if (unscheduled) {
      selected.push({ expertId: expert._id, staffId: expert.linkedStaffId });
      continue;
    }
    const slot = await StaffAvailability.findOne({ _id: choice.slotId, staffId: expert.linkedStaffId, status: 'available' }).lean();
    if (!slot || slot.startAt < new Date() || slot.endAt - slot.startAt < 15 * 60000 || slot.endAt - slot.startAt > 30 * 60000) return fail(res, 409, '专家空档不存在或时长不适合本次咨询');
    selected.push({ expertId: expert._id, staffId: expert.linkedStaffId, slotId: slot._id, startAt: slot.startAt, endAt: slot.endAt });
  }
  if (!unscheduled) selected.sort((a, b) => a.startAt - b.startAt);
  if (!unscheduled && row.type === 'mdt' && selected.some((item, index) => index && item.startAt < selected[index - 1].endAt))
    return fail(res, 409, 'MDT 专家时段须依次安排，不能重叠');
  if (!unscheduled && row.type === 'mdt') {
    const advisorSlot = valid(req.body?.advisorSlotId) && await StaffAvailability.findOne({ _id: req.body.advisorSlotId, staffId: row.advisorId, status: 'available' }).lean();
    const start = new Date(Math.min(...selected.map(x => +x.startAt))), end = new Date(Math.max(...selected.map(x => +x.endAt)));
    if (!advisorSlot || advisorSlot.startAt > start || advisorSlot.endAt < end) return fail(res, 409, 'MDT 须安排健康顾问覆盖全部专家时段');
    row.advisorSlotId = advisorSlot._id;
  } else if (!unscheduled && !direct) {
    const managerSlot = valid(req.body?.managerSlotId) && await StaffAvailability.findOne({ _id: req.body.managerSlotId, staffId: row.managerId, status: 'available' }).lean();
    if (!managerSlot || managerSlot.startAt > selected[0].startAt || managerSlot.endAt < selected[0].endAt)
      return fail(res, 409, '单次咨询须安排健管专员覆盖专家时段');
    row.managerSlotId = managerSlot._id;
  }
  const meetingUrl = text(req.body?.meetingUrl, 500);
  if (meetingUrl && !/^https:\/\/[^\s]+$/i.test(meetingUrl)) return fail(res, 400, '会议链接须为有效的 HTTPS 地址');
  const materialIssue = await require('../utils/consultationMaterialGate')(row, row.referralId ? await Referral.findById(row.referralId) : null);
  if (materialIssue) return fail(res,409,materialIssue);
  const reserved = [];
  let caseSaved = false;
  try {
    for (const slotId of unscheduled ? [] : [...selected.map(x => x.slotId), ...(row.advisorSlotId ? [row.advisorSlotId] : []), ...(row.managerSlotId ? [row.managerSlotId] : [])]) {
      const updated = await StaffAvailability.findOneAndUpdate({ _id: slotId, status: 'available' }, { $set: { status: 'booked', bookingId: row._id, source: 'consultation', updatedBy: req.staff._id } });
      if (!updated) throw new Error('预约时段已被占用');
      reserved.push(slotId);
    }
    row.members = selected.map(member => ({ ...member, dispatchedAt: new Date(), reminderStatus: 'queued' })); row.meetingUrl = meetingUrl;
    row.status = 'expert'; event(row, direct ? 'advisor_direct_dispatch' : 'experts_dispatched', req.staff._id);
    await row.save();
    caseSaved = true;
    if (order) {
      order.tradeStatus = 'fulfilling';
      if (!unscheduled) { order.status = 'scheduled'; order.scheduledAt = selected[0].startAt; }
      order.currentStage = 'expert'; order.currentAssignee = selected[0].staffId;
      order.supervisorId = row.plannerId; order.supervisionStatus = 'in_progress';
      await order.save();
    }
  } catch (error) {
    if (caseSaved) return fail(res, 503, '专家已派发，订单同步暂未完成，请联系管理员处理');
    if (reserved.length) await StaffAvailability.updateMany({ _id: { $in: reserved }, bookingId: row._id }, { $set: { status: 'available', bookingId: null, source: 'self' } });
    return fail(res, 409, error.message || '预约失败，请刷新排班');
  }
  res.json({ success: true, data: row });
});

router.post('/staff/:id/meeting', staffAuth, async (req, res) => {
  const row = valid(req.params.id) && await Case.findById(req.params.id);
  if (!row) return fail(res, 404, '咨询服务不存在');
  if (!assigned(row, req.staff, 'managerId')) return fail(res, 403, '仅负责健管专员可维护会议链接');
  if (row.followupReviewedAt) return fail(res, 409, '随访已审核，正在发布或已发布，不能再修改专家意见');
  if (!['expert', 'reconcile'].includes(row.status)) return fail(res, 409, '当前阶段不能更新会议链接');
  const meetingUrl = text(req.body?.meetingUrl, 500);
  if (!/^https:\/\/[^\s]+$/i.test(meetingUrl)) return fail(res, 400, '会议链接须为有效的 HTTPS 地址');
  row.meetingUrl = meetingUrl; event(row, 'meeting_link_updated', req.staff._id);
  await row.save(); res.json({ success: true, data: row });
});

const attachmentRules = require('../utils/consultationAttachments');
const multer = require('multer');
const attachmentUpload = multer({ storage: multer.memoryStorage(), limits: { files: 1, fileSize: 10 * 1024 * 1024, fields: 0 } }).single('file');

router.post('/staff/:id/attachments', staffAuth, async (req, res) => {
  const row = valid(req.params.id) && await Case.findById(req.params.id);
  if (!row || !(row.status === 'completed' ? caseTeam(row, req.staff) : assigned(row, req.staff, 'advisorId'))) return fail(res, 403, '无权上传本次咨询附件');
  try { await new Promise((resolve, reject) => attachmentUpload(req, res, err => err ? reject(err) : resolve())); }
  catch { return fail(res, 400, '请上传单个10 MB以内的文件'); }
  const mime = req.file && attachmentRules.fileType(req.file.buffer);
  if (!mime) return fail(res, 400, '附件须为 PDF、PNG、JPEG、GIF 或 WebP');
  const { key } = await require('../utils/oss').uploadBuffer(req.file.buffer, mime, 'consultations/' + row._id);
  res.json({ success: true, data: { key } });
});

router.get('/staff/:id/attachments/:filename', staffAuth, async (req, res) => {
  const row = valid(req.params.id) && await Case.findById(req.params.id).select('+rechecks');
  if (!row || !staffCanRead(row, req.staff)) return fail(res, 403, '无权查看本次转介附件');
  if (!attachmentRules.filename.test(req.params.filename)) return fail(res, 404, '附件不存在');
  const key = 'consultations/' + row._id + '/' + req.params.filename;
  const inReply = row.correspondence.some(q => q.answers.some(answer => answer.attachments?.some(f => f.key === key)));
  if (!inReply && !visibleChecks(row, req.staff).some(item => item.attachments.some(f => f.key === key)) && !(row.referralId && await Referral.exists({ _id: row.referralId, patientId: row.patientId, 'clinicalLetter.attachments.key': key })))
    return fail(res, 404, '本次转介未共享此附件');
  const object = await require('../utils/oss').getObjectStream(key);
  const ext = req.params.filename.split('.').pop();
  res.set({ 'Content-Type': ext === 'pdf' ? 'application/pdf' : 'image/' + (ext === 'jpg' ? 'jpeg' : ext),
    'Content-Disposition': 'inline', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
  object.stream.on('error', () => res.destroy());
  object.stream.pipe(res);
});

router.post('/staff/:id/annual-cycle', staffAuth, async (req, res) => {
  const row = valid(req.params.id) && await Case.findOne({ _id:req.params.id, deletedAt:null });
  if (!row || !caseTeam(row, req.staff)) return fail(res, 403, '仅本次负责团队可设置年度会诊');
  if (row.type !== 'single' || !['reconcile','final_review','completed'].includes(row.status)) return fail(res, 409, '请在单专家会诊审核或完成后设置');
  const cycle = row.annualCycle;
  if (!cycle) {
    const expires = String(req.body?.expires || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expires) || !Number.isFinite(Date.parse(expires)) || new Date(expires).toISOString().slice(0,10) !== expires)
      return fail(res, 400, '请确认合同服务到期日');
    row.annualCycle = { number:1, expires, nextCaseId:new mongoose.Types.ObjectId() };
    if (row.status === 'completed') row.annualCycle.nextDate = require('../utils/consultationCadence').nextDate(row.followupReviewedAt || row.updatedAt, 1);
    await row.save();
  } else if (req.body?.start === true) {
    if (row.status !== 'completed' || !cycle.nextDate || !cycle.nextCaseId) return fail(res, 409, '尚无下次会诊计划');
    if (cycle.nextDate > cycle.expires && !req.body.confirmExpiry) return fail(res, 409, '计划超出服务有效期，请核实后确认');
    const patient = await User.findOne({ _id:row.patientId, tenantId:row.tenantId, isDeleted:{ $ne:true } }).select('assignedHealthManager assignedFamilyDoctor assignedHealthPlanner');
    if (!patient?.assignedHealthManager || !patient.assignedFamilyDoctor) return fail(res, 409, '请先核对客户当前负责团队');
    if (req.staff.role !== 'superadmin' && ![patient.assignedHealthManager, patient.assignedFamilyDoctor].some(s => id(s) === id(req.staff)))
      return fail(res, 403, '请由客户当前负责团队发起');
    await Case.updateOne({ _id:cycle.nextCaseId }, { $setOnInsert:{ tenantId:row.tenantId, patientId:row.patientId, type:'single',
      initiationSource:'staff', initiatedByStaff:req.staff._id, managerId:patient.assignedHealthManager, advisorId:patient.assignedFamilyDoctor,
      plannerId:patient.assignedHealthPlanner, status:'intake', linkedDiseases:row.linkedDiseases,
      clientRequest:'年度专家会诊第' + (cycle.number + 1) + '次', plannedExpertIds:row.members.map(m => m.expertId).slice(0,1),
      annualCycle:{ number:cycle.number+1, expires:cycle.expires, nextCaseId:new mongoose.Types.ObjectId() } } }, { upsert:true });
    if (!cycle.startedAt) { cycle.startedAt = new Date(); await row.save(); }
  }
  res.json({ success:true });
});

router.post('/staff/:id/recheck', staffAuth, async (req, res) => {
  const row = valid(req.params.id) && await Case.findOne({ _id:req.params.id, deletedAt:null }).select('+rechecks');
  if (!row || !staffCanRead(row, req.staff)) return fail(res, 403, '无权查看本次会诊');
  if (row.status !== 'completed') return fail(res, 409, '请在正式会诊完成后提交复查');
  const body = req.body || {};
  if (body.roundId) {
    const round = row.rechecks?.id(body.roundId);
    if (!round) return fail(res, 404, '复查记录不存在');
    if (body.acknowledge) {
      if (id(round.senderId) !== id(req.staff) || !round.repliedAt) return fail(res, 403, '仅提交人可确认收到回复');
      round.acknowledgedAt ||= new Date();
    } else {
      if (id(round.expertStaffId) !== id(req.staff)) return fail(res, 403, '仅接收专家可回复');
      if (round.repliedAt) return fail(res, 409, '本次复查已回复');
      if (!text(body.reply)) return fail(res, 400, '请填写复查意见');
      round.reply = text(body.reply); round.repliedAt = new Date();
    }
  } else {
    if (!caseTeam(row, req.staff)) return fail(res, 403, '仅本次负责团队可提交复查');
    if (!row.members.some(m => m.repliedAt && id(m.staffId) === body.expertStaffId)) return fail(res, 400, '请选择原会诊专家');
    const ids = materialIds(body.reportIds), files = body.attachments || [];
    if (!materialSelectionValid(ids) || !attachmentRules.validAttachments(files, row._id) || !(ids.length || files.length))
      return fail(res, 400, '请选择有效的报告或附件');
    const included = new Set(await includedReportIds(row));
    if (ids.some(x => included.has(x)) || files.some(f => row.rechecks?.some(r => r.attachments.some(a => a.key === f.key))))
      return fail(res, 409, '资料已发出，请刷新');
    const reports = await MedicalReport.find({ ...supplementFilter(row), _id:{ $in:ids }, audit_status:'audited' }).select('title checkDate').lean();
    if (reports.length !== ids.length) return fail(res, 400, '请选择该会员已审核的报告');
    row.rechecks ||= [];
    row.rechecks.push({ expertStaffId:body.expertStaffId, senderId:req.staff._id, sentAt:new Date(), attachments:files,
      reports:reports.map(r => ({ reportId:r._id, title:r.title, checkDate:r.checkDate })), note:text(body.note) });
  }
  await row.save(); res.json({ success:true });
});

// Append-only correspondence belongs to the case and is displayed in the patient's linked referral archive.
router.post('/staff/:id/correspondence', staffAuth, async (req, res) => {
  const row = valid(req.params.id) && await Case.findById(req.params.id);
  if (!row) return fail(res, 404, '咨询服务不存在');
  const revising = req.body?.reviseQuestionId;
  if (row.followupReviewedAt || (row.status !== 'expert' && !(revising && row.status === 'reconcile')))
    return fail(res, 409, '当前阶段不能发起或回复补充资料要求');
  const content = text(req.body?.content);
  const requestId = req.body?.requestId;
  if (revising) {
    const item = valid(revising) && row.correspondence.id(revising);
    const member = row.members.find(m => id(m.staffId) === id(req.staff._id));
    if (!item || !member || id(item.expertStaffId) !== id(req.staff._id)) return fail(res, 403, '只能修改本人发送的补件要求');
    if (item.supersededBy || req.body.expectedVersion !== row.__v) return fail(res, 409, '咨询内容已更新，请刷新后核对');
    if (!content) return fail(res, 400, '请填写补件要求');
    const revised = row.correspondence.create({ expertStaffId: req.staff._id, expertName: item.expertName, question: content,
      requestedAt: new Date(), replacesId: item._id, answers: [] });
    item.supersededBy = revised._id;
    row.correspondence.push(revised);
    if (member.repliedAt) {
      row.lastExpertResendAt = revised.requestedAt;
      returnExpertReply(member, '专家修改补件要求，待补件后更新正式意见', req.staff._id);
    }
    row.status = 'expert'; row.followupDraft = null;
    event(row, 'expert_supplement_resent', req.staff._id);
  } else if (requestId) {
    if (!valid(requestId)) return fail(res, 400, '补充资料要求编号无效');
    if (!assigned(row, req.staff, 'advisorId')) return fail(res, 403, '仅负责健康顾问可回复');
    const item = row.correspondence.id(requestId);
    if (!item) return fail(res, 404, '补充资料要求不存在');
    if (item.supersededBy) return fail(res, 409, '专家已重发此要求，请刷新后回复最新版');
    const answerId = req.body.answerId;
    const previous = answerId && valid(answerId) && item.answers.id(answerId);
    if (answerId && !previous) return fail(res, 404, '该补件回复不存在');
    if (previous && row.members.some(member => id(member.staffId) === id(item.expertStaffId) && member.repliedAt))
      return fail(res, 409, '专家已提交正式意见，不能修改此前的补件回复');
    if (previous && req.body.expectedRevision !== previous.revisions.length)
      return fail(res, 409, '这条补件已被修改，请刷新后查看最新版本');
    const rawIds = req.body.reportIds ?? [];
    const ids = materialIds(rawIds);
    if (!Array.isArray(rawIds) || !rawIds.every(value => typeof value === 'string') || !materialSelectionValid(ids)) return fail(res, 400, '每次最多可选择30份有效资料');
    const attachments = req.body.attachments ?? [];
    if (!attachmentRules.validAttachments(attachments, row._id)) return fail(res, 400, '附件无效或不属于当前咨询');
    if (!content && !ids.length && !attachments.length) return fail(res, 400, '请选择资料、添加附件或填写补充说明');
    if (ids.length) {
      const included = new Set(await includedReportIds(row));
      const retained = new Set((previous?.reports || []).map(r => id(r.reportId)));
      if (ids.some(value => included.has(value.toLowerCase()) && !retained.has(value.toLowerCase()))) return fail(res, 409, '所选资料已包含在本次转介中，请刷新后选择新增资料');
    }
    const reports = ids.length ? await MedicalReport.find({ ...supplementFilter(row), _id: { $in: ids }, audit_status: 'audited' })
      .select('title checkDate').lean() : [];
    if (reports.length !== ids.length) return fail(res, 400, '所选资料已变化，请刷新并选择本会员已审核的资料');
    const referral = await Referral.findOne({ _id: row.referralId, patientId: row.patientId }).select('contentVersion');
    const updated = { actorId: req.staff._id, actorName: req.staff.name || '健康顾问', content, attachments,
      reports: reports.map(report => ({ reportId: report._id, title: report.title, checkDate: report.checkDate })),
      at: new Date(), referralVersion: referral?.contentVersion || 0 };
    if (previous) {
      const snapshot = previous.toObject();
      delete snapshot.revisions;
      previous.revisions.push(snapshot);
      previous.set(updated);
    } else {
      item.answers.push(updated);
    }
    event(row, previous ? 'supplement_resent' : 'supplement_answered', req.staff._id);
  } else {
    const member = row.members.find(x => id(x.staffId) === id(req.staff._id));
    if (!member || member.repliedAt) return fail(res, 403, '仅尚未提交正式回复的获派发专家可提出补充要求');
    if (!content) return fail(res, 400, '请填写具体内容');
    row.correspondence.push({ expertStaffId: req.staff._id, expertName: req.staff.name || '参会专家', question: content, requestedAt: new Date(), answers: [] });
    event(row, 'supplement_requested', req.staff._id);
  }
  try { await row.save(); } catch (err) {
    if (err.name === 'VersionError') return fail(res, 409, '资料已更新，请刷新后重新提交');
    throw err;
  }
  res.json({ success: true, data: row });
});

function returnExpertReply(member, reason, actorId) {
  member.revisions.push({ questionAnswers: member.questionAnswers.toObject(), opinion: member.opinion, nextStep: member.nextStep, noBetterOption: member.noBetterOption, repliedAt: member.repliedAt, reviewMode: member.reviewMode, reviewNote: member.reviewNote, reviewRecommendations: member.reviewRecommendations.toObject() });
  member.changeRequests.push({ reason, actorId, at: new Date() });
  member.repliedAt = null;
}
router.post('/staff/:id/return-reply', staffAuth, async (req, res) => {
  const row = valid(req.params.id) && await Case.findById(req.params.id);
  if (!row) return fail(res, 404, '咨询服务不存在');
  if (!assigned(row, req.staff, 'advisorId')) return fail(res, 403, '仅负责健康顾问可退回专家回复');
  if (row.followupReviewedAt) return fail(res, 409, '随访已审核，正在发布或已发布，不能再修改专家意见');
  if (!['expert', 'reconcile'].includes(row.status)) return fail(res, 409, '仅可退回尚未确认协调结论的回复');
  const member = row.members.find(x => id(x.staffId) === id(req.body?.staffId));
  if (!member?.repliedAt) return fail(res, 409, '该专家尚无可退回的正式回复');
  const reason = text(req.body?.reason);
  if (!reason) return fail(res, 400, '请填写退回原因与需要补充的内容');
  returnExpertReply(member, reason, req.staff._id);
  row.followupDraft = null; row.status = 'expert'; event(row, 'expert_reply_returned', req.staff._id, reason);
  try { await row.save(); } catch (err) {
    if (err.name === 'VersionError') return fail(res, 409, '回复已变化，请刷新后重试');
    throw err;
  }
  res.json({ success: true, data: row });
});

router.post('/staff/:id/reply', staffAuth, async (req, res) => {
  const row = valid(req.params.id) && await Case.findById(req.params.id);
  if (!row) return fail(res, 404, '咨询服务不存在');
  if (row.followupReviewedAt || !['expert','reconcile'].includes(row.status)) return fail(res, 409, '当前阶段不能回复转介信');
  const member = row.members.find(x => id(x.staffId) === id(req.staff._id));
  if (!member) return fail(res, 403, '仅获派发专家本人可回复');
  const resending = Boolean(member.repliedAt);
  if ((resending || req.body.expectedRepliedAt) && String(req.body.expectedRepliedAt || '') !== (member.repliedAt?.toISOString() || ''))
    return fail(res, 409, '专家意见已更新，请刷新后核对当前版本');
  if (row.status === 'reconcile' && !resending) return fail(res, 409, '请刷新后核对当前阶段');
  if (row.correspondence.some(item => !item.supersededBy && !item.answers.length)) return fail(res, 409, '尚有补充资料要求未回复，请先由健康顾问说明资料情况');
  const opinion = text(req.body?.opinion), nextStep = text(req.body?.nextStep), noBetterOption = req.body?.noBetterOption === true;
  if (!opinion || !nextStep) return fail(res, 400, '即使没有更合适方案，也需写明分析依据和下一步');
  const referral = row.referralId && await Referral.findOne({ _id: row.referralId, patientId: row.patientId }).select('clinicalLetter.questions questionList').lean();
  const questions = referral?.clinicalLetter?.questions || (referral?.questionList || row.referralQuestions || '').split(/\r?\n/).map(q => q.trim()).filter(Boolean);
  const answers = req.body?.questionAnswers;
  if (referral?.clinicalLetter || answers !== undefined) {
    if (!Array.isArray(answers) || answers.length !== questions.length || answers.some((item, i) =>
      item?.question !== questions[i] || typeof item.answer !== 'string' || !item.answer.trim() || item.answer.length > 4000))
      return fail(res, 400, '请按当前转介信逐项回答会诊诉求；如诉求已更新，请刷新');
  }
  const reviewMode = req.body?.reviewMode;
  if (referral?.clinicalLetter && !reviewMode) return fail(res, 400, '请选择复查与随访安排');
  const reviewNote = text(req.body?.reviewNote);
  const recommendations = Array.isArray(req.body?.reviewRecommendations) ? req.body.reviewRecommendations.map(item => ({ time: text(item?.time, 200), items: text(item?.items, 1000) })) : [];
  if (reviewMode !== undefined && !['needed', 'not_needed', 'to_confirm'].includes(reviewMode)) return fail(res, 400, '请选择复查安排');
  if (recommendations.length > 20 || (reviewMode === 'needed' && (!recommendations.length || recommendations.some(item => !item.time || !item.items)))) return fail(res, 400, '请逐条填写复查时间和项目，最多20条');
  if (['not_needed', 'to_confirm'].includes(reviewMode) && !reviewNote) return fail(res, 400, '请说明暂不复查或待确认的原因');
  if (member.repliedAt) member.revisions.push({ questionAnswers: member.questionAnswers.toObject(), opinion: member.opinion, nextStep: member.nextStep, noBetterOption: member.noBetterOption, repliedAt: member.repliedAt, reviewMode: member.reviewMode, reviewNote: member.reviewNote, reviewRecommendations: member.reviewRecommendations.toObject() });
  member.questionAnswers = (answers || []).map(({question, answer}) => ({question, answer: answer.trim()}));
  member.opinion = opinion; member.nextStep = nextStep; member.noBetterOption = noBetterOption; member.repliedAt = new Date();
  if (reviewMode !== undefined) { member.reviewMode = reviewMode; member.reviewNote = reviewNote; member.reviewRecommendations = reviewMode === 'needed' ? recommendations : []; }
  member.changeRequests.forEach(request => { if (!request.resolvedAt) request.resolvedAt = new Date(); });
  if (resending) { row.lastExpertResendAt = member.repliedAt; row.followupDraft = null; }
  event(row, resending ? 'expert_reply_resent' : 'expert_replied', req.staff._id);
  if (row.members.every(x => x.repliedAt)) row.status = 'reconcile';
  await row.save();
  if (row.status === 'reconcile') await require('../utils/consultationFollowupDraft').generate(row, req.staff);
  res.json({ success: true, data: row });
});

router.post('/staff/:id/reconcile', staffAuth, async (req, res) => {
  const row = valid(req.params.id) && await Case.findById(req.params.id);
  if (!row) return fail(res, 404, '咨询服务不存在');
  if (!assigned(row, req.staff, 'advisorId')) return fail(res, 403, '仅负责健康顾问可协调专家意见');
  if (row.followupReviewedAt) return fail(res, 409, '随访已审核，正在发布或已发布，不能再修改专家意见');
  if (row.status !== 'reconcile') return fail(res, 409, '请等待所有专家书面回复');
  const note = text(req.body?.note);
  if (!note) return fail(res, 400, '请写明各专科意见的一致点、矛盾及明确的下一步');
  if (req.body?.requestChanges === true) {
    row.members.forEach(x => returnExpertReply(x, note, req.staff._id));
    row.followupDraft = null; row.status = 'expert'; event(row, 'conflict_returned', req.staff._id, note);
  } else {
    row.reconciliation = note; row.reconciliationAt = new Date(); row.status = 'followup'; event(row, 'opinions_reconciled', req.staff._id);
  }
  await row.save(); res.json({ success: true, data: row });
});

router.post('/staff/:id/followup', staffAuth, async (req, res) => {
  const row = valid(req.params.id) && await Case.findById(req.params.id);
  if (!row) return fail(res, 404, '咨询服务不存在');
  if (!assigned(row, req.staff, 'managerId')) return fail(res, 403, '仅负责健管专员可拟随访计划');
  if (row.status !== 'followup') return fail(res, 409, '当前阶段不能提交随访计划');
  const plan = text(req.body?.plan);
  if (!plan) return fail(res, 400, '请填写明确的管理路径和随访安排');
  row.followupPlan = plan; row.selfManaged = req.body?.selfManaged === true; row.status = 'final_review'; event(row, 'followup_drafted', req.staff._id);
  await row.save(); res.json({ success: true, data: row });
});

router.post('/staff/:id/generate-followup', staffAuth, async (req, res) => {
  const row = valid(req.params.id) && await Case.findById(req.params.id);
  if (!row) return fail(res, 404, '咨询不存在');
  if (!assigned(row, req.staff, 'advisorId')) return fail(res, 403, '仅负责健康顾问可重新生成');
  if (row.followupReviewedAt) return fail(res, 409, '随访已审核，正在发布或已发布，不能再修改专家意见');
  if (row.status !== 'reconcile') return fail(res, 409, '请等待专家回复齐全');
  await require('../utils/consultationFollowupDraft').generate(row, req.staff);
  res.json({ success:true });
});

router.post('/staff/:id/complete', staffAuth, async (req, res) => {
  const row = valid(req.params.id) && await Case.findById(req.params.id);
  if (!row) return fail(res, 404, '咨询服务不存在');
  if (!assigned(row, req.staff, 'advisorId')) return fail(res, 403, '仅负责健康顾问可审核随访计划');
  if (!['reconcile', 'final_review', 'completed'].includes(row.status)) return fail(res, 409, '请等待全部专家提交回复');
  if (row.status === 'completed') return res.json({ success:true, data:row });
  if (row.status === 'reconcile' && !row.followupReviewedAt) {
    if (row.lastExpertResendAt && req.body?.reviewedResendAt !== row.lastExpertResendAt.toISOString())
      return fail(res, 409, '专家已重发正式意见，请刷新并核对最新版后发布');
    if (!text(req.body?.plan) || req.body?.confirmed !== true) return fail(res, 400, '请确认专家意见与随访安排后审核发布');
    const entries = req.body?.reviewItems;
    if (!Array.isArray(entries) || entries.length > 20) return fail(res, 400, '请确认复查项目');
    if (!entries.length && !text(req.body?.noReviewReason)) return fail(res, 400, '无复查项目时请说明原因');
    const normalized=[];
    for (const entry of entries) {
      const date = String(entry?.date || '');
      const at = new Date(date + 'T09:00:00+08:00');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(+at) || new Date(date+'T00:00:00Z').toISOString().slice(0,10)!==date || !text(entry.items)) return fail(res, 400, '请补齐每条复查的具体日期和项目');
      normalized.push({ date:at, items:text(entry.items), sourceText:text(entry.sourceText) });
    }
    row.followupItems=normalized; row.followupPlan=text(req.body.plan); row.reconciliation=text(req.body.plan); row.reconciliationAt=new Date();
    if (!entries.length) row.followupPlan += '\n无需建立复查任务：'+text(req.body.noReviewReason);
  }
  if (!row.managerId) return fail(res, 409, '客户尚未关联负责健管专员，不能发布随访');
  const order = row.initiationSource === 'staff' ? null : await Order.findById(row.orderId);
  if (row.initiationSource !== 'staff' && !activeOrder(order)) return fail(res, 409, '订单已进入退款或取消流程，不能结单');
  if (!row.followupReviewedAt) { row.followupReviewedAt = new Date(); event(row, 'followup_approved', req.staff._id); await row.save(); }
  const FollowUp = require('../models/FollowUp');
  for (const item of row.followupItems) {
    await FollowUp.updateOne({ _id:item.followupId }, { $setOnInsert:{ tenantId:row.tenantId, patientId:row.patientId, staffId:row.managerId, assignedTo:row.managerId, clientVisible:true, date:item.date, status:'planned', type:'wechat', theme:'专家咨询复查随访', content:item.items, plannedContent:item.items, sourceType:'expert_consultation', sourceId:row._id, aiStatus:'approved', isBlocked:true } }, { upsert:true });
  }
  await FollowUp.updateMany({ _id:{ $in:row.followupItems.map(item=>item.followupId) }, sourceId:row._id }, { $set:{ isBlocked:false } });
  if (order) {
    order.status = 'completed'; order.tradeStatus = 'completed'; order.fulfillmentStatus = 'completed';
    order.usedUnits = 1; order.completedAt = row.followupReviewedAt;
    order.currentStage = 'completed'; order.currentAssignee = null; order.supervisionStatus = 'completed';
    await order.save();
    await Fulfillment.findOneAndUpdate({ order: order._id }, { $set: { status: 'completed', completedAt: order.completedAt },
      $setOnInsert: { order: order._id, user: order.user, type: order.fulfillmentType || 'remote_service' } }, { upsert: true });
  }
  if (row.annualCycle) row.annualCycle.nextDate = require('../utils/consultationCadence').nextDate(row.followupReviewedAt, row.annualCycle.number);
  row.status='completed'; event(row, 'completed', req.staff._id); await row.save();
  res.json({ success: true, data: row });
});

module.exports = router;
