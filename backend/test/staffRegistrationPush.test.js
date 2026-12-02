const test = require('node:test');
const assert = require('node:assert/strict');
const User = require('../src/models/User');
const Admin = require('../src/models/Admin');
const Device = require('../src/models/StaffPushDevice');
const Group = require('../src/models/InAppServiceGroup');
const Message = require('../src/models/Message');
const Order = require('../src/models/Order');
const { unreadCount } = require('../src/utils/staffPushUnreadCount');
const { sendRegistrations } = require('../src/utils/staffPush');
const planner = { _id: 'planner', tenantId: 'tenant', role: 'healthPlanner' };
function query(value) {
  return { select() { return this; }, sort() { return this; }, lean: async () => value };
}

test('badge adds pending registrations to existing messages and orders and drops them after handling', async t => {
  for (const model of [User, Group]) t.mock.method(model, 'find', () => query([]));
  t.mock.method(Message, 'countDocuments', async () => 2);
  t.mock.method(Order, 'countDocuments', async () => 1);
  let pending = 1;
  t.mock.method(User, 'countDocuments', async filter => {
    assert.deepEqual(filter, { tenantId: 'tenant', assignedHealthPlanner: { $in: ['planner', null] },
      isDeleted: { $ne: true }, registrationTaskStatus: 'pending' });
    return pending;
  });
  assert.equal(await unreadCount(planner), 4);
  pending = 0;
  assert.equal(await unreadCount(planner), 3);
  assert.equal(await unreadCount({ ...planner, role: 'familyDoctor' }), 2);
});

test('only the eligible planner device receives a registration alert once with its total badge', async t => {
  const device = { _id: 'dev', staffId: 'planner', tenantId: 'tenant' };
  t.mock.method(Device, 'find', () => query([device, { ...device, tenantId: 'other' }]));
  t.mock.method(Admin, 'find', filter => {
    assert.equal(filter.role, 'healthPlanner'); assert.equal(filter.staffStatus, 'active');
    return query([planner]);
  });
  t.mock.method(Device, 'findOne', filter => {
    assert.equal(filter.staffId, planner._id); assert.equal(filter.tenantId, planner.tenantId);
    return query({ token: 'device' });
  });
  t.mock.method(User, 'findOne', () => query({ _id: 'registration' }));
  let claimed = false;
  t.mock.method(User, 'updateOne', async (filter, update) => {
    assert.equal(filter.registrationTaskStatus, 'pending');
    assert.deepEqual(filter.assignedHealthPlanner.$in, ['planner', null]);
    assert.equal(filter.registrationPushDevices.$ne, update.$addToSet.registrationPushDevices);
    if (claimed) return { modifiedCount: 0 };
    claimed = true; return { modifiedCount: 1 };
  });
  const sent = [];
  for (let i = 0; i < 2; i++) await sendRegistrations({ startAt: new Date(0) },
    { send: async (...args) => sent.push(args) }, async () => 4);
  assert.deepEqual(sent, [['device', 4, '有新客户注册，请打开工作台查看。']]);
});
