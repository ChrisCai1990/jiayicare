const mongoose = require('mongoose');
const id = mongoose.Schema.Types.ObjectId;
const replySchema = new mongoose.Schema({
  tenantId: { type: id, required: true }, sender: { type: id, default: null },
  _id: String, customer: { type: id, ref: 'User' }, answers: Object, phone: String, budget: String, monthlyBudget: String, annualBudget: String,
  followUpRequested: Boolean, note: String, handled: { type: Boolean, default: false }
}, { timestamps: true });
replySchema.index({ tenantId: 1, handled: 1, createdAt: -1 });
replySchema.index({ tenantId: 1, customer: 1, followUpRequested: 1 });
replySchema.statics.hasPlannerFollowUp = function (user) {
  return this.exists({ tenantId: user.tenantId, customer: user._id, followUpRequested: true });
};
module.exports = mongoose.model('ServiceNeedsReply', replySchema);
