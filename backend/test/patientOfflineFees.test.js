const { test } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const User = require('../src/models/User');
const Fee = require('../src/models/PatientOfflineFee');
const build = require('../src/routes/patientOfflineFees');

test('assigned patient can record, retry and retrieve an offline fee', async t => {
  const patientId = new mongoose.Types.ObjectId();
  const otherStaff = new mongoose.Types.ObjectId();
  const staffId = new mongoose.Types.ObjectId();
  const tenantId = new mongoose.Types.ObjectId();
  let scope = [patientId];
  const routes = build({ getVisiblePlanPatientIds: async () => scope }).stack.map(layer => layer.route);
  const rows = [];
  const matches = (row, query) => Object.entries(query).every(([key, value]) => String(row[key]) === String(value));
  t.mock.method(User, 'findOne', query => ({ select: () => ({ lean: async () => matches({ _id: patientId, tenantId }, { _id: query._id, tenantId: query.tenantId }) ? { _id: patientId, tenantId, assignedHealthManager: staffId, assignedNutritionist: otherStaff } : null }) }));
  t.mock.method(Fee, 'create', async fields => {

    const row = new Fee(fields);
    await row.validate();
    if (rows.some(stored => stored._id === fields._id)) throw Object.assign(new Error('duplicate'), { code: 11000 });
    rows.push(row.toObject());
    return row;
  });
  t.mock.method(Fee, 'find', query => ({ sort: () => ({ lean: async () => rows.filter(row => matches(row, query)) }) }));
  t.mock.method(Fee, 'findOne', query => ({ lean: async () => rows.find(row => matches(row, query)) }));
  async function call(method, body, actorTenant = tenantId, actor = staffId) {
    const req = { params: { id: String(patientId) }, staff: { _id: actor, tenantId: actorTenant, name: '经办人' }, body };
    const res = { code: 200, set() { return this; }, status(n) { this.code = n; return this; }, json(data) { this.body = data; } };
    const handlers = routes.find(route => route.methods[method]).stack;
    let authorized = false;
    await handlers.at(-2).handle(req, res, () => { authorized = true; });
    if (authorized) await handlers.at(-1).handle(req, res, err => { throw err; });
    return res;
  }
  const body = { item: '年费', amount: '123.45', paidOn: '2026-12-02', method: '转账', reference: '回单123' };
  const concurrent = await Promise.all([call('post', body), call('post', { ...body, reference: ' 回单１２３ ' })]);
  assert.deepEqual(concurrent.map(res => res.code).sort(), [200, 201]);
  assert.equal((await call('post', body)).code, 200);
  assert.equal((await call('post', { ...body, amount: '9' })).code, 409);
  const records = (await call('get')).body.data;
  assert.equal(records.length, 1);
  assert.deepEqual(records[0].attributionLabels, []);
  assert.equal(records[0].amountFen, 12345);
  assert.equal(records[0].reference, '回单123');
  assert.equal(records[0].recorderName, '经办人');
  assert.equal(records[0].paidOn, body.paidOn);
  assert.equal(records[0].method, body.method);
  assert.equal((await call('post', { ...body, reference: ' ' })).code, 400);
  assert.equal((await call('post', { ...body, reference: '回单124' })).code, 201);
  assert.equal((await call('post', { ...body, paidOn: '2026-02-31' })).code, 400);
  assert.equal(records[0].listPriceFen, 12345);
  const discounted = { ...body, reference: '折扣1', listPrice: '150.00' };
  assert.equal((await call('post', discounted)).code, 400);
  assert.equal((await call('post', { ...discounted, discountReason: '   ' })).code, 400);
  const saved = await call('post', { ...discounted, discountReason: '续费优惠' });
  assert.equal(saved.code, 201);
  assert.equal(saved.body.data.listPriceFen, 15000);
  assert.equal(saved.body.data.amountFen, 12345);
  assert.equal(saved.body.data.discountReason, '续费优惠');
  const entry = { ...body, reference: '', submissionId: require('node:crypto').randomUUID() };
  const attempts = await Promise.all([call('post', entry), call('post', entry)]);
  assert.deepEqual(attempts.map(reply => reply.code).sort(), [200, 201]);
  assert.equal(attempts[0].body.data._id, attempts[1].body.data._id);
  assert.equal((await call('post', { ...entry, amount: '1' })).code, 409);
  assert.equal((await call('post', { ...entry, submissionId: require('node:crypto').randomUUID() })).code, 201);
  t.mock.method(require('../src/models/Admin'), 'find', filter => {
    assert.equal(String(filter.tenantId), String(tenantId));
    return { select: () => ({ lean: async () => [staffId, otherStaff].filter(id => filter._id.$in.map(String).includes(String(id)))
      .map(id => ({ _id: id, name: '服务人员', role: 'healthManager' })) }) };
  });
  const split = { ...entry, submissionId: require('node:crypto').randomUUID(), allocations: [
    { staffId: String(staffId), amountFen: 10000 }, { staffId: String(otherStaff), amountFen: 2345 },
  ] };
  assert.equal((await call('post', { ...split, allocations: split.allocations.slice(0, 1) })).code, 400);
  assert.equal((await call('post', { ...split, allocations: [{ staffId: String(new mongoose.Types.ObjectId()), amountFen: 12345 }] })).code, 400);
  const first = await call('post', split);
  assert.equal(first.code, 201);
  assert.equal(first.body.data.myVolumeFen, 10000);
  assert.equal(first.body.data.allocations, undefined);
  const otherView = (await call('get', null, tenantId, otherStaff)).body.data.find(row => row._id === first.body.data._id);
  assert.equal(otherView.myVolumeFen, 2345);
  assert.equal(otherView.allocations, undefined);
  assert.equal(otherView.recorderShares, undefined);
  assert.deepEqual(first.body.data.recorderShares.map(row => row.amountFen), [10000, 2345]);
  assert.deepEqual(otherView.attributionLabels, ['健管专员团队']);
  assert.equal((await call('post', split)).code, 200);
  assert.equal((await call('post', { ...split, allocations: [] })).code, 409);
  t.mock.method(require('../src/models/Admin'), 'findOne', q => {
    assert.equal(String(q.tenantId), String(tenantId));
    return { select: () => ({ lean: async () => String(q._id) === String(otherStaff) ? { _id: otherStaff, name: '实际推广人' } : null }) };
  });
  const delegated = { ...entry, submissionId: require('node:crypto').randomUUID(), promoterId: String(otherStaff) };
  const delegatedResult = await call('post', delegated);
  assert.equal(delegatedResult.code, 201);
  assert.equal(delegatedResult.body.data.promoterName, '实际推广人');
  assert.equal(delegatedResult.body.data.recorderName, '经办人');
  assert.equal((await call('post', delegated)).code, 200);
  assert.equal((await call('post', { ...delegated, promoterId: '' })).code, 409);
  const corrected = rows.find(row => row._id === delegatedResult.body.data._id);
  corrected.promotionHistory = [{ fromId: staffId, toId: otherStaff, actorId: staffId, at: new Date(), reason: '归属更正' }];
  const history = (await call('get')).body.data.find(row => row._id === corrected._id).promotionHistory;
  assert.equal(history[0].fromName, '服务人员');
  assert.equal(history[0].toRole, 'healthManager');
  assert.equal(history[0].actorName, '服务人员');
  assert.equal((await call('get', null, tenantId, otherStaff)).body.data.find(row => row._id === corrected._id).promotionHistory, undefined);
  const productId = new mongoose.Types.ObjectId();
  t.mock.method(require('../src/models/Product'), 'find', query => {
    assert.equal(String(query.tenantId), String(tenantId));
    return { select: () => ({ lean: async () => [{ _id: productId, name: '产品一' }] }) };
  });
  let catalogName = '产品一';
  t.mock.method(require('../src/models/Product'), 'findOne', query => {
    assert.equal(String(query.tenantId), String(tenantId));
    assert.equal(query.status, 'on');
    return { select: () => ({ lean: async () => catalogName ? { name: catalogName, businessAllocations: [{ key: 'nutrition', name: '营养', teamRole: 'nutritionist', revenueSharePercent: 100 }] } : null }) };
  });
  const catalogFee = { ...entry, item: catalogName, itemProductId: String(productId), submissionId: require('node:crypto').randomUUID() };
  assert.equal((await call('post', catalogFee)).code, 201);
  assert.equal(String(rows.at(-1).itemProductId), String(productId));
  assert.equal(String(rows.at(-1).allocations[0].staffId), String(otherStaff));
  assert.equal(rows.at(-1).allocations[0].amountFen, 12345);
  catalogName = '';
  assert.equal((await call('post', catalogFee)).code, 200);
  assert.equal((await call('post', { ...catalogFee, submissionId: require('node:crypto').randomUUID() })).code, 400);
  let teamLookups = 0;
  t.mock.method(require('../src/models/Team'), 'find', query => {
    teamLookups++;
    assert.equal(query.name, '金霞组');
    assert.equal(String(query.tenantId), String(tenantId));
    return { select: () => ({ limit: () => ({ lean: async () => [{ mentorId: staffId }] }) }) };
  });
  const businessEntry = { ...entry, submissionId: require('node:crypto').randomUUID(), businessAllocations: [
    { businessType: 'service', teamRole: 'medicalAssistant', amountFen: 8000 },
    { businessType: 'product', teamRole: 'healthManager', childProductId: String(productId), amountFen: 3000 },
    { businessType: 'enterprise', amountFen: 1345 },
  ] };
  const businessResult = await call('post', businessEntry);
  assert.equal(businessResult.code, 201);
  assert.equal(businessResult.body.data.businessAllocations, undefined);
  assert.equal(businessResult.body.data.myVolumeFen, 11000);
  const bystander = (await call('get', null, tenantId, otherStaff)).body.data.find(row => row._id === businessResult.body.data._id);
  assert.deepEqual(bystander.attributionLabels, ['就医专员团队', '产品一 · 健管专员团队', '企业资源']);
  assert.equal(bystander.myVolumeFen, 0);
  assert.equal(bystander.businessAllocations, undefined);
  assert.equal(bystander.recorderShares, undefined);
  const recorderView = (await call('get')).body.data.find(row => row._id === businessResult.body.data._id);
  assert.deepEqual(recorderView.recorderShares.map(row => row.amountFen), [8000, 3000, 1345]);
  assert.equal(recorderView.recorderShares[2].recipient, '企业');
  const stored = rows.find(row => row._id === businessResult.body.data._id);
  assert.equal(stored.businessAllocations[0].fallbackTeam, '金霞组');
  assert.equal(stored.businessAllocations[1].productName, '产品一');
  assert.equal(stored.businessAllocations[2].staffId, undefined);
  assert.deepEqual(stored.allocations.map(row => row.amountFen), [11000]);
  assert.equal((await call('post', businessEntry)).code, 200);
  assert.equal(teamLookups, 1);
  const { resolveRows } = require('../src/utils/offlineFeeBusinessAllocations');
  const direct = await resolveRows([businessEntry.businessAllocations[0]], { tenantId, assignedMedicalAssistant: otherStaff });
  assert.equal(String(direct.allocations[0].staffId), String(otherStaff));
  assert.equal(teamLookups, 1);
  const otherTenant = new mongoose.Types.ObjectId();
  assert.equal((await call('get', null, otherTenant)).code, 404);
  assert.equal((await call('post', body, otherTenant)).code, 404);
  scope = [];
  assert.equal((await call('get')).code, 403);
  assert.equal((await call('post', body)).code, 403);
});

test('percent allocation tracks receipts and distributes cent differences deterministically', () => {
  const { splitFeeByPercent } = require('../../shared/offlineFeePercent.cjs');
  const { normalizeRows } = require('../src/utils/offlineFeeBusinessAllocations');
  assert.deepEqual(splitFeeByPercent(2384000, [4000,3000,2000,1000]), [953600,715200,476800,238400]);
  assert.deepEqual(splitFeeByPercent(101, [5000,5000]), [51,50]);
  assert.deepEqual(splitFeeByPercent(100, [5000,0]), [50,0]);
  const rows = [51,50].map(amountFen => ({ businessType: 'enterprise', amountFen, shareBps: 5000 }));
  assert.equal(normalizeRows(rows, 101)[0].shareBps, 5000);
  assert.throws(() => normalizeRows(rows.map(row => ({ ...row, shareBps: 4000 })), 101));
  assert.throws(() => normalizeRows([...rows].reverse(), 101));
  const mixed = [{ businessType: 'enterprise', amountFen: 101 }, { businessType: 'service', teamRole: 'nutritionist', shareBps: 5000, amountFen: 102 }];
  assert.equal(normalizeRows(mixed, 203)[0].amountFen, 101);
  assert.throws(() => normalizeRows(mixed, 205));
});

test('selected catalog price apportions the actual receipt using mall weights', () => {
  const { catalogRows } = require('../src/utils/offlineFeeBusinessAllocations');
  const rules = [{ key: 'service', name: '服务', teamRole: 'nutritionist', revenueSharePercent: 75 },
    { key: 'resource', name: '资源', businessType: 'enterprise', revenueSharePercent: 25 }];
  const product = { businessAllocations: [], servicePrices: [{ label: '年度', businessAllocations: rules }] };
  assert.deepEqual(catalogRows(product, '年度', 8000).map(row => row.amountFen), [6000, 2000]);
  assert.deepEqual(catalogRows(product, '', 8000), []);
});

test('recorder can hand off part then all of a personal share with conflict protection', async t => {
  const tenantId = new mongoose.Types.ObjectId(), patientId = new mongoose.Types.ObjectId();
  const recorder = new mongoose.Types.ObjectId(), old = new mongoose.Types.ObjectId(), nextId = new mongoose.Types.ObjectId();
  let fee = { _id: 'receipt', tenantId, patientId, recordedBy: recorder, amountFen: 680000,
    allocations: [{ staffId: old, role: 'nutritionist', amountFen: 440000 }],
    businessAllocations: [{ teamRole: 'nutritionist', businessType: 'service', staffName: '原负责人', staffId: old, amountFen: 440000 },
      { teamRole: 'enterpriseResource', businessType: 'enterprise', amountFen: 240000 }] };
  const patient = { _id: patientId, tenantId };
  t.mock.method(User, 'findOne', () => ({ select: () => ({ lean: async () => patient }) }));
  t.mock.method(Fee, 'findOne', query => ({ lean: async () => String(query.recordedBy) === String(recorder) ? { ...fee, businessAllocations: fee.businessAllocations.slice() } : null }));
  t.mock.method(require('../src/models/Admin'), 'findOne', query => {
    assert.equal(query.role, 'nutritionist');
    assert.deepEqual(query.tenantId, tenantId);
    return { select: () => ({ lean: async () => ({ _id: query._id, role: 'nutritionist', name: String(query._id) === String(nextId) ? '接手人' : '原负责人' }) }) };
  });
  t.mock.method(Fee, 'findOneAndUpdate', (query, update) => ({ lean: async () => {
    assert.deepEqual(query.handoffRevision, fee.handoffRevision || { $in: [null, 0] });
    fee = { ...fee, ...update.$set, handoffs: [...(fee.handoffs || []), ...(update.$push.handoffs.$each || [update.$push.handoffs])] };
    return fee;
  } }));
  const route = build({ getVisiblePlanPatientIds: async () => [patientId] }).stack.find(layer => layer.route.methods.post && layer.route.path.endsWith('/handoff')).route;
  async function move(amountFen, revision, actor = recorder, toId = nextId) {
    const req = { staff: { _id: actor, tenantId, name: '经办人' }, params: { id: String(patientId), feeId: 'receipt', index: '0' },
      body: { amountFen, revision, toId: String(toId), reason: '服务交接' } };
    const res = { code: 200, status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
    for (const entry of route.stack.slice(2)) {
      let advance = false;
      await entry.handle(req, res, err => { if (err) throw err; advance = true; });
      if (!advance) break;
    }
    return res;
  }
  assert.equal((await move(100000, 0, old)).code, 403);
  assert.equal((await move(0, 0)).code, 400);
  assert.equal((await move(100000, 0)).code, 200);
  assert.deepEqual(fee.allocations.map(a => a.amountFen), [340000, 100000]);
  assert.equal((await move(100000, 0)).code, 409);
  assert.equal((await move(340000, 1)).code, 200);
  assert.deepEqual(fee.allocations.map(a => [String(a.staffId), a.amountFen]), [[String(nextId), 440000]]);
  assert.equal(fee.businessAllocations.at(-1).amountFen, 240000);
  assert.equal(fee.originalAttribution.businessAllocations[0].amountFen, 440000);
  assert.equal(fee.handoffs.length, 2);
  const amountsRoute = build({ getVisiblePlanPatientIds: async () => [patientId] }).stack.find(layer => layer.route.path.endsWith('/amounts')).route;
  async function adjust(amounts, revision, actor = recorder, additions = []) {
    const req = { staff: { _id: actor, tenantId, name: '经办人' }, params: { id: String(patientId), feeId: 'receipt' }, body: { amounts, revision, additions, reason: '更正分摊' } };
    const res = { code: 200, status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
    for (const entry of amountsRoute.stack.slice(2)) {
      let advance = false;
      await entry.handle(req, res, err => { if (err) throw err; advance = true; });
      if (!advance) break;
    }
    return res;
  }
  assert.equal((await adjust([0, 100000, 580000], 2, old)).code, 403);
  assert.equal((await adjust([0, 100000, 580000], 1)).code, 409);
  assert.equal((await adjust([0, 100000, 590000], 2)).code, 400);
  assert.equal((await adjust([0, 100000, 580000], 2)).code, 200);
  assert.deepEqual(fee.businessAllocations.map(r => r.amountFen), [0, 100000, 580000]);
  assert.deepEqual(fee.allocations.map(a => [String(a.staffId), a.amountFen]), [[String(nextId), 100000]]);
  assert.equal((await move(0, 3, recorder, old)).code, 200);
  assert.deepEqual(fee.businessAllocations.map(r => r.amountFen), [0, 100000, 580000]);
  assert.equal(String(fee.businessAllocations[0].staffId), String(old));
  const audit = fee.handoffs.at(-1);
  assert.deepEqual([audit.fromName, audit.toName, audit.amountFen, audit.reason, audit.actorName],
    ['接手人', '原负责人', 0, '服务交接', '经办人']);
  assert.ok(audit.at instanceof Date);
  const product = new mongoose.Types.ObjectId(), expert = new mongoose.Types.ObjectId();
  for (const [model, id, status, name] of [['Product', product, 'on', '产品甲'], ['MedicalExpert', expert, 'active', '专家乙']]) {
    t.mock.method(require('../src/models/' + model), 'findOne', filter => {
      assert.deepEqual(filter, { _id: String(id), tenantId, status });
      return { select: () => ({ lean: async () => ({ _id: id, name }) }) };
    });
  }
  const extras = [{ type: 'productUse', id: String(product), quantity: 2 }, { type: 'expertCollaboration', id: String(expert), collaboration: '联合评估' }];
  const amounts = [0, 100000, 480000, 60000, 40000];
  assert.equal((await adjust(amounts, 4, recorder, [{ ...extras[0], quantity: 0 }, extras[1]])).code, 400);
  const saved = await adjust(amounts, 4, recorder, extras);
  assert.equal(saved.code, 200);
  assert.deepEqual(saved.body.data.recorderShares.slice(-2).map(r => r.recipient), ['产品甲 × 2', '专家乙 · 联合评估']);
  assert.deepEqual(fee.handoffs.slice(-2).map(r => [r.label, r.previousFen, r.amountFen]), [['新增 · 产品使用', 0, 60000], ['新增 · 专家协同', 0, 40000]]);
  assert.equal((await adjust(amounts, 4, recorder, extras)).code, 409);

});
