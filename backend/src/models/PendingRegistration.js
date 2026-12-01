const mongoose = require('mongoose');

// Verification receipts expire independently of the customer collection.
const schema = new mongoose.Schema({
  _id: String, // SHA-256 digest of the random bearer receipt
  method: { type: String, required: true },
  phone: String,
  openid: String,
  inviteCode: String,
  loginOrigin: mongoose.Schema.Types.Mixed,
  deviceInfo: mongoose.Schema.Types.Mixed,
  expiresAt: { type: Date, required: true, expires: 0 },
}, { versionKey: false });

module.exports = mongoose.model('PendingRegistration', schema);
