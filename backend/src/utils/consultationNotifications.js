const Case = require('../models/ExpertConsultationCase');

async function consultationNotifications(staff) {
  const rows = await Case.find({
    tenantId: staff.tenantId, deletedAt: null,
    $or: [
      { status:'completed', rechecks:{ $elemMatch:{ expertStaffId:staff._id, repliedAt:null } } },
      { status:'completed', rechecks:{ $elemMatch:{ senderId:staff._id, repliedAt:{ $ne:null }, acknowledgedAt:null } } },
      { status: 'expert', members: { $elemMatch: { staffId: staff._id, repliedAt: null } } },
      { status: 'expert', advisorId: staff._id, correspondence: { $elemMatch: { supersededBy: null, 'answers.0': { $exists: false } } } },
      { status: 'reconcile', advisorId: staff._id, followupReviewedAt: null },
    ],
  }).select('type status patientId advisorId lastExpertResendAt correspondence.supersededBy correspondence.answers.at')
    .populate({ path: 'patientId', select: 'name', match: { isDeleted: { $ne: true } } })
    .sort({ updatedAt: -1 }).lean();
  return rows.filter(row => row.patientId).map(row => {
    if (row.status === 'completed') return { _id:row._id, patientId:row.patientId, type:row.type, kind:'recheck', label:'会诊复查有新资料或专家回复' };
    const forAdvisor = String(row.advisorId) === String(staff._id);
    const pending = forAdvisor ? (row.correspondence || []).filter(item => !item.supersededBy && !item.answers?.length).length : 0;
    const kind = row.status === 'reconcile' ? 'review' : pending ? 'supplement' : 'dispatch';
    const label = kind === 'review' ? (row.lastExpertResendAt ? '专家已重发意见，待重新审核' : '专家已提交意见，待审核')
      : kind === 'supplement' ? `专家要求补充资料，待回复（${pending}项）` : '专家转介信待查看与回复';
    return { _id: row._id, patientId: row.patientId, type: row.type, kind, label };
  });
}
module.exports = consultationNotifications;
