const mongoose = require('mongoose');

const followUpSchema = new mongoose.Schema({
  tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', default: null, index: true },
  staffId:   { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', required: true }, // 随访人
  patientId: { type: mongoose.Schema.Types.ObjectId, ref: 'User',  required: true }, // 会员
  clientVisible: { type: Boolean, default: true }, // 内部日常跟进只进入员工工作台
  date:      {
    type: Date,
    default() { return ['planned', 'in_progress', 'missed'].includes(this.status) ? undefined : new Date(); },
    required() { return ['planned', 'in_progress', 'missed'].includes(this.status) && (this.isNew || this.isModified('date')); },
  },
  type: {
    type: String,
    enum: ['phone', 'wechat', 'visit', 'video', 'other'],
    default: 'phone',
  },
  status: {
    type: String,
    enum: ['completed', 'missed', 'planned', 'in_progress', 'cancelled'],
    default: 'completed',
  },
  content:      { type: String, default: '' },  // 随访内容记录
  plannedContent:  { type: String, default: '' }, // 下发时的任务要求，执行后仍保留
  executedContent: { type: String, default: '' }, // 实际随访/服务执行结果
  progressRecords: { type: [{
    requestId: { type: String, required: true },
    content: { type: String, required: true },
    staffId: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin' },
    staffName: String, type: { type: String }, recordedAt: Date, nextContactAt: Date,
    consensusTopic: String, consensusTopicOutcome: String,
    outcome: {type:String,enum:['reminded','unreachable','deferred','booked','visited','obtained','']}, visitDate: String,
  }], default: undefined }, // 只追加的沟通过程；不代表管理事项完成
  predecessorFollowUpId: { type: mongoose.Schema.Types.ObjectId, ref: 'FollowUp', default: null },
  continuedByFollowUpId: { type: mongoose.Schema.Types.ObjectId, ref: 'FollowUp', default: null },
  predecessorUnfinishedRecord: { type: mongoose.Schema.Types.Mixed, default: null },
  completedByStaffId: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  continuityRequired: { type: Boolean, default: false },
  outcomeReview: { type: mongoose.Schema.Types.Mixed, default: null }, // 顾问结果处置的只读凭据，通用编辑不能写入
  checkupOutcomeDecision: { type: mongoose.Schema.Types.Mixed, default: null }, // 服务顾问确认，验收/核销后消费；只由专用校验写入
  executedType:    { type: String, enum: ['phone', 'wechat', 'visit', 'video', 'other', ''], default: '' },
  // 服务事务标准交付/督导清单。执行人与督办人使用同一组 key，督办逐项核验执行结果。
  serviceChecklist: { type: mongoose.Schema.Types.Mixed, default: [] },
  theme:        { type: String, default: '' },  // 随访主题
  followUpSchemeId: { type: mongoose.Schema.Types.ObjectId, ref: 'FollowUpPlan', default: null },
  formData:     { type: mongoose.Schema.Types.Mixed, default: null },
  annualBooking: { type: mongoose.Schema.Types.Mixed, default: null }, // Dedicated appointment receipt; never completes the follow-up.
  annualDispatch: { type: mongoose.Schema.Types.Mixed, default: null }, // Planner dispatch intent and immutable handoff; dedicated routes only.
  careFlowId: { type: mongoose.Schema.Types.ObjectId, default: null }, // Dedicated audited service lifecycle; never generic-editable.
  cancelReason: { type: String, default: '' },  // 取消原因（cancelled 时必填）
  assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null }, // 负责人
  assignedAt: { type: Date }, // 最近一次转派给当前负责人的时间；首次下达使用 createdAt
  coordinationGroupId: { type: String, default: '' }, // 同一服务事项拆分出的执行/督办任务组
  taskRole: { type: String, enum: ['executor', 'supervisor', ''], default: '' },
  workflowKey: { type: String, default: '' }, // 同一子方案内对应的岗位任务方案ID；支持一站式服务拆成多组任务
  deliveryMode: { type: String, enum: ['reminder', 'single', 'managed', ''], default: '' },
  deliveryType: { type: String, enum: ['proxy_booking', 'proxy_visit', 'escort_visit', 'escort_exam', 'consult_coordination', 'nutrition_assessment', ''], default: '' },
  dependsOnTaskId: { type: mongoose.Schema.Types.ObjectId, ref: 'FollowUp', default: null },
  isBlocked: { type: Boolean, default: false }, // 前置节点未完成时不进入任何工作台/客户任务
  activationEvent: { type: String, enum: ['', 'customer_plan_confirmed', 'booking_completed', 'onsite_completed', 'executor_completed', 'checkup_report_uploaded', 'previous_stage_approved', 'previous_completed', 'report_audited', 'result_review_completed', 'outpatient_reports_audited'], default: '' },
  remindAt: { type: Date, default: null },
  nextFollowUpDate: { type: Date, default: null },
  tags:     { type: [String], default: [] }, // 标签，如 ['用药提醒','复查提示']
  // 随访时记录的简要体征
  vitals: {
    systolic:  { type: Number },  // 收缩压
    diastolic: { type: Number },  // 舒张压
    bloodSugar:{ type: Number },  // 血糖 mmol/L
    weight:    { type: Number },  // 体重 kg
    heartRate: { type: Number },  // 心率
  },
  // 用户端今日打卡项目（由医护端创建随访计划时指定）
  checkInItems: {
    type: [String],
    default: [],
    // 可选值：bloodPressure / bloodSugar / heartRate / weight / sleep / diet / exercise / water / alcohol
  },
  // 每日自动重复（针对"每日血压/血糖监测"场景）
  repeatDaily:  { type: Boolean, default: false },
  repeatWeekly: { type: Boolean, default: false }, // 单独建立的每周随访，完成后滚动生成下一条
  weeklyParentId: { type: mongoose.Schema.Types.ObjectId, ref: 'FollowUp', default: undefined },
  weeklyTemplate: { type: mongoose.Schema.Types.Mixed, default: null },
  weeklyCompletedItems: { type: [String], default: undefined },
  monitoringResult: { type: mongoose.Schema.Types.Mixed, default: null }, // 内部随访测量与档案记录的关联凭据
  completedAt:  { type: Date, default: null },  // 实际完成时间
  participants: { type: String, default: '' },  // 面谈参与人员（逗号分隔）
  interviewMinutes: { type: String, default: '' }, // 面谈纪要
  completedByUser:   { type: Boolean, default: false }, // 用户主动标记已完成
  completedByUserAt: { type: Date, default: null },
  customerFormSubmittedAt: { type: Date, default: null },
  // status=completed 时，标记这条完成是谁触发的：user=用户端自主标记（点"不需要跟进"）；staff=健管专员在医护端执行随访后完成
  completedBy: { type: String, enum: ['user', 'staff', null], default: null },
  // 方案确认后自动生成的随访计划：sourceType区分固定周期占位 / 月度AI回顾建议，aiStatus走审核
  sourceAnnualPlanId: { type: mongoose.Schema.Types.ObjectId, ref: 'AnnualPlan', default: null },
  managementIssueIds: { type: [String], default: [] }, // 已确认年度管理问题；只用于追溯执行，不代表目标已达成
  sourceScheduleKey: { type: String, default: '' }, // 年度方案内稳定排期键，防止定时刷新重复生成
  assessmentActionKey: { type: String }, // 仅新评估动态任务使用；缺省不建键，兼容历史任务
  bodyCompCycle: { type: mongoose.Schema.Types.Mixed, default: null }, // 营养师体成分邀约的一次测量；同一方案按 cycle 连续追溯
  aiNoResponse: { type: mongoose.Schema.Types.Mixed, default: null }, // 新个性化随访的隔日三次无回应流程；历史任务不回填
  serviceTracking: { type: mongoose.Schema.Types.Mixed, default: null }, // 关联服务的只读投影，不允许通用编辑接口写入
  checkupPreparationCompletion: { type: mongoose.Schema.Types.Mixed, default: null }, // 服务验收回写凭据，不接受通用编辑
  checkupPreparationActivation: { type: mongoose.Schema.Types.Mixed, default: null }, // 准备承接的同文档执行凭据，不接受通用编辑
  sourceHealthPlanId: { type: mongoose.Schema.Types.ObjectId, ref: 'HealthPlan', default: null }, // 来自AI体检/营养方案确认后自动生成
  sourceType: { type: String, enum: ['expert_consultation', 'scheduled', 'ai_review', 'health_plan', 'service_record', 'insurance_case', 'insurance_service', 'annual_coordination', 'annual_service', 'annual_preparation', 'professional_assessment', 'report_followup', 'medication_reminder', 'supply_reminder', 'order', 'symptom', 'ai_no_response', null], default: null },
  sourceId: { type: mongoose.Schema.Types.ObjectId, default: null }, // 通用来源ID；symptom 时关联 HealthRecord
  sourceOrderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', default: null }, // sourceType='order'时关联的订单，供详情弹窗展示订单号/金额/支付方式
  reminderCount: { type: Number, default: 0, min: 0 },
  lastRemindedAt: { type: Date, default: null },
  escalatedAt: { type: Date, default: null },
  aiStatus:   { type: String, enum: ['pending', 'approved', null], default: null },
  annualDispatchKey: { type: String },
  annualScheduleHistory: { type: [mongoose.Schema.Types.Mixed], default: undefined }, // 顾问审核改期；原任务身份不变
  // 待审核归属角色：为空时按固定规则由健康顾问审核（年度管理方案）；health_plan来源按方案类型区分（营养方案→营养师，体检方案→健康顾问）
  // Keep legacy medicalAssistant values readable/saveable: older medical-assist tasks were
  // written through findOneAndUpdate without validators. New tasks belong to healthPlanner.
  reviewAssignedTo: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null }, // 审核人，与随访执行人 assignedTo 独立
  reviewRole: { type: String, enum: ['familyDoctor', 'nutritionist', 'medicalAssistant', 'healthPlanner', null], default: null },
}, { timestamps: true });

// Computed capability only: never persist or trust a client-supplied rollout flag.
followUpSchema.virtual('healthManagementEnabled').get(function () {
  return require('../utils/healthManagementRollout').enabledForTask(this);
});
followUpSchema.set('toJSON', { virtuals: true });
followUpSchema.set('toObject', { virtuals: true });
for (const method of ['find', 'findOne', 'findOneAndUpdate']) followUpSchema.post(method, function (result) {
  if (!this.mongooseOptions().lean) return;
  for (const row of Array.isArray(result) ? result : [result]) {
    if (row) row.healthManagementEnabled = require('../utils/healthManagementRollout').enabledForTask(row);
  }
});
followUpSchema.add({ outcomeClosureIntent: { type: mongoose.Schema.Types.Mixed, default: null } });
followUpSchema.plugin(require('../utils/outcomeEvidenceFence').outcomeEvidenceFence);
followUpSchema.plugin(require('../utils/patientTenantFence').patientTenantFence);
followUpSchema.plugin(require('../utils/tenantScope').tenantScopePlugin);
followUpSchema.index({ staffId: 1, date: -1 });
followUpSchema.index({ predecessorFollowUpId: 1 }, { unique: true, partialFilterExpression: { predecessorFollowUpId: { $type: 'objectId' } } });
followUpSchema.index({ assessmentActionKey: 1 }, { unique: true, sparse: true });
followUpSchema.index({ annualDispatchKey: 1 }, { unique: true, sparse: true });
followUpSchema.index({ patientId: 1, date: -1 });
followUpSchema.index({ coordinationGroupId: 1, workflowKey: 1, taskRole: 1 });
followUpSchema.index({ patientId: 1, sourceType: 1, sourceId: 1, status: 1, date: 1 });

module.exports = mongoose.model('FollowUp', followUpSchema);
