const realName = require('../utils/realName');
const express = require('express');
const mongoose = require('mongoose');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');

// 解析血型字符串 "A型 Rh+" → { abo: 'A', rh: '阳性' }
function parseBloodType(str) {
  if (!str) return {};
  const s = str.toUpperCase();
  let abo = '';
  for (const t of ['AB', 'A', 'B', 'O']) {
    if (s.includes(t)) { abo = t; break; }
  }
  let rh = '';
  if (s.includes('+') || s.includes('阳') || s.includes('POS')) rh = '阳性';
  else if (s.includes('-') || s.includes('阴') || s.includes('NEG')) rh = '阴性';
  return { abo, rh };
}
const auth = require('../middleware/auth');
const Admin = require('../models/Admin');
const { resolveOrderWorkflowAssignee, orderOwnershipFields } = require('../utils/serviceOwnership');
const User = require('../models/User');
const Enterprise = require('../models/Enterprise');
const UserChangeLog = require('../models/UserChangeLog');
const HealthRecord = require('../models/HealthRecord');
const MedicalReport = require('../models/MedicalReport');
const DailyTeamInsight = require('../models/DailyTeamInsight');
const Task = require('../models/Task');
const Reminder = require('../models/Reminder');
const SystemConfig = require('../models/SystemConfig');
const ShareToken = require('../models/ShareToken');
const CheckupPlan = require('../models/CheckupPlan');
const GiftRecord   = require('../models/GiftRecord');
const PointsLog    = require('../models/PointsLog');
const HealthPlan   = require('../models/HealthPlan');
const PushRecord   = require('../models/PushRecord');
const Order        = require('../models/Order');
const Payment      = require('../models/Payment');
const Product      = require('../models/Product');
const Coupon       = require('../models/Coupon');
const Message      = require('../models/Message');
const LoginSession = require('../models/LoginSession');
const VerificationCode = require('../models/VerificationCode');
const HealthFundTransaction = require('../models/HealthFundTransaction');
const FollowUp         = require('../models/FollowUp');
const { routineMedicationNoiseFilter } = require('../utils/medicationFollowUpVisibility');
const ExamRequisition  = require('../models/ExamRequisition');
const AnnualPlan       = require('../models/AnnualPlan');
const { followUpTaskRequirements } = require('../utils/medicalAssistRequirements');
const { onCustomerConfirmedCheckupPlan } = require('../utils/checkupOneStopFlow');
const { reverseFamilyRelation } = require('../utils/familyLinks');
const { isActiveToday } = require('./reminders');
const router = express.Router();
const wechatPay = require('../utils/wechatPay');

const { bindInvitationAtLogin } = require('../utils/invitationBinding');


router.get('/referrals', auth, async (req, res) => {
  try {
    const [invitees, policyRow] = await Promise.all([
      User.find({ invitedBy: req.user._id, isDeleted: { $ne: true } })
        .select('name invitedAt referralRewardGrantedAt')
        .sort({ invitedAt: -1, createdAt: -1 }).limit(100).lean(),
      SystemConfig.findOne({ key: 'healthFundPolicy' }).select('value').lean(),
    ]);
    const policy = policyRow?.value || {};
    res.json({ success: true, data: {
      referralCode: req.user.referralCode || '', total: invitees.length,
      reward: {
        enabled: policy.inviteEnabled === true,
        inviterAmount: Math.max(0, Number(policy.inviterAmount) || 0),
        inviteeAmount: Math.max(0, Number(policy.inviteeAmount) || 0),
        condition: '好友完成健康问卷后发放',
      },
      invitees: invitees.map(item => ({ _id: item._id, name: item.name || '好友', invitedAt: item.invitedAt, rewarded: !!item.referralRewardGrantedAt })),
    } });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

const FRONTEND_URL = process.env.FRONTEND_URL || 'https://dist-maowxvion-jiayihui.vercel.app';

// 服务包 ID → 中文名称映射
const SERVICE_PACKAGE_LABELS = {
  health_prevention: '健康预防计划',
  chronic_stable:    '慢病维稳计划',
  young_state:       '健康年轻态计划',
  health_reshape:    '健康重塑计划',
  pkg_1y:            '年度服务包',
  pkg_6m:            '半年服务包',
  pkg_3m:            '季度服务包',
};

// bodyComposition mirrors the latest bodyCompHistory entry. The user clients
// append that current snapshot to the historical series, so omit its matching
// history row from the API response to avoid rendering the latest examination
// twice. This is response normalization only; stored reports and audit state
// remain unchanged.
function historyWithoutCurrentBodyComposition(historyValue, currentValue) {
  const history = Array.isArray(historyValue) ? historyValue : [];
  if (!currentValue || typeof currentValue !== 'object') return history;
  const sourceId = String(currentValue.sourceReportId || '');
  const measuredAt = String(currentValue.measuredAt || currentValue.checkDate || currentValue.recordedAt || '').slice(0, 10);
  return history.filter((row) => {
    if (sourceId) return String(row?.sourceReportId || '') !== sourceId;
    const rowDate = String(row?.measuredAt || row?.checkDate || row?.recordedAt || '').slice(0, 10);
    return !measuredAt || rowDate !== measuredAt;
  });
}

async function getAiEntitlements(user, serviceAccess) {
  const access = serviceAccess || await require('../utils/serviceAccess').resolveServiceAccess(user);
  return require('../utils/packageFeatureEntitlements').getAiEntitlements(user, access);
}

async function requireAiEntitlement(user, key, res) {
  const entitlements = await getAiEntitlements(user);
  if (entitlements[key]) return true;
  res.status(403).json({ success: false, code: 'ANNUAL_MEMBER_ONLY', message: '该功能仅向有效期内的年度会员开放' });
  return false;
}

// Read-only summary for the already released mini program. Never grant/backfill rights here.
router.get('/membership-benefits', auth, async (req, res) => {
  try {
    res.json({ success: true, data: await require('../utils/membershipBenefits').membershipBenefits(req.user) });
  } catch (err) {
    console.error('[membership-benefits]', err.message);
    res.status(500).json({ success: false, message: '会员权益加载失败，请稍后重试' });
  }
});

// 获取当前用户信息（含健康基金汇总 + 责任团队真实数据）
router.get('/enterprise-shared-fund/quote', auth, async (req, res) => {
  try {
    const amount = Number(req.query.amount);
    if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ success: false, message: '请提供有效商品金额' });
    const quoted = await require('../utils/enterpriseSharedFund').quote(req.user, req.query.productId, amount);
    res.json({ success: true, data: { amount: quoted.amount, year: quoted.account?.year || null } });
  } catch (err) { res.status(400).json({ success: false, message: err.message }); }
});

router.get('/me', auth, async (req, res) => {
  try {
      const { getCorporateFundAvailable, getPersonalFundAvailable, getVitalityFundAvailable } = require('../utils/healthFundPayment');
      const [personalAvailable, corporateAvailable, vitalityAvailable, enterprise, platformFundPolicy, fundEligible] = await Promise.all([
        getPersonalFundAvailable(req.user),
        getCorporateFundAvailable(req.user),
        getVitalityFundAvailable(req.user),
        req.user.enterpriseId ? Enterprise.findById(req.user.enterpriseId).select('status healthFundPaymentRule').lean() : null,
        require('../utils/healthFundPayment').getHealthFundPolicy(),
        require('../utils/packageFeatureEntitlements').hasHealthFundAccess(req.user),
      ]);
      const cents = value => Math.round((Number(value) || 0) * 100) / 100;
      const totalBalance = cents(req.user.healthFundBalance);
      const personal = cents(Math.min(personalAvailable, totalBalance));
      const healthFund = {
        eligible: fundEligible,
        enterprise: { bound: !!req.user.enterpriseId, active: enterprise?.status === 'active', rule: enterprise?.healthFundPaymentRule || null },
        total:     totalBalance,
        corporate: cents(Math.min(corporateAvailable, Math.max(0, totalBalance - personal - vitalityAvailable))),
        vitality: cents(Math.min(vitalityAvailable, Math.max(0, totalBalance - personal))),
        personal,
        rule: (() => {
          const rule = enterprise?.healthFundPaymentRule;
          if (!rule?.enabled) {
            if (corporateAvailable > 0 && !req.user.enterpriseId) return {
              enabled: true,
              description: '自有基金与活力基金可抵扣至0元；健康礼遇金按商品规则比例抵扣。退款审核通过后按原来源退回。',
            };
            return {
              enabled: false,
              description: '自有基金与活力基金可抵扣至0元；健康礼遇金按商品规则比例抵扣。',
            };
          }
          const limit = rule.deductionType === 'percentage'
            ? `健康礼遇金每单最高抵扣订单金额的${Number(rule.deductionValue) || 0}%`
            : rule.deductionType === 'fixedAmount'
              ? `健康礼遇金每单最高抵扣¥${Number(rule.deductionValue) || 0}`
              : '健康礼遇金按商品规则比例抵扣';
          const threshold = Number(rule.minOrderAmount) > 0 ? `，订单满¥${Number(rule.minOrderAmount)}可用` : '';
          const categories = rule.eligibleCategories?.length ? `，适用于：${rule.eligibleCategories.join('、')}` : '，适用于全部服务分类';
          return {
            enabled: true,
            deductionType: rule.deductionType,
            deductionValue: Number(rule.deductionValue) || 0,
            minOrderAmount: Number(rule.minOrderAmount) || 0,
            eligibleCategories: rule.eligibleCategories || [],
            description: rule.note?.trim() || `自有基金与活力基金可抵扣至0元；${limit}${threshold}${categories}。退款审核通过后按原来源退回。`,
          };
        })(),
        policy: {
          eligibleCategories: platformFundPolicy.eligibleCategories || [],
          enabled: !!platformFundPolicy.enabled,
          minOrderAmount: Number(platformFundPolicy.minOrderAmount) || 0,
          eligibleProductIds: platformFundPolicy.eligibleProductIds || [],
          personalDeductionType: platformFundPolicy.personalDeductionType || 'unlimited',
          personalDeductionValue: Number(platformFundPolicy.personalDeductionValue) || 0,
          corporateDeductionType: platformFundPolicy.corporateDeductionType || 'unlimited',
          corporateDeductionValue: Number(platformFundPolicy.corporateDeductionValue) || 0,
          description: platformFundPolicy.description || '',
        },
      };
      healthFund.rule.description = personalAvailable > 0 || fundEligible
        ? '自有基金可在余额内全额抵扣；企业赠送基金仅限符合会员及商品规则的服务使用。实际金额以服务端核价为准。'
        : '当前没有可用的自有健康基金；企业赠送基金需符合会员及商品规则。';

    // 查询已分配的责任人员信息（实时 populate）
    // 健康规划师是服务协调岗位；已分配的就医专员属于客户可沟通的健康服务团队。
    const careTeamAssignments = [
      { id: req.user.assignedFamilyDoctor,    kind: 'familyDoctor',     label: '健康顾问' },
      { id: req.user.assignedNutritionist,    kind: 'nutritionist',     label: '营养师' },
      { id: req.user.assignedHealthManager,   kind: 'healthManager',    label: '健管专员' },
      { id: req.user.assignedMedicalAssistant,kind: 'medicalAssistant', label: '就医专员' },
      { id: req.user.assignedSpecialist,      kind: 'specialist',       label: '专科医师' },
      { id: req.user.assignedTcmDoctor,       kind: 'tcmDoctor',        label: '中医师' },
      { id: req.user.assignedPsychologist,    kind: 'psychologist',     label: '心理咨询师' },
      { id: req.user.assignedRehabSpecialist, kind: 'rehabSpecialist', label: '运动复健师' },
    ];
    const staffIds = [...new Set(careTeamAssignments.map(item => item.id).filter(Boolean).map(String))];

    const staffMap = {};
    if (staffIds.length > 0) {
      const staffList = await Admin.find({ _id: { $in: staffIds } }).select('name title role').lean();
      staffList.forEach(s => { staffMap[String(s._id)] = s; });
    }

    const toStaffInfo = (id, roleLabel) => {
      if (!id) return null;
      const s = staffMap[String(id)];
      if (!s) return null;
      return { name: s.name, title: s.title || roleLabel };
    };

    const userData = req.user.toObject();
    const conversationAccess = require('../../../shared/nutritionService.cjs');
    userData.conversationNotices = Object.fromEntries(require('../utils/conversationRoles').conversationRoleKeys
      .map(role => [role, conversationAccess.conversationNotice(req.user, role)]).filter(([, notice]) => notice));
    userData.serviceAccess = await require('../utils/serviceAccess').resolveServiceAccess(req.user);
    // 仅响应投影使用有效期；不覆盖原始档案/合同日期，不回传内部订单及合同凭据。
    if (userData.serviceAccess.endDate) userData.serviceExpiry = userData.serviceAccess.endDate;
    userData.bodyCompHistory = historyWithoutCurrentBodyComposition(userData.bodyCompHistory, userData.bodyComposition);
    userData.aiEntitlements = await getAiEntitlements(req.user, userData.serviceAccess);
    // 覆盖 doctor / manager 字段为真实分配数据
    const fdInfo = toStaffInfo(req.user.assignedFamilyDoctor, '健康顾问');
    const nsInfo = toStaffInfo(req.user.assignedNutritionist, '营养师');
    const hmInfo = toStaffInfo(req.user.assignedHealthManager, '健管专员');

    if (fdInfo) userData.doctor = { name: fdInfo.name, title: fdInfo.title };
    if (hmInfo) userData.manager = { name: hmInfo.name, title: hmInfo.title };

    // 附加完整健康顾问团队字段（供两个用户端统一展示）
    // kind 为固定岗位类型，用于判断"是否配备某岗位"；role 为具体职称，仅用于展示
    userData.careTeam = careTeamAssignments.map(({ id, kind, label }) => {
      if (!id) return null;
      const member = staffMap[String(id)];
      if (!member) return null;
      return { name: member.name, role: member.title || label, kind };
    }).filter(Boolean);

    // 服务包名称映射（英文代码→中文）
    if (userData.servicePackage && SERVICE_PACKAGE_LABELS[userData.servicePackage]) {
      userData.servicePackageLabel = SERVICE_PACKAGE_LABELS[userData.servicePackage];
    }

    res.json({ success: true, data: { ...userData, healthFund } });
  } catch (err) {
    res.status(500).json({ success: false, message: '获取用户信息失败', error: err.message });
  }
});

router.get('/health-fund', auth, async (req, res) => {
  try {
    const HealthFundTransaction = require('../models/HealthFundTransaction');
    const { getCorporateFundAvailable, getPersonalFundAvailable, getVitalityFundAvailable } = require('../utils/healthFundPayment');
    await require('../utils/pointsHealthFund').convertExistingPoints(req.user._id);
    const currentUser = await User.findById(req.user._id).select('+personalFundGrants');
    if (!currentUser) return res.status(404).json({ success:false, message:'用户不存在' });
    const [personalAvailable, corporateAvailable, vitalityAvailable, transactions, grants, config] = await Promise.all([
      getPersonalFundAvailable(currentUser), getCorporateFundAvailable(currentUser), getVitalityFundAvailable(currentUser),
      HealthFundTransaction.find({ userId: req.user._id }).populate('orderId', 'serviceName orderNo').sort({ createdAt: -1 }).limit(100).lean(),
      GiftRecord.find({ patientId: req.user._id, giftType: 'fund' }).sort({ createdAt: -1 }).limit(100).lean(),
      SystemConfig.findOne({ key: 'healthFundPolicy' }).lean(),
    ]);
    const cents = value => Math.round((Number(value) || 0) * 100) / 100;
    const total = cents(currentUser.healthFundBalance);
    const personal = cents(Math.min(personalAvailable, total));
    const ledger = require('../utils/healthFundLedger').mergeHealthFundLedger(transactions, grants, currentUser.personalFundGrants);
    res.json({ success:true, data:{ total, personal, vitality:cents(vitalityAvailable), corporate:cents(Math.min(corporateAvailable,Math.max(0,total-personal-vitalityAvailable))), policy:config?.value||{}, transactions:ledger.map(item => ({ ...item, amount:cents(item.amount), balanceAfter:cents(item.balanceAfter) })) } });
  } catch (err) { res.status(500).json({ success:false, message:'获取健康基金明细失败', error:err.message }); }
});

// 更新用户信息（支持 healthProfile + 联系信息变更日志）
router.post('/me/avatar', auth, require('../utils/profileAvatar').avatarHandler(User, 'user'));

router.put('/me', auth, async (req, res) => {
  try {
    const { name, age, gender, height, weight,
            contactPhone, deliveryAddress, residence, healthProfile,
            bloodTypeABO, bloodTypeRH, lifestyle } = req.body;

    const updateData = {};
    const archiveChanges = [];
    const sameValue = (a, b) => JSON.stringify(a ?? '') === JSON.stringify(b ?? '');
    const recordArchiveChange = (path, label, from, to) => {
      if (!sameValue(from, to)) archiveChanges.push({ path, label, from, to });
    };
    if (name !== undefined) {
      if (!realName(name)) return res.status(400).json({ success: false, message: '请填写您的真实姓名' });
      updateData.name = name.trim();
    }
    if (age !== undefined)            updateData.age = age;
    if (gender !== undefined)         updateData.gender = gender;
    if (height !== undefined)         updateData.height = height;
    if (weight !== undefined)         updateData.weight = weight;
    // 服务包/服务期不属于客户自助编辑档案；支付/内部核验流程负责变更。
    // 联系信息（#34）
    if (contactPhone    !== undefined) updateData.contactPhone    = contactPhone;
    if (deliveryAddress !== undefined) updateData.deliveryAddress = deliveryAddress;
    if (residence && typeof residence === 'object' && !Array.isArray(residence)) {
      for (const key of ['province', 'city', 'district']) if (residence[key] !== undefined) updateData[`residence.${key}`] = String(residence[key] || '').trim();
    }
    // 血型独立字段（用户端直接传入 ABO/RH）
    if (bloodTypeABO !== undefined) { updateData.bloodTypeABO = bloodTypeABO; recordArchiveChange('bloodTypeABO', 'ABO血型', req.user.bloodTypeABO, bloodTypeABO); }
    if (bloodTypeRH  !== undefined) { updateData.bloodTypeRH  = bloodTypeRH; recordArchiveChange('bloodTypeRH', 'RH血型', req.user.bloodTypeRH, bloodTypeRH); }

    // 用户新增一条生活方式记录时，只写入实际发生变化的字段，并保留前后值与录入时间。
    // 当前值仍同步到 lifestyle，历史记录用于展示客户变化过程。
    let lifestyleHistoryEntry = null;
    if (lifestyle && typeof lifestyle === 'object' && !Array.isArray(lifestyle)) {
      const allowed = ['diet', 'exercise', 'sleep', 'water', 'alcohol', 'smoking', 'bowel', 'mood'];
      const changes = {};
      for (const key of allowed) {
        if (lifestyle[key] === undefined) continue;
        const from = String(req.user.lifestyle?.[key] || '');
        const to = String(lifestyle[key] || '').trim();
        if (from === to) continue;
        updateData[`lifestyle.${key}`] = to;
        changes[key] = { from, to };
      }
      if (Object.keys(changes).length) {
        lifestyleHistoryEntry = {
          changes,
          source: 'customer',
          recordedByName: req.user.name || '客户本人',
          recordedByRole: 'customer',
          recordedAt: new Date(),
        };
      }
    }

    if (healthProfile !== undefined) {
      const hp = healthProfile;
      const hpLabels = { bloodType:'血型', allergies:'过敏史', medicalHistory:'疾病史', medications:'用药史', familyHistory:'家族史', familyHistoryNote:'家族史说明', surgeries:'手术史', drugAllergy:'药物过敏', foodAllergy:'食物过敏', pastHistory:'既往史', medicHistory:'用药史', surgeryHistory:'手术史', menstrualHistory:'月经史', maritalHistory:'婚育史', infectiousHistory:'传染病史' };
      Object.keys(hpLabels).forEach(key => {
        if (hp[key] !== undefined) recordArchiveChange(key === 'infectiousHistory' ? key : `healthProfile.${key}`, hpLabels[key], key === 'infectiousHistory' ? req.user.infectiousHistory : req.user.healthProfile?.[key], hp[key]);
      });
      if (hp.bloodType          !== undefined) {
        updateData['healthProfile.bloodType'] = hp.bloodType;
        const { abo, rh } = parseBloodType(hp.bloodType);
        if (abo) updateData['bloodTypeABO'] = abo;
        if (rh)  updateData['bloodTypeRH']  = rh;
      }
      if (hp.allergies          !== undefined) updateData['healthProfile.allergies']          = hp.allergies;
      if (hp.medicalHistory     !== undefined) updateData['healthProfile.medicalHistory']     = hp.medicalHistory;
      if (hp.medications        !== undefined) updateData['healthProfile.medications']        = hp.medications;
      if (hp.familyHistory      !== undefined) updateData['healthProfile.familyHistory']      = hp.familyHistory;
      if (hp.familyHistoryNote  !== undefined) updateData['healthProfile.familyHistoryNote']  = hp.familyHistoryNote;
      if (hp.surgeries          !== undefined) updateData['healthProfile.surgeries']          = hp.surgeries;
      if (hp.drugAllergy        !== undefined) updateData['healthProfile.drugAllergy']        = hp.drugAllergy;
      if (hp.foodAllergy        !== undefined) updateData['healthProfile.foodAllergy']        = hp.foodAllergy;
      if (hp.pastHistory        !== undefined) updateData['healthProfile.pastHistory']        = hp.pastHistory;
      if (hp.medicHistory       !== undefined) updateData['healthProfile.medicHistory']       = hp.medicHistory;
      if (hp.surgeryHistory     !== undefined) updateData['healthProfile.surgeryHistory']     = hp.surgeryHistory;
      if (hp.menstrualHistory   !== undefined) updateData['healthProfile.menstrualHistory']   = hp.menstrualHistory;
      if (hp.maritalHistory     !== undefined) updateData['healthProfile.maritalHistory']     = hp.maritalHistory;
      // infectiousHistory 是顶层字段，用户端通过 healthProfile 传入时同步写入
      if (hp.infectiousHistory  !== undefined) updateData['infectiousHistory']                = hp.infectiousHistory;
    }

    // 检测联系信息变更，写入变更日志（#34）
    const changeLogs = [];
    const FIELD_LABELS = { contactPhone: '联系电话', deliveryAddress: '配送地址' };
    for (const field of ['contactPhone', 'deliveryAddress']) {
      if (req.body[field] !== undefined) {
        const oldVal = String(req.user[field] || '');
        const newVal = String(req.body[field] || '');
        if (oldVal !== newVal) {
          changeLogs.push({
            userId:    req.user._id,
            userName:  req.user.name || '',
            userPhone: req.user.phone || '',
            field,
            fieldLabel: FIELD_LABELS[field],
            oldValue:  oldVal,
            newValue:  newVal,
          });
        }
      }
    }

    // 只有健康档案字段确实发生变化时才触发健康顾问待办。此前任何个人资料保存都会更新时间戳，
    // 导致页面提示“档案有更新”但实际没有可查看内容。
    const archiveChangedAt = archiveChanges.length || lifestyleHistoryEntry ? new Date() : null;
    if (archiveChangedAt) updateData.healthProfileUpdatedAt = archiveChangedAt;

    // 直接用原生 MongoDB driver，完全绕过 Mongoose schema 类型转换
    const updateOps = { $set: updateData };
    const pushData = {};
    if (lifestyleHistoryEntry) pushData.lifestyleHistory = { $each: [lifestyleHistoryEntry], $slice: -100 };
    if (archiveChanges.length) pushData.archiveChangeLog = { $each: [{ source: 'customer', changedByName: req.user.name || '客户本人', changedAt: archiveChangedAt, items: archiveChanges }], $slice: -50 };
    if (Object.keys(pushData).length) updateOps.$push = pushData;
    await User.collection.updateOne({ _id: req.user._id }, updateOps);
    await require('../utils/annualPlanMonitoringReminders').syncServiceCycleMonitoringReminders(req.user._id);

    // 异步写变更日志（不阻塞主响应）
    if (changeLogs.length > 0) {
      UserChangeLog.insertMany(changeLogs).catch(e => console.error('变更日志写入失败:', e));
    }

    const user = await User.findById(req.user._id).select('-password');
    res.json({ success: true, data: user });
  } catch (err) {
    console.error('PUT /user/me error:', err);
    res.status(500).json({ success: false, message: '更新用户信息失败', error: err.message });
  }
});

// 完成 Onboarding
// 首次登录最小化建档：姓名+身份证号+联系电话，性别/出生日期由身份证号自动解析
// 其余健康信息（既往史/生活方式/心理健康等）交给问卷库分批推送采集，不在此处重复询问
router.post('/onboarding', auth, async (req, res) => {
  try {
    const { name, idNumber, idType, contactPhone, verificationCode, residence, healthMonitoringConsent, entrySource } = req.body;
    if (!realName(name)) return res.status(400).json({ success: false, message: '请填写您的真实姓名' });
    if (!idNumber || !idNumber.trim()) return res.status(400).json({ success: false, message: `请填写${idType === 'passport' ? '护照号' : '身份证号'}` });
    if (!contactPhone || !contactPhone.trim()) return res.status(400).json({ success: false, message: '请填写联系电话' });
    const normalizedContactPhone = contactPhone.trim();
    const normalizedIdNumber = idNumber.replace(/\s+/g, '').toUpperCase();
    if (!/^1[3-9]\d{9}$/.test(normalizedContactPhone)) {
      return res.status(400).json({ success: false, message: '请输入正确的手机号' });
    }

    // 手机号登录本身已经完成短信验证；微信首次登录或填写了不同号码时，建档页再次验证手机号。
    const phoneAlreadyVerified = req.user.phone === normalizedContactPhone;
    if (!phoneAlreadyVerified) {
      const stored = await VerificationCode.findOne({ phone: normalizedContactPhone });
      if (!verificationCode || !stored || stored.code !== String(verificationCode) || stored.expiresAt < new Date()) {
        return res.status(400).json({ success: false, code: 'PHONE_VERIFICATION_REQUIRED', message: '请先验证该手机号' });
      }
    }

    // 护照号格式各国不一，不做身份证格式校验也不做性别/生日自动解析；仅身份证号走原有解析逻辑
    const isPassport = idType === 'passport';
    const { parseIdCard } = require('../utils/idCard');
    const parsed = !isPassport ? parseIdCard(normalizedIdNumber) : null;
    if (!isPassport && !parsed) return res.status(400).json({ success: false, message: '身份证号格式不正确' });

    const idOwner = await User.findOne({
      idNumber: normalizedIdNumber,
      _id: { $ne: req.user._id },
      isDeleted: { $ne: true },
    });

    const phoneOwner = await User.findOne({ phone: normalizedContactPhone, isDeleted: { $ne: true } });
    if (phoneOwner && !phoneOwner._id.equals(req.user._id) && (!idOwner || !phoneOwner._id.equals(idOwner._id))) {
      return res.status(409).json({ success: false, code: 'PHONE_PROFILE_CONFLICT', message: '该手机号已绑定其他证件档案，请联系客服核验。' });
    }

    const updateData = {
      name: name.trim(),
      contactPhone: normalizedContactPhone,
      onboardingCompleted: true,
      onboardingCompletedAt: new Date(),
      healthMonitoringPreference: healthMonitoringConsent === false ? 'disabled' : 'enabled',
    };
    const entrySourceLabels = {
      official_site: '官网服务入口',
      wechat_service: '微信客服',
      partner: '合作机构转介',
      staff_referral: '工作人员转介',
    };
    const verifiedEntrySource = entrySourceLabels[String(entrySource || '').trim().toLowerCase()] || '';
    // `source` 同时可由工作人员维护；只在其尚为空时写入小程序码的首次来源。
    if (verifiedEntrySource && !String(req.user.source || '').trim()) updateData.source = verifiedEntrySource;
    if (residence?.province && residence?.city) updateData.residence = { province: String(residence.province).trim(), city: String(residence.city).trim(), district: String(residence.district || '').trim() };
    updateData.idNumber = normalizedIdNumber;
    updateData.idType = isPassport ? 'passport' : 'idCard';
    if (parsed) {
      updateData.gender = parsed.gender;
      updateData.birthDate = parsed.birthDate;
      updateData.age = parsed.age;
      if (require('../utils/childAgeStage').childAgeStage(parsed.birthDate)) updateData.patientCategory = 'child';
    }
    let user;
    let token;
    let merged = false;
    let transferredInviteRewardIds = [];
    if (idOwner) {
      // 证件号是主身份：把本次已验证的手机号/微信身份绑定到既有档案，不再新建第二份档案。
      const current = await User.findById(req.user._id);
      const oldPhone = idOwner.phone || '';
      const setData = {
        phone: normalizedContactPhone,
        contactPhone: normalizedContactPhone,
        onboardingCompleted: true,
        onboardingCompletedAt: idOwner.onboardingCompletedAt || new Date(),
        lastLoginAt: current.lastLoginAt || new Date(),
        lastLoginMethod: current.lastLoginMethod || idOwner.lastLoginMethod,
      };
      const existingMonitoringEnabled = await require('../utils/monitoringPreference').monitoringEnabled(idOwner);
      setData.healthMonitoringPreference = healthMonitoringConsent === false || !existingMonitoringEnabled ? 'disabled' : 'enabled';
      if (residence?.province && residence?.city) setData.residence = updateData.residence;
      if (current.wechatOpenid) setData.wechatOpenid = current.wechatOpenid;
      if (current.wechatMpOpenid) setData.wechatMpOpenid = current.wechatMpOpenid;
      // 登录阶段可能先落在临时微信身份上。合并时转移邀请领取状态，
      // 避免同一位好友在临时身份和实名档案上各触发一次奖励与通知。
      if (current.invitedBy && !idOwner.invitedBy) {
        setData.invitedBy = current.invitedBy;
        setData.invitedAt = current.invitedAt || new Date();
      }
      if (current.referralRewardGrantedAt && !idOwner.referralRewardGrantedAt) {
        setData.referralRewardGrantedAt = current.referralRewardGrantedAt;
        const rewardRows = await HealthFundTransaction.find({
          userId: current._id, type: 'grant', status: 'active',
          remark: '通过好友邀请首次使用小程序奖励',
        }).select('_id amount').lean();
        transferredInviteRewardIds = rewardRows.map((row) => row._id);
      }
      // The temporary WeChat account may already have shared this code. Preserve it when
      // merging into a legacy identity record; otherwise every outstanding invite link
      // becomes orphaned as soon as the temporary account is deleted.
      const transferredReferralCode = !idOwner.referralCode && current.referralCode
        ? current.referralCode
        : '';
      if (transferredReferralCode) setData.referralCode = transferredReferralCode;
      if (!realName(idOwner.name)) setData.name = name.trim();
      if (updateData.patientCategory === 'child') setData.patientCategory = 'child';
      if (verifiedEntrySource && !String(idOwner.source || '').trim()) setData.source = verifiedEntrySource;

      // 先释放临时账号上的唯一登录字段，再写入既有档案。
      const releasedUniqueFields = { phone: 1, wechatOpenid: 1, wechatMpOpenid: 1 };
      if (transferredReferralCode) releasedUniqueFields.referralCode = 1;
      await User.updateOne({ _id: current._id }, { $unset: releasedUniqueFields });
      const update = { $set: setData };
      if (transferredInviteRewardIds.length) {
        const rewardRows = await HealthFundTransaction.find({ _id: { $in: transferredInviteRewardIds } }).select('amount').lean();
        update.$inc = { healthFundBalance: rewardRows.reduce((sum, row) => sum + Number(row.amount || 0), 0) };
      }
      if (oldPhone && oldPhone !== normalizedContactPhone) {
        update.$push = { phoneChangeHistory: { from: oldPhone, to: normalizedContactPhone, changedByName: '客户实名验证', changedAt: new Date() } };
      }
      user = await User.findByIdAndUpdate(idOwner._id, update, { new: true });
      if (transferredInviteRewardIds.length) {
        await HealthFundTransaction.updateMany({ _id: { $in: transferredInviteRewardIds } }, { $set: { userId: user._id, source: 'enterprise' } });
        await Message.updateMany({
          user: current._id, type: 'system', title: '健康基金已到账',
          content: /欢迎加入嘉医汇/,
        }, { $set: { user: user._id } });
      }
      await LoginSession.updateMany({ user: current._id, logoutAt: null }, { $set: { user: user._id } });
      await User.deleteOne({ _id: current._id });
      token = jwt.sign({ id: user._id, sessionId: req.authSessionId, persistent: true }, process.env.JWT_SECRET, { expiresIn: '10y' });
      merged = true;
    } else {
      updateData.phone = normalizedContactPhone;
      user = await User.findByIdAndUpdate(req.user._id, updateData, { new: true });
    }

    if (!phoneAlreadyVerified) await VerificationCode.deleteOne({ phone: normalizedContactPhone });
    const pendingInviteCode = req.user.pendingInviteCode || '';
    const pendingInviterId = req.user.pendingInviter || null;
    await bindInvitationAtLogin(user, pendingInviteCode, pendingInviterId);
    await require('../utils/referralQuestionnaireReward').grantActivationReward(user._id)
      .catch(error => console.error('[activation-reward] 发放失败', error.message));
    user = await User.findById(user._id);
    await require('../utils/healthPlannerAssignment').ensureAssignedHealthPlanner(user);
    user = await User.findById(user._id);
    await require('../utils/annualPlanMonitoringReminders').syncServiceCycleMonitoringReminders(user._id);

    // 实名建档后推送适龄儿童问卷；成人仍按既有批次推送。
    try {
      if (user.patientCategory === 'child') {
        await require('../utils/childQuestionnaireAutoPush').ensureChildQuestionnairePush(user);
      } else {
        await require('../utils/onboardingPush').pushBatch1(user._id);
      }
    } catch (e) {
      console.error('[onboarding] 问卷推送失败', e.message);
    }

    res.json({ success: true, message: merged ? '已关联到您的既有健康档案' : '健康档案创建成功', data: { user, token, merged } });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Onboarding 失败', error: err.message });
  }
});

// 计算「成长数据」：连续打卡天数 / 近30天累计打卡天数 / 本月打卡日历 / 一条趋势亮点
// 用于首页「成长」卡片，给客户正向反馈以提升打卡留存（增长杠杆②）。
// streak 口径与 dailyCareScheduler 一致：今天或昨天有打卡即续上，断一天归零。
async function buildGrowthData(userId) {
  const thirtyDaysAgo = new Date(Date.now() - 30 * 86400000);
  const records = await HealthRecord.find({ user: userId, recordedAt: { $gte: thirtyDaysAgo } })
    .sort({ recordedAt: 1 }).select('type value recordedAt').lean();

  // 打卡日期集合（YYYY-MM-DD，按本地日切）
  const fmtDay = (d) => {
    const dt = new Date(d);
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  };
  const daySet = new Set(records.map(r => fmtDay(r.recordedAt)));

  // 连续打卡天数：从今天往回数，允许今天还没打卡（从昨天续上）
  let streak = 0;
  for (let i = 0; i < 30; i++) {
    const d = fmtDay(new Date(Date.now() - i * 86400000));
    if (daySet.has(d)) streak++;
    else if (i === 0) continue; // 今天还没打卡不算断
    else break;
  }

  // 本月打卡日历：当月每一天是否打卡（供前端画热力/圆点）
  const now = new Date();
  const year = now.getFullYear(), month = now.getMonth();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const monthCalendar = [];
  for (let day = 1; day <= daysInMonth; day++) {
    const d = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    monthCalendar.push({ day, checked: daySet.has(d), future: day > now.getDate() });
  }

  // 趋势亮点：睡眠/体重取近30天最早 vs 最新对比，给一条「在变好」的正反馈
  const trendHighlight = (() => {
    // 睡眠评分越高越好，体重朝健康区间靠拢算好；这里优先睡眠时长、其次体重
    const pickTrend = (type, label, unit, betterWhenLower) => {
      const arr = records.filter(r => r.type === type && r.value != null);
      if (arr.length < 2) return null;
      const first = parseFloat(arr[0].value);
      const last = parseFloat(arr[arr.length - 1].value);
      if (isNaN(first) || isNaN(last) || first === last) return null;
      const improved = betterWhenLower ? last < first : last > first;
      if (!improved) return null;
      return { label, from: first, to: last, unit, direction: betterWhenLower ? 'down' : 'up' };
    };
    return pickTrend('sleep', '睡眠时长', '小时', false)
        || pickTrend('weight', '体重', 'kg', true)
        || null;
  })();

  return {
    streak,
    totalCheckinDays: daySet.size,          // 近30天累计打卡天数
    monthCalendar,
    trendHighlight,                          // 可能为 null（数据不足或无改善）
  };
}

// 首页汇总数据
router.get('/dashboard', auth, async (req, res) => {
  try {
    const userId = req.user._id;

    // 最新各类指标 —— 全部并行查询（原串行 for 循环改为 Promise.all）
    const VITAL_TYPES = ['bloodPressure', 'bloodSugar', 'heartRate', 'weight', 'sleep'];
    const [vitalResults, pendingTasks, allReminders, hasAnyHealthData, growth] = await Promise.all([
      Promise.all(
        VITAL_TYPES.map(type =>
          HealthRecord.findOne({ user: userId, type }).sort({ recordedAt: -1 }).lean()
        )
      ),
      Task.find({ user: userId, status: 'pending', sourceTaskKey: { $not: /^nutrition:/ } })
        .sort({ priority: 1, createdAt: 1 }).limit(5).lean(),
      Reminder.find({ user: userId, enabled: true, $or: [{ systemManaged: { $ne: true } }, { systemManaged: true, sourceKey: /^service-cycle:/ }] }).lean(),
      HealthRecord.countDocuments({ user: userId }),
      buildGrowthData(userId),
    ]);

    const latestByType = Object.fromEntries(
      VITAL_TYPES.map((type, i) => [type, vitalResults[i] || null])
    );
    const todayReminders = allReminders.filter(isActiveToday).slice(0, 10);

    // BMI 实时计算：优先使用最新体重 HealthRecord，其次 user.weight
    const latestWeightVal = latestByType.weight ? parseFloat(latestByType.weight.value) : req.user.weight;
    const heightM = req.user.height ? req.user.height / 100 : null;
    const bmi = (heightM && latestWeightVal)
      ? parseFloat((latestWeightVal / (heightM * heightM)).toFixed(1))
      : null;

    // 若无健康评分但已有健康记录，自动计算基础分并持久化
    if (!req.user.healthScore && hasAnyHealthData > 0) {
      const base = 60;
      const recordBonus = Math.min(hasAnyHealthData * 2, 20);
      const calculatedScore = Math.min(100, base + recordBonus);
      await User.findByIdAndUpdate(userId, { $set: { healthScore: calculatedScore } });
      req.user = Object.assign(req.user.toObject ? req.user.toObject() : req.user, { healthScore: calculatedScore });
    }

    // 今日评分打点（同一天不重复写入，最多保留 30 条）
    const today = new Date().toISOString().slice(0, 10);
    // Some legacy users were created before scoreHistory had a strict schema.
    // Treat any malformed value as empty history instead of allowing `.some()`
    // or spread to fail the whole dashboard response.
    const history = Array.isArray(req.user.scoreHistory) ? req.user.scoreHistory : [];
    if (!history.some(h => h.date === today) && req.user.healthScore > 0) {
      const newHistory = [...history, { score: req.user.healthScore, date: today }]
        .slice(-30);
      await User.findByIdAndUpdate(userId, { $set: { scoreHistory: newHistory } });
    }

    // 健康团队今日动态：优先读夜间批量生成的现成结果；当天还没有（新用户/服务刚上线）时不阻塞首页，
    // 前端按"暂无数据"兜底展示，等下次夜间批量任务补上
    const teamInsight = await DailyTeamInsight.findOne({ user: userId, date: today }).lean();

    res.json({
      success: true,
      data: {
        user: req.user,
        latestVitals: latestByType,
        pendingTasks,
        todayReminders,
        scoreHistory: history.slice(-14),  // 返回最近 14 天
        has_any_health_data: hasAnyHealthData,
        bmi,               // 基于最新体重记录实时计算
        growth,            // 成长数据：连续打卡/累计打卡/本月日历/趋势亮点（增长杠杆②）
        dailyTeamInsights: teamInsight ? {
          doctor: teamInsight.doctor,
          nutritionist: teamInsight.nutritionist,
          healthManager: teamInsight.healthManager,
          aiSummary: teamInsight.aiSummary,
          todaySuggestion: teamInsight.todaySuggestion,
          generatedAt: teamInsight.generatedAt,
        } : null,
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: '获取仪表板数据失败', error: err.message });
  }
});

// 健康报告
router.get('/report', auth, async (req, res) => {
  try {
    const userId = req.user._id;
    const period = req.query.period === 'month' ? 'month' : 'week';
    const now = new Date();
    const start = new Date(now.getTime() - (period === 'month' ? 30 : 7) * 86400000);
    const records = await HealthRecord.find({ user: userId, recordedAt: { $gte: start, $lte: now } }).sort({ recordedAt: 1 });
    const [total, completed] = await Promise.all([
      Task.countDocuments({ user: userId, sourceTaskKey: { $not: /^nutrition:/ }, createdAt: { $gte: start, $lte: now } }),
      Task.countDocuments({ user: userId, sourceTaskKey: { $not: /^nutrition:/ }, status: 'completed', createdAt: { $gte: start, $lte: now } }),
    ]);
    const fmt = date => `${date.getMonth() + 1}/${date.getDate()}`;
    const periodLabel = period === 'month' ? '本月记录汇总' : '本周记录汇总';
    res.json({ success: true, data: {
      period: periodLabel, periodLabel, dateRange: `${fmt(start)} - ${fmt(now)}`,
      ...require('../utils/healthRecordSummary').summarizeHealthRecords(records),
      taskCompletion: { total, completed, rate: total > 0 ? Math.round(completed / total * 100) : 0 },
    } });
  } catch (err) { res.status(500).json({ success: false, message: '获取记录汇总失败', error: err.message }); }
});

// ── 更换手机号 ───────────────────────────────────────────────────

// 存储换绑验证码（内存，演示用）
const changeCodeStore = new Map();

// POST /user/change-phone/send-code — 发验证码到新手机
router.post('/change-phone/send-code', auth, async (req, res) => {
  const { newPhone } = req.body;
  if (!newPhone || !/^1[3-9]\d{9}$/.test(newPhone)) {
    return res.status(400).json({ success: false, message: '请输入正确的手机号' });
  }
  if (newPhone === req.user.phone) {
    return res.status(400).json({ success: false, message: '新手机号不能与当前手机号相同' });
  }
  const exists = await User.findOne({ phone: newPhone });
  if (exists) {
    return res.status(400).json({ success: false, message: '该手机号已被其他账号使用' });
  }

  const code = process.env.NODE_ENV === 'production'
    ? String(Math.floor(100000 + Math.random() * 900000))
    : '123456';

  changeCodeStore.set(`${req.user._id}:${newPhone}`, { code, expiry: Date.now() + 5 * 60 * 1000 });
  // 生产环境验证码通过短信发送，不打印到日志

  res.json({
    success: true,
    message: '验证码已发送',
    ...(process.env.NODE_ENV !== 'production' && { code }),
  });
});

// POST /user/change-phone — 验证并完成换绑
router.post('/change-phone', auth, async (req, res) => {
  const { newPhone, code } = req.body;
  if (!newPhone || !code) {
    return res.status(400).json({ success: false, message: '参数不完整' });
  }

  const key    = `${req.user._id}:${newPhone}`;
  const stored = changeCodeStore.get(key);
  if (!stored || stored.code !== String(code) || Date.now() > stored.expiry) {
    return res.status(400).json({ success: false, message: '验证码错误或已过期' });
  }
  changeCodeStore.delete(key);

  const user = await User.findByIdAndUpdate(
    req.user._id,
    { $set: { phone: newPhone } },
    { new: true }
  ).select('-password');

  res.json({ success: true, message: '手机号更换成功', data: user });
});

// ── 创建健康报告分享链接 ────────────────────────────────────────────
// POST /user/report/share
// body: { period, snapshot }  — snapshot 为前端当前报告数据快照
router.post('/report/share', auth, async (req, res) => {
  try {
    const { period = 'week', snapshot } = req.body;
    if (req.body?.consent !== true || req.body?.consentVersion !== 'report-share-20261012') {
      return res.status(400).json({ success: false, message: '请先确认分享内容及链接访问范围' });
    }
    if (!snapshot) {
      return res.status(400).json({ success: false, message: '缺少报告数据' });
    }

    // Keep only the fields rendered by the public summary page.
    const sharedSummary = {
      period: String(snapshot.period || '').slice(0, 40),
      dateRange: String(snapshot.dateRange || '').slice(0, 80),
      healthScore: Number(snapshot.healthScore) || 0,
      recordCount: Number(snapshot.recordCount) || 0,
      taskCompletion: {
        completed: Number(snapshot.taskCompletion?.completed) || 0,
        total: Number(snapshot.taskCompletion?.total) || 0,
        rate: Number(snapshot.taskCompletion?.rate) || 0,
      },
      metrics: Array.isArray(snapshot.metrics) ? snapshot.metrics.slice(0, 30).map(item => ({
        label: String(item.label || '').slice(0, 60), value: String(item.value || '').slice(0, 60),
        unit: String(item.unit || '').slice(0, 20), status: String(item.status || '').slice(0, 20),
        trend: String(item.trend || '').slice(0, 20), delta: String(item.delta || '').slice(0, 40),
      })) : [],
      highlights: Array.isArray(snapshot.highlights) ? snapshot.highlights.slice(0, 20).map(item => ({
        type: String(item.type || '').slice(0, 20), text: String(item.text || '').slice(0, 200),
      })) : [],
    };

    const token = crypto.randomBytes(16).toString('hex');         // 128 位随机分享令牌
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);  // 7 天有效

    await ShareToken.create({
      token,
      userId: req.user._id,
      userName: req.user.name || '',
      period,
      reportData: sharedSummary,
      consentVersion: 'report-share-20261012',
      consentConfirmedAt: new Date(),
      expiresAt,
    });

    const shareUrl = `${FRONTEND_URL}?share=${token}`;
    res.json({ success: true, data: { token, shareUrl, expiresAt } });
  } catch (err) {
    res.status(500).json({ success: false, message: '创建分享链接失败', error: err.message });
  }
});

router.delete('/report/share/:token', auth, async (req, res) => {
  try {
    const deleted = await ShareToken.findOneAndDelete({ token: req.params.token, userId: req.user._id });
    if (!deleted) return res.status(404).json({ success: false, message: '链接已失效或不存在' });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: '取消分享失败' });
  }
});

// GET /api/user/annual-mgmt-plans — 年度管理方案（已推送）
router.get('/annual-mgmt-plans', auth, async (req, res) => {
  try {
    const plans = await AnnualPlan.find({ patientId: req.user._id, pushedAt: { $ne: null } })
      .populate('pushedBy', 'name role title')
      .sort({ year: -1 }).lean();
    const { buildAnnualPlanDisplayItems, customerModuleData } = require('../utils/annualPlanPresentation');
    const byPlan = await require('../utils/publishedAnnualRecommendations')(req.user._id, plans);
    res.json({ success: true, data: plans.map(plan => { const customerData = customerModuleData(plan.moduleData); return { ...plan, moduleData: customerData, displayItems: buildAnnualPlanDisplayItems(customerData), serviceRecommendations: byPlan.get(String(plan._id)) || [] }; }) });
  } catch (err) {
    res.status(500).json({ success: false, message: '获取年度管理方案失败', error: err.message });
  }
});

// 客户只表达意向；不会据此自动生成任务、订单或支付。
router.patch('/annual-mgmt-plans/:id/service-recommendations/:recommendationId/respond', auth, async (req, res) => {
  try {
    if (!['interested', 'declined'].includes(req.body.response)) return res.status(400).json({ success: false, message: '请选择需要协助或暂不安排' });
    const plan = await AnnualPlan.findOne({ _id: req.params.id, patientId: req.user._id, pushedAt: { $ne: null } }).select('_id').lean();
    if (!plan) return res.status(404).json({ success: false, message: '年度方案不存在' });
    const AnnualServiceRecommendation = require('../models/AnnualServiceRecommendation');
    const filter = { _id: req.params.recommendationId, planId: plan._id, patientId: req.user._id, status: 'published' };
    const current = await AnnualServiceRecommendation.findOne(filter).select('response planId finding evidence recommendation timeframe nextStep publishedAt').lean();
    if (!current) return res.status(404).json({ success: false, message: '服务建议不存在' });
    if (current.response === req.body.response) return res.json({ success: true, data: current });
    const row = await AnnualServiceRecommendation.findOneAndUpdate(
      { ...filter, response: current.response },
      { $set: { response: req.body.response, respondedAt: new Date(), handledAt: null, handledBy: null, handlingNote: '' } }, { new: true })
      .select('planId finding evidence recommendation timeframe nextStep selectedOptions response publishedAt');
    if (!row) return res.status(409).json({ success: false, message: '建议状态已变化，请刷新后重试' });
    res.json({ success: true, data: row });
  } catch (err) { res.status(500).json({ success: false, message: '保存选择失败' }); }
});

const { syncAnnualPlanTaskSplit } = require('../utils/annualPlanTaskSplit');

// 方案类型 → 随访待审核归属角色（体检方案由健康顾问把关，营养方案由营养师把关）
const HEALTH_PLAN_REVIEW_ROLE = { annual_checkup: 'familyDoctor', checkup: 'familyDoctor', nutrition: 'nutritionist', medical_assist: 'healthPlanner' };

// AI体检/营养方案确认后，生成一条初始随访占位提醒对应角色跟进（不同于年度管理方案的周期性批量排期，
// 这类方案没有频率配置，只需在确认时提醒一次即可）
async function generateHealthPlanFollowUp(plan) {
  const reviewRole = HEALTH_PLAN_REVIEW_ROLE[plan.type];
  if (!reviewRole) return 0;
  const patient = await User.findById(plan.patientId)
    .select('assignedHealthManager assignedFamilyDoctor assignedNutritionist assignedHealthPlanner').lean();
  const assignedTo = plan.type === 'nutrition'
    ? patient?.assignedNutritionist
    : plan.type === 'medical_assist'
      ? patient?.assignedHealthPlanner
      : (patient?.assignedHealthManager || patient?.assignedFamilyDoctor);
  const typeLabel = plan.type === 'nutrition' ? 'AI营养方案' : (plan.type === 'medical_assist' ? 'AI就医协助方案' : 'AI体检方案');
  await FollowUp.findOneAndUpdate(
    { sourceHealthPlanId: plan._id, sourceType: 'health_plan', 'bodyCompCycle.serviceVersion': { $ne: 1 } },
    { $set: {
      patientId: plan.patientId, staffId: plan.staffId, assignedTo: assignedTo || plan.staffId,
      date: new Date(Date.now() + 7 * 86400000),
      theme: `${typeLabel}确认后随访 · ${plan.title || ''}`,
      status: 'planned', aiStatus: 'approved', reviewRole,
    } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
  return 1;
}

async function ensureNutritionBodyCompInvitation(plan) {
  if (plan.type !== 'nutrition' || plan.content?.nutritionTaskVersion !== 1 || !plan.confirmedAt) return;
  const patient = await User.findById(plan.patientId).select('tenantId assignedNutritionist').lean();
  if (!patient) throw new Error('会员不存在，无法生成体成分邀约');
  const bodyComp = require('../utils/nutritionBodyCompFollowUp');
  await bodyComp.ensureTask(FollowUp, plan, patient, 1, bodyComp.addDays(plan.confirmedAt, 28));
}

// PATCH /api/user/annual-mgmt-plans/:id/confirm — 用户确认年度管理方案
router.patch('/annual-mgmt-plans/:id/confirm', auth, async (req, res) => {
  try {
    const plan = await AnnualPlan.findOne({ _id: req.params.id, patientId: req.user._id });
    if (!plan) return res.status(404).json({ success: false, message: '方案不存在' });
    const confirmation = require('../utils/annualPlanConfirmation');
    await confirmation.assertAnnualConfirmationAccess(plan, req.user);
    if (require('../utils/healthManagementRollout').enabledForPatient(plan.patientId)) {
      if (!plan.pushedAt || plan.reviewStatus !== 'approved') return res.status(409).json({ success: false, message: '方案尚未审核发布，不能确认或启动任务' });
      if (!plan.confirmedAt) {
        const now = new Date();
        const confirmed = await AnnualPlan.findOneAndUpdate({ _id: plan._id, patientId: req.user._id,
          pushedAt: plan.pushedAt, reviewStatus: 'approved', confirmedAt: null },
        { $set: { confirmedAt: now, frozenAt: now, checkupPreparationVersion: 2,
          ...(require('../utils/annualCheckupDispatch').enabled() ? { checkupPreparationAutoConfirmedAt: now } : {}) } }, { new: true });
        if (!confirmed) return res.status(409).json({ success: false, message: '方案状态已变化，请刷新后核对' });
        plan.confirmedAt = confirmed.confirmedAt;
        plan.frozenAt = confirmed.frozenAt;
        plan.checkupPreparationVersion = confirmed.checkupPreparationVersion;
        plan.checkupPreparationAutoConfirmedAt = confirmed.checkupPreparationAutoConfirmedAt;
      }
    } else await confirmation.confirmPublishedAnnualPlan(plan);
    // 兼容旧客户端的确认动作；新方案在顾问发布时已同步任务，重复同步须保持幂等。
    let taskSplit;
    try { taskSplit = await syncAnnualPlanTaskSplit(plan); }
    catch (error) { taskSplit = { warnings: ['方案已确认，随访同步待系统重试'] }; }
    res.json({ success: true, data: plan, taskSplit });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, message: err.statusCode ? err.message : '操作失败' });
  }
});

// 客户提出局部修改意见；已发布方案和执行任务继续有效，顾问核对后修订。
router.patch('/annual-mgmt-plans/:id/return', auth, async (req, res) => {
  try {
    const reason = String(req.body?.reason || '').trim();
    if (reason.length < 2 || reason.length > 500) return res.status(400).json({ success: false, message: '请填写需要调整的原因（2 至 500 字）' });
    const plan = await AnnualPlan.findOne({ _id: req.params.id, patientId: req.user._id, pushedAt: { $ne: null } }).select('pushedAt');
    if (!plan) return res.status(409).json({ success: false, message: '方案已变化，请刷新后核对' });
    const at = new Date();
    const returned = await AnnualPlan.findOneAndUpdate({ _id: plan._id, patientId: req.user._id, pushedAt: plan.pushedAt }, {
      $set: { returnedAt: at, returnReason: reason },
      $push: { returnHistory: { at, reason, pushedAt: plan.pushedAt } },
    }, { new: true });
    if (!returned) return res.status(409).json({ success: false, message: '方案已变化，请刷新后核对' });
    res.json({ success: true, data: { _id: returned._id, returnedAt: at, returnReason: reason } });
  } catch (error) { res.status(500).json({ success: false, message: '退回失败，请重试' }); }
});

// ── Req 10: 健康方案（医护端创建，用户端展示）────────────────────
// GET /api/user/plans
router.get('/plans', auth, async (req, res) => {
  try {
    const plans = await HealthPlan.find({
      patientId: req.user._id,
      status: 'active',
      pushedAt: { $ne: null },
      'content.aiStatus': { $ne: 'pending' },
    })
      .select('title type description content items status startDate endDate checkupDate followupFrequency confirmedAt pushedAt notes year')
      .populate('staffId', 'name role title')
      .sort({ createdAt: -1 });
    const data = await Promise.all(plans.map(async plan => {
      if (plan.type !== 'nutrition' || !plan.content?.moduleData) return plan;
      const result = plan.toObject();
      const items = require('../utils/nutritionPlanItems').nutritionPlanItems(plan);
      const changed = items.length !== plan.items.length || items.some((item, index) =>
        item.name !== plan.items[index]?.name || item.notes !== plan.items[index]?.notes);
      if (changed) {
        // Repair older pushed plans once so every newly visible section has a real
        // item ID and can be marked complete. The timestamp guard protects a
        // concurrent completion or staff edit from being overwritten.
        const updated = await HealthPlan.findOneAndUpdate(
          { _id: plan._id, updatedAt: plan.updatedAt }, { $set: { items } }, { new: true });
        if (updated) result.items = updated.items;
        else {
          const fresh = await HealthPlan.findById(plan._id);
          result.items = fresh ? require('../utils/nutritionPlanItems').nutritionPlanItems(fresh) : plan.items;
        }
      } else result.items = items;
      return result;
    }));
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: '获取健康方案失败', error: err.message });
  }
});

// PATCH /api/user/plans/:planId/view — 用户查阅方案，记录已阅时间
router.patch('/plans/:planId/view', auth, async (req, res) => {
  try {
    const plan = await HealthPlan.findOne({ _id: req.params.planId, patientId: req.user._id });
    if (!plan) return res.status(404).json({ success: false, message: '方案不存在' });
    if (!plan.viewedAt) {
      plan.viewedAt = new Date();
      await plan.save();
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: '操作失败' });
  }
});

// PATCH /api/user/plans/:planId/confirm — 用户确认方案
router.patch('/plans/:planId/confirm', auth, async (req, res) => {
  try {
    const plan = await HealthPlan.findOne({ _id: req.params.planId, patientId: req.user._id });
    if (!plan) return res.status(404).json({ success: false, message: '方案不存在' });
    if (plan.preparationTaskId && (!plan.pushedAt || plan.status !== 'active' || plan.content?.aiStatus !== 'approved')) {
      return res.status(409).json({ success: false, message: '体检准备方案尚未审核发布，暂不能确认' });
    }
    if (plan.confirmedAt) {
      if (plan.type === 'annual_checkup') await onCustomerConfirmedCheckupPlan(plan);
      await ensureNutritionBodyCompInvitation(plan);
      return res.json({ success: true, data: plan });
    }
    if (plan.status === 'draft') plan.status = 'active';
    plan.confirmedAt = new Date();
    await plan.save();
    if (plan.type === 'annual_checkup') {
      await onCustomerConfirmedCheckupPlan(plan);
    }
    await ensureNutritionBodyCompInvitation(plan);
    // 一站式体检在客户确认后直接交棒给健康规划师，不再另建模糊的“确认后随访”占位。
    if (plan.type !== 'annual_checkup' && !(plan.type === 'nutrition' && plan.content?.nutritionTaskVersion === 1)) await generateHealthPlanFollowUp(plan).catch(() => {});
    res.json({ success: true, data: plan });
  } catch (err) {
    res.status(500).json({ success: false, message: '操作失败', error: err.message });
  }
});

// PATCH /api/user/plans/:planId/items/:itemId/complete — 用户标记方案项为已完成
router.patch('/plans/:planId/items/:itemId/complete', auth, async (req, res) => {
  try {
    const plan = await HealthPlan.findOne({ _id: req.params.planId, patientId: req.user._id });
    if (!plan) return res.status(404).json({ success: false, message: '方案不存在' });
    const item = plan.items.id(req.params.itemId);
    if (!item) return res.status(404).json({ success: false, message: '任务项不存在' });
    item.status = 'completed';
    item.completedAt = new Date();
    await plan.save();
    res.json({ success: true, data: item });
  } catch (err) {
    res.status(500).json({ success: false, message: '操作失败', error: err.message });
  }
});

// ── Req 6 & 12: 权益赠送记录（医护端赠送，用户端查看）──────────
// GET /api/user/gifts
router.get('/gifts', auth, async (req, res) => {
  try {
    const gifts = await GiftRecord.find({ patientId: req.user._id })
      .sort({ createdAt: -1 })
      .populate('staffId', 'name role title');
    res.json({ success: true, data: gifts });
  } catch (err) {
    res.status(500).json({ success: false, message: '获取权益记录失败', error: err.message });
  }
});

// ── 积分：账户余额 + 流水（打卡/消费获得，兑换消耗待后续） ─────────
// GET /api/user/points
router.get('/points', auth, async (req, res) => {
  try {
    await require('../utils/pointsHealthFund').convertExistingPoints(req.user._id);
    const logs = await PointsLog.find({ user: req.user._id }).sort({ createdAt: -1 }).limit(100);
    const user = await User.findById(req.user._id).select('pointsBalance vitalityPointsBalance rewardPointsBalance');
    const pointPolicy = await require('../utils/pointsHealthFund').getPointsPolicy();
    const legacy = user?.pointsBalance || 0;
    const vitality = user?.vitalityPointsBalance || 0;
    const reward = user?.rewardPointsBalance || 0;
    res.json({ success: true, data: { balance: legacy + vitality + reward, legacy, vitality, reward, exchangeEnabled: pointPolicy.enabled, exchangeRate: pointPolicy.pointsPerYuan, healthCheckinPoints: pointPolicy.healthCheckinPoints, purchasePointsPerYuan: 1, logs } });
  } catch (err) {
    res.status(500).json({ success: false, message: '获取积分记录失败', error: err.message });
  }
});

// ── Req 10: 随访计划作为用户侧待办任务 ─────────────────────────
// GET /api/user/followup-tasks
router.get('/care-notices', auth, async (req, res) => {
  const notices = await require('../models/Message').find({
    user: req.user._id, type: 'system', unread: true, recalled: { $ne: true },
    dedupeKey: /^(medication-slot:|checkup-preparation-notice:)/,
  }).sort({ createdAt: -1 }).select('title content createdAt').limit(100).lean();
  res.json({ success: true, data: notices });
});

router.get('/followup-tasks', auth, async (req, res) => {
  try {
    await require('../utils/legacyLifestyleInterview').reconcileLegacyLifestyleInterviews(req.user._id);
    const visibility = {
      patientId: req.user._id,
      clientVisible: { $ne: false },
      $nor: [routineMedicationNoiseFilter],
      aiStatus: { $ne: 'pending' },
      status: { $in: ['planned', 'in_progress', 'missed'] },
      isBlocked: { $ne: true },
      // 岗位执行与督办属于医护内部工作流。客户只查看已推送的服务方案，
      // 不应看到、也不能代替医护人员完成这些内部任务。
      $nor: [
        { workflowKey: 'medication:staff-followup' },
        { sourceType: 'annual_service' },
        { sourceType: 'annual_coordination' },
        { sourceType: 'annual_preparation' },
        { sourceType: 'ai_no_response' },
        { sourceType: 'order', workflowKey: { $not: /^medical_reminder:(?:followup|documents)$/ } },
        { sourceType: 'health_plan', taskRole: { $in: ['executor', 'supervisor'] } },
        { workflowKey: /^nutrition:/ },
        { sourceType: { $in: ['professional_assessment', 'report_followup'] }, taskRole: { $in: ['executor', 'supervisor'] } },
      ],
    };
    const followups = await FollowUp.find(visibility)
      .sort({ date: 1 })
      .populate('staffId', 'name role title')
      .populate('assignedTo', 'name role title')
      .populate('sourceHealthPlanId', 'title description content type')
      .populate({ path: 'followUpSchemeId', populate: { path: 'formId' } });
    const carePlans=await require('../utils/careFlowClientPlans').clientPlans(req.user);
    const arrangedFlows=new Set(carePlans.map(t=>t.careFlowId));
    const data = followups.filter(f=>(!f.careFlowId||!arrangedFlows.has(String(f.careFlowId)))
      && !require('../utils/staffOnlyFollowUp').isStaffOnlyFollowUp(f)).map(followUp => {
      const row = followUp.toObject();
      const annual = require('../../../shared/customerAnnualFollowUp.cjs').customerAnnualFollowUp(row);
      if (annual) {
        const customerDetails = annual.details.join('\n');
        return { ...row, customerAnnual: annual, theme: annual.title, content: customerDetails,
          plannedContent: customerDetails, taskRequirements: customerDetails,
          description: '' };
      }
      return { ...row, taskRequirements: followUpTaskRequirements(followUp) };
    }).sort((a, b) => {
      const aActiveSymptom = a.sourceType === 'symptom' && !['completed', 'cancelled'].includes(a.status);
      const bActiveSymptom = b.sourceType === 'symptom' && !['completed', 'cancelled'].includes(b.status);
      if (aActiveSymptom !== bActiveSymptom) return Number(bActiveSymptom) - Number(aActiveSymptom);
      return new Date(a.date || 0) - new Date(b.date || 0);
    });
    if (req.query.supplyCards === '1') {
      await require('../utils/supplyDayCards').attach(data, { ...visibility, status: 'completed' },
        task => !require('../utils/staffOnlyFollowUp').isStaffOnlyFollowUp(task, task.followUpSchemeId?.name));
    }
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: '获取随访任务失败', error: err.message });
  }
});

// PATCH /api/user/followup-tasks/:id/done — 用户标记/取消随访任务已完成
// needFollowUp: true  → 用户表示"仍需健管专员跟进"，保持 status=planned，进入医护端"待随访"队列，不算完成
//   （此前误写为 status=in_progress，但医护端工作台"待随访任务"面板只查 planned，
//   导致这类"用户明确要求跟进"的记录反而从健管专员视野里消失，2026-07-13 修复）
// needFollowUp: false（默认）→ 用户确认"不需要跟进"，直接 status=completed + completedBy=user，闭环
router.patch('/followup-tasks/:id/done', auth, async (req, res) => {
  try {
    const followup = await FollowUp.findOne({ _id: req.params.id, patientId: req.user._id, clientVisible: { $ne: false } });
    if (!followup) return res.status(404).json({ success: false, message: '随访任务不存在' });
    if (await require('../utils/staffOnlyFollowUp').isStaffOnlyFollowUpWithScheme(followup)) return res.status(404).json({ success: false, message: '随访任务不存在' });
    if (followup.formData?.autoEndedAt) return res.status(409).json({ success: false, message: '当天提醒已结束，执行情况未确认；请查看今天的提醒' });
    if (require('../../../shared/annualNutrition.cjs').isTask(followup)) return res.status(403).json({success:false,message:'营养评估由营养师提交结果、健康顾问审核后完成'});
    if (followup.formData?.healthDataPlan?.enabled || followup.workflowKey === 'medication:staff-followup') return res.status(403).json({ success: false, message: '该事项由健管专员持续跟进' });
    if(followup.careFlowId)return res.status(409).json({success:false,message:'本事项已进入资料与随访审核，请从健康计划上传本次资料；不能直接标记服务结束'});
    if (followup.sourceType === 'annual_service') return res.status(403).json({ message: '派单及办理任务仅由医护工作台处理' });
    if (followup.sourceType === 'ai_no_response') return res.status(403).json({ success: false, message: '该事项由健管专员人工跟进' });
    if (require('../utils/followUpContinuity').requiresOutcomeReview(followup)) {
      try {
        const updated = await require('../utils/followUpHelp').requestHelp({ FollowUp, task: followup, body: req.body });
        return res.json({ success: true, data: updated });
      } catch (error) {
        if (!error.statusCode) throw error;
        return res.status(error.statusCode).json({ success: false, message: error.message });
      }
    }
    if (followup.serviceTracking?.status === 'waiting') return res.status(409).json({ success: false, message: '服务正在进行，进度会自动更新；需要调整请联系健康管理团队' });
    if (['professional_assessment', 'report_followup'].includes(followup.sourceType) && ['executor', 'supervisor'].includes(followup.taskRole)) return res.status(403).json({ success: false, message: '该审核或服务安排任务仅由医护工作台处理' });
    if (followup.sourceType === 'health_plan' && ['executor', 'supervisor'].includes(followup.taskRole)) {
      return res.status(403).json({ success: false, message: '该任务由医护人员在工作台完成' });
    }
    if (followup.sourceType === 'order' && !/^medical_reminder:(?:followup|documents)$/.test(followup.workflowKey || '')) {
      return res.status(403).json({ success: false, message: '该订单任务由医护人员在工作台完成' });
    }
    if (followup.workflowKey === 'medical_reminder:documents') {
      return res.status(409).json({ success: false, message: '请上传报告单和病历，资料审核完成后由健管专员关闭此任务' });
    }
    const done = req.body.done !== false; // 默认 true，传 false 则取消
    const needFollowUp = req.body.needFollowUp === true;
    if (done && !needFollowUp && followup.repeatWeekly
      && (followup.checkInItems || []).some(item => ['bloodPressure', 'weight'].includes(item))) {
      return res.status(409).json({ success: false, message: '请先记录相应的血压或体重，系统会按实际测量日期自动完成并安排下一次' });
    }
    if (!done && followup.repeatWeekly && await FollowUp.exists({ _id: require('../utils/rollingWeeklyFollowUp').weeklySuccessorId(followup._id) })) {
      return res.status(409).json({ success: false, message: '下一次每周随访已生成，如需调整请联系健管专员' });
    }

    const changes = {
      completedByUser: done,
      completedByUserAt: done ? new Date() : null,
    };

    if (done) {
      if (needFollowUp) {
        // 用户表示还需要人工跟进：保持/回退为 planned，留在医护端"待随访"队列，不算完成
        if (followup.status !== 'completed' && followup.status !== 'cancelled') changes.status = 'planned';
        // 用药/营养素提醒及日常打卡默认由客户自助完成；客户主动求助时，
        // 追加人工升级标签，使其进入健管专员工作台。
        const isSelfServiceReminder = followup.sourceType === 'medication_reminder'
          || ((followup.tags || []).includes('AI自动计划'))
          || (followup.sourceType === 'scheduled' && ((followup.checkInItems || []).length > 0 || /^【?日常监测/.test(followup.theme || '')));
        if (isSelfServiceReminder) {
          changes.tags = Array.from(new Set([...(followup.tags || []), '人工跟进']));
        }
      } else {
        // 用户确认不需要跟进：直接闭环为已完成
        changes.status = 'completed';
        changes.completedBy = 'user';
        changes.completedAt = new Date();
      }
    } else {
      // 取消标记：仅撤销用户自己标记的完成，不影响健管专员执行完成的记录
      if (followup.status === 'completed' && followup.completedBy === 'user') {
        changes.status = 'planned';
        changes.completedBy = null;
      }
    }

    // 使用原子更新，仅修改完成状态字段。部分历史随访由旧版本写入过已废弃的枚举值，
    // document.save() 会重新校验整条旧记录，导致用户点击“完成”时报 validation failed。
    const updated = await FollowUp.findByIdAndUpdate(followup._id, { $set: changes }, { new: true });
    if (updated.status === 'completed' && updated.repeatWeekly) {
      const remainingItem = (updated.checkInItems || []).length === 1 && (updated.weeklyCompletedItems || []).length
        ? updated.checkInItems[0] : '';
      await require('../utils/rollingWeeklyFollowUp').generateNextWeeklyFollowUp(updated, remainingItem);
    }
    if (updated.repeatWeekly && (updated.checkInItems || []).some(item => ['bloodPressure', 'weight'].includes(item))) {
      require('../utils/annualPlanMonitoringReminders').syncServiceCycleMonitoringReminders(updated.patientId).catch(() => {});
    }
    if (done && !needFollowUp && followup.workflowKey === 'medical_reminder:followup') {
      await require('../utils/medicalReminderWorkflow').markVisitCompleted(updated);
    }
    if (updated.status === 'completed' && followup.status !== 'completed' && updated.sourceType === 'supply_reminder') {
      await require('../utils/rollingSupplyReminder').generateNextSupplyReminder(updated);
    }
    res.json({ success: true, data: updated });
  } catch (err) {
    res.status(500).json({ success: false, message: '操作失败', error: err.message });
  }
});

// POST /api/user/followup-tasks/:id/form — 用户提交随访表单
router.post('/followup-tasks/:id/form', auth, async (req, res) => {
  try {
    const followup = await FollowUp.findOne({ _id: req.params.id, patientId: req.user._id, clientVisible: { $ne: false } });
    if (!followup) return res.status(404).json({ success: false, message: '随访记录不存在' });
    if (await require('../utils/staffOnlyFollowUp').isStaffOnlyFollowUpWithScheme(followup)) return res.status(404).json({ success: false, message: '随访记录不存在' });
    if (followup.sourceType === 'annual_service') return res.status(403).json({ message: '不能提交内部派单任务的表单' });
    if (['professional_assessment', 'report_followup'].includes(followup.sourceType) && ['executor', 'supervisor'].includes(followup.taskRole)) return res.status(403).json({ success: false, message: '不能提交医护内部任务的表单' });
    followup.formData = req.body.formData;
    if (followup.followUpSchemeId && req.body.formData && Object.keys(req.body.formData).length) {
      followup.customerFormSubmittedAt = new Date();
    }
    await followup.save();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: '提交失败', error: err.message });
  }
});

// GET /api/user/push-records — 本人的医护推送；memberId 仅允许读取已关联家人的产品推荐。
router.get('/push-records', auth, async (req, res) => {
  try {
    const memberId = String(req.query.memberId || '');
    let patientId = req.user._id;
    if (memberId && memberId !== String(req.user._id)) {
      const member = await require('../utils/orderBeneficiary').resolveOrderBeneficiary(req.user, memberId);
      if (!member) return res.status(403).json({ success: false, message: '无权查看该家庭成员的服务推荐' });
      patientId = member._id;
    }
    const filter = memberId && memberId !== String(req.user._id)
      ? { patientId, type: 'product' } : { patientId };
    filter.withdrawnAt = null;
    const inboxFilter = {
      ...filter,
      ...require('../utils/messageInbox').legacyAnnualItemNoticeFilter,
    };
    const [recent, unread] = await Promise.all([
      PushRecord.find(inboxFilter).sort({ createdAt: -1 }).limit(50).populate('staffId', 'name role title'),
      PushRecord.find({ ...inboxFilter, $or: [{ readAt: null }, { type: 'questionnaire' }] })
        .sort({ createdAt: -1 }).populate('staffId', 'name role title'),
    ]);
    const records = require('../utils/messageInbox').mergeInboxRecords(recent, unread).map(row => row.toObject ? row.toObject() : { ...row });
    const productIds = [...new Set(records.flatMap(row => row.products?.length ? row.products.map(p=>String(p.productId)) : row.productId ? [String(row.productId)] : []))].filter(id=>mongoose.Types.ObjectId.isValid(id));
    const fundProducts = await require('../models/Product').find({ _id: { $in: productIds } }).select('_id category healthFundDeduction servicePrices.label servicePrices.healthFundDeduction').lean();
    const fundById = new Map(fundProducts.map(p=>[String(p._id), { id:String(p._id), category:p.category, healthFundDeduction:p.healthFundDeduction, servicePrices:p.servicePrices }]));
    for (const row of records) {
      if (row.products?.length) row.products = row.products.map(p=>({ ...p, fundProduct:fundById.get(String(p.productId)) || null }));
      else if (row.productId) row.fundProduct = fundById.get(String(row.productId)) || null;
    }
    const batches = new Map();
    const inbox = records.filter(row => {
      if (!row.recommendationBatchId) return true;
      const key = String(row.recommendationBatchId);
      if (!batches.has(key)) { batches.set(key, row); return true; }
      return false;
    });
    if (batches.size) {
      const members = await PushRecord.find({ ...inboxFilter, recommendationBatchId: { $in: [...batches.keys()] } }).select('recommendationBatchId readAt').lean();
      for (const [key, row] of batches) {
        const rows = members.filter(member => String(member.recommendationBatchId) === key);
        if (rows.length > 1) row.content = row.title + ' × ' + rows.length + ' 件，合计 ¥' + (row.price * rows.length).toFixed(2);
        if (rows.some(member => !member.readAt)) row.readAt = null;
      }
    }
    res.json({ success: true, data: inbox });
  } catch (err) {
    res.status(500).json({ success: false, message: '获取推送记录失败', error: err.message });
  }
});

// POST /api/user/push-records/:id/pay — 从推送记录直接下单
router.get('/push-records/:id/combined-options', auth, async (req, res) => {
  try {
    const beneficiaryUserId = String(req.query.beneficiaryUserId || '');
    const serviceUser = beneficiaryUserId && beneficiaryUserId !== String(req.user._id)
      ? await require('../utils/orderBeneficiary').resolveOrderBeneficiary(req.user, beneficiaryUserId) : req.user;
    if (!serviceUser) return res.status(403).json({ success: false, message: '无权查看该家庭成员的推荐' });
    const record = await PushRecord.findOne({ _id: req.params.id, patientId: serviceUser._id, type: 'product', withdrawnAt: null });
    if (!record) return res.status(404).json({ success: false, message: '推荐记录不存在' });
    const matches = await require('../utils/combinableProductPushes').availableSamePushes(record, serviceUser._id);
    res.json({ success: true, data: { recordIds: matches.map(row => String(row._id)), maxQuantity: matches.length } });
  } catch (error) { res.status(400).json({ success: false, message: error.message }); }
});

router.post('/push-records/:id/pay-combined', auth, async (req, res) => {
  try {
    const beneficiaryUserId = String(req.body.beneficiaryUserId || '');
    const serviceUser = beneficiaryUserId && beneficiaryUserId !== String(req.user._id)
      ? await require('../utils/orderBeneficiary').resolveOrderBeneficiary(req.user, beneficiaryUserId) : req.user;
    if (!serviceUser) return res.status(403).json({ success: false, message: '无权为该家庭成员购买服务' });
    const appPayment = req.body.paymentScene === 'app';
    if (req.body.paymentCapability !== (appPayment ? 'wechat_app_v1' : 'wechat_jsapi_v1'))
      return res.status(426).json({ success: false, message: '请更新客户端后再支付' });
    if (appPayment) require('../utils/wechatPay').assertAppReady();
    if (String(serviceUser._id) !== String(req.user._id)
      && (Number(req.body.useHealthFund) > 0 || req.body.useEnterpriseSharedFund || req.body.couponId))
      return res.status(400).json({ success: false, message: '家庭代付请使用微信支付' });
    const record = await PushRecord.findOne({ _id: req.params.id, patientId: serviceUser._id, type: 'product', withdrawnAt: null });
    if (!record) return res.status(404).json({ success: false, message: '推荐记录不存在' });
    const available = await require('../utils/combinableProductPushes').availableSamePushes(record, serviceUser._id);
    const requested = req.body.recordIds;
    if (!Array.isArray(requested) || requested.length < 1 || requested.length > 10
      || new Set(requested.map(String)).size !== requested.length
      || !requested.every(id => available.some(row => String(row._id) === String(id))))
      return res.status(409).json({ success: false, message: '可购买数量已变化，请刷新后重新选择' });
    const records = requested.map(id => available.find(row => String(row._id) === String(id)));
    const result = await require('../utils/pushGroupCheckout').createCombinedPushCheckout({ records, user: req.user,
      serviceUser, options: req.body });
    res.json(result);
  } catch (error) { res.status(error.status || 409).json({ success: false, message: error.message || '合并下单失败' }); }
});

router.post('/push-records/:id/shared-fund-quote', auth, async (req, res) => {
  try {
    const record = await PushRecord.findOne({ _id: req.params.id, patientId: req.user._id, withdrawnAt: null });
    if (!record) return res.status(404).json({ success: false, message: '推送记录不存在' });
    if (Array.isArray(req.body.recordIds) && req.body.recordIds.length > 1) {
      const available = await require('../utils/combinableProductPushes').availableSamePushes(record, req.user._id);
      const ids = req.body.recordIds.map(String);
      if (ids.length > 10 || new Set(ids).size !== ids.length || ids.some(id => !available.some(row => String(row._id) === id)))
        return res.status(409).json({ success: false, message: '可购买数量已变化，请刷新后重试' });
      const items = ids.map(id => require('../utils/combinableProductPushes').singleItem(available.find(row => String(row._id) === id)));
      const product = await Product.findOne({ _id: items[0].productId, status: 'on' });
      if (!product) return res.status(409).json({ success: false, message: '商品已下架' });
      const quote = await require('../utils/pushGroupCheckout').quoteGroup(req.user, items, items.map(() => product),
        { couponId: req.body.couponId, useEnterpriseSharedFund: true });
      return res.json({ success: true, data: quote.summary });
    }
    const selected = new Set((req.body.selectedProductIds || []).map(String));
    const items = (record.products?.length ? record.products : record.productId ? [{ productId: record.productId, name: record.productName, price: record.price }] : [])
      .filter(item => selected.has(String(item.productId)));
    if (!items.length || items.length !== selected.size) return res.status(400).json({ success: false, message: '所选商品无效' });
    const products = await Promise.all(items.map(item => Product.findOne({ _id: item.productId, status: 'on' })));
    if (products.some(item => !item)) return res.status(409).json({ success: false, message: '商品已下架' });
    const quote = await require('../utils/pushGroupCheckout').quoteGroup(req.user, items, products, { couponId: req.body.couponId, useEnterpriseSharedFund: true });
    res.json({ success: true, data: quote.summary });
  } catch (err) { res.status(err.status || 400).json({ success: false, message: err.message }); }
});

// useHealthFund: 抵扣的健康基金金额（作用于勾选产品合计）；couponId: 使用的优惠券；paymentMethod: 支付方式
router.post('/push-records/:id/pay', auth, async (req, res) => {
  let releaseCheckout;
  try {
    const beneficiaryUserId = String(req.body.beneficiaryUserId || '');
    const serviceUser = beneficiaryUserId && beneficiaryUserId !== String(req.user._id)
      ? await require('../utils/orderBeneficiary').resolveOrderBeneficiary(req.user, beneficiaryUserId)
      : req.user;
    if (!serviceUser) return res.status(403).json({ success: false, message: '无权为该家庭成员购买服务' });
    const familyPayment = String(serviceUser._id) !== String(req.user._id);
    const record = await PushRecord.findOne({ _id: req.params.id, patientId: serviceUser._id, type: 'product', withdrawnAt: null });
    if (!record) return res.status(404).json({ success: false, message: '推送记录不存在' });
    const { selectedProductIds, useHealthFund, useEnterpriseSharedFund, couponId, paymentMethod, paymentCapability } = req.body;
    if (familyPayment && (Number(useHealthFund) > 0 || useEnterpriseSharedFund || couponId))
      return res.status(400).json({ success: false, message: '家庭代付暂不使用本人优惠券或基金，请使用微信支付' });
    if (useEnterpriseSharedFund && Number(useHealthFund) > 0) return res.status(400).json({ success: false, message: '企业共享基金与个人健康基金请择一使用' });
    if (!Array.isArray(selectedProductIds) || !selectedProductIds.length) return res.status(400).json({ success: false, message: '请选择要购买的产品' });
    // Released clients before 1.0.166 never call requestPayment and would show
    // success immediately after this API returned. Refuse to create any order
    // unless the client explicitly declares the verified JSAPI flow.
    const appPayment = req.body.paymentScene === 'app';
    if (appPayment) { try { require('../utils/wechatPay').assertAppReady(); } catch (e) { return res.status(503).json({ success: false, message: e.message }); } }
    if ((appPayment && paymentCapability !== 'wechat_app_v1') || (!appPayment && paymentCapability !== 'wechat_jsapi_v1')) {
      return res.status(426).json({ success: false, code: 'PUSH_PAYMENT_UPGRADE_REQUIRED', message: '当前版本暂不支持在推荐页直接支付，请关闭此页后前往“商城”选择该服务并完成微信支付' });
    }
    // 新版组合推送使用 products；旧版单品推送只有 productId/price/title。
    // 支付端兼容两种记录，保证已推送到用户端的历史单品无需重新推送即可下单。
    const pushedProducts = record.products?.length ? record.products : (record.productId ? [{
      productId: String(record.productId),
      name: record.title || '服务产品',
      price: record.price ?? 0,
      category: '',
      icon: '🛍',
    }] : []);
    const selectedIdSet = new Set(selectedProductIds.map(String));
    const toPay = pushedProducts.filter(p => selectedIdSet.has(String(p.productId)));
    if (!toPay.length) return res.status(400).json({ success: false, message: '所选产品不在推送列表中' });
    if (selectedIdSet.size !== toPay.length) return res.status(400).json({ success: false, message: '所选产品不在推送列表中或存在重复，请重新选择' });
    if (record.recommendationBatchId && toPay.length === 1) {
      try {
        const result = await require('../utils/pushGroupCheckout').createCombinedPushCheckout({
          records:[record], user:req.user, serviceUser, options:req.body,
        });
        return res.json(result);
      } catch (error) { return res.status(error.status || 500).json({success:false,message:error.message}); }
    }
    if (toPay.length > 1) {
      try {
        const result = await require('../utils/pushGroupCheckout').createPushGroupCheckout({ record, user: req.user, serviceUser, items: toPay, options: req.body });
        return res.json(result);
      } catch (error) { return res.status(error.status || 500).json({ success: false, message: error.message || '合并下单失败' }); }
    }

    releaseCheckout = await require('../utils/pushCheckoutLock').claimPushCheckout(record);
    if (!releaseCheckout) return res.status(409).json({ success: false, message: '推荐已撤回或正在处理，请刷新后重试' });
    const totalPrice = toPay.reduce((s, p) => s + (p.price || 0), 0);

    // ── 健康基金 + 优惠券抵扣（作用于勾选产品合计，按价格占比分摊到各订单）──
    let coupon = null;
    let couponDiscount = 0;
    const fundPolicy = await require('../utils/healthFundPayment').getHealthFundPolicy();
    if (couponId && useHealthFund > 0 && !fundPolicy.allowCouponStacking) {
      return res.status(400).json({ success:false, message:'健康基金与抵用券不可同时使用，请选择其中一种' });
    }
    if (couponId) {
      coupon = await Coupon.findOne({ _id: couponId, patientId: req.user._id, status: 'active' });
      if (!coupon) return res.status(400).json({ success: false, message: '优惠券不可用或已使用' });
      if (coupon.validTo && new Date(coupon.validTo) < new Date()) {
        return res.status(400).json({ success: false, message: '优惠券已过期' });
      }
      if (coupon.minSpend && totalPrice < coupon.minSpend) {
        return res.status(400).json({ success: false, message: `订单需满 ¥${coupon.minSpend} 才能使用此券` });
      }
      couponDiscount = coupon.type === 'amount' ? coupon.value : Math.round(totalPrice * (100 - coupon.value)) / 100;
      couponDiscount = Math.min(couponDiscount, totalPrice);
      couponDiscount = Math.min(couponDiscount, require('../utils/healthFundPayment').deductionLimit(fundPolicy.couponDeductionType, fundPolicy.couponDeductionValue, totalPrice));
    }
    const priceAfterCoupon = Math.max(0, Math.round((totalPrice - couponDiscount) * 100) / 100);

    let fundUsed = 0;
    let fundEnterprise = null;
    let fundBreakdown = { personal: 0, vitality: 0, corporate: 0 };
    if (useHealthFund > 0) {
      try {
        const productDocs = await Product.find({ _id:{ $in:toPay.map(p=>p.productId).filter(id=>require('mongoose').Types.ObjectId.isValid(id)) } }).select('category healthFundDeduction servicePrices.label servicePrices.healthFundDeduction');
        const categories = [...new Set(productDocs.map(p=>p.category).filter(Boolean))];
        const { productDeductionLimit } = require('../utils/healthFundPayment');
        const productById = new Map(productDocs.map(item=>[String(item._id),item]));
        const productLimit = toPay.reduce((sum,item)=>{
          const shareAfterCoupon = totalPrice > 0 ? priceAfterCoupon * (Number(item.price)||0) / totalPrice : 0;
          return sum + productDeductionLimit(require('../utils/productFundRule').resolveProductFundRule(productById.get(String(item.productId)),item.specificationLabel||''), shareAfterCoupon);
        },0);
        const productIds = toPay.map(item=>String(item.productId));
        // 单件推送订单也必须传入商品本身的分类和 ID。此前只传了数组参数，
        // 而抵扣校验按单个 productId/category 判断企业基金资格，结果会把
        // 有明确商品抵扣规则的企业基金错误算成 0。
        const checked = await require('../utils/healthFundPayment').validateHealthFundDeduction({
          user: req.user,
          requested: useHealthFund,
          orderAmount: priceAfterCoupon,
          category: categories[0] || '',
          productId: productIds[0],
          productLimit,
        });
        if (checked.enterprise?.healthFundPaymentRule?.eligibleCategories?.length && categories.some(c=>!checked.enterprise.healthFundPaymentRule.eligibleCategories.includes(c))) throw new Error('所选服务中含有不支持企业健康基金抵扣的分类');
        fundUsed=checked.allowed; fundEnterprise=checked.enterprise; fundBreakdown=checked.breakdown;
      } catch(err) { return res.status(400).json({success:false,message:err.message}); }
    }
    let sharedFund = null;
    let sharedFundAmount = 0;
    if (useEnterpriseSharedFund) {
      const quoted = await require('../utils/enterpriseSharedFund').quote(req.user, toPay[0].productId, priceAfterCoupon);
      if (!quoted.amount) return res.status(409).json({ success: false, message: '企业共享基金当前不可用，请刷新后重试' });
      sharedFund = quoted.account; sharedFundAmount = quoted.amount;
    }
    const finalPrice = Math.max(0, Math.round((priceAfterCoupon - fundUsed - sharedFundAmount) * 100) / 100);
    if (req.body.expectedAmount != null && require('../utils/checkoutAmounts').cents(req.body.expectedAmount) !== require('../utils/checkoutAmounts').cents(finalPrice)) {
      return res.json({ success: false, code: 'CHECKOUT_QUOTE_CHANGED', message: '抵扣金额已按商品规则重新核算，请确认合计后再次支付', summary: { totalPrice, couponDiscount, fundUsed, finalPrice } });
    }
    const totalDiscount = couponDiscount + fundUsed + sharedFundAmount;

    // 按各产品价格占比分摊抵扣，得到每个订单的实付金额（最后一项吸收舍入误差）
    // referrerId/servicePerformers 沿用推送记录里的推送人/各岗位服务人（推送人=转介绍人，与 services.js
    // 普通下单同一套语义），此前这里完全没写，导致推送购买的订单核销后拿不到推广费/服务费归属
    let allocated = 0;
    const orderDocs = toPay.map((p, idx) => {
      const share = totalPrice > 0 ? (p.price || 0) / totalPrice : 0;
      let paid = idx === toPay.length - 1
        ? Math.max(0, Math.round((finalPrice - allocated) * 100) / 100)
        : Math.round((p.price || 0) * (1 - totalDiscount / (totalPrice || 1)) * 100) / 100;
      paid = Math.max(0, paid);
      allocated += paid;
      return {
        user: serviceUser._id,
        payerUser: req.user._id,
        beneficiaryName: serviceUser.name || '',
        tenantId: serviceUser.tenantId || null,
        serviceId: p.productId,
        serviceName: p.name,
        servicePrice: p.price,
        orderType: 'product',
        pushRecordId: record._id,
        referralSource: 'push',
        status: 'pending',
        referrerId: record.staffId,
        servicePerformers: (record.servicePerformers || [])
          .filter(sp => sp.role && sp.staffId && (!sp.productId || String(sp.productId) === String(p.productId)))
          .map(sp => ({ role: sp.role, staffId: sp.staffId })),
        paymentMethod: fundUsed > 0 && finalPrice === 0 ? 'healthFund' : (paymentMethod || ''),
        paidAmount: paid,
        healthFundAmount: idx === 0 ? fundUsed : 0,
        healthFundBreakdown: idx === 0 ? fundBreakdown : { personal: 0, vitality: 0, corporate: 0 },
        enterpriseSharedFundId: idx === 0 ? sharedFund?._id || null : null,
        enterpriseSharedFundAmount: idx === 0 ? sharedFundAmount : 0,
      };
    });

    // 先完成负责人预检，避免订单创建成功后才发现无人承接而静默掉单。
    const orderAssignees = [];
    for (const orderDoc of orderDocs) {
      const assignee = await resolveOrderWorkflowAssignee(serviceUser._id, orderDoc.serviceName);
      if (!assignee) return res.status(409).json({ success: false, message: '当前没有可用的服务负责人，请联系平台处理后再购买' });
      orderAssignees.push(assignee);
    }
    orderDocs.forEach((orderDoc, index) => Object.assign(orderDoc, orderOwnershipFields({
      supervisorId: orderAssignees[index],
      initiationSource: 'customer',
    })));
    const product = await Product.findOne({ _id: toPay[0].productId, status: 'on' });
    if (!product) return res.status(409).json({ success: false, message: '该服务已下架或发生调整，请联系健康规划师重新推荐' });
    if (finalPrice > 0 && paymentMethod !== 'wechat') return res.status(400).json({ success: false, message: '该服务须使用微信小程序支付' });
    if (finalPrice > 0 && product.paymentChannel !== 'wechat_pay') return res.status(409).json({ success: false, message: '该商品当前未配置普通微信支付，请联系客服' });
    if (finalPrice > 0 && !appPayment && !req.user.wechatMpOpenid) return res.status(400).json({ success: false, message: '请先使用微信登录绑定当前小程序账号后再支付' });

    // The legacy pushed checkout created an unpaid order and follow-up without
    // opening WeChat Pay. Close those placeholders when the member retries so
    // the genuine payment flow cannot leave duplicate orders/tasks behind.
    const legacyOrders = await Order.find({
      user: serviceUser._id,
      pushRecordId: record._id,
      serviceId: toPay[0].productId,
      paymentStatus: 'unpaid',
      paymentId: null,
      status: { $in: ['pending', 'scheduled'] },
    }).select('_id');
    if (legacyOrders.length) {
      const legacyOrderIds = legacyOrders.map(item => item._id);
      await Promise.all([
        Order.updateMany({ _id: { $in: legacyOrderIds } }, { $set: { status: 'cancelled', tradeStatus: 'closed' } }),
        FollowUp.updateMany({ sourceType: 'order', sourceOrderId: { $in: legacyOrderIds }, status: { $nin: ['completed', 'cancelled'] } }, { $set: { status: 'cancelled', cancelReason: '已切换为微信真实支付订单' } }),
      ]);
    }

    const inventory = await require('../utils/orderInventory').reserveProduct(product);
    if (!inventory.available) return res.status(409).json({ success: false, message: '该商品已售罄，请联系健康规划师' });
    const outTradeNo = `JY${Date.now()}${new mongoose.Types.ObjectId().toString().slice(-8)}`.slice(0, 32);
    const orderDoc = orderDocs[0];
    orderDoc.orderNo = outTradeNo;
    orderDoc.tradeStatus = finalPrice > 0 ? 'awaiting_payment' : 'paid';
    orderDoc.paymentStatus = finalPrice > 0 ? 'pending' : 'paid';
    orderDoc.paymentMethod = finalPrice > 0 ? 'wechat' : (fundUsed > 0 ? 'healthFund' : '');
    orderDoc.paidAmount = 0;
    orderDoc.paymentExpectedAmount = finalPrice;
    orderDoc.paymentOutTradeNo = finalPrice > 0 ? outTradeNo : '';
    orderDoc.paymentEnvironment = finalPrice > 0 ? 'production' : '';
    orderDoc.inventoryReserved = inventory.reserved;
    orderDoc.fulfillmentType = product.fulfillmentType || 'offline_service';
    orderDoc.performanceRuleSnapshot = product.performanceRule?.toObject?.() || product.performanceRule || null;
    orderDoc.servicePerformerRolesSnapshot = (product.servicePerformerRoles || []).map(item => item.toObject ? item.toObject() : item);
    orderDoc.serviceWorkflowSnapshot = product.serviceWorkflow?.toObject?.() || product.serviceWorkflow || null;
    orderDoc.specialtyTermsSnapshot = product.specialtyTerms?.toObject?.() || product.specialtyTerms || null;
    orderDoc.couponId = coupon?._id || null;
    orderDoc.couponDiscount = couponDiscount;
    orderDoc.healthFundEnterpriseId = fundEnterprise?._id || null;
    orderDoc._id = new mongoose.Types.ObjectId();
    let orders;
    if (sharedFundAmount > 0) {
      try { await require('../utils/enterpriseSharedFund').reserve({ account: sharedFund, orderId: orderDoc._id, userId: req.user._id, amount: sharedFundAmount }); }
      catch (err) { if (inventory.reserved) await Product.updateOne({ _id: product._id }, { $inc: { stock: 1 } }); return res.status(err.status || 409).json({ success: false, message: err.message }); }
    }
    try { orders = [await Order.create(orderDoc)]; }
    catch (error) {
      if (sharedFundAmount > 0) await require('../utils/enterpriseSharedFund').release(orderDoc);
      if (inventory.reserved) await Product.updateOne({ _id: product._id }, { $inc: { stock: 1 } });
      throw error;
    }

    if (finalPrice > 0) {
      const payment = await Payment.create({ order: orders[0]._id, user: req.user._id, channel: 'wechat_pay', status: 'created', amount: finalPrice, outTradeNo, tradeType: appPayment ? 'APP' : 'JSAPI', appId: appPayment ? process.env.WECHAT_APP_APPID : '' });
      try {
        const prepay = await (appPayment ? wechatPay.createAppPayment : wechatPay.createJsapiPayment)({ description: toPay[0].name, outTradeNo, amount: finalPrice, openid: req.user.wechatMpOpenid, attach: orders[0]._id.toString() });
        payment.prepayId = prepay.prepayId;
        payment.status = 'processing';
        await payment.save();
        orders[0].paymentId = payment._id;
        await orders[0].save();
        if (!record.readAt) await PushRecord.updateOne({ _id: record._id }, { readAt: new Date() });
        return res.json({ success: true, message: '订单已创建，请完成微信支付；支付结果以微信服务端确认为准', data: { orderId: orders[0]._id, orderNo: outTradeNo, paymentParams: prepay.client, paymentStatus: 'pending' }, summary: { totalPrice, couponDiscount, fundUsed, finalPrice } });
      } catch (error) {
        if (appPayment) {
          payment.status = 'processing'; payment.failureMessage = error.message; await payment.save();
          orders[0].paymentId = payment._id; await orders[0].save();
          return res.status(503).json({ success: false, message: '付款结果待确认，请在我的订单查看或继续支付，勿重复购买', data: { orderId: orders[0]._id } });
        }
        payment.status = 'failed'; payment.failureCode = error.code || 'CREATE_PAYMENT_FAILED'; payment.failureMessage = error.message;
        await payment.save();
        orders[0].tradeStatus = 'closed'; orders[0].paymentStatus = 'failed'; await orders[0].save();
        await require('../utils/orderInventory').releaseOrderInventory(orders[0]);
        await require('../utils/enterpriseSharedFund').release(orders[0]);
        return res.status(503).json({ success: false, message: `微信支付下单失败：${error.message}`, data: { orderId: orders[0]._id } });
      }
    }
    // 下单后需要人工跟进的待办：与 services.js 的 /order 普通下单同一套逻辑——
    // 此前这里完全没生成 FollowUp，导致推送购买的订单不会出现在健康规划师/健管专员工作台
    // （2026-07-13 反馈：员工推送给客户、客户付费后，订单没有在工作台展示）。
    // staffId 优先归到会员名下的健康规划师，退回健管专员，再退回健康顾问，都没有则兜底给 superadmin
    const followUps = [];
    if (!record.readAt) followUps.push(PushRecord.updateOne({ _id: record._id }, { readAt: new Date() }));
    if (fundUsed > 0) followUps.push(require('../utils/healthFundPayment').deductHealthFund({ user:req.user, enterprise:fundEnterprise, order:orders[0], amount:fundUsed, breakdown:fundBreakdown }));
    if (coupon) {
      coupon.status = 'used';
      coupon.usedAt = new Date();
      coupon.usedOrderId = orders[0]._id;
      followUps.push(coupon.save());
    }
    for (const [index, order] of orders.entries()) {
      const medicalReminderWorkflow = require('../utils/medicalReminderWorkflow');
      if (medicalReminderWorkflow.isMedicalReminderOrder(order)) {
        followUps.push(medicalReminderWorkflow.ensureAdvisorIntakeTask(order));
      } else {
        const followUpStaffId = orderAssignees[index];
        if (followUpStaffId) {
        followUps.push(FollowUp.create({
          staffId:   followUpStaffId,
          assignedTo: followUpStaffId,
          patientId: serviceUser._id,
          type:      'other',
          status:    'planned',
          theme:     `预约：${order.serviceName}`,
          content:   '用户已通过推送购买提交服务预约，请联系确认安排',
          sourceType: 'order',
          sourceOrderId: order._id,
        }));
        }
      }
    }
    await Promise.all(followUps);

    orders[0].paidAt = new Date();
    await orders[0].save();
    await require('../utils/orderPlannerConversation').ensureOrderPlannerPrompt(orders[0]);
    res.json({
      success: true,
      data: { orderId: orders[0]._id, paymentStatus: 'paid' },
      message: `已创建 ${orders.length} 个订单`,
      summary: { totalPrice, couponDiscount, fundUsed, finalPrice },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: '下单失败', error: err.message });
  } finally { if (releaseCheckout) await releaseCheckout(); }
});

// PATCH /api/user/push-records/:id/read — 标记推送记录已读
router.patch('/push-records/:id/read', auth, async (req, res) => {
  try {
    const row = await PushRecord.findOne({ _id:req.params.id, patientId:req.user._id }).select('recommendationBatchId');
    if (row) await PushRecord.updateMany({ patientId:req.user._id, readAt:null,
      ...(row.recommendationBatchId ? {recommendationBatchId:row.recommendationBatchId} : {_id:row._id}) }, {readAt:new Date()});
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: '操作失败', error: err.message });
  }
});

// GET /api/user/checkup-plan — 当前年度复查计划
router.get('/checkup-plan', auth, async (req, res) => {
  try {
    const year = new Date().getFullYear();
    const plan = await CheckupPlan.findOne({ user: req.user._id, year });
    res.json({ success: true, data: plan });
  } catch (err) {
    res.status(500).json({ success: false, message: '获取复查计划失败', error: err.message });
  }
});

// ── 检查开单（用户端） ─────────────────────────────────────────
// GET /api/user/requisitions — 获取自己的开单列表
router.get('/requisitions', auth, async (req, res) => {
  return res.status(410).json({ success: false, message: '检查开单功能已停用。' });
  /* istanbul ignore next -- 历史数据保留但不再向用户端提供 */
  try {
    const reqs = await ExamRequisition.find({ patientId: req.user._id, status: { $ne: 'cancelled' } })
      .sort({ createdAt: -1 })
      .populate('staffId', 'name role');
    res.json({ success: true, data: reqs });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ── 共享人账户（家庭成员） ────────────────────────────────────────
// GET /api/user/family
router.get('/family', auth, async (req, res) => {
  try {
    const u = await User.findById(req.user._id).select('family');
    res.json({ success: true, data: u?.family || [] });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// POST /api/user/family — 添加家庭成员
router.post('/family', auth, async (req, res) => {
  try {
    const { name, relation, phone, birthday, gender, notes } = req.body;
    if (!name) return res.status(400).json({ success: false, message: '姓名不能为空' });
    await User.collection.updateOne(
      { _id: req.user._id },
      { $push: { family: { name, relation: relation || '', phone: phone || '', birthday: birthday || '', gender: gender || '', notes: notes || '' } } }
    );
    const u = await User.findById(req.user._id).select('family');
    res.json({ success: true, data: u.family });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// DELETE /api/user/family/:index — 按索引删除家庭成员
router.delete('/family/:index', auth, async (req, res) => {
  try {
    const idx = parseInt(req.params.index);
    if (isNaN(idx)) return res.status(400).json({ success: false, message: '索引无效' });
    const u = await User.findById(req.user._id).select('family');
    if (!u) return res.status(404).json({ success: false, message: '用户不存在' });
    const family = u.family || [];
    if (idx < 0 || idx >= family.length) return res.status(400).json({ success: false, message: '索引无效' });
    family.splice(idx, 1);
    await User.collection.updateOne({ _id: req.user._id }, { $set: { family } });
    res.json({ success: true, data: family });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 监护人代建儿童档案独立授权，不能使用自动扩散的普通家庭关系作为病历权限。
router.use('/guardian-children', auth, require('./guardianChildren'));

// ── 系统内家庭成员关联（需求6/18）──────────────────────────────────
// GET /api/user/family-links — 获取已关联的家庭成员
router.get('/family-links', auth, async (req, res) => {
  try {
    const u = await User.findById(req.user._id)
      .populate('familyLinks.linkedUser', 'name phone gender birthDate isDeleted')
      .select('familyLinks');
    const targets = (u?.familyLinks || []).map(link => link.linkedUser?._id).filter(Boolean);
    const reciprocals = targets.length ? await User.find({ _id: { $in: targets },
      tenantId: req.user.tenantId || null, patientCategory: { $ne: 'child' }, isDeleted: { $ne: true },
      'familyLinks.linkedUser': req.user._id }).select('_id familyLinks').lean() : [];
    const authorized = new Set(reciprocals.map(member => String(member._id)));
    const links = (u?.familyLinks || []).filter(l => l.linkedUser && !l.linkedUser.isDeleted &&
      authorized.has(String(l.linkedUser._id))).map(l => ({
      _id: l._id,
      needsProxyGranted: l.needsProxyAllowed === true,
      canFillNeeds: reciprocals.some(member => String(member._id) === String(l.linkedUser._id) && member.familyLinks.some(other => String(other.linkedUser) === String(req.user._id) && other.needsProxyAllowed === true)),
      relation: l.relation,
      createdAt: l.createdAt,
      user: l.linkedUser ? {
        _id: l.linkedUser._id,
        name: l.linkedUser.name,
        phone: l.linkedUser.phone,
        gender: l.linkedUser.gender,
        birthDate: l.linkedUser.birthDate,
        age: l.linkedUser.birthDate
          ? Math.floor((Date.now() - new Date(l.linkedUser.birthDate)) / (365.25 * 86400000))
          : null,
      } : null,
    })).filter(l => l.user);
    res.json({ success: true, data: links });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Confirmed family members can read each other's archive; editing remains with the owner.
router.get('/family-links/:memberId/archive', auth, async (req, res) => {
  try {
    const member = await require('../utils/authorizedFamilyMember').authorizedFamilyMember(req.user, req.params.memberId);
    if (!member) return res.status(403).json({ success: false, message: '家庭关系未授权或已解除' });
    res.json({ success: true, data: {
      id: member._id, name: member.name, birthDate: member.birthDate, gender: member.gender,
      bloodTypeABO: member.bloodTypeABO || '', bloodTypeRH: member.bloodTypeRH || '',
      healthProfile: member.healthProfile || {}, infectiousHistory: member.infectiousHistory || '',
      chronicDiseases: member.chronicDiseases || [], height: member.height || null,
      weight: member.weight || null, lifestyle: member.lifestyle || {},
    } });
  } catch (err) { res.status(500).json({ success: false, message: '读取家庭成员档案失败' }); }
});

router.put('/family-links/:memberId/needs-permission', auth, async (req, res) => {
  const { memberId } = req.params;
  if (!/^[a-f0-9]{24}$/i.test(memberId) || typeof req.body.allowed !== 'boolean') return res.status(400).json({ message: '无效的授权设置' });
  const member = await require('../utils/authorizedFamilyMember').authorizedFamilyMember(req.user, memberId);
  if (!member) return res.status(403).json({ message: '家庭关系已失效' });
  const updated = await User.updateOne({ _id: req.user._id, 'familyLinks.linkedUser': memberId }, { $set: { 'familyLinks.$.needsProxyAllowed': req.body.allowed } });
  if (!updated.matchedCount) return res.status(409).json({ message: '请重新确认家庭关系' });
  res.json({ success: true });
});

// GET /api/user/family-links/search?q=手机号或姓名 — 搜索已注册用户
router.get('/family-links/search', auth, async (req, res) => {
  try {
    const q = (req.query.q || '').trim();
    if (!q) return res.json({ success: true, data: [] });
    const query = {
      _id: { $ne: req.user._id },
      patientCategory: { $ne: 'child' },
      $or: [
        { phone: { $regex: q, $options: 'i' } },
        { name:  { $regex: q, $options: 'i' } },
      ],
    };
    query.isDeleted = { $ne: true };
    const users = await User.find(query).select('name phone gender birthDate').limit(10);
    const alreadyLinked = new Set(
      (await User.findById(req.user._id).select('familyLinks')).familyLinks.map(l => String(l.linkedUser))
    );
    res.json({ success: true, data: users.map(u => ({
      _id: u._id,
      name: u.name,
      phone: u.phone,
      gender: u.gender,
      age: u.birthDate ? Math.floor((Date.now() - new Date(u.birthDate)) / (365.25 * 86400000)) : null,
      alreadyLinked: alreadyLinked.has(String(u._id)),
    })) });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET /api/user/family-links/:memberId/service-overview
// Only mutually linked members in the same tenant; never return clinical records.
router.get('/family-links/:memberId/service-overview', auth, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.memberId)) {
      return res.status(400).json({ success: false, message: '家庭成员信息无效' });
    }
    const data = await require('../utils/familyServiceOverview').loadOverview(req.user, req.params.memberId);
    res.json({ success: true, data });
  } catch (err) {
    const status = err.status === 403 ? 403 : 500;
    res.status(status).json({ success: false, message: status === 403 ? err.message : '获取家庭服务信息失败，请稍后重试' });
  }
});

// POST /api/user/family-links — 向已注册用户发送家庭成员邀请（需确认）
router.post('/family-links', auth, async (req, res) => {
  try {
    const { linkedUserId, relation } = req.body;
    if (!linkedUserId) return res.status(400).json({ success: false, message: '请选择要关联的用户' });
    if (String(linkedUserId) === String(req.user._id)) return res.status(400).json({ success: false, message: '不能关联自己' });

    const [userA, userB] = await Promise.all([
      User.findById(req.user._id).select('familyLinks familyInvites name'),
      User.findById(linkedUserId).select('familyLinks familyInvites name patientCategory'),
    ]);
    if (!userB) return res.status(404).json({ success: false, message: '用户不存在' });
    if (userB.patientCategory === 'child') return res.status(400).json({ success: false, message: '未成年人请使用监护人建档入口' });
    if (userA.familyLinks.find(l => String(l.linkedUser) === String(linkedUserId))) {
      return res.status(400).json({ success: false, message: '已是家庭成员' });
    }
    // 检查是否已有待处理邀请
    const hasExistingInvite = (userB.familyInvites || []).find(
      inv => String(inv.fromUser) === String(req.user._id) && inv.status === 'pending'
    );
    if (hasExistingInvite) {
      return res.status(400).json({ success: false, message: '已发送过邀请，等待对方确认' });
    }

    if (!userB.familyInvites) userB.familyInvites = [];
    userB.familyInvites.push({
      fromUser: req.user._id,
      fromName: req.user.name || req.user.phone,
      relation: relation || '',
      status: 'pending',
    });
    await userB.save();

    // 取回刚 push 的这条邀请，拿到它的 _id，供消息里直接带操作入口
    const savedInvite = userB.familyInvites[userB.familyInvites.length - 1];

    // 发送系统消息通知被邀请方，带 action 让消息中心直接渲染「去确认」按钮，不依赖用户自己找入口
    const senderName = req.user.name || req.user.phone;
    const relationText = relation ? `（${relation}）` : '';
    await Message.create({
      user:    linkedUserId,
      type:    'system',
      sender:  '系统通知',
      title:   '家庭成员邀请',
      content: `${senderName} 邀请您成为家庭成员${relationText}。接受后双方可查看健康档案和报告、代传报告、代付订单并使用可共享权益；请确认是否同意。`,
      unread:  true,
      action:  { type: 'family_invite', inviteId: String(savedInvite?._id || ''), route: 'FamilyMembers' },
    });

    res.json({ success: true, message: `邀请已发送，等待 ${userB.name} 确认` });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET /api/user/family-links/pending-invites — 查看收到的待确认邀请
router.get('/family-links/pending-invites', auth, async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select('familyInvites familyLinks');
    const pending = (user?.familyInvites || [])
      .filter(inv => inv.status === 'pending' || (inv.source === 'staff' && inv.status === 'accepted' &&
        !(user.familyLinks || []).some(link => String(link.linkedUser) === String(inv.fromUser))))
      .map(inv => ({
        _id: inv._id,
        fromUser: inv.fromUser,
        fromName: inv.fromName,
        relation: inv.relation,
        displayRelation: reverseFamilyRelation(inv.relation),
        source: inv.source || 'user',
        status: inv.status,
        createdAt: inv.createdAt,
      }));
    res.json({ success: true, data: pending });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// PATCH /api/user/family-links/invites/:inviteId/accept — 接受邀请
router.patch('/family-links/invites/:inviteId/accept', auth, async (req, res) => {
  try {
    const userB = await User.findById(req.user._id).select('familyLinks familyInvites name');
    const invite = userB.familyInvites.id(req.params.inviteId);
    if (!invite || (invite.status !== 'pending' && !(invite.source === 'staff' && invite.status === 'accepted'))) {
      return res.status(404).json({ success: false, message: '邀请不存在或已处理' });
    }
    const userA = await User.findById(invite.fromUser).select('familyLinks familyInvites name');
    if (!userA) return res.status(404).json({ success: false, message: '邀请方用户不存在' });

    if (invite.source === 'staff') {
      const reciprocal = userA.familyInvites.find(i => i.source === 'staff' && String(i.fromUser) === String(userB._id));
      if (!reciprocal) return res.status(409).json({ success: false, message: '医护确认记录不完整，请联系工作人员核实' });
      if (reciprocal.status === 'rejected') return res.status(409).json({ success: false, message: '对方未授权此家庭关系' });
      if (invite.status === 'pending') {
        invite.status = 'accepted';
        await userB.save();
      }
      // 双方分别授权后才创建用户端双向关联。重复请求可补偿中途失败的单边写入。
      const other = await User.findById(userA._id).select('familyInvites');
      const otherInvite = other.familyInvites.find(i => i.source === 'staff' && String(i.fromUser) === String(userB._id));
      if (otherInvite?.status !== 'accepted') {
        return res.json({ success: true, message: '您已授权，等待另一位家庭成员授权' });
      }
      await Promise.all([
        User.updateOne({ _id: userA._id, 'familyLinks.linkedUser': { $ne: userB._id } },
          { $push: { familyLinks: { linkedUser: userB._id, relation: reciprocal.relation } } }),
        User.updateOne({ _id: userB._id, 'familyLinks.linkedUser': { $ne: userA._id } },
          { $push: { familyLinks: { linkedUser: userA._id, relation: invite.relation } } }),
      ]);
      return res.json({ success: true, message: '双方已授权，家庭成员关联成功' });
    }

    invite.status = 'accepted';
    // A 邀请时填的 relation 语义是"B 是 A 的 X"（如 A 选"父亲"表示 B 是 A 的父亲）。
    // 接受方 B 可在 accept 时传 relation 覆盖"A 是 B 的什么"；未传则按亲属关系自动推导反向称谓。
    const bRelationToA = invite.relation || '';                       // A 视角：B 是 A 的什么
    const aRelationToB = (req.body.relation || reverseFamilyRelation(invite.relation) || '').trim(); // B 视角：A 是 B 的什么
    // 双向建立关联
    if (!userA.familyLinks.find(l => String(l.linkedUser) === String(req.user._id))) {
      userA.familyLinks.push({ linkedUser: req.user._id, relation: bRelationToA });
    }
    if (!userB.familyLinks.find(l => String(l.linkedUser) === String(invite.fromUser))) {
      userB.familyLinks.push({ linkedUser: invite.fromUser, relation: aRelationToB });
    }
    await Promise.all([userA.save(), userB.save()]);
    res.json({ success: true, message: '已接受邀请，家庭成员关联成功' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// PATCH /api/user/family-links/invites/:inviteId/reject — 拒绝邀请
router.patch('/family-links/invites/:inviteId/reject', auth, async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select('familyInvites');
    const invite = user.familyInvites.id(req.params.inviteId);
    if (!invite || invite.status !== 'pending') {
      return res.status(404).json({ success: false, message: '邀请不存在或已处理' });
    }
    invite.status = 'rejected';
    await user.save();
    if (invite.source === 'staff') {
      // 拒绝授权优先于并发的接受请求，撤销可能刚建立的双向用户权限。
      const other = await User.findById(invite.fromUser).select('familyInvites');
      const reciprocal = other?.familyInvites.find(i => i.source === 'staff' && String(i.fromUser) === String(user._id));
      if (reciprocal && reciprocal.status !== 'rejected') {
        reciprocal.status = 'rejected';
        await other.save();
      }
      await Promise.all([
        User.updateOne({ _id: user._id }, { $pull: { familyLinks: { linkedUser: invite.fromUser } } }),
        User.updateOne({ _id: invite.fromUser }, { $pull: { familyLinks: { linkedUser: user._id } } }),
      ]);
    }
    res.json({ success: true, message: '已拒绝邀请' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// DELETE /api/user/family-links/:linkId — 解除家庭成员关联（双向）
router.delete('/family-links/:linkId', auth, async (req, res) => {
  try {
    const userA = await User.findById(req.user._id).select('familyLinks familyInvites');
    const link = userA.familyLinks.id(req.params.linkId);
    if (!link) return res.status(404).json({ success: false, message: '关联不存在' });
    const linkedUserId = link.linkedUser;
    userA.familyLinks.pull(req.params.linkId);

    const userB = await User.findById(linkedUserId).select('familyLinks familyInvites');
    if (userB) {
      const reverse = userB.familyLinks.find(l => String(l.linkedUser) === String(req.user._id));
      if (reverse) userB.familyLinks.pull(reverse._id);
      for (const pending of userB.familyInvites || []) {
        if (pending.source === 'staff' && String(pending.fromUser) === String(req.user._id)) pending.status = 'rejected';
      }
      await userB.save();
    }
    for (const pending of userA.familyInvites || []) {
      if (pending.source === 'staff' && String(pending.fromUser) === String(linkedUserId)) pending.status = 'rejected';
    }
    await userA.save();
    res.json({ success: true, message: '已解除家庭成员关联' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ── 用户端 AI 汇总分析 / 风险评估：按是否配备健康顾问分流 ──────────────
// 有健康顾问（assignedFamilyDoctor 非空）：客户可自助点击生成草稿，标记为待审核；
//   生成后立即可见（草稿态），走医护端 getAiTodos 审核队列，家医审核通过后状态变为已审核
// 无健康顾问：客户可自助点击生成，免审核直接查看AI原始结果（source标记为self_service，
//   不计入 staff.js getAiTodos 的健康顾问待审核队列，避免误入人工审核工作流）
const { generateHealthSummarySections } = require('../utils/aiHealthSummary');
const { generateRiskAssessment } = require('../utils/aiRiskAssessment');
router.get('/screening-yearly-summary', auth, (_req, res) =>
  res.status(410).json({ success: false, message: '年度专项筛查小结已停用' }));

// GET /api/user/ai-health-summary — 查看AI健康汇总分析（有家医时草稿也可见，附带审核状态）
router.get('/ai-health-summary', auth, async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select('assignedFamilyDoctor aiHealthSummary');
    if (!user) return res.status(404).json({ success: false, message: '用户不存在' });
    const hasDoctor = !!user.assignedFamilyDoctor;
    const data = user.aiHealthSummary || {};
    // 生活方式 AI 分析已停用；客户只需查看五维分析的审核状态。
    const isSelfService = data.source === 'self_service';
    const hasSections = !!(data.sections && ['medical_priority', 'tumor_risk', 'cardiovascular_risk', 'chronic_disease', 'checkup_completeness'].some(key => data.sections[key]));
    const reviewStatus = {
      doctorApproved: !!data.doctorApprovedAt,      // 5维度已被家医审核
      isSelfService,
    };
    // An older approved statement can be copied into a new draft. Do not show
    // that draft to the member while the source measurements contradict it.
    const { findUnsupportedTumorMarkerElevation } = require('../utils/tumorMarkerFactGuard');
    if (hasDoctor && hasSections && !isSelfService && findUnsupportedTumorMarkerElevation(data.sections, [])) {
      const { reportsThroughYear } = require('../utils/historicalAIHealthContext');
      const reports = await MedicalReport.find({ user: user._id })
        .select('checkDate date reportYear reportItems').lean();
      const year = Number(data.latestYear) || new Date().getFullYear();
      const sourceReports = year < new Date().getFullYear() ? reportsThroughYear(reports, year) : reports;
      if (findUnsupportedTumorMarkerElevation(data.sections, sourceReports)) {
        return res.json({ success: true, hasDoctor, pendingReview: true,
          reviewStatus: { ...reviewStatus, doctorApproved: false },
          data: { ...data, sections: {}, byYear: undefined, doctorApprovedAt: null, approvedAt: null },
          message: '当前健康信息整理中的肿瘤标志物结论需要重新核对原始报告，暂不展示，请等待健康顾问重新评估。',
        });
      }
    }
    if (hasDoctor && hasSections && !isSelfService) {
      return res.json({
        success: true, data, hasDoctor, reviewStatus,
        // 客户只需等待五维分析审核。
        pendingReview: !data.doctorApprovedAt,
      });
    }
    res.json({ success: true, data, hasDoctor, reviewStatus });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// POST /api/user/ai-health-summary — 客户自助生成
// 有健康顾问：生成待审核草稿（复用医护端同款生成逻辑，进入 getAiTodos 审核队列）
// 无健康顾问：免审核直接生效
router.post('/ai-health-summary', auth, async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return res.status(404).json({ success: false, message: '用户不存在' });
    if (!await requireAiEntitlement(user, 'aiHealthAnalysis', res)) return;

    // 双审强制前置：有健康顾问的客户，必须先由家医审核确认所有体检报告才能生成（2026-07-21新增，
    // 此前只在 staff.js 医护端生成入口拦截，客户自助生成这条路完全没走这道校验，是遗漏的漏洞）
    const { checkReportAuditGate } = require('../utils/reportAuditGate');
    const gateMsg = await checkReportAuditGate(req.user._id, { analysisYear: new Date().getFullYear() });
    if (gateMsg) return res.status(403).json({ success: false, code: 'REPORT_AUDIT_PENDING', message: gateMsg });
    const { checkupAnalysisReadiness } = require('../utils/checkupAnalysisReadiness');
    const readiness = await checkupAnalysisReadiness(req.user._id, new Date().getFullYear());
    if (!readiness.ready) return res.status(409).json({
      success: false, code: 'CHECKUP_REPORTS_PENDING', checkupReadiness: readiness,
      message: `本年度体检方案资料未齐（${readiness.completed}/${readiness.total}项），暂不能生成5维分析`,
    });

    // 五维分析已审核后，客户端不能重新生成覆盖。兼容旧版顶层审核字段。
    const existingSummary = user.aiHealthSummary || {};
    const anyReviewed = (existingSummary.doctorApprovedAt || existingSummary.approvedAt);
    if (anyReviewed && existingSummary.source !== 'self_service') {
      return res.status(409).json({ success: false, code: 'ALREADY_REVIEWED', message: '当前分析已由您的健康管理团队审核确认，如需更新请联系您的健康管理师' });
    }

    // 无健康顾问团队的客户，自助生成每年限1次（硬性限制，不论本次结果后续是否被认为无效，均不可当年再生）
    const hasDoctorPre = !!user.assignedFamilyDoctor;
    const curYear = String(new Date().getFullYear());
    if (!hasDoctorPre && existingSummary.byYear?.[curYear]?.source === 'self_service') {
      return res.status(429).json({ success: false, code: 'YEARLY_LIMIT_REACHED', message: '今年已生成过AI健康信息整理结果（每年限1次），如需更新请联系客服' });
    }

    const { sections, failed, validationError } = await generateHealthSummarySections(user, { scope: 'doctor' });
    if (failed) return res.status(validationError ? 422 : 500).json({ success: false, message: validationError || 'AI生成失败，请重试' });
    const latestReadiness = await checkupAnalysisReadiness(req.user._id, new Date().getFullYear());
    if (!latestReadiness.ready) return res.status(409).json({
      success: false, code: 'CHECKUP_REPORTS_PENDING', checkupReadiness: latestReadiness,
      message: '生成期间体检方案资料状态发生变化，请核对后重试',
    });
    const year = String(new Date().getFullYear());
    const existing = user.aiHealthSummary || {};
    const byYear = { ...(existing.byYear || {}) };
    const now = new Date();
    const hasDoctor = !!user.assignedFamilyDoctor;

    let summary;
    if (hasDoctor) {
      // 待审核草稿：不置 approvedAt，走家医审核流程（与医护端生成的结构一致，便于 getAiTodos 捕获）
      byYear[year] = { sections, generatedAt: now, approvedAt: null, approvedBy: null, doctorApprovedAt: null, doctorApprovedBy: null, nutritionApprovedAt: null, nutritionApprovedBy: null };
      summary = { sections, generatedAt: now, approvedAt: null, approvedBy: null, doctorApprovedAt: null, doctorApprovedBy: null, nutritionApprovedAt: null, nutritionApprovedBy: null, byYear, latestYear: year };
    } else {
      // 自助模式免审核：approvedAt 直接置位，source 标记 self_service 供下游（getAiTodos等）识别排除
      byYear[year] = { sections, generatedAt: now, approvedAt: now, approvedBy: null, source: 'self_service' };
      summary = { sections, generatedAt: now, approvedAt: now, approvedBy: null, source: 'self_service', byYear, latestYear: year };
    }

    await User.collection.updateOne(
      { _id: user._id },
      { $set: { aiHealthSummary: summary } }
    );
    res.json({ success: true, data: summary, pendingReview: hasDoctor });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 兼容旧数据：早期版本 aiRiskAssessment 是单个扁平对象，无 byYear（与 staff.js 的 riskByYear 保持同一迁移口径）
function riskByYearUser(raw) {
  if (!raw) return {};
  if (raw.byYear) return raw.byYear;
  if (raw.dimensions || raw.overallLevel) {
    const y = String(raw.generatedAt ? new Date(raw.generatedAt).getFullYear() : new Date().getFullYear());
    return { [y]: raw };
  }
  return {};
}

// GET /api/user/ai-risk-assessment — 查看AI风险评估（有家医时草稿也可见，附带审核状态）
// 医护端审核是按年度写入 aiRiskAssessment.byYear.{year}.approvedAt 的（staff.js），此前这里只读顶层扁平
// 字段，家医审核后用户端仍显示"待审核"，是两端数据结构不一致导致的展示bug。改为取最新年度的记录来判断。
router.get('/ai-risk-assessment', auth, async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select('assignedFamilyDoctor aiRiskAssessment');
    if (!user) return res.status(404).json({ success: false, message: '用户不存在' });
    const hasDoctor = !!user.assignedFamilyDoctor;
    const byYear = riskByYearUser(user.aiRiskAssessment);
    const years = Object.keys(byYear).sort((a, b) => Number(b) - Number(a));
    const latestYear = years[0];
    const data = latestYear ? byYear[latestYear] : {};
    if (hasDoctor && Array.isArray(data.dimensions) && data.dimensions.length && !data.approvedAt) {
      return res.json({ success: true, data, hasDoctor, pendingReview: true, message: '草稿已生成，待健康顾问团队审核' });
    }
    res.json({ success: true, data, hasDoctor });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// POST /api/user/ai-risk-assessment — 客户自助生成
// 有健康顾问：生成待审核草稿；无健康顾问：免审核直接生效
router.post('/ai-risk-assessment', auth, async (req, res) => {
  try {
    const user = await User.findById(req.user._id)
      .select('name gender age chronicDiseases healthProfile labValues lifestyle assignedFamilyDoctor aiRiskAssessment servicePackage serviceExpiry clientBrand');
    if (!user) return res.status(404).json({ success: false, message: '用户不存在' });
    if (!await requireAiEntitlement(user, 'aiRiskAssessment', res)) return;

    // 双审强制前置：有健康顾问的客户，必须先由家医审核确认所有体检报告才能生成
    const { checkReportAuditGate } = require('../utils/reportAuditGate');
    const gateMsg = await checkReportAuditGate(req.user._id);
    if (gateMsg) return res.status(403).json({ success: false, code: 'REPORT_AUDIT_PENDING', message: gateMsg });

    const year = String(new Date().getFullYear());
    const byYear = riskByYearUser(user.aiRiskAssessment);
    const years = Object.keys(byYear).sort((a, b) => Number(b) - Number(a));
    const existingRisk = years.length ? byYear[years[0]] : {};

    // 已由健康顾问团队审核通过的版本，客户端不能再重新生成覆盖。（2026-07-10 金娟反馈①）
    if (existingRisk.approvedAt && existingRisk.source !== 'self_service') {
      return res.status(409).json({ success: false, code: 'ALREADY_REVIEWED', message: '当前健康关注提示已由健康管理团队核对确认，如需更新请联系健康管理师' });
    }

    // 无健康顾问团队的客户，自助生成每年限1次（硬性限制，不论本次结果后续是否被认为无效，均不可当年再生）
    const hasDoctorPre = !!user.assignedFamilyDoctor;
    if (!hasDoctorPre && byYear[year]?.source === 'self_service') {
      return res.status(429).json({ success: false, code: 'YEARLY_LIMIT_REACHED', message: '今年已生成过健康关注提示（每年限1次），如需更新请联系客服' });
    }

    const assessment = await generateRiskAssessment(user);
    const previous = byYear[year];
    assessment.version = Number(previous?.version || 0) + 1;
    assessment.previousVersions = previous
      ? [...(previous.previousVersions || []), require('../utils/aiRiskAssessment').snapshotRiskAssessment(previous)].slice(-10)
      : [];
    const hasDoctor = !!user.assignedFamilyDoctor;
    if (hasDoctor) {
      assessment.approvedAt = null; // 待家医审核
    } else {
      assessment.approvedAt = new Date(); // 自助模式免审核
      assessment.source = 'self_service';
    }

    // 写入 byYear，不再整体覆盖 aiRiskAssessment（此前直接 $set 顶层对象会把医护端已有的其他年度数据连根拔起）
    await User.collection.updateOne(
      { _id: user._id },
      { $set: { [`aiRiskAssessment.byYear.${year}`]: assessment } }
    );
    res.json({ success: true, data: assessment, pendingReview: hasDoctor });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/renewal-request', auth, async (req, res) => {
  try {
    const user = await User.findById(req.user._id).lean();
    if (!user) return res.status(404).json({ success: false, message: '用户不存在' });
    const since = new Date(Date.now() - 10 * 60 * 1000);
    const duplicate = await Message.findOne({ user: user._id, type: 'system', title: '续约服务申请', createdAt: { $gte: since } }).lean();
    if (duplicate) return res.json({ success: true, duplicate: true, message: '续约需求已提交，请勿重复操作' });
    const packageName = req.body.packageName || SERVICE_PACKAGE_LABELS[user.servicePackage] || user.servicePackage || '当前会员服务';
    const content = `会员${user.name || ''}主动申请续约：${packageName}；到期日：${req.body.expiry || user.serviceExpiry || '待确认'}；剩余天数：${req.body.daysLeft ?? '待确认'}。`;
    let staffId = user.assignedHealthManager;
    if (!staffId) staffId = (await Admin.findOne({ role: { $in: ['healthManager', 'superadmin'] }, active: { $ne: false } }).sort({ role: 1 }).lean())?._id;
    if (staffId) await FollowUp.create({ staffId, assignedTo: staffId, patientId: user._id, type: 'other', status: 'planned', theme: '会员续约需求', content, plannedContent: content, date: new Date() });
    await Message.create({ user: user._id, type: 'system', sender: '嘉医汇', title: '续约服务申请', content: staffId ? '续约需求已发送给健管专员，工作人员会尽快与您联系。' : '续约需求已登记，平台将在分配专员后尽快与您联系。', unread: true });
    res.json({ success: true, queued: !staffId, message: staffId ? '续约需求已发送给健管专员' : '续约需求已登记，等待分配专员' });
  } catch (err) {
    res.status(500).json({ success: false, message: '续约需求提交失败，请稍后重试' });
  }
});

module.exports = router;
