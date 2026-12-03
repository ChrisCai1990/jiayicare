const Referral = require('../models/Referral');
const Case = require('../models/ExpertConsultationCase');
const Admin = require('../models/Admin');
const User = require('../models/User');
const Device = require('../models/StaffPushDevice');

async function notify(staffId, patientId, tenantId, sender, countUnread) {
  const staff = await Admin.findOne({ _id: staffId, staffStatus: 'active', mustChangePassword: { $ne: true } })
    .select('_id tenantId role').lean();
  if (!staff?.tenantId || (tenantId && String(tenantId) !== String(staff.tenantId))) return 'skipped';
  if (!await User.exists({ _id: patientId, tenantId: staff.tenantId, isDeleted: { $ne: true } })) return 'skipped';
  const devices = await Device.find({ staffId, tenantId: staff.tenantId, tokenExpiresAt: { $gt: new Date() } }).select('+token').lean();
  if (!devices.length) return 'no_device';
  const badge = Math.max(1, await countUnread(staff));
  const results = await Promise.allSettled(devices.map(device => sender.send(device.token, badge, '您有新的转介待处理，请打开医护端查看。')));
  return results.every(result => result.status === 'fulfilled') ? 'sent' : 'failed';
}

// Claim each recipient before contacting the provider. An uncertain delivery must not ring twice.
async function deliverPending(config, sender, countUnread) {
  const direct = await Referral.find({ reminderStatus: 'queued' }).select('_id').limit(30).lean();
  for (const row of direct) {
    const claimed = await Referral.findOneAndUpdate({ _id: row._id, reminderStatus: 'queued' },
      { $set: { reminderStatus: 'claimed' } }, { new: true, timestamps: false }).select('patientId toStaffId expertConsultationCaseId createdAt status').lean();
    if (!claimed) continue;
    const active = claimed.status === 'pending' && claimed.toStaffId && !claimed.expertConsultationCaseId && claimed.createdAt >= config.startAt;
    const status = active ? await notify(claimed.toStaffId, claimed.patientId, null, sender, countUnread) : 'skipped';
    await Referral.updateOne({ _id: row._id, reminderStatus: 'claimed' }, { $set: { reminderStatus: status } }, { timestamps: false });
  }

  const cases = await Case.find({ 'members.reminderStatus': 'queued' }).select('members.staffId members.reminderStatus').limit(30).lean();
  for (const row of cases) {
    for (const member of row.members.filter(item => item.reminderStatus === 'queued')) {
      const filter = state => ({ _id: row._id, members: { $elemMatch: { staffId: member.staffId, reminderStatus: state } } });
      const update = state => ({ $set: { 'members.$.reminderStatus': state } });
      const claimed = await Case.findOneAndUpdate(filter('queued'), update('claimed'), { new: true, timestamps: false })
        .select('patientId tenantId status members.staffId members.repliedAt members.dispatchedAt').lean();
      if (!claimed) continue;
      const recipient = claimed.members.find(item => String(item.staffId) === String(member.staffId));
      const active = claimed.status === 'expert' && recipient && !recipient.repliedAt && recipient.dispatchedAt >= config.startAt;
      const status = active ? await notify(member.staffId, claimed.patientId, claimed.tenantId, sender, countUnread) : 'skipped';
      await Case.updateOne(filter('claimed'), update(status), { timestamps: false });
    }
  }
}
module.exports = { deliverPending };
