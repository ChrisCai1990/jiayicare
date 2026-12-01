const visitDates = { medical_treatment: 'visit_time', abnormal_followup: 'time', checkup_completion: 'time' };
const categories = { data: '指标', lifestyle: '行为习惯', symptom: '症状' };

function annualGoals(modules = {}) {
  const visits = Object.entries(visitDates).flatMap(([key, field]) => {
    const section = modules[key];
    if (!section || section.enabled === false) return [];
    return (section.records || []).filter(active).map((record, index) => ({
      issueId: record.issueId || record.sourceIds?.[0] || `visit:${key}:${index}`,
      ids: [record.issueId, ...(record.sourceIds || [])].filter(Boolean).map(String),
      date: record[field] || record.executionDate || '',
      expectedItems: key === 'abnormal_followup' ? (record.reviewItems || []).filter(name => typeof name === 'string' && name.trim()) : [],
      title: record.reviewItems?.join('、') || record.items || record.reason || record.name || record.department || record.purpose || '就医与检查',
      goal: record.goal || { medical_treatment: '及时完成就医，明确诊治方案', checkup_completion: '完成检查，明确结果与后续处理方向', abnormal_followup: '按计划完成复查，明确变化与后续管理措施' }[key],
      category: '就医与检查',
    }));
  });
  const targets = modules.management_targets?.enabled === false ? [] : modules.management_targets?.records || [];
  const used = new Set();
  const rows = targets.filter(active).flatMap(target => {
    const linked = visits.filter(visit => target.issueId && visit.ids.includes(String(target.issueId)));
    const base = { ...target, title: target.sourceTitle || target.goal || '管理事项', date: target.goalDueDate || '',
      category: categories[target.goalDimension] || '待分类' };
    if (!linked.length) return [base];
    return linked.map(visit => {
      used.add(visit);
      return { ...base, title: linked.length === 1 && visit.ids.length > 1 ? base.title : visit.title, expectedItems: visit.expectedItems, sourceDate: visit.date, date: visit.date || base.date, goal: target.goal || visit.goal, category: visit.category };
    });
  });
  return [...rows, ...visits.filter(visit => !used.has(visit))];
}

function active(row) {
  return row && !row.advisorExcluded && !row.revokedAt && !row.deletedAt && !['cancelled', 'revoked'].includes(row.status);
}

module.exports = { annualGoals };
