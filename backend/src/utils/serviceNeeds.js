const questions = [
  { key: 'subject', title: '这次想为谁了解服务？', options: ['自己', '家人'] },
  { key: 'goal', title: '最想先解决哪件事？', options: ['挂号或选医生', '看过医生或拿到报告，想弄清下一步', '安排就医或复查', '改善日常健康或做好长期管理', '有件事想问，还说不清', '暂时没有需要'] },
  { key: 'barriers', title: '哪些地方最费心？（可多选）', multi: true, exclusive: '目前还不确定', options: ['缺可靠信息，弄清流程就能自己办', '需要专业判断', '缺时间或人手', '反复安排，难以坚持', '目前还不确定'] },
  { key: 'duration', title: '您希望我们帮到哪一步？', options: ['这一次理顺，后面自己安排', '有需要时按次协助', '希望连续有人协助', '先了解再决定'] },
  { key: 'payment', title: '哪种费用安排适合您？', options: ['先用公益挂号和选医指导', '可考虑按次付费，先看方案和价格', '有需要，但预算有限', '先了解费用能解决什么问题'] }
];
const noNeed = questions[1].options[5];
function readAnswers(input) {
  const answers = {};
  for (const q of questions) {
    const value = input?.[q.key];
    if (q.multi) {
      if (!Array.isArray(value) || !value.length || value.length > q.options.length || value.some(v => !q.options.includes(v))) return null;
      if (value.includes(q.exclusive) && value.some(option => option !== q.exclusive)) return null;
      answers[q.key] = [...new Set(value)];
    } else {
      if (!q.options.includes(value)) return null;
      answers[q.key] = value;
    }
    if (q.key === 'goal' && value === noNeed) break;
  }
  return answers;
}
function recommendation(a) {
  if (a.goal === noNeed) return '您的选择已记录。今后有需要，可以再填写。';
  if (a.payment === questions[4].options[0]) return '可以先了解医院挂号方式和选医思路，按指引自行安排。';
  if (a.payment === questions[4].options[2]) return '先从公益挂号和选医指导入手。健康规划师会与您核对最需要帮助的一步和预算，再由您决定是否使用单项服务。';
  return '健康规划师会先核对您的目标，再评估门诊或会诊等方式。按次服务约 300–2000 元，具体以商城对应产品为准。' + (a.duration === questions[3].options[2] ? '您提到需要持续协助，我们会一起确认哪些环节值得持续安排。' : '');
}
function inboxScope(staff) {
  if (staff.role !== 'healthPlanner' || !staff.tenantId) throw new Error('仅本机构健康规划师可查看答卷');
  return { tenantId: staff.tenantId };
}
module.exports = { questions, noNeed, readAnswers, recommendation, inboxScope };
