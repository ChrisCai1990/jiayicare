const mongoose = require('mongoose');

// 分佣记录
const commissionSchema = new mongoose.Schema({
  staffId:   { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', required: true }, // 推荐员工（引流人或服务人，由 role 区分）
  role:      { type: String, enum: ['referrer', 'fulfiller'], default: 'referrer' }, // referrer=转介绍人(引流) / fulfiller=服务人；一笔订单最多各生成一条，互不影响
  tenantId:  { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', default: null, index: true }, // 所属机构（多租户隔离键）
  patientId: { type: mongoose.Schema.Types.ObjectId, ref: 'User',  default: null },  // 购买客户
  orderId:   { type: mongoose.Schema.Types.ObjectId, ref: 'Order', default: null },  // 关联订单
  // 推荐链接
  referralCode: { type: String, default: '' },   // 专属推荐码
  // 分佣信息
  orderAmount:     { type: Number, default: 0 },  // 订单金额（元）
  commissionRate:  { type: Number, default: 0.05 }, // 分佣比例（0.05 = 5%）
  commissionAmount:{ type: Number, default: 0 },  // 分佣金额（元）
  status: {
    type: String,
    enum: ['estimated', 'pending', 'confirmed', 'paid', 'cancelled'],
    default: 'pending',
  },
  nodeIndex: Number, nodeRole: String, nodeEvidence: String, nodeApprovedAt: Date,
  nodeBookedBy: { type:mongoose.Schema.Types.ObjectId, ref:'Admin' }, paymentDueAt: Date, paymentReference: String, paymentRecordedBy:{ type:mongoose.Schema.Types.ObjectId,ref:'Admin' },
  eligibleAt: { type: Date, default: null },
  eligibilityReason: { type: String, default: '' },
  originalOrderAmount: { type: Number, default: null },
  originalCommissionAmount: { type: Number, default: null },
  refundedAmount: { type: Number, default: 0 },
  paidAt:  { type: Date, default: null },
  cancelledAt: { type: Date, default: null },
  cancellationReason: { type: String, default: '' },
  reversalRequired: { type: Boolean, default: false },
  attributionHistory: [{
    previousStaffId: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin' },
    staffId: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
    previousAmount: Number, amount: Number,
    changedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin' },
    changedAt: Date, reason: String,
  }],
  remark:  { type: String, default: '' },
  // 产品信息摘要
  productName: { type: String, default: '' },
  productType: { type: String, default: '' }, // 'service_package' | 'service' | 'product'
  redemptionSequence: { type: Number, default: null },
  serviceItemKey: { type: String, default: '' },
  serviceItemName: { type: String, default: '' },
  calculationType: { type: String, enum: ['', 'percentage', 'fixedAmount'], default: '' },
  staffCommissionRuleId: { type: mongoose.Schema.Types.ObjectId, ref: 'StaffCommissionRule', default: null },
  staffCommissionRuleVersion: { type: Number, default: null },
  serviceThresholdRuleId: { type: mongoose.Schema.Types.ObjectId, ref: 'StaffServiceThresholdRule', default: null },
  serviceThresholdRuleVersion: { type: Number, default: null },
  serviceThresholdCents: { type: Number, default: null },
  serviceThresholdEligibleCents: { type: Number, default: null },
}, { timestamps: true });

commissionSchema.index({ tenantId:1, orderId:1, nodeRole:1, nodeIndex:1 }, { unique:true, partialFilterExpression:{nodeIndex:{$type:'number'}} });
commissionSchema.index({ tenantId:1, staffId:1, nodeEvidence:1 }, { unique:true, partialFilterExpression:{nodeEvidence:{$type:'string'}} });
commissionSchema.index({ staffId: 1, createdAt: -1 });
commissionSchema.index({ referralCode: 1 });
commissionSchema.index(
  { orderId: 1, redemptionSequence: 1, serviceItemKey: 1, staffId: 1, role: 1 },
  { unique: true, partialFilterExpression: { redemptionSequence: { $type: 'number' } } },
);

commissionSchema.plugin(require('../utils/tenantScope').tenantScopePlugin);

commissionSchema.post('save', async function (doc) {
  await require('../utils/partnerTeamEarning').syncSource('staffCommission', doc);
});
commissionSchema.post('findOneAndUpdate', async function (doc) {
  if (doc) await require('../utils/partnerTeamEarning').syncSource('staffCommission', doc);
});
commissionSchema.pre('updateOne', async function () {
  const doc = await this.model.findOne(this.getQuery()).select('_id');
  this._teamSourceId = doc?._id || null;
});
commissionSchema.post('updateOne', async function () {
  if (!this._teamSourceId) return;
  const doc = await this.model.findById(this._teamSourceId);
  if (doc) await require('../utils/partnerTeamEarning').syncSource('staffCommission', doc);
});

module.exports = mongoose.model('Commission', commissionSchema);
