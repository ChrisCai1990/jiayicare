function bookingPlan(task) {
  const text = String(task.plannedContent || task.content || '');
  const lines = text.split(/\r?\n/);
  const get = labels => {
    for (const label of labels) {
      const line = lines.find(line => line.trim().startsWith(`${label}：`));
      if (line) {
        const start = lines.indexOf(line), values = [line.trim().slice(label.length + 1).trim()];
        if (['项目', '待完善项目', '重点关注'].includes(label)) {
          for (let i = start + 1; i < lines.length && !/^[^：:]{1,20}[：:]/.test(lines[i].trim()); i++) values.push(lines[i].trim());
        }
        return values.join('\n').trim();
      }
    }
    return '';
  };
  const clean = value => ['无', '未定', '待定', '待确认', '未填写', '-'].includes(value) ? '' : value;
  return { hospital: clean(get(['就医/会诊医院', '复查医院', '计划体检机构', '医院'])), campus: clean(get(['院区'])),
    department: clean(get(['科室', '检查科室'])), expert: clean(get(['候选专家', '专家', '检查专家'])),
    examDepartment: clean(get(['检查科室', '科室'])), examExpert: clean(get(['检查专家', '专家'])),
    orderExpert: clean(get(['开单专家'])),
    orderDepartment: get(['开单科室']), items: get(['项目', '待完善项目', '重点关注']) || task.theme || '',
    reason: get(['原因', '完善依据']), precautions: get(['注意事项']),
    suggestedDate: text.match(/建议(?:就医\/检查|体检)日期：\s*(\d{4}-\d{2}-\d{2})/)?.[1] || '', text };
}
function advisorOwned(task) { return (task?.sourceType === 'scheduled' && !!task.sourceAnnualPlanId) || (task?.sourceType === 'report_followup' && task.workflowKey === 'report_followup:dynamic_followup' && !!task.formData?.bookingRequest); }
function canEditPlan(task, role) { return !require('./annualDispatch.cjs').dedicated(task) && (!advisorOwned(task) || ['familyDoctor', 'superadmin'].includes(role)); }
function protectedEdit(task, role, body) {
  return !canEditPlan(task, role) && (['date', 'theme', 'content', 'plannedContent', 'assignedTo', 'type', 'sourceAnnualPlanId', 'sourceScheduleKey', 'deliveryMode', 'deliveryType'].some(key => Object.hasOwn(body, key)) || body.status === 'cancelled');
}
// Each slot retains its own department/expert. Never infer an examination department
// from the ordering department or split a clinical item on arbitrary punctuation.
function careFlowPlan(state) {
  return { plannedContent: state.data.advisor?.text || '', sourceScheduleKey: state.sourceScheduleKey,
    visitItems: state.data.visitItems, advisorDepartments: state.data.advisor?.departments };
}
function bookingSlots(task) {
  const slots = originalSlots(task);
  return slots.map(slot => {
    const department = task.advisorDepartments?.find(row => row.id === slot.id)?.department;
    return department ? { ...slot, department, ...(slot.type === 'exam' ? { examDepartment: department } : {}) } : slot;
  });
}
function originalSlots(task) {
  const p = bookingPlan(task);
  const written = p.text.includes('同次就诊事项：') ? require('./annualBookingDisplay.cjs').bookingRequirements(task).visitItems : [];
  const structured = task.visitItems?.length ? task.visitItems : task.formData?.bookingRequest?.visitItems;
  const visitItems = structured?.length > 1 ? structured : written;
  const writtenDepartment = item => {
    const matches = written.filter(row => row.title === item.title);
    return matches.length === 1 && visitItems.filter(row => row.title === item.title).length === 1 ? matches[0].department : '';
  };
  if (Array.isArray(visitItems) && visitItems.length > 1) {
    return visitItems.map((item, index) => ({
      id: `visit-${item.moduleKey || 'item'}-${item.recordIndex ?? index}`,
      type: ['checkup_completion', 'abnormal_followup'].includes(item.moduleKey) ? 'exam' : 'outpatient',
      title: item.title || `就诊事项 ${index + 1}`,
      hospital: p.hospital, campus: p.campus,
      department: item.examDepartment || item.department || writtenDepartment(item) || '', expert: item.examExpert || item.expert || '',
      ...(item.primary && task.formData?.bookingRequest?.experts?.length ? { candidates: task.formData.bookingRequest.experts } : {}),
      orderDepartment: item.orderDepartment || '', orderExpert: item.orderExpert || '',
      examDepartment: item.examDepartment || '', examExpert: item.examExpert || '',
    }));
  }
  const toCandidates = items => Array.isArray(items) ? items.filter(item => item.id && item.name).map(item => ({ id: String(item.id), name: item.name, title: item.title || '', campus: item.campus || '' })) : [];
  const candidates = toCandidates(task.formData?.bookingRequest?.experts);
  const orderCandidates = toCandidates(task.formData?.bookingRequest?.orderExperts);
  const exam = task.sourceType === 'report_followup' ? task.formData?.category === 'examination' : ['abnormal_followup', 'checkup_completion', 'annual_checkup', 'functional_medicine'].includes(String(task.sourceScheduleKey || '').split(':')[0]);
  const slots = [];
  if (exam && p.orderDepartment && p.orderDepartment !== '无') slots.push({ id: 'outpatient', type: 'outpatient', title: '开单门诊', hospital: p.hospital, department: p.orderDepartment, expert: p.orderExpert, ...(orderCandidates.length ? { candidates: orderCandidates } : {}) });
  const names = exam ? p.items.split(/[\r\n；;]+/).map(s => s.trim()).filter(Boolean) : [p.items];
  if (!names.length) names.push('检查预约');
  for (const [i, name] of names.entries()) slots.push({ id: `${exam ? 'exam' : 'outpatient'}-${i}`, type: exam ? 'exam' : 'outpatient', title: name || (exam ? '检查预约' : '就医预约'), hospital: p.hospital, campus: p.campus, department: exam ? p.examDepartment : p.department, expert: exam ? p.examExpert : p.expert, ...(candidates.length ? { candidates } : {}) });
  return slots;
}
function bookingReady(booking) { return ['booked', 'arranged'].includes(booking?.status); }
function pendingOnsite(booking) { return (booking?.entries || []).filter(e => e.mode === 'onsite' && e.status !== 'booked'); }
module.exports = { careFlowPlan, bookingPlan, bookingSlots, bookingReady, pendingOnsite, advisorOwned, canEditPlan, protectedEdit };
