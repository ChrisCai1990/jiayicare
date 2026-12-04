const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  _id: String, // Stable receipt key within the receiving tenant, including concurrent submissions.
  tenantId: { type: mongoose.Schema.Types.ObjectId, required: true, ref: 'Tenant' },
  patientId: { type: mongoose.Schema.Types.ObjectId, required: true, ref: 'User' },
  recordedBy: { type: mongoose.Schema.Types.ObjectId, required: true, ref: 'Admin' },
  promoterId: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin' },
  promoterName: String, promoterRole: String,
  initialPromoterId: mongoose.Schema.Types.ObjectId,
  promotionHistory: { type: [new mongoose.Schema({ fromName: String, fromRole: String, toName: String, toRole: String, actorName: String, fromId: mongoose.Schema.Types.ObjectId, toId: mongoose.Schema.Types.ObjectId, actorId: mongoose.Schema.Types.ObjectId, reason: String, at: Date }, { _id: false })], default: undefined },
  recorderName: String,
  item: { type: String, required: true },
  specificationLabel: String,
  itemProductId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
  amountFen: { type: Number, required: true, min: 1 },
  listPriceFen: { type: Number, min: 1 },
  discountReason: String,
  method: { type: String, required: true, enum: ['转账', '扫码收款'] },
  paidOn: { type: String, required: true },
  serviceFrom: String,
  serviceTo: String,
  businessAllocations: { type: [new mongoose.Schema({
    businessType: String, teamRole: String, shareBps: Number, amountFen: Number, childProductId: mongoose.Schema.Types.ObjectId,
    productName: String, staffId: mongoose.Schema.Types.ObjectId, staffName: String, fallbackTeam: String,
    quantity: Number, expertId: mongoose.Schema.Types.ObjectId, expertName: String, collaboration: String,
  }, { _id: false })], default: undefined },
  allocations: { type: [new mongoose.Schema({
    staffId: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', required: true },
    staffName: String, role: String, amountFen: { type: Number, required: true, min: 1 },
  }, { _id: false })], default: undefined },
  handoffRevision: Number,
  originalAttribution: mongoose.Schema.Types.Mixed,
  handoffs: { type: [new mongoose.Schema({
    at: Date, actorId: mongoose.Schema.Types.ObjectId, actorName: String, label: String,
    fromName: String, toName: String, toId: mongoose.Schema.Types.ObjectId, fromId: mongoose.Schema.Types.ObjectId,
    amountFen: Number, previousFen: Number, reason: String,
  }, { _id: false })], default: undefined },
  reference: { type: String, maxlength: 160 },
}, { timestamps: true });
schema.plugin(require('../utils/tenantScope').tenantScopePlugin);
schema.index({ tenantId: 1, patientId: 1, paidOn: -1, createdAt: -1 });

module.exports = mongoose.model('PatientOfflineFee', schema);
