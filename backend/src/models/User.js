const mongoose = require('mongoose');
const crypto = require('crypto');

const userSchema = new mongoose.Schema({
  phone:    { type: String, required: false, unique: true, sparse: true },
  wechatOpenid: { type: String, sparse: true, unique: true },
  // 小程序 openid：同一微信开放平台账号下，小程序 appid 与网页/公众号 appid 不同，
  // 换算出的 openid 也不同，必须用独立字段存储，避免和 wechatOpenid 互相覆盖
  wechatMpOpenid: { type: String, sparse: true, unique: true },
  name:     { type: String, default: '' },
  age:      { type: Number },
  gender:   { type: String, enum: ['男', '女', '未知'], default: '未知' },
  // 客户偏好称呼：医护端可为每个客户单独标注(如"潘老师""张姐""李先生")，AI 发消息时优先用它，
  // 让称呼贴合日常习惯、避免叫错性别。未填则 AI 按性别得体兜底。
  preferredTitle: { type: String, default: '' },
  avatar:   { type: String },
  healthScore: { type: Number, default: 0 },
  servicePackage: { type: String, default: '' },
  clientBrand: {
    type: String,
    enum: ['jiayiguanjia', 'jinyisen', ''],
    default: '',
    index: true,
  },
  serviceExpiry:  { type: String, default: '' },
  phaseAssessmentPausedAt: { type: Date, default: null }, // 暂停该客户常规阶段性复盘；保留历史记录
  doctor:  {
    name:  { type: String, default: '' },
    title: { type: String, default: '' },
  },
  manager: {
    name:  { type: String, default: '' },
    title: { type: String, default: '' },
  },
  height:   { type: Number },
  weight:   { type: Number },
  smoking:  { type: String, default: '' },
  drinking: { type: String, default: '' },
  exercise: { type: String, default: '' },
  registrationPushDevices: { type: [String], default: undefined, select: false },
  registrationTaskStatus: { type: String, enum: ['pending', 'completed'], select: false },
  onboardingCompleted: { type: Boolean, default: false },
  onboardingCompletedAt: { type: Date, default: null }, // 完成首次登录建档的时间，用于分批推送问卷计时
  reviewExperience: { enabled: { type: Boolean, default: false } }, // 专用、无真实资料的微信审核账号
  healthMonitoringConsentAt: { type: Date, default: null }, // 旧版主动开启时间，保留历史记录
  healthMonitoringPreference: { type: String, enum: ['enabled', 'disabled'] }, // 默认开启；明确关闭后持久保留
  lastLoginAt: { type: Date, default: null },
  firstLoginDeviceModel: { type: String, select: false },
  recentBrowseVisits: { type: [new mongoose.Schema({
    eventId: String, title: String, client: String, at: Date, durationSeconds: Number,
  }, { _id: false })], default: undefined, select: false },
  firstLoginChannel: { type: String, default: '' },
  lastLoginMethod: { type: String, enum: ['phone_wechat', 'phone', 'wechat', 'review', ''], default: '' },
  loginCount: { type: Number, default: 0 },
  totalLoginSeconds: { type: Number, default: 0 },
  referralCode: { type: String, unique: true, sparse: true, default: () => crypto.randomBytes(6).toString('hex') },
  invitedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  invitedAt: { type: Date, default: null },
  pendingInviteCode: { type: String, default: '' },
  pendingInviter: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  firstLoginFundGrantedAt: { type: Date, default: null },
  firstQuestionnaireFundGrantedAt: { type: Date, default: null },
  referralRewardGrantedAt: { type: Date, default: null },
  // 会员删除采用可恢复软删除：业务数据不物理清除，避免误删后无法追溯。
  isDeleted: { type: Boolean, default: false, index: true },
  deletedAt: { type: Date, default: null },
  deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  deletedByName: { type: String, default: '' },
  deleteReason: { type: String, default: '' },
  archivedPhone: { type: String, default: '' }, // 软删除前手机号，仅供审计/恢复；删除后释放唯一登录手机号
  deletionAudit: [{
    action: { type: String, enum: ['delete', 'restore'] },
    admin: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin' },
    adminName: { type: String, default: '' },
    reason: { type: String, default: '' },
    at: { type: Date, default: Date.now },
  }],
  onboardingBatch2PushedAt: { type: Date, default: null }, // 第二批问卷(生活方式+心理健康)已推送时间，避免重复推送
  // 健康评分历史（每日打点，保留最近 30 条）
  scoreHistory: [{
    score: { type: Number },
    date:  { type: String },   // YYYY-MM-DD
  }],
  healthProfile: {
    bloodType:     { type: String, default: '' },
    // 结构化多行字段（Mixed 类型，保持灵活性）
    allergies:     { type: [mongoose.Schema.Types.Mixed], default: [] },
    // [{substance:'青霉素', type:'药物', reaction:'荨麻疹'}]
    medicalHistory:{ type: [mongoose.Schema.Types.Mixed], default: [] },
    // [{disease:'高血压', onsetDate:'2020', hospital:'XX医院', treatment:'服药控制'}]
    medications:   { type: [mongoose.Schema.Types.Mixed], default: [] },
    // [{chemicalName:'', brandName:'', dose:'', route:'', frequency:'', duration:'', sideEffects:''}]
    familyHistory: { type: [mongoose.Schema.Types.Mixed], default: [] },
    // [{disease:'糖尿病', relative:'父亲', diagnosisDate:'2015', treatment:'胰岛素'}]
    surgeries:     { type: [mongoose.Schema.Types.Mixed], default: [] },
    // [{name:'阑尾切除', date:'2018', hospital:'XX医院', outcome:'良好'}]
    // 兼容旧字段（文本形式，保留不删）
    drugAllergy:   { type: String, default: '' },
    foodAllergy:   { type: String, default: '' },
    pastHistory:   { type: String, default: '' },
    medicHistory:  { type: String, default: '' },
    surgeryHistory:{ type: String, default: '' },
    // 女性专属
    menstrualHistory:   { type: String, default: '' },
    reproductiveHistory:{ type: String, default: '' }, // 旧字段，兼容保留
    maritalHistory:     { type: String, default: '' }, // 生育史（孕产次、分娩方式等）
    sexualHistory:      { type: String, default: '' }, // 是否有性生活史
    familyHistoryNote:  { type: String, default: '' }, // 医护端录入的家族史文字备注
    supplementHistory:  { type: String, default: '' }, // 是否有长期服用营养补剂
    // 其他健康信息（近期状态）
    recentSymptoms:     { type: [String], default: [] }, // 最近3个月躯体症状（多选）
    recentMedication:   { type: String, default: '' },   // 最近1个月是否服用中药或西药
    recentSupplement:   { type: String, default: '' },   // 最近1个月是否服用营养补剂
  },
  // 历史兼容：健康管理平台仅归档健康信息，不形成诊断、治疗或用药决策。
  medicalRecord: {
    summary: {
      chiefComplaint: { type: String, default: '' },
      presentIllness: { type: String, default: '' },
      physicalExam: { type: String, default: '' },
      epidemiologicalHistory: { type: String, default: '' },
      initialDiagnosis: { type: String, default: '' },
      currentMedication: { type: String, default: '' },
      linkedDiseases: { type: [String], default: [] },
      updatedAt: { type: Date, default: null },
      updatedById: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
      updatedByName: { type: String, default: '' },
    },
    summaryHistory: { type: [mongoose.Schema.Types.Mixed], default: [] },
    courseEntries: { type: [mongoose.Schema.Types.Mixed], default: [] },
  },
  // 每个专病一份独立健康档案；medicalRecord 仅作 2026-09-17 旧版数据兼容。
  diseaseRecords: { type: [mongoose.Schema.Types.Mixed], default: [] },
  // 健康需求
  healthConcern:       { type: String, default: '' }, // 本人比较关注的健康问题
  healthConcernFor:    { type: String, default: '' }, // 更关注谁的健康问题
  expectedService:     { type: String, default: '' }, // 期望得到怎样的健康顾问服务
  hasHomeMonitor:      { type: String, default: '' }, // 是否配备居家检测设备
  // 居家健康设备与辅助器械。结构化保存后可驱动清洗、消毒、耗材更换等服务任务。
  healthEquipment:     { type: [mongoose.Schema.Types.Mixed], default: [] },
  hasMedicineCabinet:  { type: String, default: '' }, // 是否配备居家小药箱
  // 联系信息（#34）
  contactPhone:    { type: String, default: '' },  // 历史兼容镜像；医护端联系电话统一读写 phone
  phoneChangeHistory: [{
    from: { type: String, default: '' },
    to: { type: String, default: '' },
    changedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin' },
    changedByName: { type: String, default: '' },
    changedAt: { type: Date, default: Date.now },
  }],
  deliveryAddress: { type: String, default: '' },  // 配送地址（快递用）
  residence: { province: { type: String, default: '' }, city: { type: String, default: '' }, district: { type: String, default: '' } },
  // 会员类型（成人/儿童）
  patientCategory: { type: String, enum: ['adult', 'child'], default: 'adult' },
  birthDate: { type: String, default: '' }, // YYYY-MM-DD

  // ── 成人完整健康档案扩展字段 ──────────────────────────────────────
  // 联系信息扩展
  carePreferences: {
    city: { type: String, default: '' },
    hospitals: { type: String, default: '' },
    allowTravel: { type: String, enum: ['', 'yes', 'no'], default: '' },
  },
  address:        { type: String, default: '' },  // 联系地址
  contactName:    { type: String, default: '' },  // 联系人姓名
  contactPhone3:  { type: String, default: '' },  // 联系人电话
  // 血型
  bloodTypeABO:   { type: String, enum: ['A', 'B', 'O', 'AB', ''], default: '' },
  bloodTypeRH:    { type: String, enum: ['阳性', '阴性', ''], default: '' },
  // 既往史（结构化）
  traumaHistory:     { type: String, default: '' }, // 外伤史
  transfusionHistory:{ type: String, default: '' }, // 输血史
  poisoningHistory:  { type: String, default: '' }, // 中毒史
  infectiousHistory: { type: String, default: '' }, // 传染病史
  otherDiseaseHistory:{ type: String, default: '' },// 其他特殊疾病史
  vaccinationHistory:{ type: String, default: '' }, // 预防接种史
  // 信仰
  culturalPreferencesAttestations: { type: [mongoose.Schema.Types.Mixed], default: [] },
  belief:          { type: String, default: '' },   // 宗教信仰
  memberType:      { type: String, default: '' },   // 会员类型
  // 固定系统客户分层；与运营可维护的 memberType 树、客户归属及具体服务包分开。
  membershipTier:  { type: String, enum: ['', 'basic', 'consumer365', 'annual', 'therapy', 'enterprise'], default: 'basic', index: true },
  enterpriseId:    { type: mongoose.Schema.Types.ObjectId, ref: 'Enterprise', default: null }, // 所属企业客户（B2B2C）
  enterpriseAssociationType: { type: String, enum: ['employee', 'dependent'], default: 'employee' }, // 家属可归属企业并参加团险，但不占员工采购名额
  isRegisteredClient: { type: Boolean, default: false }, // 系统正式录入客户，由医护/超管设置
  tenantId:        { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', default: null, index: true }, // 所属机构（多租户隔离键）

  // ── 儿童专属档案 ──────────────────────────────────────────────────
  childProfile: {
    // 围产情况
    motherAge:        { type: Number },
    gravida:          { type: Number }, // 胎次
    para:             { type: Number }, // 产次
    motherPregnancyStatus: { type: String, default: '' }, // 母亲妊娠期健康状况
    deliveryComplications: { type: String, default: '' }, // 产时并发症
    // 出生情况
    gestationalWeeks: { type: Number }, // 出生孕周
    birthWeight:      { type: Number }, // 出生体重(g)
    birthLength:      { type: Number }, // 出生身长(cm)
    birthHeadCirc:    { type: Number }, // 出生头围(cm)
    birthChestCirc:   { type: Number }, // 出生胸围(cm)
    reportedHeightCm: { type: Number }, // 监护人自报最近身高/身长(cm)，不作为临床实测
    reportedWeightKg: { type: Number }, // 监护人自报最近体重(kg)，不作为临床实测
    reportedMeasuredAt: { type: String, default: '' }, // YYYY-MM-DD
    deliveryMode:     { type: String, default: '' }, // 分娩方式
    apgar1min:        { type: Number }, // Apgar 1分钟
    apgar5min:        { type: Number }, // Apgar 5分钟
    // 生后情况
    neonatalConditions:  { type: String, default: '' }, // 新生儿期患病
    birthDefects:        { type: String, default: '' }, // 出生缺陷
    hearingScreening:    { type: String, enum: ['通过', '未通过', '未查', ''], default: '' },
    eyeScreening:        { type: String, default: '' },
    visionScreening:     { type: String, default: '' },
    neonatalDiseaseScreen:{ type: String, default: '' },
    // 遗传背景
    fatherHeight:     { type: Number },
    motherHeight:     { type: Number },
    fatherBirthDate:  { type: String, default: '' },
    motherBirthDate:  { type: String, default: '' },
    familyAllergyHistory: { type: String, default: '' },
    familyDiseaseHistory: { type: String, default: '' },
    pastMedicalHistory: { type: String, default: '' },
    surgeries: { type: String, default: '' },
    allergies: { type: String, default: '' },
    currentMedicationReport: { type: String, default: '' },
    currentSymptomsReport: { type: String, default: '' },
    feeding: { type: String, default: '' },
    sleep: { type: String, default: '' },
    development: { type: String, default: '' },
    vaccinationStatus: { type: String, default: '' },
    schoolAndActivity: { type: String, default: '' },
    caregiverConcerns: { type: String, default: '' },
  },
  childArchiveFirstResponseId: { type: mongoose.Schema.Types.ObjectId, default: null },
  childArchiveImportPending: { type: mongoose.Schema.Types.Mixed, default: null },
  childArchiveSubmissions: { type: [mongoose.Schema.Types.Mixed], default: [] },
  childArchiveHistory: { type: [mongoose.Schema.Types.Mixed], default: [] },
  childStandardRecords: { type: [mongoose.Schema.Types.Mixed], default: [] }, // 分龄规范化访视/体检记录；逐次追加，不覆盖历史

  // 医护端管理字段
  assignedHealthPlanner:    { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null }, // 健康规划师：客户经理，负责转化规划/方案统筹/订单与服务进度监控/佣金归属，与健管专员(日常执行)分工不同
  assignedHealthManager:    { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null }, // 健管专员
  assignedFamilyDoctor:     { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null }, // 健康顾问
  assignedNutritionist:     { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null }, // 营养师
  assignedSpecialist:       { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null }, // 专科医师
  assignedTcmDoctor:        { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null }, // 中医师
  assignedPsychologist:     { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null }, // 心理咨询师
  assignedRehabSpecialist:  { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null }, // 运动复健师
  assignedMedicalAssistant: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null }, // 就医专员
  // 生产灰度能力必须逐客户显式开启；默认关闭，避免新功能误触达非试点客户。
  aiPilotFeatures: {
    stageAssessment: { type: Boolean, default: false },
    stageAssessmentFrequency: { type: String, enum: ['', 'biweekly', 'monthly', 'quarterly'], default: '' },
    stageAssessmentDomain: { type: String, enum: ['', 'comprehensive', 'nutrition', 'exercise', 'tcm'], default: '' },
  },
  chronicDiseases: { type: [String], default: [] }, // 慢病标签，如 ['高血压','糖尿病']
  healthRiskTags: {
    tumor_risk: { type: [String], default: [] }, cardiovascular_risk: { type: [String], default: [] }, chronic_disease: { type: [String], default: [] },
    status: { type: String, enum: ['unreviewed', 'reviewed'], default: 'unreviewed' }, generatedAt: Date, reviewedAt: Date, reviewedByName: { type: String, default: '' },
  },
  healthRiskTagAuditLog: [{ action: String, operatorId: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin' }, operatorName: String, before: mongoose.Schema.Types.Mixed, after: mongoose.Schema.Types.Mixed, createdAt: { type: Date, default: Date.now } }],
  idNumber:        { type: String, default: '' },   // 证件号（身份证号或护照号，具体类型见 idType）
  idType:          { type: String, enum: ['idCard', 'passport'], default: 'idCard' }, // 证件类型：身份证/护照。护照号跳过身份证格式校验与性别/生日自动解析
  source:          { type: String, default: '' },   // 会员来源
  patientType:     { type: String, enum: ['regular', 'vip', 'trial', ''], default: '' }, // 会员类型
  remark:          { type: String, default: '' },   // 备注（管理信息卡）
  basicRemark:     { type: String, default: '' },   // 备注（基本信息卡，与 remark 独立）
  preferences:     { type: String, default: '' },   // 个性化喜好/禁忌（AI生成随访/消息/内容推荐时需读取遵守，如"不喜欢过年期间到医院"）
  workplace:       { type: String, default: '' },   // 所在企业
  occupation:      { type: String, default: '' },   // 所在行业
  education:       { type: String, default: '' },   // 学历
  hasAnnualCheckup:{ type: String, default: '' },   // 是否每年有健康体检的习惯
  maritalStatus:   { type: String, default: '' },   // 婚姻状况
  ethnicity:       { type: String, default: '' },   // 民族
  contactPhone2:   { type: String, default: '' },   // 紧急联系电话
  // 生活方式（文字描述，旧字段保留兼容）
  lifestyle: {
    diet:     { type: String, default: '' },
    exercise: { type: String, default: '' },
    sleep:    { type: String, default: '' },
    water:    { type: String, default: '' },
    alcohol:  { type: String, default: '' },
    smoking:  { type: String, default: '' },
    bowel:    { type: String, default: '' },
    mood:     { type: String, default: '' },
  },
  // 生活方式详细结构化数据（膳食调查表融合后新字段）
  lifestyle_data: { type: mongoose.Schema.Types.Mixed, default: {} },
  // 生活方式变更历史：每条只保存本次发生变化的字段，保留录入人和时间，避免覆盖后无法追溯。
  // changes: { diet: { from, to }, exercise: { from, to }, ... }
  lifestyleInterviewTaskId: {type: mongoose.Schema.Types.ObjectId, ref:'FollowUp', default:null},
  lifestyleHistory: { type: [mongoose.Schema.Types.Mixed], default: [] },
  // 问卷自动导入健康档案的待审核草稿（{generatedAt,questionnaireId,responseId,status,items[]}）
  coreHealthArchive: { type: mongoose.Schema.Types.Mixed, default: {} },
  coreHealthArchiveHistory: { type: [mongoose.Schema.Types.Mixed], default: [] },
  initialArchiveImportPending: { type: mongoose.Schema.Types.Mixed, default: null },
  initialArchiveReview: { type: mongoose.Schema.Types.Mixed, default: null },
  initialArchiveReviewHistory: { type: [mongoose.Schema.Types.Mixed], default: [] },
  routineArchiveHistory: { type: [mongoose.Schema.Types.Mixed], default: [] },
  archiveDraft: { type: mongoose.Schema.Types.Mixed, default: null },
  // 问卷无冲突自动写入档案的留痕日志（最近20条，供健康顾问查看系统自动做了什么改动）
  // [{ questionnaireTitle, appliedAt, items: [{path,label,valueStr}] }]
  archiveAutoLog: { type: [mongoose.Schema.Types.Mixed], default: [] },
  // 健管专员人工审核档案草稿并写入(archive-draft/apply)的确认留痕（2026-07-21新增，此前该接口
  // 只写字段本身，没记录"谁在什么时候确认写入的"）。[{ confirmedBy, confirmedByName, confirmedAt,
  // items: [{path,value}], sourceQuestionnaireId, sourceResponseId }]
  archiveConfirmLog: { type: [mongoose.Schema.Types.Mixed], default: [] },
  // First-entry lineage is independent of the bounded confirmation log.
  archiveBaselineSources: { type: mongoose.Schema.Types.Mixed, default: {} },
  // 客户本人直接修改健康档案的字段级留痕，供健康顾问待办明确展示“改了什么”。
  archiveChangeLog: { type: [mongoose.Schema.Types.Mixed], default: [] },
  // 健管确认后的字段版本历史；当前字段只表示当前有效值，旧值、来源和生效时间永久保留在此。
  archiveVersionHistory: { type: [mongoose.Schema.Types.Mixed], default: [] },
  // 心理健康量表最新结果（问卷推送→会员填写→自动写入，无需审核）
  // { epworth: {totalScore,severity,filledAt,questionnaireId}, scl90: {totalScore,factorScores:{躯体化:2.1,...},filledAt,questionnaireId}, sds:{...}, sas:{...} }
  sleepIntakeRecords: { type: mongoose.Schema.Types.Mixed, default: {} },
  psychAssessments: { type: mongoose.Schema.Types.Mixed, default: {} },
  // 10年ASCVD风险评估（医护端录入体检参数→按中国指南自动分层，展示在心理评估下方）
  // { level, levelLabel, description, riskFactors:[], directHighRisk, advice, inputs:{...}, evaluatedBy, evaluatedAt }
  ascvdRisk: { type: mongoose.Schema.Types.Mixed, default: null },
  nutritionService: { type: new mongoose.Schema({ enabled: Boolean, followAnnual: Boolean, start: String, end: String }, { _id: false }), default: undefined },
  serviceStartDate: { type: String, default: '' }, // 服务开始时间

  // ── 健康评分相关 ─────────────────────────────────────────────────
  // 慢病严重度: { '高血压': 1, '糖尿病': 2, ... }  1=轻/早 2=中 3=重
  chronicDiseaseSeverity: { type: mongoose.Schema.Types.Mixed, default: {} },
  standardDiseaseAssessmentConfirmations: { type: [mongoose.Schema.Types.Mixed], default: [] },
  standardDiseaseAssessmentHistory: { type: [mongoose.Schema.Types.Mixed], default: [] },
  standardDiseaseAssessmentRevision: { type: Number, default: 0 },
  // 体检关键指标（最近一次）: fpg,tc,ldl,tg,ua,alt,ckdStage,sbp,dbp,labDate
  labValues: { type: mongoose.Schema.Types.Mixed, default: {} },
  // 评分明细（最近一次计算结果）
  healthScoreDetail: { type: mongoose.Schema.Types.Mixed, default: {} },
  // 奖励加分（连续打卡等行为激励）
  healthScoreBonus: { type: Number, default: 0 },

  // 健康基金余额（由医护端 $inc 累加，Mongoose 必须显式定义才能读取）
  healthFundBalance: { type: Number, default: 0 },
  // 医护端直接扣款的订单标记与余额在同一用户文档原子更新；服务中断重试不重复扣余额。
  healthFundDirectDebitOrderIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Order' }],

  // 积分余额（打卡+消费累积，由 $inc 累加，Mongoose 必须显式定义才能读取）
  pointsBalance: { type: Number, default: 0 },
  vitalityPointsBalance: { type: Number, default: 0 },
  rewardPointsBalance: { type: Number, default: 0 },

  // ── 医疗保障信息（需求15）───────────────────────────────────────
  basic_insurance:   { type: String, default: '' }, // 基础医疗保障：城镇医疗保险/居民医疗保险/自费
  commercial_medical:{ type: String, default: '' }, // 商业医疗险（多选逗号分隔）：高端医疗险,百万医疗险
  critical_illness:  { type: String, default: '' }, // 重疾险：有/无

  // ── 会员运营字段 ─────────────────────────────────────────────────
  cardNumber: { type: String, default: '' },   // 会员卡号
  points:     { type: Number, default: 0 },    // 积分
  personalFundGrants: {type:[{requestId:String, amount:Number, remark:String, operatorName:String, operatorId:mongoose.Schema.Types.ObjectId, createdAt:Date}], select:false},
  rechargeAdjustments: {type:[{ amount:Number, remark:String, operatorName:String, createdAt:Date }], select:false},
  rechargeBalance: { type: Number, default: 0 }, // 充值余额（元）

  // ── 共享人账户（家庭成员，旧版） ─────────────────────────────────
  family: [{
    name:     { type: String, default: '' },
    relation: { type: String, default: '' },
    phone:    { type: String, default: '' },
    birthday: { type: String, default: '' },
    gender:   { type: String, default: '' },
    notes:    { type: String, default: '' },
  }],
  // ── 系统内家庭成员关联（需求18）───────────────────────────────────
  familyLinks: [{
    needsProxyAllowed: { type: Boolean, default: false },
    linkedUser: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    relation:   { type: String, default: '' },
    createdAt:  { type: Date, default: Date.now },
  }],
  // ── 待确认的家庭成员邀请（需求6）──────────────────────────────────
  familyInvites: [{
    fromUser:  { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    fromName:  { type: String, default: '' },
    relation:  { type: String, default: '' },
    source:    { type: String, enum: ['user', 'staff'], default: 'user' },
    createdAt: { type: Date, default: Date.now },
    status:    { type: String, enum: ['pending', 'accepted', 'rejected'], default: 'pending' },
  }],

  // ── 健康顾问健康档案已查看确认 ──────────────────────────────────────
  // 健康顾问在生成/查看AI健康分析、AI风险评估前，必须先看过会员的原始体检资料。这是客户维度
  // 的一次性确认动作（不是逐份审核报告数据本身，那是健管专员 MedicalReport.audit_status 的职责）。
  // archiveReviewSnapshotAt 记录确认时该客户最新一份报告的时间，之后如有更新的报告或健康档案
  // 变动晚于这个时间，视为"已查看"状态失效，需要健康顾问重新查看确认（见 reportAuditGate.js）。
  archiveReviewStatus: { type: String, enum: ['pending', 'reviewed'], default: 'pending' },
  archiveReviewedAt:   { type: Date, default: null },
  archiveReviewedBy:   { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  archiveReviewedByName: { type: String, default: '' },
  archiveReviewSnapshotAt: { type: Date, default: null },
  // PUT /user/me 走原生driver不会自动维护Mongoose的updatedAt，健康档案更新需要单独打点，
  // 供健康顾问"已查看确认"失效判断使用（对比这个时间和 archiveReviewSnapshotAt）
  healthProfileUpdatedAt: { type: Date, default: null },

  // ── 身体成分（4.2）──────────────────────────────────────────────────
  bodyComposition: { type: mongoose.Schema.Types.Mixed, default: {} },
  bodyCompHistory: { type: [mongoose.Schema.Types.Mixed], default: [] }, // 历史记录 [{...fields, recordedAt}]
  labHistory:      { type: [mongoose.Schema.Types.Mixed], default: [] }, // 体检指标历史 [{...fields, recordedAt}]

  // ── AI健康汇总分析（4.4）───────────────────────────────────────────
  aiHealthSummary: { type: mongoose.Schema.Types.Mixed, default: {} },

  // ── AI风险评估与预警（场景八）─────────────────────────────────────
  // { dimensions:[{key,label,level,score,factors:[],advice}], overallLevel, generatedAt, approvedAt, approvedBy, alerted }
  aiRiskAssessment: { type: mongoose.Schema.Types.Mixed, default: {} },

  // ── AI随访建议草稿（场景12：健管专员审核后采纳）──────────────────────
  // { timing, timingReason, suggestedDate, theme, outline[], generatedAt, generatedBy, status, approvedAt, approvedBy }
  aiFollowupDraft: { type: mongoose.Schema.Types.Mixed, default: null },

  // ── AI教练消息草稿（场景13：营养师审核后发送）────────────────────────
  // { message, adherence, streak, daysSinceLast, tone, generatedAt, generatedBy, status, approvedAt, approvedBy }
  aiCoachDraft: { type: mongoose.Schema.Types.Mixed, default: null },
}, { timestamps: true });

// ── 索引：医护端会员列表按分配医护过滤 + 按创建时间排序，慢病筛选 ──
// 常用路径：healthManager 角色 { assignedHealthManager } + sort(createdAt)
userSchema.index({ tenantId: 1, assignedHealthPlanner: 1, registrationTaskStatus: 1, createdAt: 1 },
  { partialFilterExpression: { registrationTaskStatus: { $exists: true } } });
userSchema.index({ assignedHealthManager: 1, createdAt: -1 });
userSchema.index({ assignedFamilyDoctor: 1, createdAt: -1 });
userSchema.index({ assignedNutritionist: 1, createdAt: -1 });
userSchema.index({ assignedSpecialist: 1, createdAt: -1 });
userSchema.index({ assignedTcmDoctor: 1, createdAt: -1 });
userSchema.index({ assignedPsychologist: 1, createdAt: -1 });
userSchema.index({ assignedRehabSpecialist: 1, createdAt: -1 });
userSchema.index({ assignedMedicalAssistant: 1, createdAt: -1 });
userSchema.index({ createdAt: -1 });        // 超管看全部时的排序
userSchema.index({ chronicDiseases: 1 });   // 慢病筛选

userSchema.plugin(require('../utils/tenantScope').tenantScopePlugin);

module.exports = mongoose.model('User', userSchema);
