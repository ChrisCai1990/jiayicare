const test = require('node:test');
const assert = require('node:assert/strict');
const { bindInvitationAtLogin } = require('../src/utils/invitationBinding');

test('an unresolved login receipt survives until questionnaire processing and binds once', async () => {
  const recipient = { _id: 'recipient', tenantId: 'tenant', referralCode: 'aaaaaaaaaaaa' };
  const sender = { _id: 'sender', referralCode: 'bbbbbbbbbbbb' };
  let senderAvailable = false;
  let bindings = 0;
  const users = {
    findOne(query) {
      return { select() {
        if (query._id === recipient._id) return recipient.invitedBy ? null : recipient;
        assert.equal(query.tenantId, recipient.tenantId);
        assert.deepEqual(query.isDeleted, { $ne: true });
        assert.deepEqual(query._id, { $ne: recipient._id });
        return senderAvailable && query.referralCode === sender.referralCode ? sender : null;
      } };
    },
    updateOne(query, update) {
      assert.equal(query.invitedBy, null);
      if (recipient.invitedBy) return;
      Object.assign(recipient, update.$set);
      if (update.$unset) {
        bindings++;
        for (const key of Object.keys(update.$unset)) delete recipient[key];
      }
    },
  };
  await bindInvitationAtLogin(recipient, sender.referralCode, null, users);
  assert.equal(recipient.pendingInviteCode, sender.referralCode);
  assert.equal(recipient.invitedBy, undefined);
  senderAvailable = true;
  await bindInvitationAtLogin(recipient, undefined, null, users);
  await bindInvitationAtLogin(recipient, sender.referralCode, null, users);
  assert.equal(recipient.invitedBy, sender._id);
  assert.equal(recipient.pendingInviteCode, undefined);
  assert.equal(bindings, 1);
});
