const test = require('node:test');
const assert = require('node:assert/strict');
const { DEFAULT_POLICY, DEFAULT_TENANT_POLICY, validatePolicy, validateTenantPolicy, periodKeys, estimateTokens, actualUsage, budgetScopes, tenantBudgetScopes } = require('../src/utils/aiBudgetPolicy');

test('institution limits are isolated and accept only their own quota fields', () => {
  const own = '111111111111111111111111', other = '222222222222222222222222';
  assert.deepEqual(validateTenantPolicy(DEFAULT_TENANT_POLICY), DEFAULT_TENANT_POLICY);
  assert.throws(() => validateTenantPolicy({ ...DEFAULT_TENANT_POLICY, prices: {} }));
  assert.throws(() => validateTenantPolicy({ ...DEFAULT_TENANT_POLICY, dailyCalls: 0 }));
  const first = tenantBudgetScopes(DEFAULT_TENANT_POLICY, { tenantId: own, business: 'ocr' }, new Date('2026-10-30T01:00:00Z'));
  const second = tenantBudgetScopes(DEFAULT_TENANT_POLICY, { tenantId: other, business: 'ocr' }, new Date('2026-10-30T01:00:00Z'));
  assert.equal(first.length, 3);
  assert.ok(first.every(scope => scope.id.startsWith(`tenant:${own}:`)));
  assert.ok(second.every(scope => scope.id.startsWith(`tenant:${other}:`)));
  assert.deepEqual(tenantBudgetScopes(DEFAULT_TENANT_POLICY, { business: 'ocr' }, new Date()), []);
});

test('institution call ceiling stops the provider before send without spending another institution quota', async () => {
  const own = '111111111111111111111111', other = '222222222222222222222222';
  const counts = new Map();
  const db = {
    policy: async () => DEFAULT_POLICY,
    tenantPolicy: async () => ({ ...DEFAULT_TENANT_POLICY, dailyCalls: 1 }),
    circuit: async () => null,
    reserve: async scope => {
      const count = counts.get(scope.id) || 0;
      if (scope.calls && count >= scope.calls) return false;
      counts.set(scope.id, count + 1);
      return true;
    },
    counter: async id => ({ calls: counts.get(id) || 0 }),
    adjust: async (id, _tokens, _micros, calls) => { if (calls) counts.set(id, (counts.get(id) || 0) + calls); },
    insert: async () => {}, outcome: async () => {}, finish: async () => {},
  };
  const run = createBudgetRunner(db, () => new Date('2026-10-30T01:00:00Z'));
  let sent = 0;
  const call = tenantId => run({ provider: 'test', model: 'qwen-plus', messages: [{ content: 'synthetic' }], maxTokens: 10, context: { tenantId } }, async () => {
    sent++;
    return { choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } };
  });
  await call(own);
  await assert.rejects(call(own), /本机构今日额度/);
  await call(other);
  assert.equal(sent, 2);
});
const { createBudgetRunner, withAiContext } = require('../src/utils/aiBudget');

test('five dimension calls use their own circuit and a paused circuit does not send', async () => {
  const checked = [];
  const db = {
    policy: async () => DEFAULT_POLICY,
    circuit: async key => { checked.push(key); return key.endsWith(':health_summary') ? { paused: true } : null; },
    reserve: async () => true, insert: async () => {}, outcome: async () => {},
    adjust: async () => {}, finish: async () => {},
  };
  const run = createBudgetRunner(db);
  const call = context => run({ provider: 'qwen', model: 'qwen-plus', messages: [{ content: 'synthetic' }], maxTokens: 32, context },
    async () => { throw new Error('provider request was sent'); });
  await assert.rejects(call({ circuitScope: 'health_summary' }), error => error.code === 'AI_CIRCUIT_PAUSED' && /本次未发送模型请求/.test(error.message));
  await assert.rejects(call({}), /provider request was sent/);
  assert.deepEqual(checked, ['qwen:qwen-plus:health_summary', 'qwen:qwen-plus']);
});

test('provider error code is retained without copying a sensitive message', async () => {
  let settled;
  const db = {
    policy: async () => DEFAULT_POLICY, circuit: async () => null, reserve: async () => true,
    insert: async () => {}, outcome: async () => {}, adjust: async () => {},
    finish: async (_, record) => { settled = record; },
  };
  const run = createBudgetRunner(db);
  await assert.rejects(run({ provider: 'qwen', model: 'qwen3-vl-plus', messages: [{ content: 'synthetic' }], maxTokens: 32 },
    async () => ({ error: { code: 'model_not_found', message: 'sensitive upstream text' } })), /AI 服务返回异常/);
  assert.equal(settled.errorCode, 'model_not_found');
  assert.ok(!JSON.stringify(settled).includes('sensitive'));
});

test('OCR output failures retain distinct safe codes and messages', async () => {
  const records = [];
  const db = {
    policy: async () => DEFAULT_POLICY, circuit: async () => null, reserve: async () => true,
    insert: async () => {}, outcome: async () => {}, adjust: async () => {},
    finish: async (_, record) => { records.push(record); },
  };
  const run = createBudgetRunner(db);
  const options = { provider: 'qwen', model: 'qwen3-vl-plus', messages: [{ content: 'synthetic' }],
    maxTokens: 32, context: { business: 'ocr', reportId: 'a'.repeat(24), page: 4 } };
  const response = (content, finish_reason = 'stop') => ({
    choices: [{ message: { content }, finish_reason }],
    usage: { prompt_tokens: 2, completion_tokens: 2 },
  });
  await assert.rejects(run(options, () => response('', 'stop')), error => error.code === 'AI_EMPTY_RESPONSE' && /空内容/.test(error.message));
  await assert.rejects(run(options, () => response('{"items":[]}', 'length')), error => error.code === 'AI_OUTPUT_LENGTH' && /长度上限/.test(error.message));
  await assert.rejects(run(options, () => response('broken json')), error => error.code === 'AI_MALFORMED_RESPONSE' && /格式无效/.test(error.message));
  assert.deepEqual(records.map(record => record.errorCode), ['EMPTY_OUTPUT', 'OUTPUT_LENGTH', 'MALFORMED_JSON']);
});

test('policy rejects disabled token limits, malformed prices and invalid warning thresholds', () => {
  assert.deepEqual(validatePolicy(DEFAULT_POLICY), DEFAULT_POLICY);
  for (const patch of [{ dailyTokens: '100' }, { prices: { 'bad.model': { input: 1, output: 1 } } }, { warningPercent: 100 }, { prices: { qwen: { input: 1, output: '' } } }]) {
    assert.throws(() => validatePolicy({ ...DEFAULT_POLICY, ...patch }));
  }
  assert.equal('pageCalls' in validatePolicy({ ...DEFAULT_POLICY, pageCalls: 8, reportCalls: 400 }), false);
  assert.equal(actualUsage({ total_tokens: 100 }), null);
  assert.equal(actualUsage({ prompt_tokens: 20, completion_tokens: 30 }).total, 50);
});

test('budget periods use Shanghai time and report/page budgets survive day and job changes', () => {
  assert.deepEqual(periodKeys(new Date('2026-09-30T16:00:00Z')), { day: '2026-10-01', month: '2026-10' });
  const ctx = { business: 'ocr', reportId: 'report', page: 3 };
  const a = budgetScopes(DEFAULT_POLICY, ctx, new Date('2026-09-01'));
  const b = budgetScopes(DEFAULT_POLICY, { ...ctx, attemptId: 'new' }, new Date('2026-10-01'));
  assert.deepEqual(a.slice(-2), b.slice(-2));
  assert.ok(a.slice(-2).every(scope => scope.tokens == null && scope.calls == null));
  assert.ok(estimateTokens([{ content: [{ type: 'image_url' }, { type: 'text', text: '中文' }] }], 100).total > 16384);
});

test('Mongo integration: concurrent reservations, timeout accounting, circuits and management permissions', { skip: !process.env.AI_BUDGET_TEST_MONGO }, async t => {
  // Only an explicitly requested local server and a newly named disposable DB may be used.
  const uri = process.env.AI_BUDGET_TEST_MONGO;
  assert.match(uri, /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/?$/);
  const mongoose = require('mongoose');
  const dbName = `jiayicare_ai_budget_test_${require('crypto').randomUUID().replace(/-/g, '')}`;
  await mongoose.connect(uri, { dbName, serverSelectionTimeoutMS: 3000 });
  const { store, collection } = require('../src/utils/aiBudgetStore');
  const date = new Date('2026-09-12T04:00:00Z');
  const run = createBudgetRunner(store, () => date);
  const options = { provider: 'qwen', model: 'qwen-vl-plus', messages: [{ role: 'user', content: 'test' }], maxTokens: 100, context: { business: 'ocr', reportId: 'a'.repeat(24), page: 1 } };
  const success = () => Promise.resolve({ usage: { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50 }, choices: [{ message: { content: '{"items":[]}' }, finish_reason: 'stop' }] });
  const reset = async patch => {
    for (const name of ['ai_control', 'ai_budget_counters', 'ai_usage', 'ai_circuits', 'ai_control_audit']) await collection(name).deleteMany({});
    await collection('ai_control').insertOne({ _id: 'policy', ...DEFAULT_POLICY, revision: 0, ...patch });
  };
  try {
    await t.test('twenty simultaneous calls remain counted without a page call limit', async () => {
      await reset({ pageCalls: 3 });
      let sent = 0;
      const results = await Promise.allSettled(Array.from({ length: 20 }, () => run(options, async () => { sent++; return success(); })));
      assert.equal(sent, 20);
      assert.equal(results.filter(r => r.status === 'fulfilled').length, 20);
      const page = await collection('ai_budget_counters').findOne({ _id: `page:${options.context.reportId}:1` });
      const day = await collection('ai_budget_counters').findOne({ _id: 'day:2026-09-12' });
      assert.equal(page.calls, 20); assert.equal(page.tokens, 1000);
      assert.equal(day.calls, 20); assert.equal(day.tokens, 1000);
      assert.equal(await collection('ai_usage').countDocuments(), 20);
    });
    await t.test('timeouts retain reservations and trip persistent model circuit', async () => {
      await reset({ failureThreshold: 2 });
      let sent = 0;
      const send = async () => { sent++; const error = new Error('sensitive provider echo'); error.code = 'AI_TIMEOUT'; throw error; };
      await assert.rejects(run(options, send)); await assert.rejects(run(options, send));
      await assert.rejects(createBudgetRunner(store, () => date)(options, send), error => error.code === 'AI_PAGE_CIRCUIT_PAUSED');
      assert.equal(sent, 2);
      const day = await collection('ai_budget_counters').findOne({ _id: 'day:2026-09-12' });
      assert.equal(day.tokens, estimateTokens(options.messages, options.maxTokens).total * 2);
      const rows = await collection('ai_usage').find().toArray();
      assert.ok(rows.every(r => r.status === 'unknown' && r.actualTokens === null));
      assert.ok(!JSON.stringify(rows).includes('sensitive'));
      await store.outcome(`qwen:qwen-vl-plus:report:${options.context.reportId}:page:1`, false, 2);
      assert.equal((await store.circuit(`qwen:qwen-vl-plus:report:${options.context.reportId}:page:1`)).paused, true);
    });
    await t.test('daily global token ceiling is atomic and blocks before send', async () => {
      await reset({ dailyTokens: 1000 });
      let sent = 0, release, arrivals = 0;
      const gate = new Promise(resolve => { release = resolve; });
      const arrived = () => { if (++arrivals === 12) release(); };
      const calls = Array.from({ length: 12 }, () => run(options, async () => { sent++; arrived(); await gate; return success(); }).catch(error => { arrived(); throw error; }));
      const results = await Promise.allSettled(calls);
      assert.ok(sent <= 2); assert.ok(sent > 0);
      assert.ok(results.some(row => row.status === 'rejected'));
    });
    await t.test('known usage settles against snapshotted price; unknown price blocks money budgets', async () => {
      await reset({ dailyYuan: 10, prices: {} });
      await assert.rejects(run(options, success), /未配置单价/);
      assert.equal(await collection('ai_usage').countDocuments(), 0);
      await reset({ dailyYuan: 10, prices: { 'qwen-vl-plus': { input: 2, output: 8 } } });
      await run(options, success);
      const row = await collection('ai_usage').findOne({});
      assert.equal(row.costMicros, 160);
      assert.equal((await collection('ai_budget_counters').findOne({ _id: 'day:2026-09-12' })).micros, 160);
    });
    await t.test('OCR malformed responses stay local and successful missing usage remains reserved', async () => {
      await reset({ failureThreshold: 1 });
      await assert.rejects(run(options, async () => ({ ...(await success()), choices: [{ message: { content: 'invalid JSON' } }] })));
      await run(options, success);
      await reset({});
      await run(options, async () => ({ choices: [{ message: { content: '{"items":[]}' } }] }));
      assert.equal((await collection('ai_usage').findOne({})).status, 'unknown');
    });
    await t.test('pause blocks OCR only; deadline and database failure prevent provider requests', async () => {
      await reset({ ocrPaused: true });
      await assert.rejects(run(options, success), /暂停/);
      await run({ ...options, context: { business: 'other' } }, success);
      await reset({});
      await assert.rejects(run({ ...options, context: { ...options.context, deadline: date.getTime() - 1 } }, success), /时限/);
      let sent = false;
      const unavailable = createBudgetRunner({ ...store, policy: async () => { throw new Error('DB down'); } });
      await assert.rejects(unavailable(options, async () => { sent = true; return success(); }), /核验不可用/);
      assert.equal(sent, false);
    });
    await t.test('async context separates reports and counts evidence and supplement toward same page', async () => {
      await reset({});
      const base = { ...options, context: {} };
      await Promise.all(['b', 'c'].map(char => withAiContext({ business: 'ocr', reportId: char.repeat(24), page: 2, stage: 'supplement' }, () => run(base, success))));
      await withAiContext({ business: 'ocr', reportId: 'b'.repeat(24), page: 2, stage: 'evidence' }, () => run(base, success));
      assert.equal((await collection('ai_budget_counters').findOne({ _id: `page:${'b'.repeat(24)}:2` })).calls, 2);
      assert.equal((await collection('ai_budget_counters').findOne({ _id: `page:${'c'.repeat(24)}:2` })).calls, 1);
    });
    await t.test('platform budget API enforces roles and hides report-level controls', async () => {
      await reset({});
      require('express-async-errors');
      const express = require('express');
      const jwt = require('jsonwebtoken');
      const Admin = require('../src/models/Admin');
      const previousSecret = process.env.JWT_SECRET;
      process.env.JWT_SECRET = 'isolated-ai-budget-integration-test-only';
      const adminId = new mongoose.Types.ObjectId(), staffId = new mongoose.Types.ObjectId(), tenantAdminId = new mongoose.Types.ObjectId();
      const tenantId = new mongoose.Types.ObjectId(), otherTenantId = new mongoose.Types.ObjectId();
      await collection('tenants').insertMany([{ _id: tenantId, code: 'ai_budget_tenant', status: 'active', serviceScope: ['admin'] }, { _id: otherTenantId, code: 'ai_budget_other', status: 'active', serviceScope: ['admin'] }]);
      await Admin.collection.insertMany([{ _id: adminId, username: 'budget_admin', role: 'platformSuper' }, { _id: staffId, username: 'budget_staff', role: 'healthManager' }, { _id: tenantAdminId, username: 'budget_tenant', role: 'superadmin', tenantId }]);
      const app = express(); app.use(express.json()); app.use('/api/admin/ai-control', require('../src/routes/aiControl'));
      app.use((error, req, res, next) => res.status(500).json({ message: error.message }));
      const server = await new Promise(resolve => { const value = app.listen(0, '127.0.0.1', () => resolve(value)); });
      const base = `http://127.0.0.1:${server.address().port}/api/admin/ai-control`;
      const request = (path = '', body, actor = adminId, method = body ? 'POST' : 'GET') => fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt.sign({ type: 'admin', id: String(actor) }, process.env.JWT_SECRET)}` }, ...(body ? { body: JSON.stringify(body) } : {}) });
      try {
        assert.equal((await fetch(base)).status, 401);
        assert.equal((await request('', null, staffId)).status, 403);
        assert.equal((await request('', null, tenantAdminId)).status, 403);
        assert.equal((await request()).status, 200);
        assert.equal((await request('/policy', { policy: { ...DEFAULT_POLICY, paused: true }, revision: 0 }, adminId, 'PUT')).status, 200);
        assert.equal((await request('/policy', { policy: DEFAULT_POLICY, revision: 0 }, adminId, 'PUT')).status, 409);
        const reportId = new mongoose.Types.ObjectId();
        assert.equal((await request('/usage')).status, 403);
        assert.equal((await request('/reports')).status, 403);
        assert.equal((await request(`/reports/${reportId}/allowance`, { tokens: 10000, calls: 2 })).status, 403);
        assert.equal((await request(`/reports/${reportId}/resume`, {})).status, 403);
        const otherReportId = new mongoose.Types.ObjectId();
        await collection('medicalreports').insertMany([
          { _id: reportId, tenantId, title: 'Own paused report', aiStatus: 'pending', parseJob: { status: 'paused', message: 'timeout' } },
          { _id: otherReportId, tenantId: otherTenantId, title: 'Other tenant report', aiStatus: 'pending', parseJob: { status: 'paused' } },
        ]);
        assert.equal((await request('/tenant-paused-reports')).status, 403);
        const ownListResponse = await request('/tenant-paused-reports', null, tenantAdminId);
        assert.equal(ownListResponse.status, 200);
        const ownList = (await ownListResponse.json()).data;
        assert.deepEqual(ownList.map(row => row.id), [String(reportId)]);
        assert.equal((await request(`/tenant-reports/${otherReportId}/resume`, {}, tenantAdminId)).status, 409);
        assert.equal((await request(`/tenant-reports/${reportId}/resume`, {}, staffId)).status, 403);
        const staffRouter = require('../src/routes/staff');
        const originalSchedule = staffRouter.scheduleReportParse;
        staffRouter.scheduleReportParse = () => true;
        try {
          assert.equal((await request(`/tenant-reports/${reportId}/resume`, {}, tenantAdminId)).status, 200);
          assert.equal((await request(`/tenant-reports/${reportId}/resume`, {}, tenantAdminId)).status, 409);
          const changed = await collection('medicalreports').findOne({ _id: reportId });
          assert.equal(changed.parseJob.status, 'processing');
          const blocked = new mongoose.Types.ObjectId();
          const circuit = 'qwen:fixture:report:' + blocked + ':page:1';
          await collection('medicalreports').insertOne({ _id: blocked, tenantId, aiStatus: 'failed', parseJob: { status: 'failed' } });
          await collection('ai_circuits').insertOne({ _id: circuit, paused: true, failures: 5 });
          assert.deepEqual((await (await request('/tenant-paused-reports', null, tenantAdminId)).json()).data.map(row => row.id), [String(blocked)]);
          assert.equal((await request(`/tenant-reports/${blocked}/resume`, {}, tenantAdminId)).status, 200);
          assert.equal((await collection('ai_circuits').findOne({ _id: circuit })).paused, false);
          assert.equal((await request(`/tenant-reports/${blocked}/resume`, {}, tenantAdminId)).status, 409);
        } finally { staffRouter.scheduleReportParse = originalSchedule; }
      } finally {
        if (previousSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previousSecret;
        await new Promise(resolve => server.close(resolve));
      }
    });
  } finally {
    assert.match(mongoose.connection.name, /^jiayicare_ai_budget_test_[a-f\d]{32}$/);
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
