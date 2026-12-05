const mongoose = require('mongoose');
const { Schema } = mongoose;

const referralSchema = new Schema({
  reminderStatus: String,
  fromStaffId: { type: Schema.Types.ObjectId, ref: 'Admin', required: true },
  toStaffId:   { type: Schema.Types.ObjectId, ref: 'Admin', default: null }, // 外部专家不登录系统时可为空
  patientId:   { type: Schema.Types.ObjectId, ref: 'User',  required: true },
  sourceOrderId: { type: Schema.Types.ObjectId, ref: 'Order', default: null, index: true },
  expertConsultationCaseId: { type: Schema.Types.ObjectId, ref: 'ExpertConsultationCase', default: null },
  clinicalLetter: { type: new Schema({ history: String, treatment: String, effect: String, focus: String,
    questions: [String], attachments: [require('../utils/consultationAttachments').schema], reports: [{ _id: false, reportId: Schema.Types.ObjectId, title: String, checkDate: String }] }, { _id: false }), default: undefined },
  sourceReports: { type: [Schema.Types.Mixed], default: [] }, // 顾问明确授权给接收专科的本次报告快照
  contentVersion: { type: Number, default: 0 },
  reason:      { type: String, required: true },  // 转介原因（简述）
  content:     { type: String, default: '' },     // 详细说明
  urgency:     { type: String, enum: ['normal', 'urgent'], default: 'normal' },
  status:      { type: String, enum: ['pending', 'accepted', 'completed', 'rejected'], default: 'pending' },
  response:         { type: String, default: '' },     // 接收方回复（旧字段，保留兼容）
  responseAnalysis: { type: String, default: '' },     // 当前问题分析
  responseOpinion:  { type: String, default: '' },     // 会诊意见
  respondedAt:      { type: Date, default: null },
  fromStaffUnread:  { type: Boolean, default: false }, // B回复后置true，A查看后清除
  attachedHealthInfo: { type: mongoose.Schema.Types.Mixed, default: null }, // A附带的健康档案摘要
  linkedDiseaseRecordId: { type: Schema.Types.ObjectId, default: null },
  linkedDiseaseRecordIds: { type: [Schema.Types.ObjectId], default: [] },
  linkedDiseaseSnapshots: { type: [Schema.Types.Mixed], default: [] },
  linkedDiseaseName: { type: String, default: '' },
  linkedDiseaseSnapshot: { type: Schema.Types.Mixed, default: null }, // 发起时冻结；接收方只能看发起方授权的信息
  referralPurpose: { type: String, default: '' },
  questionList: { type: String, default: '' },
  requiresConclusion: { type: Boolean, default: true },
  referralType: { type: String, enum: ['internal_collaboration', 'external_medical'], default: 'internal_collaboration' },
  medicalExpertId: { type: Schema.Types.ObjectId, ref: 'MedicalExpert', default: null },
  medicalExpertSnapshot: { type: Schema.Types.Mixed, default: null }, // 冻结医院/科室/职称/擅长，保证历史可追溯
  consultationType: { type: String, enum: ['single', 'multidisciplinary'], default: 'single' },
  consultationMembers: { type: [Schema.Types.Mixed], default: [] }, // 多学科会诊成员；仍是一份转介
  consultationSchedule: { type: Schema.Types.Mixed, default: null }, // 牵头科室统一协调的院区、会诊时间及方式
  coordinatorSnapshot: { type: Schema.Types.Mixed, default: null }, // 牵头科室指定的院方接收账号
  bookingSnapshot: { type: Schema.Types.Mixed, default: null }, // 健管确认后的多专家预约安排
  responseSubmittedBy: { type: Schema.Types.Mixed, default: null }, // 录入回复的助理/秘书，与医疗意见来源区分
  consultation: {
    feedbackType: { type: String, enum: ['internal_collaboration', 'external_medical_record'], default: 'internal_collaboration' },
    sourceInstitution: { type: String, default: '' },
    sourceDepartment: { type: String, default: '' },
    sourceDoctor: { type: String, default: '' },
    sourceDate: { type: Date, default: null },
    verificationStatus: { type: String, enum: ['self_reported', 'pending_verification', 'source_verified'], default: 'pending_verification' },
    diagnosis: { type: String, default: '' },
    diagnosisChanged: { type: Boolean, default: false },
    examinationAdvice: { type: String, default: '' },
    treatmentAdvice: { type: String, default: '' },
    medicationAdvice: { type: String, default: '' },
    riskWarning: { type: String, default: '' },
    nextPlan: { type: String, default: '' },
    noMedicalConclusion: { type: Boolean, default: false },
    sourceReportId: { type: Schema.Types.ObjectId, ref: 'MedicalReport', default: null },
  },
  courseDraft: { type: Schema.Types.Mixed, default: null },
  courseDraftStatus: { type: String, enum: ['none', 'pending_review', 'approved', 'rejected'], default: 'none' },
  linkedCourseEntryId: { type: Schema.Types.ObjectId, default: null },
  revisionHistory: { type: [mongoose.Schema.Types.Mixed], default: [] },
  responseRevisionHistory: { type: [mongoose.Schema.Types.Mixed], default: [] },
  feedbackRevisionRequest: { type: Schema.Types.Mixed, default: null }, // 发起顾问要求专科补充的当前请求
  feedbackVersion: { type: Number, default: 0 },
}, { timestamps: true, optimisticConcurrency: true });

referralSchema.index({ toStaffId: 1, status: 1 });
referralSchema.index({ fromStaffId: 1 });
referralSchema.index({ reminderStatus: 1 }, { sparse: true });
referralSchema.index({ patientId: 1 });

module.exports = mongoose.model('Referral', referralSchema);
