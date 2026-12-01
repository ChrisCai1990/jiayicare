const { test } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const router = require('../src/routes/hospitalMail');
const Plan = require('../src/models/HealthPlan');
const User = require('../src/models/User');

test('assigned planner previews the hospital form and one version can be submitted once', async t => {
  const planner = new mongoose.Types.ObjectId();
  const tenant = new mongoose.Types.ObjectId();
  const plan = new mongoose.Types.ObjectId();
  const staff = { _id: planner, tenantId: tenant, role: 'healthPlanner', email: 'planner@example.test' };
  const query = data => ({ select() { return this; }, lean: async () => data });
  const settings = { recipient: 'hospital@example.test', packages: ['A1b套餐', '示例套餐'], planner };
  let patient = { name: '测试客户', idNumber: '11010519491231002X', phone: '13000000000' };
  t.mock.method(Plan, 'findOne', () => query({ _id: plan, patientId: plan, updatedAt: new Date(0) }));
  t.mock.method(User, 'findOne', filter => {
    assert.equal(filter.tenantId, tenant);
    return query(patient);
  });
  t.mock.method(mongoose.model('HospitalMailSettings'), 'findById', () => query(settings));
  t.mock.method(mongoose.model('Admin'), 'findOne', () => query({ _id: planner, name: '测试规划师' }));
  let task;
  const Handoff = mongoose.model('HospitalMailHandoff');
  t.mock.method(Handoff, 'findOne', filter => query(task && (!filter.planner || String(filter.planner) === String(task.planner)) ? task : null));
  t.mock.method(Handoff, 'create', async fields => { task = fields; });
  t.mock.method(Handoff, 'updateOne', async (filter, update) => {
    if (filter.state && task.state !== filter.state) return { modifiedCount: 0 };
    Object.assign(task, update.$set);
    return { modifiedCount: 1 };
  });
  let binding;
  const Binding = mongoose.model('HospitalMailBinding');
  t.mock.method(Binding, 'findOne', () => query(binding));
  t.mock.method(Binding, 'updateOne', async (_, update) => { binding = update.$set; });
  let delivery;
  const Delivery = mongoose.model('HospitalMailDelivery');
  t.mock.method(Delivery, 'create', async record => {
    if (delivery) throw Object.assign(new Error(), { code: 11000 });
    delivery = record;
  });
  t.mock.method(Delivery, 'updateOne', async (filter, update) => {
    if (filter.state && delivery.state !== filter.state) return { modifiedCount: 0 };
    Object.assign(delivery, update.$set);
    return { modifiedCount: 1 };
  });
  // Mock only the child process in this route test. The separate workbook check exercises Python.
  const child = require('node:child_process');
  const calls = [];
  t.mock.method(child, 'execFile', (_, args, options, cb) => ({
    stdin: { on() {}, end(payload) {
      const job = JSON.parse(payload);
      calls.push(job);
      cb(null, job.action === 'render' ? Buffer.from(JSON.stringify(job.fields)).toString('base64') : '');
    } },
  }));
  const oldKey = process.env.HOSPITAL_MAIL_SECRET;
  process.env.HOSPITAL_MAIL_SECRET = 'test-only';
  t.after(() => { if (oldKey === undefined) delete process.env.HOSPITAL_MAIL_SECRET; else process.env.HOSPITAL_MAIL_SECRET = oldKey; });
  async function call(path, method, body, role = staff.role) {
    const layer = router.stack.find(l => l.route?.path === path && l.route.methods[method]);
    const res = { code: 200, set() {}, status(code) { this.code = code; return this; }, json(value) { this.value = value; } };
    await layer.route.stack[0].handle({ staff: { ...staff, role }, body, params: { id: String(plan) } }, res, err => { throw err; });
    return res;
  }
  assert.equal((await call('/binding', 'put', { code: 'example' }, 'healthManager')).code, 403);
  await call('/binding', 'put', { code: 'example', email: 'foreign@example.test' });
  assert.equal(calls[0].to, staff.email);
  assert.notEqual(binding.credential, 'example');
  const selection = { packageName: '示例套餐', addons: '', to: 'foreign@example.test' };
  assert.equal((await call('/plans/:id/preview', 'post', selection)).code, 403);
  const handoff = { ...selection, planVersion: new Date(0).toISOString() };
  assert.equal((await call('/plans/:id/handoff', 'post', handoff)).code, 403);
  assert.equal((await call('/plans/:id/handoff', 'post', { ...handoff, packageName: '' }, 'familyDoctor')).code, 400);
  assert.equal((await call('/plans/:id/handoff', 'post', handoff, 'familyDoctor')).value.data.state, 'ready');
  assert.equal((await call('/plans/:id/handoff', 'post', handoff, 'familyDoctor')).value.data.state, 'ready');
  assert.equal(calls.filter(c => c.action === 'send').length, 0);
  const preview = (await call('/plans/:id/preview', 'post', selection)).value.data;
  assert.equal(preview.recipient, settings.recipient);
  const request = { ...selection, token: preview.token };
  assert.equal((await call('/plans/:id/send', 'post', { ...request, addons: '变更' })).code, 409);
  assert.equal((await call('/plans/:id/send', 'post', request)).code, 200);
  const job = calls.find(c => c.action === 'send');
  assert.equal(JSON.parse(Buffer.from(job.file, 'base64')).packageName, '示例套餐');
  assert.equal(job.file, preview.file);
  assert.equal(job.to, settings.recipient);
  assert.equal(delivery.state, 'submitted');
  assert.equal((await call('/plans/:id/send', 'post', request)).code, 409);
  assert.equal(calls.filter(c => c.action === 'send').length, 1);
  patient = null;
  assert.equal((await call('/plans/:id/preview', 'post', selection)).code, 403);
});
