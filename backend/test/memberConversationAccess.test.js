const test = require('node:test');
const assert = require('node:assert/strict');
const service = require('../../shared/nutritionService.cjs');
const assigned = { assignedFamilyDoctor: 'doctor', assignedNutritionist: 'nutritionist' };

test('only the annual tier can chat with an assigned health advisor', () => {
  for (const membershipTier of ['basic', 'consumer365', 'therapy', 'enterprise', '', undefined]) {
    assert.ok(service.conversationNotice({ ...assigned, membershipTier }, 'doctor'));
  }
  assert.equal(service.conversationNotice({ ...assigned, membershipTier: 'annual' }, 'doctor'), '');
  assert.ok(service.conversationNotice({ membershipTier: 'annual' }, 'doctor'));
});

test('365 membership permits only manager and planner conversations', () => {
  const user = { ...assigned, membershipTier: 'consumer365', nutritionService: { enabled: true } };
  for (const role of ['manager', 'planner']) assert.equal(service.conversationNotice(user, role), '');
  for (const role of ['doctor', 'medicalAssistant', 'nutritionist']) assert.ok(service.conversationNotice(user, role));
});

test('nutrition dates include the last day in China and an explicit stop overrides assignment', () => {
  const user = { ...assigned, nutritionService: service.normalize({ enabled: true, start: '2026-12-01', end: '2026-12-01' }) };
  assert.equal(service.status(user, new Date('2026-11-30T15:59:59Z')), '未开始');
  assert.equal(service.status(user, new Date('2026-12-01T15:59:59Z')), '已开通');
  assert.equal(service.status(user, new Date('2026-12-01T16:00:00Z')), '已到期');
  user.nutritionService = { enabled: false };
  assert.ok(service.conversationNotice(user, 'nutritionist'));
  user.nutritionService = { enabled: true };
  assert.equal(service.conversationNotice(user, 'nutritionist'), '');
  assert.throws(() => service.normalize({ enabled: true, start: '2026-02-30' }));
  assert.equal(service.status(assigned), '已开通');
});

test('a closed channel rejects history, live stream and sending before querying messages', async () => {
  const routes = require('../src/routes/messages').stack.map(layer => layer.route).filter(Boolean);
  for (const [path, method] of [['/thread/:role', 'get'], ['/stream/:role', 'get'], ['/', 'post']]) {
    const handler = routes.find(route => route.path === path && route.methods[method]).stack.at(-1).handle;
    for (const [tier, role] of [['basic', 'doctor'], ['consumer365', 'medicalAssistant'], ['annual', 'nutritionist']]) {
      const req = { user: { ...assigned, membershipTier: tier, nutritionService: { enabled: false } }, params: { role }, body: { to: role } };
      const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
      await handler(req, res);
      assert.equal(res.code, 403);
      assert.equal(res.body.code, 'CONVERSATION_SERVICE_CLOSED');
    }
  }
});
