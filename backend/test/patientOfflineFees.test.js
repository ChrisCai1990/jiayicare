const { test } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const User = require('../src/models/User');
const Fee = require('../src/models/PatientOfflineFee');
const build = require('../src/routes/patientOfflineFees');

test('assigned patient can record, retry and retrieve an offline fee', async t => {
  const patientId = new mongoose.Types.ObjectId();
  const staffId = new mongoose.Types.ObjectId();
  const tenantId = new mongoose.Types.ObjectId();
  let scope = [patientId];
  const routes = build({ getVisiblePlanPatientIds: async () => scope }).stack.map(layer => layer.route);
  const rows = [];
  const matches = (row, query) => Object.entries(query).every(([key, value]) => String(row[key]) === String(value));
  t.mock.method(User, 'findOne', () => ({ select: () => ({ lean: async () => ({ _id: patientId, tenantId }) }) }));
  t.mock.method(Fee, 'create', async fields => {
    if (rows.some(row => row._id === fields._id)) throw Object.assign(new Error('duplicate'), { code: 11000 });
    const row = new Fee(fields);
    await row.validate();
    rows.push(row.toObject());
    return row;
  });
  t.mock.method(Fee, 'find', query => ({ sort: () => ({ lean: async () => rows.filter(row => matches(row, query)) }) }));
  t.mock.method(Fee, 'findOne', query => ({ lean: async () => rows.find(row => matches(row, query)) }));
  async function call(method, body) {
    const req = { params: { id: String(patientId) }, staff: { _id: staffId, name: '经办人' }, body };
    const res = { code: 200, set() { return this; }, status(n) { this.code = n; return this; }, json(data) { this.body = data; } };
    const handlers = routes.find(route => route.methods[method]).stack;
    let authorized = false;
    await handlers.at(-2).handle(req, res, () => { authorized = true; });
    if (authorized) await handlers.at(-1).handle(req, res, err => { throw err; });
    return res;
  }
  const body = { requestId: require('crypto').randomUUID(), item: '年费', amount: '123.45', paidOn: '2026-12-02', method: '转账', reference: '回单123' };
  assert.equal((await call('post', body)).code, 201);
  assert.equal((await call('post', body)).code, 200);
  assert.equal((await call('post', { ...body, amount: '9' })).code, 409);
  const records = (await call('get')).body.data;
  assert.equal(records.length, 1);
  assert.equal(records[0].amountFen, 12345);
  assert.equal(records[0].reference, '回单123');
  assert.equal((await call('post', { ...body, paidOn: '2026-02-31' })).code, 400);
  scope = [];
  assert.equal((await call('get')).code, 403);
  assert.equal((await call('post', body)).code, 403);
});
