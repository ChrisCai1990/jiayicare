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
  async function call(method, body, actorTenant = tenantId) {
    const req = { params: { id: String(patientId) }, staff: { _id: staffId, tenantId: actorTenant, name: '经办人' }, body };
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
    return { select: () => ({ lean: async () => [staffId, otherStaff].filter(id => filter._id.$in.includes(String(id)))
      .map(id => ({ _id: id, name: '服务人员', role: 'healthManager' })) }) };
  });
  const split = { ...entry, submissionId: require('node:crypto').randomUUID(), allocations: [
    { staffId: String(staffId), amountFen: 10000 }, { staffId: String(otherStaff), amountFen: 2345 },
  ] };
  assert.equal((await call('post', { ...split, allocations: split.allocations.slice(0, 1) })).code, 400);
  assert.equal((await call('post', { ...split, allocations: [{ staffId: String(new mongoose.Types.ObjectId()), amountFen: 12345 }] })).code, 400);
  const first = await call('post', split);
  assert.equal(first.code, 201);
  assert.equal(first.body.data.allocations[1].amountFen, 2345);
  assert.equal((await call('post', split)).code, 200);
  assert.equal((await call('post', { ...split, allocations: [] })).code, 409);
  const otherTenant = new mongoose.Types.ObjectId();
  assert.equal((await call('get', null, otherTenant)).code, 404);
  assert.equal((await call('post', body, otherTenant)).code, 404);
  scope = [];
  assert.equal((await call('get')).code, 403);
  assert.equal((await call('post', body)).code, 403);
});
