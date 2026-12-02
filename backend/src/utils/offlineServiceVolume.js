const Fee = require('../models/PatientOfflineFee');

// The receipt owns the shares, so a successful retry cannot create a second performance entry.
async function* offlineServiceVolume({ tenantId, from, to, staffIds, details = false }) {
  if (staffIds && !staffIds.length) return;
  const query = { tenantId, 'allocations.staffId': staffIds ? { $in: staffIds } : { $exists: true } };
  if (from || to) query.paidOn = { ...(from && { $gte: from }), ...(to && { $lte: to }) };
  const selected = staffIds && new Set(staffIds.map(String));
  for await (const fee of Fee.find(query).select(details ? 'paidOn allocations patientId item amountFen method' : 'paidOn allocations').lean().cursor()) {
    for (const share of fee.allocations) {
      if (!selected || selected.has(String(share.staffId))) yield {
        ...(details && { patientId: fee.patientId, item: fee.item, netCents: fee.amountFen, paidOn: fee.paidOn, method: fee.method }),
        feeId: fee._id, staffId: share.staffId, amountFen: share.amountFen,
        at: new Date(fee.paidOn + 'T00:00:00+08:00'),
      };
    }
  }
}

module.exports = { offlineServiceVolume };
