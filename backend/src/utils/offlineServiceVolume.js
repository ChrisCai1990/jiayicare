const Fee = require('../models/PatientOfflineFee');

// The receipt owns the shares, so a successful retry cannot create a second performance entry.
async function* offlineServiceVolume({ tenantId, from, to, staffIds, details = false }) {
  if (staffIds && !staffIds.length) return;
  const query = { tenantId, 'allocations.staffId': staffIds ? { $in: staffIds } : { $exists: true } };
  if (from || to) query.paidOn = { ...(from && { $gte: from }), ...(to && { $lte: to }) };
  const selected = staffIds && new Set(staffIds.map(String));
  for await (const fee of Fee.find(query).select(details ? 'paidOn allocations patientId item amountFen method recorderName promoterName' : 'paidOn allocations').lean().cursor()) {
    for (const share of fee.allocations) {
      if (!selected || selected.has(String(share.staffId))) yield {
        ...(details && { promoterName: fee.promoterName || fee.recorderName, patientId: fee.patientId, item: fee.item, netCents: fee.amountFen, paidOn: fee.paidOn, method: fee.method }),
        feeId: fee._id, staffId: share.staffId, amountFen: share.amountFen,
        at: new Date(fee.paidOn + 'T00:00:00+08:00'),
      };
    }
  }
}

async function* offlinePromotions({ tenantId, from, to, staffIds }) {
  if (staffIds && !staffIds.length) return;
  const ids = staffIds ? { $in: staffIds } : { $ne: null };
  const query = { tenantId, $or: [{ promoterId: ids }, { promoterId: null, recordedBy: ids }] };
  if (from || to) query.paidOn = { ...(from && { $gte: from }), ...(to && { $lte: to }) };
  yield* Fee.find(query).select('paidOn amountFen patientId item method recordedBy recorderName promoterId promoterName allocations.staffId').lean().cursor();
}

module.exports = { offlineServiceVolume, offlinePromotions };
