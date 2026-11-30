const test = require('node:test');
const assert = require('node:assert/strict');
const { router, staffRouter } = require('../src/routes/serviceNeeds');
const Reply = require('../src/models/ServiceNeedsReply');
const Tenant = require('../src/models/Tenant');
const { questions } = require('../src/utils/serviceNeeds');
const Message = require('../src/models/Message');
const auth = require('../src/middleware/auth');
const submit = router.stack.find(layer => layer.route?.path === '/submit').route;
const res = () => ({ code: 200, status(c) { this.code = c; return this; }, json(body) { this.body = body; } });
test('提交绑定登录账号，无需问卷电话；拒绝跨机构和旧授权', async t => {
  t.mock.method(Message, 'updateOne', async () => ({}));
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
test('客户档案按机构和账号查原始答卷，工作台读取同一集合', async t => {
  const filters = [];
  t.mock.method(Reply, 'find', filter => {
    filters.push(filter);
    const query = { lean: async () => [] };
    for (const method of ['populate', 'sort', 'skip', 'limit', 'select']) query[method] = () => query;
    return query;
  });
  const read = staffRouter.stack.find(layer => layer.route?.path === '/replies').route.stack[0].handle;
  const customer = 'b'.repeat(24);
  for (const [query, expected] of [[{ customer }, 200], [{}, 200], [{ customer: '' }, 400]]) {
    const response = res();
    response.set = () => response;
    await read({ staff: { role: 'healthPlanner', tenantId: 'tenant' }, query }, response);
    assert.equal(response.code, expected);
  }
  assert.deepEqual(filters, [{ tenantId: 'tenant', customer, $or: [{ submittedBy: { $ne: null } }, { 'answers.subject': { $ne: '家人' } }] }, { tenantId: 'tenant' }]);
  const needsHelp = { followUpRequested: { $ne: false }, 'answers.goal': { $ne: '暂时没有需要' } };
  const expectedQueues = {
    unstarted: { ...needsHelp, handled: false, followUpStartedAt: null },
    active: { ...needsHelp, handled: false, followUpStartedAt: { $ne: null } },
    completed: { ...needsHelp, handled: true },
    unneeded: { $and: [{ $or: [{ followUpRequested: false }, { 'answers.goal': '暂时没有需要' }] }] },
  };
  for (const [queue, expectedFilter] of Object.entries(expectedQueues)) {
    const response = res();
    response.set = () => response;
    await read({ staff: { role: 'healthPlanner', tenantId: 'tenant' }, query: { customer, queue, page: '2' } }, response);
    assert.deepEqual(filters.at(-1), { ...filters[0], ...expectedFilter });
  }
});
test('监护、成年代填授权与联系人分别核验；旧版家人答卷不能写入本人档案', async t => {
  const receiptWrite = t.mock.method(Message, 'updateOne', async () => ({}));
  const actor = { _id: 'a'.repeat(24), tenantId:'tenant' };
  const member = { _id: 'b'.repeat(24), familyLinks: [{ linkedUser:actor._id, needsProxyAllowed:false }] };
  let child = null;
  t.mock.method(require('../src/utils/guardianChildAccess'), 'guardianChild', async () => child);
  t.mock.method(require('../src/utils/authorizedFamilyMember'), 'authorizedFamilyMember', async () => member);
  t.mock.method(Tenant, 'findOne', () => ({ lean: async () => ({ _id:'tenant', code:'jiayihui', name:'测试' }) }));
  const writes = t.mock.method(Reply,'create',async () => {});
  const body = { receipt:'a'.repeat(32), consent:true, contactChannel:'planner_chat', answers:Object.fromEntries(questions.map(q=>[q.key,q.multi?[q.options[0]]:q.options[0]])) };
  body.answers.subject='家人';
  async function send(extra,expected) {
    const response=res();
    await submit.stack[1].handle({user:actor,body:{...body,...extra}},response);
    assert.equal(response.code,expected);
  }
  await send({},400);
  await send({memberId:member._id},403);
  member.familyLinks[0].needsProxyAllowed=true;
  await send({memberId:member._id},200);
  await send({memberId:member._id,contactPerson:'submitter'},200);
  member.familyLinks[0].needsProxyAllowed=false;
  await send({memberId:member._id},403);
  child={child:member};
  await send({memberId:member._id},200);
  assert.equal(receiptWrite.mock.callCount(),3);
  assert.equal(receiptWrite.mock.calls[0].arguments[1].$setOnInsert.conversationId, member._id + '_planner');
  assert.deepEqual(writes.mock.calls.map(c=>[c.arguments[0].customer,c.arguments[0].submittedBy,c.arguments[0].contactUser]),[[member._id,actor._id,member._id],[member._id,actor._id,actor._id],[member._id,actor._id,actor._id]]);
});
test('重新进入时按机构和档案读取历史，代填人仅查看自己提交的答卷', async t => {
  const actor = { _id:'a'.repeat(24), tenantId:'tenant', name:'本人' };
  const member = { _id:'b'.repeat(24),name:'家人' };
  t.mock.method(Tenant,'findOne',()=>({lean:async()=>({_id:'tenant',code:'jiayihui',name:'机构'})}));
  t.mock.method(require('../src/utils/guardianChildAccess'),'guardianChild',async()=>({child:member}));
  const filters = [];
  t.mock.method(Reply,'find',filter=>{
    filters.push(filter);
    const q={lean:async()=>[{answers:{goal:'安排就医或复查'},createdAt:'2026-11-29'}]};
    for(const k of ['sort','limit','skip','select']) q[k]=()=>q;
    return q;
  });
  const route=router.stack.find(l=>l.route?.path==='/form').route;
  assert.equal(route.stack[0].handle,auth);
  for(const query of [{},{memberId:member._id}]) {
    const response=res(); response.set=()=>response;
    await route.stack[1].handle({user:actor,query},response);
    assert.equal(response.body.data.history[0].createdAt,'2026-11-29');
  }
  assert.equal(filters[0].customer,actor._id);
  assert.deepEqual(filters[1],{tenantId:'tenant',customer:member._id,submittedBy:actor._id});
});
test('开始或恢复跟进均保留待办，完成才关闭；旧页面不能覆盖别人的新状态', async t => {
  const route=staffRouter.stack.find(l=>l.route?.path==='/replies/:id/follow-up').route;
  const write=t.mock.method(Reply,'updateOne',async()=>({matchedCount:1}));
  const change=async(previous,next)=>{
    const response=res();
    await route.stack[0].handle({params:{id:'a'.repeat(32)},body:{previous,next},staff:{role:'healthPlanner',tenantId:'tenant'}},response);
    return response.code;
  };
  for(const previous of ['pending','completed']) {
    assert.equal(await change(previous,'active'),200);
    const [filter,update]=write.mock.calls.at(-1).arguments;
    assert.equal(filter.tenantId,'tenant');
    assert.equal(filter.handled,previous==='completed');
    assert.equal(update.$set.handled,false);
    assert.ok(update.$set.followUpStartedAt instanceof Date);
  }
  assert.equal(await change('active','completed'),200);
  assert.equal(write.mock.calls.at(-1).arguments[1].$set.handled,true);
  assert.equal(await change('pending','completed'),400);
  write.mock.mockImplementation(async()=>({matchedCount:0}));
  assert.equal(await change('active','completed'),409);
});
