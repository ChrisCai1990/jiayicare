const test = require('node:test');
const assert = require('node:assert/strict');
const { router, staffRouter } = require('../src/routes/serviceNeeds');
const Reply = require('../src/models/ServiceNeedsReply');
const Tenant = require('../src/models/Tenant');
const { questions } = require('../src/utils/serviceNeeds');
const auth = require('../src/middleware/auth');
const submit = router.stack.find(layer => layer.route?.path === '/submit').route;
const res = () => ({ code: 200, status(c) { this.code = c; return this; }, json(body) { this.body = body; } });
test('提交绑定登录账号，无需问卷电话；拒绝跨机构和旧授权', async t => {
  assert.equal(submit.stack[0].handle, auth);
  const answers = Object.fromEntries(questions.map(q => [q.key, q.multi ? [q.options[0]] : q.options[0]]));
  const body = { receipt: 'a'.repeat(32), answers, consent: true, contactChannel: 'planner_chat', annualBudget: '10000' };
  t.mock.method(Tenant, 'findOne', () => ({ lean: async () => ({ _id: 'tenant', code: 'jiayihui', name: '测试' }) }));
  const create = t.mock.method(Reply, 'create', async () => {});
  const handle = submit.stack[1].handle;
  for (const [tenantId, channel, expected] of [['other','planner_chat',403], ['tenant','',400], ['tenant','planner_chat',200]]) {
    const response = res();
    await handle({ user: { _id: 'customer', tenantId }, body: { ...body, contactChannel: channel, customer: 'ignored' } }, response);
    assert.equal(response.code, expected);
  }
  const [row] = create.mock.calls[0].arguments;
  assert.equal(create.mock.callCount(), 1);
  assert.equal(row.customer, 'customer');
  assert.equal(row.followUpRequested, true);
  assert.equal(row.annualBudget, '10000');
  assert.equal(row.phone, undefined);
});
test('不提供问卷推送，答卷接口要求规划师身份', () => {
  assert.equal(staffRouter.stack.some(l => l.route?.path === '/share'), false);
  const firstRead = staffRouter.stack.findIndex(l => l.route?.path === '/pending-count');
  const guard = staffRouter.stack[firstRead - 1].handle;
  let allowed = 0;
  const response = res();
  guard({staff:{role:'healthManager'}},response,()=>allowed++);
  assert.equal(response.code,403);
  guard({staff:{role:'healthPlanner'}},res(),()=>allowed++);
  assert.equal(allowed,1);
});
