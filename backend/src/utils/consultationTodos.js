const id = value => String(value?._id || value || '');
function consultationTodos(rows, staff) {
  return rows.flatMap(row => {
    const state = row.status === 'team_assignment' && row.initiationSource === 'staff' && row.managerId ? 'intake' : row.status;
    if (state === 'completed' && row.patientId && !row.patientId.isDeleted) {
      const tasks = [];
      const add = (key, owner, label, summary, createdAt) => {
        if (staff.role !== 'superadmin' && id(owner) !== id(staff)) return;
        tasks.push({ id:'consultation_' + id(row) + '_' + key, assignedTo:id(owner), label, summary,
          type:'expert_consultation_task', patientId:id(row.patientId), patientName:row.patientId.name || '客户',
          priority:1, overdue:false, createdAt, link:'/expert-consultations?caseId=' + id(row) });
      };
      for (const round of row.rechecks || []) {
        if (!round.repliedAt) add(id(round), round.expertStaffId, '复查资料待专家回复', round.note, round.sentAt);
        else if (!round.acknowledgedAt) add(id(round), round.senderId, '专家已回复复查资料', '请查看复查意见', round.repliedAt);
      }
      const cycle = row.annualCycle;
      if (cycle?.nextDate && !cycle.startedAt) add('annual', row.managerId, '下一次正式会诊', cycle.nextDate + ' · 第' + (cycle.number + 1) + '次', row.followupReviewedAt);
      return tasks;
    }
    if (state === 'expert') {
      if (!row.patientId || row.patientId.isDeleted) return [];
      const supplements = (staff.role === 'superadmin' || id(row.advisorId) === id(staff)) ? (row.correspondence || []).filter(item => !item.supersededBy && !item.answers?.length).map(item => ({
        id: `consultation_supplement_${id(row)}_${id(item)}`, type: 'expert_consultation_task', assignedTo: id(row.advisorId),
        label: '专家要求补充资料待回复', patientId: id(row.patientId), patientName: row.patientId.name || '客户', priority: 1,
        summary: item.question, createdAt: item.requestedAt, overdue: false, link: `/expert-consultations?caseId=${id(row)}`,
      })) : [];
      return supplements.concat((row.members || []).filter(member => !member.repliedAt && (staff.role === 'superadmin' || id(member.staffId) === id(staff))).map(member => ({
        id: `expert_consultation_${id(row)}_${id(member.staffId)}`, type: 'expert_consultation_task', assignedTo: id(member.staffId),
        label: member.changeRequests?.some(request => !request.resolvedAt) ? '专家回复被退回，请修订' : (row.correspondence || []).some(q => id(q.expertStaffId) === id(member.staffId) && q.answers?.some(a => a.revisions?.length)) ? '补件已修改重发，请查看' : '专家转介信待查看与回复', patientId: id(row.patientId), patientName: row.patientId.name || '客户', priority: 1,
        summary: `${row.type === 'mdt' ? 'MDT' : '单次专家咨询'} · ${member.startAt ? new Date(member.startAt).toLocaleString('zh-CN', {timeZone:'Asia/Shanghai',hour12:false}) : '待专家回复'}`,
        createdAt: member.dispatchedAt || row.updatedAt || row.createdAt, overdue: false, link: `/expert-consultations?caseId=${id(row)}`,
      })));
    }
    const stages = {
      team_assignment: ['plannerId', '咨询首次派单'], intake: ['managerId', '咨询资料待收集'],
      advisor: ['advisorId', '转介信及专家待确认'],
      planner: row.expertsConfirmedAt ? ['managerId', '转介信待推送'] : ['advisorId', '转介专家待确认'],
      reconcile: ['advisorId', '专家意见与随访计划待审核'], followup: ['managerId', '咨询随访计划待拟定'], final_review: ['advisorId', '咨询随访计划待审核'],
    };
    const stage = stages[state];
    if (!stage || !row.patientId || row.patientId.isDeleted) return [];
    const assignedTo = id(row[stage[0]]);
    if (staff.role !== 'superadmin' && assignedTo !== id(staff)) return [];
    return [{ id: `expert_consultation_${id(row)}`, type: 'expert_consultation_task', assignedTo,
      label: stage[1], patientId: id(row.patientId), patientName: row.patientId.name || '客户', priority: 2,
      summary: `${row.type === 'mdt' ? 'MDT 多学科咨询' : '单次专家咨询'} · ${row.clientRequest || ''}`,
      createdAt: row.updatedAt || row.createdAt, overdue: false,
      link: `/expert-consultations?caseId=${id(row)}` }];
  });
}
function issuedConsultations(rows, staffId, range) {
  return rows.flatMap(row => {
    if (!row.patientId || row.patientId.isDeleted) return [];
    const member = row.members.find(item => id(item.staffId) === id(staffId) &&
      item.dispatchedAt >= range.$gte && item.dispatchedAt < range.$lt);
    if (!member) return [];
    return [{ id: id(row), kind: 'consultation', title: row.type === 'mdt' ? 'MDT 多学科咨询' : '专家咨询',
      patient: row.patientId.name, issued: member.dispatchedAt, scheduled: member.startAt,
      status: row.status === 'cancelled' ? 'cancelled' : member.repliedAt ? 'completed' : 'planned' }];
  });
}
module.exports = { issuedConsultations, consultationTodos };
