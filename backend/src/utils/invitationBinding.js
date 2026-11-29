async function bindInvitationAtLogin(user, inviteCode, inheritedInviter, users = require('../models/User')) {
  const input = String(inviteCode || '').trim().toLowerCase();
  const code = /^[a-f0-9]{12}$/.test(input) && input !== user.referralCode ? input : '';
  if (user.invitedBy || !(code || inheritedInviter || user.pendingInviter || user.pendingInviteCode)) return;

  // Keep the receipt on the recipient's account before resolving it. Older clients
  // discard their local copy as soon as the login request succeeds.
  if (code || inheritedInviter) {
    const receipt = {};
    if (code) receipt.pendingInviteCode = code;
    if (inheritedInviter) receipt.pendingInviter = inheritedInviter;
    await users.updateOne({
      _id: user._id, invitedBy: null, pendingInviter: null, pendingInviteCode: { $in: [null, ''] },
    }, { $set: receipt });
  }
  const pending = await users.findOne({ _id: user._id, invitedBy: null }).select('pendingInviter pendingInviteCode tenantId');
  if (!pending) return;
  const eligible = { tenantId: pending.tenantId, isDeleted: { $ne: true }, _id: { $ne: user._id } };
  let inviter;
  if (pending.pendingInviter && String(pending.pendingInviter) !== String(user._id)) {
    inviter = await users.findOne({ ...eligible, _id: pending.pendingInviter }).select('_id');
  }
  for (const candidate of new Set([pending.pendingInviteCode, code])) {
    if (!inviter && candidate) inviter = await users.findOne({ ...eligible, referralCode: candidate }).select('_id');
  }
  if (!inviter) return;
  await users.updateOne({ _id: user._id, invitedBy: null }, {
    $set: { invitedAt: new Date(), invitedBy: inviter._id },
    $unset: { pendingInviteCode: 1, pendingInviter: 1 },
  });
}

module.exports = { bindInvitationAtLogin };
