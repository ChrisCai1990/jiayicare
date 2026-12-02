const names = {
  proxy_visit: ['医疗代诊服务'],
  proxy_booking: ['专家约诊服务', '医务代办服务-代约检（常规）', '医务代办服务-代约检（特殊检查）'],
  escort_visit: ['陪同就医服务'],
  escort_exam: ['陪同检查服务'],
  consult_coordination: ['会诊协调服务'],
  outpatient: ['门诊一站式服务'],
  checkup: ['体检一站式服务'],
};

function candidates(row, templates, moduleKey) {
  const type = row.serviceMode === 'managed' ? row.managedServiceType : row.serviceMode === 'single' ? row.serviceType : '';
  let allowed = names[type] || [];
  if (type === 'proxy_booking' && moduleKey === 'annual_checkup') allowed = [];
  if (type === 'proxy_booking' && ['abnormal_followup', 'checkup_completion', 'functional_medicine'].includes(moduleKey))
    allowed = allowed.filter(name => name.startsWith('医务代办服务-代约检'));
  return templates.filter(t => t.type === 'medical_assist' && t.status !== 'inactive' &&
    allowed.includes(String(t.name).replace(/^(?:金伊森|嘉医管家)\s*[|｜]\s*/, '').trim()));
}

function selected(row, choices) {
  if (row.assistanceTemplateId) return choices.find(t => String(t._id) === String(row.assistanceTemplateId));
  return choices.length === 1 ? choices[0] : undefined;
}

module.exports = { candidates, selected };
