const { test } = require('node:test');
const assert = require('node:assert/strict');
const { checkupSubmissionError } = require('../../shared/checkupReviewGate.cjs');

test('checkup approval requires a reviewed status on every substantive result', () => {
  const row = { name: '检查项目', value: '1', screeningKey: '分类' };
  for (const category of [{ documentCategory: 'physical_exam' }, { type: 'annual' }]) {
    const check = items => checkupSubmissionError({ ...category, reportItems: items });
    assert.equal(check([row]).code, 'REPORT_ITEMS_PENDING_REVIEW');
    assert.equal(check([{ ...row, manualReviewStatus: 'pending' }]).code, 'REPORT_ITEMS_PENDING_REVIEW');
    assert.equal(check([{ ...row, manualReviewStatus: 'reviewed' }, {}]), null);
    assert.equal(check([{ findings: '原文', manualReviewStatus: 'reviewed' }]).code, 'REPORT_ITEMS_UNNAMED');
  }
  assert.equal(checkupSubmissionError({ type: 'annual', documentCategory: 'prescription_order', reportItems: [row] }), null);
});
