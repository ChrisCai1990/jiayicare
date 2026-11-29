const test = require('node:test');
const assert = require('node:assert/strict');
const { questions, noNeed, readAnswers, recommendation, inboxScope } = require('../src/utils/serviceNeeds');

const complete = Object.fromEntries(questions.map(q => [q.key, q.multi ? [q.options[0]] : q.options[0]]));

test('需求、困难、服务周期和费用分别校验', () => {
  assert.deepEqual(readAnswers(complete), complete);
  assert.equal(readAnswers({ ...complete, duration: '其他值' }), null);
  assert.equal(readAnswers({ ...complete, barriers: [] }), null);
  assert.equal(readAnswers({ ...complete, payment: undefined }), null);
});

test('暂时没有需要只保留前两题', () => {
  assert.deepEqual(readAnswers({ ...complete, goal: noNeed }), { subject: complete.subject, goal: noNeed });
});

test('低预算和公益指导都有独立的结果', () => {
  assert.match(recommendation(complete), /自行安排/);
  assert.match(recommendation({ ...complete, payment: questions[4].options[2] }), /预算/);
});

test('分享答卷按机构和推送人限定，首页答卷仅规划师额外可见', () => {
  const staff = { tenantId: 'institution-a', _id: 'staff-a' };
  assert.deepEqual(inboxScope(staff), { tenantId: 'institution-a', sender: 'staff-a' });
  assert.deepEqual(inboxScope({ ...staff, role: 'healthPlanner' }), {
    tenantId: 'institution-a', sender: { $in: ['staff-a', null] },
  });
});
test('目前还不确定必须单选，其他困难可多选', () => {
  const { options, exclusive } = questions.find(q => q.key === 'barriers');
  assert.equal(readAnswers({ ...complete, barriers: [exclusive, options[0]] }), null);
  assert.deepEqual(readAnswers({ ...complete, barriers: [exclusive] }).barriers, [exclusive]);
  assert.deepEqual(readAnswers({ ...complete, barriers: options.slice(0, 2) }).barriers, options.slice(0, 2));
});
