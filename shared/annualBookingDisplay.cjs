const text = value => String(value || '').trim();

function bookingRequirements(task) {
  const plan = require('./annualBookingPlan.cjs').bookingPlan(task);
  const lines = plan.text.split(/\r?\n/).map(text).filter(Boolean);
  const field = label => lines.find(line => line.startsWith(`${label}：`))?.slice(label.length + 1).trim() || '';
  const timing = field('预约安排日期');
  const itemsLine = field('同次就诊事项');
  const titles = itemsLine ? itemsLine.split('；').map(text).filter(Boolean) : [];
  const visitItems = titles.map((label, index) => {
    const [title, ...fields] = label.split(/ · (?=(?:就诊科室|开单科室|检查科室)：)/);
    const departmentField = name => fields.find(part => part.startsWith(name + '：'))?.slice(name.length + 1) || '';
    const orderDepartment = departmentField('开单科室'), examDepartment = departmentField('检查科室');
    const detail = lines.find(line => line.startsWith(`${title}：`))?.slice(title.length + 1).trim() || '';
    const parts = detail.split(/；(?=科室|专家|原因)/).map(text);
    const get = label => parts.find(part => part.startsWith(label))?.slice(label.length).trim() || '';
    const primary = title === plan.items || (!detail && index === 0);
    return { moduleKey: examDepartment ? 'abnormal_followup' : 'item', recordIndex: index, title, primary, orderDepartment, examDepartment, department: examDepartment || departmentField('就诊科室') || get('科室') || (primary ? plan.department : ''),
      expert: get('专家') || (primary ? plan.expert : ''),
      reason: get('原因') || (primary ? plan.reason : '') };
  });
  return {
    plan,
    appointmentDate: timing.match(/^\d{4}-\d{2}-\d{2}/)?.[0] || '',
    timingNote: timing.replace(/^\d{4}-\d{2}-\d{2}；?\s*/, ''),
    goal: field('管理目标'),
    frequency: field('执行频次'),
    precautions: field('注意事项') || plan.precautions,
    visitItems,
  };
}

function bookingBrief(task, slots) {
  const type = task.deliveryType || task.formData?.serviceRequest?.serviceType;
  const service = require('./annualDispatch.cjs').labels[type];
  const action = type === 'proxy_visit' ? '帮助客户预约代诊' : type === 'proxy_booking' ? '为客户代办预约' : service ? '协助客户安排' + service : '协助客户安排预约';
  const needsOrder = slots.some(slot => slot.orderDepartment || slot.title === '开单门诊');
  const hasExams = slots.some(slot => slot.type === 'exam');
  return action + (needsOrder ? '，联系开单科室落实检查单' : '') + (hasExams ? '，逐项核对检查预约方式' : '') + '，并向客户确认实际安排。';
}

function managerPlan(task) {
  const raw = require('./annualBookingPlan.cjs').bookingPlan(task).text;
  const groups = [];
  const labels = /^([^：:\n]{1,18})[：:]\s*(.*)$/;
  const visibleText = raw.replace(/(?:[—－-]+\s*)?来源[：:]\s*priority:\d+\s*$/gmi, '');
  for (const line of visibleText.split(/\r?\n/)) {
    const match = line.trim().match(labels);
    if (match) groups.push({ label: match[1], value: match[2] });
    else if (groups.length) groups.at(-1).value += '\n' + line;
    else groups.push({ label: '顾问说明', value: line });
  }
  const seen = new Set(), fields = [];
  for (const { label, value } of groups) {
    const clean = value.trim();
    const category = ['原因', '完善依据', '设置依据'].includes(label) ? '依据' : ['协调专员', '执行人员'].includes(label) ? '人员' : label;
    const key = JSON.stringify([category, clean]);
    if (!clean || seen.has(key) || (label === '执行方案' && clean === '【需要安排就医】')) continue;
    if (['就医/会诊医院', '复查医院', '医院', '科室', '专家'].includes(label)) continue;
    if (label === '预约安排日期' && /^\d{4}-\d{2}-\d{2}；建议就医\/检查日期：\d{4}-\d{2}-\d{2}。一周内完成预约安排；日期已过则立即处理；实际就医时间以预约确认为准。?$/.test(clean)) continue;
    if (label === '标准执行内容' && /^就医协助[：:]\s*是[，、,]\s*否$/.test(clean)) continue;
    if (label === '就医协助类型' && /^代办服务[，、,]\s*代诊服务[，、,]\s*陪诊服务$/.test(clean)) continue;
    if (label === '预约要求' && clean === '健管专员联系医院，核实候选专家和号源，并向客户确认实际安排。') continue;
    seen.add(key);
    fields.push({ label, value: clean });
  }
  const primary = fields.find(f => ['原因', '完善依据'].includes(f.label)) || fields.find(f => f.label === '设置依据');
  return { primary, goal: fields.find(f => f.label === '管理目标'), details: fields.filter(f => f !== primary && f.label !== '管理目标') };
}

module.exports = { bookingRequirements, bookingBrief, managerPlan };
