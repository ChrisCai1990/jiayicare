const test = require('node:test');
const assert = require('node:assert/strict');
const { deliverPending } = require('../src/utils/referralReminders');
const Referral = require('../src/models/Referral');
const Case = require('../src/models/ExpertConsultationCase');
const Admin = require('../src/models/Admin');
const User = require('../src/models/User');
const Device = require('../src/models/StaffPushDevice');
const query = value => ({ select() { return this; }, limit() { return this; }, lean: async () => value });

test('direct referral and MDT notify only active outstanding recipients once', async t => {
  const now = new Date();
  const direct = { _id: 'ref', createdAt: now, patientId: 'patient', toStaffId: 'a', status: 'pending', reminderStatus: 'queued' };
  const members = ['b', 'c'].map(staffId => ({ staffId, dispatchedAt: now, reminderStatus: 'queued' }));
  members[1].repliedAt = now;
  const row = { _id: 'case', patientId: 'patient', tenantId: 't', status: 'expert', members };
  t.mock.method(Referral, 'find', () => query([direct]));
  t.mock.method(Referral, 'findOneAndUpdate', filter => {
    if (direct.reminderStatus !== filter.reminderStatus) return query(null);
    direct.reminderStatus = 'claimed'; return query(direct);
  });
  t.mock.method(Referral, 'updateOne', async (_, update) => Object.assign(direct, update.$set));
  t.mock.method(Case, 'find', () => query([row]));
  const change = (filter, update) => {
    const match = filter.members.$elemMatch;
    const member = members.find(item => item.staffId === match.staffId && item.reminderStatus === match.reminderStatus);
    if (!member) return null;
    member.reminderStatus = update.$set['members.$.reminderStatus']; return row;
  };
  t.mock.method(Case, 'findOneAndUpdate', (filter, update) => query(change(filter, update)));
  t.mock.method(Case, 'updateOne', async (filter, update) => change(filter, update));
  t.mock.method(Admin, 'findOne', filter => query({ _id: filter._id, tenantId: 't' }));
  t.mock.method(User, 'exists', async filter => filter.tenantId === 't');
  t.mock.method(Device, 'find', filter => query([{ token: filter.staffId }]));
  const sent = [];
  const run = () => deliverPending({ startAt: now }, { send: async token => sent.push(token) }, async () => 1);
  await run(); await run();
  assert.deepEqual(sent, ['a', 'b']);
  assert.deepEqual(members.map(x => x.reminderStatus), ['sent', 'skipped']);
});
