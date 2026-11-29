function needsCheckupReview(report) {
  return report.documentCategory === 'physical_exam' ||
    (report.type === 'annual' && !['prescription_order', 'outpatient_record'].includes(report.documentCategory));
}

function hasReviewContent(item) {
  return [item.name, item.value, item.findings, item.diagnosis, item.conclusion]
    .some(value => String(value ?? '').trim());
}

function checkupSubmissionError(report) {
  if (!needsCheckupReview(report)) return null;
  const items = (report.reportItems || []).filter(hasReviewContent);
  const unnamed = items.filter(item => !String(item.name || '').trim());
  if (unnamed.length) return { code: 'REPORT_ITEMS_UNNAMED', message: `还有 ${unnamed.length} 项缺少项目名称，请补全名称并确认归类。` };
  const pending = items.filter(item => item.manualReviewStatus !== 'reviewed');
  return pending.length ? { code: 'REPORT_ITEMS_PENDING_REVIEW', message: `还有 ${pending.length} 项待核对，请核对后提交；当前可以保存草稿。` } : null;
}

module.exports = { needsCheckupReview, hasReviewContent, checkupSubmissionError };
