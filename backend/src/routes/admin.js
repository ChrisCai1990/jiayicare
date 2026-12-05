const { calcStatus: calcHealthRecordStatus } = require('../utils/healthRecordStatus');
const express = require('express');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const Admin = require('../models/Admin');
const Tenant = require('../models/Tenant');
const { hasTenantChannel } = require('../utils/tenantChannel');
const PlatformAgreement = require('../models/PlatformAgreement');
const { renderAgreement } = require('../utils/platformAgreementText');
const { STANDARD_PLAN, PLAN_KEY, validatePlan, getStandardPlan, tenantTerms, seatUsage, canAddSeat, estimatedMonthlySeatFee } = require('../utils/saasPlan');
const User = require('../models/User');
const LoginSession = require('../models/LoginSession');
const { summarizeSession } = require('../utils/loginOrigin');
const HealthRecord = require('../models/HealthRecord');
const Task = require('../models/Task');
const Message = require('../models/Message');
const Order = require('../models/Order');
const PointsLog = require('../models/PointsLog');
const { refundOrderPoints } = require('../utils/orderPoints');
const Payment = require('../models/Payment');
const Refund = require('../models/Refund');
const wechatPay = require('../utils/wechatPay');
const Fulfillment = require('../models/Fulfillment');
const Service = require('../models/Service');
const Product = require('../models/Product');
const ProductCategory = require('../models/ProductCategory');
const MemberType = require('../models/MemberType');
const Partner = require('../models/Partner');
const PartnerBenefit = require('../models/PartnerBenefit');
const Enterprise = require('../models/Enterprise');
const EnterpriseServiceRecord = require('../models/EnterpriseServiceRecord');
const ServicePackage = require('../models/ServicePackage');
const EnterpriseInsurancePolicy = require('../models/EnterpriseInsurancePolicy');
const InsuranceEnrollment = require('../models/InsuranceEnrollment');
const InsuranceServiceCase = require('../models/InsuranceServiceCase');
const { summarizeInsuranceOperations } = require('../utils/insuranceOperations');
const PlanTemplate = require('../models/PlanTemplate');
const { ensureAiCaseReviewTemplates } = require('../utils/aiCaseReviewTemplates');
const CheckupPlan = require('../models/CheckupPlan');
const AnnualPlan = require('../models/AnnualPlan');
const AnnualPlanTemplate = require('../models/AnnualPlanTemplate');
const { DynamicQuestionnaire, QuestionnaireResponse } = require('../models/DynamicQuestionnaire');
const UserChangeLog = require('../models/UserChangeLog');
const MedicalReport = require('../models/MedicalReport');
const SystemConfig  = require('../models/SystemConfig');
const { DEFAULT_CONFIG: DEFAULT_HEALTH_ASSISTANT, normalizeConfig: normalizeHealthAssistant } = require('../utils/healthAssistantConfig');
const FollowUpPlan  = require('../models/FollowUpPlan');
const Commission    = require('../models/Commission');
const PushRecord    = require('../models/PushRecord');
const FollowUp      = require('../models/FollowUp');
const adminAuth = require('../middleware/adminAuth');
const { entryCode } = require('../utils/wechatMiniProgramCode');
const router = express.Router();

const agreementPrices = { platformMonthlyYuan: 1000, aiServiceRatePercent: 10, setupYuan: 0 };
function agreementAllowed(req) {
  return req.admin.role === 'platformSuper' || req.admin.role === 'superadmin';
}
async function agreementTenant(req) {
  const id = req.admin.role === 'platformSuper' ? req.params.tenantId : req.admin.tenantId;
  if (!mongoose.isValidObjectId(id)) return null;
  const tenant = await Tenant.findById(id).lean();
  if (!tenant || tenant.status !== 'active') return null;
  if (req.admin.role !== 'platformSuper' && String(req.admin.tenantId) !== String(tenant._id)) return null;
  return tenant;
}
function agreementResponse(res, item) {
  const data = item.toObject ? item.toObject() : { ...item };
  if (data.signedPdf) delete data.signedPdf.path;
  return res.json({ success: true, data });
}
function agreementApproval(req, hash) {
  return { adminId: req.admin._id, name: req.admin.name, at: new Date(), ip: req.ip,
    userAgent: String(req.headers['user-agent'] || '').slice(0, 300), documentHash: hash };
}

// 协议只对平台超管与所属机构超管可见。拟签价仅作提案，不自动生成应收账款。
router.get('/agreements/:tenantId', adminAuth, async (req, res) => {
  if (!agreementAllowed(req)) return res.status(403).json({ success: false, message: '仅双方超级管理员可查看协议' });
  const tenant = await agreementTenant(req);
  if (!tenant) return res.status(404).json({ success: false, message: '机构不存在或无权访问' });
  const item = await PlatformAgreement.findOne({ tenantId: tenant._id }).sort({ version: -1 });
  if (item) return agreementResponse(res, item);
  const document = renderAgreement(tenant.code === 'jiayihui' ? '杭州嘉医汇健康管理有限公司' : tenant.name, agreementPrices);
  return agreementResponse(res, { tenantId: tenant._id, tenantName: tenant.name, status: 'proposal',
    version: 0, prices: agreementPrices, document,
    documentHash: crypto.createHash('sha256').update(document).digest('hex') });
});

// 标准套餐公开给双方管理员核对；嘉医汇等存量机构仍以自己的签署协议为准。
router.get('/saas-plan', adminAuth, async (req, res) => {
  if (!agreementAllowed(req)) return res.status(403).json({ success: false, message: '仅超级管理员可查看套餐' });
  const standardPlan = await getStandardPlan();
  const tenantId = req.admin.role === 'platformSuper' ? req.query.tenantId : req.admin.tenantId;
  if (!tenantId) return res.json({ success: true, data: { standard: standardPlan, tenant: null } });
  if (!mongoose.isValidObjectId(tenantId)) return res.status(400).json({ success: false, message: '机构 ID 无效' });
  const tenant = await Tenant.findById(tenantId).select('name code status legalName serviceScope serviceScopeNote commercialPlan commercialTerms extraStaffSeats extraAdminSeats').lean();
  if (!tenant || (req.admin.role !== 'platformSuper' && String(tenant._id) !== String(req.admin.tenantId))) return res.sendStatus(404);
  const usage = await seatUsage(tenant._id);
  const accounts = await Admin.find({ tenantId: tenant._id, role: { $in: ['superadmin', 'finance'] } })
    .select('username name role staffStatus createdAt').sort({ createdAt: -1 }).lean();
  const standard = tenant.commercialPlan === 'standard';
  const terms = standard ? tenantTerms(tenant) : null;
  return res.json({ success: true, data: { standard: standardPlan,
    tenant: { ...tenant, legalName: tenant.legalName || (tenant.code === 'jiayihui' ? '杭州嘉医汇健康管理有限公司' : ''),
      serviceScope: tenant.serviceScope || (tenant.code === 'jiayihui' ? ['admin', 'staff', 'customer'] : []),
      serviceProfileSaved: Array.isArray(tenant.serviceScope), usage, accounts, terms, staffLimit: standard ? terms.includedStaffSeats + (tenant.extraStaffSeats || 0) : null,
      adminLimit: standard ? terms.includedAdminSeats + (tenant.extraAdminSeats || 0) : null,
      estimatedMonthlySeatFeeYuan: standard ? estimatedMonthlySeatFee(usage, terms) : null } } });
});

router.put('/saas-plan/standard', adminAuth, requirePlatformSuper, async (req, res) => {
  let plan;
  try { plan = validatePlan(req.body?.plan); }
  catch (error) { return res.status(400).json({ success: false, message: error.message }); }
  const current = await SystemConfig.findOne({ key: PLAN_KEY });
  const revision = Number(current?.value?.revision || 0);
  if (Number(req.body?.revision) !== revision) return res.status(409).json({ success: false, message: '模板已被其他管理员修改，请刷新重试' });
  const before = current?.value ? { ...current.value } : { ...STANDARD_PLAN };
  const next = { ...plan, revision: revision + 1 };
  if (current) { current.value = next; current.markModified('value'); await current.save(); }
  else await SystemConfig.create({ key: PLAN_KEY, label: '新机构标准套餐模板', value: next });
  await mongoose.connection.db.collection('platform_access_audits').insertOne({ actorId: req.admin._id,
    action: 'change_standard_saas_plan', before, after: next, at: new Date(), ip: req.ip });
  res.json({ success: true, data: next });
});

router.post('/agreements/:tenantId/publish', adminAuth, async (req, res) => {
  if (req.admin.role !== 'platformSuper') return res.status(403).json({ success: false, message: '仅平台超管可提交协议版本' });
  const tenant = await agreementTenant(req);
  if (!tenant) return res.status(404).json({ success: false, message: '机构不存在' });
  if (tenant.code !== 'jiayihui') return res.status(400).json({ success: false, message: '其他机构须先核验营业执照全称和签约主体' });
  const previous = await PlatformAgreement.findOne({ tenantId: tenant._id }).sort({ version: -1 });
  if (previous && previous.status !== 'review') return res.status(409).json({ success: false, message: '当前协议已确认或生效，变更费用须另走补充协议流程' });
  const prices = Object.fromEntries(Object.keys(agreementPrices).map(key => [key, Number(req.body?.prices?.[key])]));
  if (Object.values(prices).some(value => !Number.isFinite(value) || value < 0 || value > 1000000) || prices.aiServiceRatePercent > 100) {
    return res.status(400).json({ success: false, message: '收费参数不合法' });
  }
  const document = renderAgreement(tenant.code === 'jiayihui' ? '杭州嘉医汇健康管理有限公司' : tenant.name, prices);
  const documentHash = crypto.createHash('sha256').update(document).digest('hex');
  const item = await PlatformAgreement.create({ tenantId: tenant._id, version: (previous?.version || 0) + 1,
    document, documentHash, prices });
  return agreementResponse(res, item);
});

router.post('/agreements/:tenantId/confirm', adminAuth, async (req, res) => {
  if (!agreementAllowed(req)) return res.status(403).json({ success: false, message: '无权确认协议' });
  const tenant = await agreementTenant(req);
  if (!tenant) return res.status(404).json({ success: false, message: '机构不存在或无权访问' });
  const item = await PlatformAgreement.findOne({ tenantId: tenant._id }).sort({ version: -1 });
  if (!item || !['review', 'confirmed'].includes(item.status)) return res.status(409).json({ success: false, message: '没有待确认协议' });
  if (req.body?.documentHash !== item.documentHash) return res.status(409).json({ success: false, message: '协议版本已变化，请刷新后重读' });
  const admin = await Admin.findById(req.admin._id);
  if (!req.body?.password || !await admin.comparePassword(req.body.password)) return res.status(403).json({ success: false, message: '密码验证失败' });
  const side = req.admin.role === 'platformSuper' ? 'platformApproval' : 'tenantApproval';
  if (item[side]?.at) return res.status(409).json({ success: false, message: '本方已确认' });
  item[side] = agreementApproval(req, item.documentHash);
  if (item.platformApproval?.at && item.tenantApproval?.at) item.status = 'confirmed';
  await item.save();
  return agreementResponse(res, item);
});

const signedAgreementUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, file.mimetype === 'application/pdf') });
router.post('/agreements/:tenantId/signed-pdf', adminAuth, signedAgreementUpload.single('file'), async (req, res) => {
  if (req.admin.role !== 'platformSuper') return res.status(403).json({ success: false, message: '仅平台超管可归档双方签章 PDF' });
  const tenant = await agreementTenant(req);
  if (!tenant) return res.status(404).json({ success: false, message: '机构不存在' });
  const item = await PlatformAgreement.findOne({ tenantId: tenant._id }).sort({ version: -1 });
  if (!item || item.status !== 'confirmed' || !req.file?.buffer?.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
    return res.status(400).json({ success: false, message: '须双方先确认并上传有效 PDF' });
  }
  const privateDir = path.resolve(UPLOADS_DIR, '..', 'private-agreements');
  fs.mkdirSync(privateDir, { recursive: true });
  const filePath = path.join(privateDir, `${item._id}-${crypto.randomBytes(12).toString('hex')}.pdf`);
  fs.writeFileSync(filePath, req.file.buffer, { flag: 'wx' });
  if (item.signedPdf?.path) fs.rmSync(item.signedPdf.path, { force: true });
  item.signedPdf = { path: filePath, hash: crypto.createHash('sha256').update(req.file.buffer).digest('hex'),
    uploadedAt: new Date(), uploadedBy: req.admin._id };
  item.signedPdfTenantVerified = undefined;
  await item.save();
  return agreementResponse(res, item);
});

router.get('/agreements/:tenantId/signed-pdf', adminAuth, async (req, res) => {
  if (!agreementAllowed(req)) return res.sendStatus(403);
  const tenant = await agreementTenant(req);
  if (!tenant) return res.sendStatus(404);
  const item = await PlatformAgreement.findOne({ tenantId: tenant._id }).sort({ version: -1 });
  if (!item?.signedPdf?.path || !fs.existsSync(item.signedPdf.path)) return res.sendStatus(404);
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'inline; filename="signed-agreement.pdf"', 'Cache-Control': 'no-store' });
  return res.sendFile(item.signedPdf.path);
});

router.post('/agreements/:tenantId/verify-signed-pdf', adminAuth, async (req, res) => {
  if (req.admin.role !== 'superadmin') return res.status(403).json({ success: false, message: '仅机构超管可核验签章文件' });
  const tenant = await agreementTenant(req);
  if (!tenant) return res.sendStatus(404);
  const item = await PlatformAgreement.findOne({ tenantId: tenant._id }).sort({ version: -1 });
  if (!item || item.status !== 'confirmed' || !item.signedPdf?.hash || req.body?.pdfHash !== item.signedPdf.hash) {
    return res.status(409).json({ success: false, message: '签章文件不存在或已变化' });
  }
  const admin = await Admin.findById(req.admin._id);
  if (!req.body?.password || !await admin.comparePassword(req.body.password)) return res.status(403).json({ success: false, message: '密码验证失败' });
  item.signedPdfTenantVerified = agreementApproval(req, item.documentHash);
  item.signedPdfTenantVerified.pdfHash = item.signedPdf.hash;
  item.status = 'effective';
  item.effectiveAt = new Date();
  await item.save();
  return agreementResponse(res, item);
});

// ── 图片上传（multer） ───────────────────────────────────────────
const UPLOADS_DIR = process.env.UPLOADS_DIR || path.join(__dirname, '../../../uploads');
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOADS_DIR,
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase() || '.jpg';
      cb(null, `${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`);
    },
  }),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    // 图片全类型 + PDF，覆盖产品图、素材及各类附件
    if (/^image\//.test(file.mimetype) || file.mimetype === 'application/pdf') cb(null, true);
    else cb(new Error('仅支持图片（JPG/PNG/HEIC 等）或 PDF 文件'));
  },
});

// 仅管理员可生成渠道专属小程序码。码只携带固定来源，不含客户身份或健康资料。
router.get('/mini-program/entry-codes/:source', adminAuth, async (req, res) => {
  if (req.admin.role !== 'superadmin') return res.status(403).json({ success: false, message: '仅超级管理员可生成小程序码' });
  try {
    const result = await entryCode(req.params.source);
    res.set({
      'Content-Type': 'image/png',
      'Content-Disposition': `attachment; filename="jiaycare-${result.source}.png"`,
      'Cache-Control': 'no-store',
      'X-Jiaycare-Entry-Source': encodeURIComponent(result.label),
    });
    res.send(result.image);
  } catch (error) {
    const message = error.message || '生成小程序码失败';
    res.status(/不支持|仅超级管理员/.test(message) ? 400 : 502).json({ success: false, message });
  }
});

// ── 显式初始化管理员账号（仅创建，不在启动时重置密码） ──────────
async function createAdminIfMissing(account, password) {
  const exists = await Admin.exists({ username: account.username });
  if (exists) return false;
  await Admin.create({ ...account, password });
  console.log(`✅ 已创建管理员账号: ${account.username}`);
  return true;
}

async function bootstrapAdmins() {
  const superadmin = await Admin.exists({ username: 'superadmin' });
  if (!superadmin) {
    const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;
    if (password) {
      await createAdminIfMissing(
        { username: 'superadmin', name: '超级管理员', role: 'superadmin', title: '' },
        password
      );
    } else {
      console.warn('⚠️ superadmin 不存在；请设置 BOOTSTRAP_ADMIN_PASSWORD 后重启一次');
    }
  }

  const platform = await Admin.findOne({ username: 'platform' });
  if (!platform && process.env.PLATFORM_ADMIN_PASSWORD) {
    await createAdminIfMissing(
      { username: 'platform', name: '平台超管', role: 'platformSuper', title: '平台运营' },
      process.env.PLATFORM_ADMIN_PASSWORD
    );
  } else if (platform && platform.role !== 'platformSuper') {
    platform.role = 'platformSuper';
    await platform.save();
  }

  if (process.env.SEED_DEMO_ACCOUNTS !== 'true') return;
  const demoPassword = process.env.DEMO_ACCOUNT_PASSWORD;
  if (!demoPassword) {
    console.warn('⚠️ 已启用演示账号，但未设置 DEMO_ACCOUNT_PASSWORD；跳过创建');
    return;
  }

  const testAccounts = [
    { username: 'jy_super', name: '超管测试', role: 'superadmin', title: '超级管理员' },
    { username: 'jy_hm', name: '测试健管', role: 'healthManager', title: '健康管理师' },
    { username: 'jy_fd', name: '测试家医', role: 'familyDoctor', title: '全科医生' },
    { username: 'jy_ns', name: '测试营养', role: 'nutritionist', title: '注册营养师' },
    { username: 'jy_ma', name: '测试就医', role: 'medicalAssistant', title: '就医专员' },
    { username: 'jy_hp', name: '测试规划', role: 'healthPlanner', title: '健康规划师' },
    { username: 'jy_tcm', name: '测试中医', role: 'tcmDoctor', title: '中医师' },
    { username: 'jy_rb', name: '测试复健', role: 'rehabSpecialist', title: '运动复健师' },
  ];
  for (const account of testAccounts) {
    await createAdminIfMissing(account, demoPassword);
  }
}
bootstrapAdmins().catch((error) => console.error('管理员初始化失败:', error));

// ── POST /api/admin/login ─────────────────────────────────────────
router.post('/login', async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ success: false, message: '用户名和密码不能为空' });
  }
  const admin = await Admin.findOne({ username });
  if (!admin || !(await admin.comparePassword(password))) {
    return res.status(401).json({ success: false, message: '用户名或密码错误' });
  }
  if (admin.staffStatus === 'inactive') return res.status(403).json({ success: false, message: '账号已停用' });
  // 企业HR账号仅可通过 /api/enterprise-hr/login 独立入口登录，不允许进入超管/医护后台
  if (admin.role === 'enterprise_hr') {
    return res.status(403).json({ success: false, message: '企业HR账号请使用企业客户专属登录入口' });
  }
  const tenant = admin.tenantId ? await Tenant.findById(admin.tenantId).select('name logo themeColor status code serviceScope').lean() : null;
  if (admin.tenantId && (!tenant || !['active', 'setup'].includes(tenant.status))) {
    return res.status(403).json({ success: false, message: '所属机构已停用或不存在' });
  }
  if (admin.tenantId && !hasTenantChannel(tenant, 'admin')) {
    return res.status(403).json({ success: false, message: '本机构尚未开通管理后台' });
  }
  const token = jwt.sign(
    { id: admin._id, type: 'admin', role: admin.role },
    process.env.JWT_SECRET,
    { expiresIn: '7d' }
  );
  res.json({
    success: true,
    data: {
      token,
      admin: { _id: admin._id, name: admin.name, role: admin.role, title: admin.title, tenantId: admin.tenantId || null, tenantCode: tenant?.code || '', tenantName: tenant?.name || (admin.role === 'platformSuper' ? '嘉静佑辰' : '嘉医汇'), tenantLogo: tenant?.logo || '', tenantStatus: tenant?.status || '', mustChangePassword: !!admin.mustChangePassword },
    },
  });
});

router.put('/me/password', adminAuth, async (req, res) => {
  const { oldPassword, newPassword } = req.body || {};
  if (typeof oldPassword !== 'string' || typeof newPassword !== 'string' || newPassword.length < 10 || newPassword.length > 128 || oldPassword === newPassword) {
    return res.status(400).json({ success: false, message: '请输入当前密码及10至128位的新密码，且新密码不能与当前密码相同' });
  }
  const admin = await Admin.findById(req.admin._id);
  if (!admin || !(await admin.comparePassword(oldPassword))) return res.status(400).json({ success: false, message: '当前密码不正确' });
  admin.password = newPassword;
  admin.mustChangePassword = false;
  await admin.save();
  res.json({ success: true, message: '密码已修改' });
});

// ── GET /api/admin/dashboard ──────────────────────────────────────
router.get('/dashboard', adminAuth, async (req, res) => {
  const activeUserFilter = { isDeleted: { $ne: true } };
  const [totalPatients, pendingOrders, unreadMessages, recentPatients] = await Promise.all([
    User.countDocuments(activeUserFilter),
    Order.countDocuments({ status: 'pending' }),
    Message.countDocuments({ type: 'user', unread: true }), // 用户发出的未读留言
    User.find(activeUserFilter).sort({ createdAt: -1 }).limit(5).select('name phone servicePackage healthScore createdAt'),
  ]);

  // 近7天新增会员
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const newPatients = await User.countDocuments({ ...activeUserFilter, createdAt: { $gt: sevenDaysAgo } });

  res.json({
    success: true,
    data: { totalPatients, pendingOrders, unreadMessages, newPatients, recentPatients },
  });
});

// ── GET /api/admin/patients ───────────────────────────────────────
router.get('/patients', adminAuth, async (req, res) => {
  const { q = '', page = 1, limit = 20, hasService, deleted = 'active' } = req.query;
  const filter = deleted === 'only' && req.admin.role === 'superadmin'
    ? { isDeleted: true }
    : { isDeleted: { $ne: true } };
  if (q) {
    filter.$or = [
      { name: { $regex: q, $options: 'i' } },
      { phone: { $regex: q, $options: 'i' } },
    ];
  }
  if (hasService === 'true')  filter.servicePackage = { $ne: '' };
  if (hasService === 'false') filter.servicePackage = { $in: ['', null] };
  if (req.query.stage === 'active') filter.onboardingCompleted = true;
  if (req.query.stage === 'pending') filter.onboardingCompleted = { $ne: true };
  if (req.query.channel === 'invite') filter.invitedBy = { $ne: null };
  if (['微信搜索', '扫码或识别二维码', '好友分享', '群聊分享'].includes(req.query.channel)) {
    filter.firstLoginChannel = { $regex: '^' + req.query.channel + '(?: · |$)' };
  }

  const skip = (parseInt(page) - 1) * parseInt(limit);
  const [patients, total] = await Promise.all([
    User.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(parseInt(limit))
      .select('name phone age gender healthScore servicePackage serviceExpiry onboardingCompleted loginCount firstLoginChannel source invitedBy lastLoginAt createdAt isDeleted deletedAt deleteReason recentBrowseVisits').slice('recentBrowseVisits', 1),
    User.countDocuments(filter),
  ]);

  res.json({ success: true, data: patients, total, page: parseInt(page), limit: parseInt(limit) });
});

// 管理端集中导入客户的历史健康数据。身份证为唯一自动归属依据，姓名二次校验。
router.post('/patients/:id/health-records/import', adminAuth, async (req, res) => {
  try {
    const user = await User.findOne({ _id: req.params.id, isDeleted: { $ne: true } }).select('name idNumber idType tenantId').lean();
    if (!user) return res.status(404).json({ success: false, message: '客户不存在' });
    if (user.idType === 'passport' || !user.idNumber) {
      return res.status(400).json({ success: false, message: '该客户未登记身份证号码，不能自动归属批量数据' });
    }
    const rows = Array.isArray(req.body.rows) ? req.body.rows.slice(0, 1000) : [];
    if (!rows.length) return res.status(400).json({ success: false, message: '没有可导入的数据' });
    if (req.body.rows.length > 1000) return res.status(400).json({ success: false, message: '单次最多导入1000条' });

    const normalizeId = value => String(value || '').replace(/\s+/g, '').toUpperCase();
    const normalizeName = value => String(value || '').replace(/\s+/g, '');
    const expectedId = normalizeId(user.idNumber);
    const expectedName = normalizeName(user.name);
    const typeAliases = {
      '血压': 'bloodPressure', bloodPressure: 'bloodPressure',
      '血糖': 'bloodSugar', bloodSugar: 'bloodSugar',
      '心率': 'heartRate', heartRate: 'heartRate',
      '脉搏': 'heartRate',
      '体重': 'weight', weight: 'weight',
      '身高': 'height', height: 'height',
      'BMI': 'bmi', bmi: 'bmi',
      '体温': 'temperature', temperature: 'temperature',
      '呼吸': 'respiratoryRate', respiratoryRate: 'respiratoryRate',
      '血氧饱和度': 'oxygenSaturation', '氧饱和度': 'oxygenSaturation', oxygenSaturation: 'oxygenSaturation',
      '疼痛评分': 'painScore', painScore: 'painScore',
      '左眼视力': 'leftVision', leftVision: 'leftVision',
      '右眼视力': 'rightVision', rightVision: 'rightVision',
      '眼轴': 'axialLength', axialLength: 'axialLength',
      '腰围': 'waistCircumference', waistCircumference: 'waistCircumference',
      '臀围': 'hipCircumference', hipCircumference: 'hipCircumference',
      '腰臀比': 'waistHipRatio', waistHipRatio: 'waistHipRatio',
      '睡眠': 'sleep', sleep: 'sleep',
      '情绪': 'mood', mood: 'mood',
    };
    const metaMap = {
      bloodPressure: { category: 'vitals', label: '血压', unit: 'mmHg' },
      bloodSugar: { category: 'vitals', label: '血糖', unit: 'mmol/L' },
      heartRate: { category: 'vitals', label: '心率', unit: '次/分' },
      weight: { category: 'metabolism', label: '体重', unit: 'kg' },
      height: { category: 'metabolism', label: '身高', unit: 'cm' },
      bmi: { category: 'metabolism', label: 'BMI', unit: '' },
      temperature: { category: 'vitals', label: '体温', unit: '℃' },
      respiratoryRate: { category: 'vitals', label: '呼吸', unit: '次/分' },
      oxygenSaturation: { category: 'vitals', label: '血氧饱和度', unit: '%' },
      painScore: { category: 'vitals', label: '疼痛评分', unit: '分' },
      leftVision: { category: 'vitals', label: '左眼视力', unit: '' },
      rightVision: { category: 'vitals', label: '右眼视力', unit: '' },
      axialLength: { category: 'vitals', label: '眼轴', unit: 'mm' },
      waistCircumference: { category: 'metabolism', label: '腰围', unit: 'cm' },
      hipCircumference: { category: 'metabolism', label: '臀围', unit: 'cm' },
      waistHipRatio: { category: 'metabolism', label: '腰臀比', unit: '' },
      sleep: { category: 'lifestyle', label: '睡眠', unit: '小时' },
      mood: { category: 'lifestyle', label: '情绪', unit: '分' },
    };
    const checked = [];
    const seen = new Set();
    for (let index = 0; index < rows.length; index += 1) {
      const source = rows[index] || {};
      const type = typeAliases[String(source.type || '').trim()];
      const rawRecordedAt = String(source.recordedAt || '').trim();
      // 模板中的无时区时间按中国标准时间解释，避免服务器使用 UTC 后整体偏移 8 小时。
      const recordedAt = new Date(/^[0-9]{4}-[0-9]{2}-[0-9]{2}(?:[ T][0-9]{1,2}:[0-9]{2}(?::[0-9]{2})?)?$/.test(rawRecordedAt)
        ? `${rawRecordedAt.replace(' ', 'T')}${rawRecordedAt.length === 10 ? 'T12:00:00' : ''}+08:00`
        : rawRecordedAt);
      const sys = Number(source.systolic);
      const dia = Number(source.diastolic);
      const value = type === 'bloodPressure' ? `${sys}/${dia}` : String(source.value ?? '').trim();
      let error = '';
      if (normalizeId(source.idNumber) !== expectedId) error = '身份证号码与当前客户不一致';
      else if (normalizeName(source.name) !== expectedName) error = '姓名与当前客户档案不一致';
      else if (!type || !metaMap[type]) error = '数据类型不支持';
      else if (Number.isNaN(recordedAt.getTime())) error = '测量时间格式错误';
      else if (recordedAt > new Date()) error = '测量时间不能晚于当前时间';
      else if (type === 'bloodPressure' && (!(sys > 0) || !(dia > 0))) error = '血压必须填写有效的收缩压和舒张压';
      else if (type !== 'bloodPressure' && (value === '' || !Number.isFinite(Number(value)))) error = '数值必须是有效数字';
      const extra = type === 'bloodPressure' ? { sys, dia } : {};
      let duplicate = false;
      if (!error) {
        const start = new Date(recordedAt.getTime() - 1000);
        const end = new Date(recordedAt.getTime() + 1000);
        duplicate = seen.has(`${type}|${recordedAt.getTime()}|${value}`) || !!(await HealthRecord.exists({ user: user._id, type, recordedAt: { $gte: start, $lte: end }, value }));
      }
      if (!error && !duplicate) seen.add(`${type}|${recordedAt.getTime()}|${value}`);
      checked.push({ rowNumber: Number(source.sourceRowNumber) || index + 2, status: error ? 'error' : duplicate ? 'duplicate' : 'ready', message: error || (duplicate ? '疑似重复，已跳过' : '可导入'), normalized: error || duplicate ? null : { type, value, extra, recordedAt, note: String(source.note || '').trim(), meta: metaMap[type] } });
    }
    const summary = checked.reduce((acc, row) => { acc[row.status] += 1; return acc; }, { ready: 0, duplicate: 0, error: 0 });
    if (req.body.preview !== false) return res.json({ success: true, data: { summary, rows: checked.map(({ normalized, ...row }) => row) } });

    const ready = checked.filter(row => row.status === 'ready');
    if (!ready.length) return res.status(400).json({ success: false, message: '没有可导入的数据', data: { summary } });
    const batchId = `health_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const recentThreshold = Date.now() - 7 * 86400000;
    const docs = ready.map(({ normalized }) => {
      const status = calcHealthRecordStatus(normalized.type, normalized.value, normalized.extra);
      return {
        user: user._id, tenantId: user.tenantId || req.admin.tenantId || null,
        category: normalized.meta.category, type: normalized.type, label: normalized.meta.label,
        unit: normalized.meta.unit, value: normalized.value, extra: normalized.extra, note: normalized.note,
        recordedAt: normalized.recordedAt, status,
        aiAlertStatus: normalized.type === 'bloodPressure' && status === 'danger' && normalized.recordedAt.getTime() >= recentThreshold ? 'pending' : null,
        recordedBy: { source: 'staff', staffId: req.admin._id, staffName: req.admin.name || req.admin.username || '', staffRole: req.admin.role || '' },
        importBatchId: batchId, importFileName: String(req.body.fileName || '').slice(0, 180),
      };
    });
    const inserted = await HealthRecord.insertMany(docs);
    const recentForReview = inserted.filter(record =>
      ['bloodPressure', 'bloodSugar'].includes(record.type)
      && record.recordedAt?.getTime() >= recentThreshold);
    await Promise.all(recentForReview.map(record => require('../utils/healthRiskEvents').syncRecordRisk(record)
      .catch(error => console.error('[health-risk] imported record sync failed', record._id, error))));
    res.json({ success: true, data: { summary, imported: docs.length, batchId } });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

// ── GET /api/admin/patients/:id ───────────────────────────────────
router.get('/patients/:id', adminAuth, async (req, res) => {
  const userId = req.params.id;
  const [user, invitedUsers, records, tasks, messages, orders, firstSession, recentSession, lastQuestionnaire, lastUserMessage] = await Promise.all([
    User.findById(userId).select('-password +recentBrowseVisits +firstLoginDeviceModel').populate('invitedBy', 'name phone'),
    User.find({ invitedBy: userId, isDeleted: { $ne: true } }).select('name phone invitedAt').sort({ invitedAt: -1 }).lean(),
    HealthRecord.find({ user: userId }).sort({ recordedAt: -1 }).limit(20),
    Task.find({ user: userId }).sort({ createdAt: -1 }).limit(20),
    Message.find({ user: userId }).sort({ createdAt: -1 }).limit(30),
    Order.find({ user: userId }).sort({ createdAt: -1 }).limit(10),
    LoginSession.findOne({ user: userId }).sort({ loginAt: 1, _id: 1 }).select('method loginAt device.loginOrigin device.model userAgent ip').lean(),
    LoginSession.findOne({ user: userId }).sort({ loginAt: -1, _id: -1 }).select('method loginAt device.loginOrigin userAgent').lean(),
    QuestionnaireResponse.findOne({ user: userId, proxyEntry: null, $or: [{ submittedBy: null }, { submittedBy: userId }] }).sort({ submittedAt: -1 }).select('submittedAt').lean(),
    Message.findOne({ user: userId, type: 'user' }).sort({ createdAt: -1 }).select('createdAt').lean(),
  ]);
  if (!user) return res.status(404).json({ success: false, message: '会员不存在' });

  // 最新各类指标
  const latestVitals = {};
  for (const type of ['bloodPressure', 'bloodSugar', 'heartRate', 'weight', 'sleep']) {
    latestVitals[type] = records.find(r => r.type === type) || null;
  }

  res.json({ success: true, data: { user, invitedUsers, latestVitals, records, tasks, messages, orders, firstLogin: summarizeSession(firstSession, true), recentLogin: summarizeSession(recentSession, false), questionnaireAt: lastQuestionnaire?.submittedAt, userMessageAt: lastUserMessage?.createdAt } });
});

async function getPatientDeleteImpact(userId) {
  const [healthRecords, tasks, messages, orders, reports, followUpPlans, commissions] = await Promise.all([
    HealthRecord.countDocuments({ user: userId }),
    Task.countDocuments({ user: userId }),
    Message.countDocuments({ user: userId }),
    Order.countDocuments({ user: userId }),
    MedicalReport.countDocuments({ user: userId }),
    FollowUpPlan.countDocuments({ patientId: userId }),
    Commission.countDocuments({ patientId: userId }),
  ]);
  const counts = { healthRecords, tasks, messages, orders, reports, followUpPlans, commissions };
  return { counts, total: Object.values(counts).reduce((sum, n) => sum + n, 0) };
}

// 删除前预检：只允许超级管理员查看，前端据此展示数据影响而不是直接弹一句“确定吗”。
router.get('/patients/:id/delete-impact', adminAuth, async (req, res) => {
  if (req.admin.role !== 'superadmin') return res.status(403).json({ success: false, message: '仅超级管理员可删除会员' });
  const user = await User.findById(req.params.id).select('name phone isDeleted deletedAt deleteReason');
  if (!user) return res.status(404).json({ success: false, message: '会员不存在' });
  const impact = await getPatientDeleteImpact(user._id);
  res.json({ success: true, data: { user, ...impact } });
});

// 可恢复软删除：不物理清除任何健康/订单/服务数据，避免误删和审计链断裂。
router.delete('/patients/:id', adminAuth, async (req, res) => {
  if (req.admin.role !== 'superadmin') return res.status(403).json({ success: false, message: '仅超级管理员可删除会员' });
  const user = await User.findById(req.params.id).select('name phone isDeleted');
  if (!user) return res.status(404).json({ success: false, message: '会员不存在' });
  if (user.isDeleted) return res.status(409).json({ success: false, message: '该会员已在回收站中' });
  const confirmation = String(req.body.confirmation || '').trim();
  const reason = String(req.body.reason || '').trim();
  if (!confirmation || ![String(user.name || '').trim(), String(user.phone || '').trim()].includes(confirmation)) {
    return res.status(400).json({ success: false, message: '请输入完整会员姓名或手机号进行确认' });
  }
  if (reason.length < 4) return res.status(400).json({ success: false, message: '删除原因至少填写4个字' });
  const impact = await getPatientDeleteImpact(user._id);
  await User.findByIdAndUpdate(user._id, {
    $set: { isDeleted: true, archivedPhone: user.phone || '', deletedAt: new Date(), deletedBy: req.admin._id, deletedByName: req.admin.name || req.admin.username || '', deleteReason: reason },
    $unset: { phone: 1, contactPhone: 1 },
    $push: { deletionAudit: { action: 'delete', admin: req.admin._id, adminName: req.admin.name || req.admin.username || '', reason, at: new Date() } },
  });
  res.json({ success: true, message: '会员已移入回收站，关联业务数据均已保留', data: impact });
});

router.patch('/patients/:id/restore', adminAuth, async (req, res) => {
  if (req.admin.role !== 'superadmin') return res.status(403).json({ success: false, message: '仅超级管理员可恢复会员' });
  const deletedUser = await User.findOne({ _id: req.params.id, isDeleted: true }).select('archivedPhone phone');
  if (!deletedUser) return res.status(404).json({ success: false, message: '回收站中不存在该会员' });
  const restorePhone = deletedUser.archivedPhone || deletedUser.phone || '';
  if (restorePhone) {
    const occupied = await User.exists({ _id: { $ne: deletedUser._id }, phone: restorePhone, isDeleted: { $ne: true } });
    if (occupied) return res.status(409).json({ success: false, message: '原手机号已用于其他有效档案，不能直接恢复；请先处理手机号归属' });
  }
  const user = await User.findOneAndUpdate(
    { _id: req.params.id, isDeleted: true },
    {
      $set: { isDeleted: false, ...(restorePhone ? { phone: restorePhone, contactPhone: restorePhone } : {}), deletedAt: null, deletedBy: null, deletedByName: '', deleteReason: '' },
      $push: { deletionAudit: { action: 'restore', admin: req.admin._id, adminName: req.admin.name || req.admin.username || '', at: new Date() } },
    },
    { new: true },
  ).select('name phone');
  if (!user) return res.status(404).json({ success: false, message: '回收站中不存在该会员' });
  res.json({ success: true, message: '会员已恢复', data: user });
});

// ── POST /api/admin/patients/:id/message ─────────────────────────
// 以医生/健管师身份向会员发送消息
router.post('/patients/:id/message', adminAuth, async (req, res) => {
  const { title, content } = req.body;
  if (!content?.trim()) {
    return res.status(400).json({ success: false, message: '消息内容不能为空' });
  }
  const user = await User.findById(req.params.id);
  if (!user) return res.status(404).json({ success: false, message: '会员不存在' });

  const msgType = req.admin.role === 'manager' ? 'manager' : 'doctor';
  const msg = await Message.create({
    user:    req.params.id,
    type:    msgType,
    sender:  `${req.admin.name}（${req.admin.title || (msgType === 'doctor' ? '医生' : '健管师')}）`,
    title:   title || `来自${req.admin.name}的消息`,
    content: content.trim(),
    unread:  true,
  });

  res.json({ success: true, data: msg, message: '消息已发送' });
});

// ── POST /api/admin/patients/:id/task ────────────────────────────
// 为会员创建任务
router.post('/patients/:id/task', adminAuth, async (req, res) => {
  const { title, category = 'followup', description = '', priority = 2 } = req.body;
  if (!title?.trim()) {
    return res.status(400).json({ success: false, message: '任务标题不能为空' });
  }
  const user = await User.findById(req.params.id);
  if (!user) return res.status(404).json({ success: false, message: '会员不存在' });

  const task = await Task.create({
    user:     req.params.id,
    title:    title.trim(),
    category,
    description,
    priority: parseInt(priority),
    status:   'pending',
    source:   'admin',
  });

  res.json({ success: true, data: task, message: '任务已创建' });
});

// ── GET /api/admin/orders ─────────────────────────────────────────
router.get('/orders', adminAuth, async (req, res) => {
  const { status, page = 1, limit = 20, search } = req.query;
  const filter = {};
  if (status) filter.status = status;
  if (search) filter.serviceName = { $regex: search, $options: 'i' };

  const skip = (parseInt(page) - 1) * parseInt(limit);

  let userIds;
  if (search) {
    const User = require('../models/User');
    const users = await User.find({ $or: [{ name: { $regex: search, $options: 'i' } }, { phone: { $regex: search, $options: 'i' } }] }).select('_id');
    userIds = users.map(u => u._id);
    filter.$or = [{ serviceName: { $regex: search, $options: 'i' } }, { user: { $in: userIds } }];
    delete filter.serviceName;
  }

  const [orders, total] = await Promise.all([
    Order.find(filter)
      .populate('user', 'name phone')
      .populate('paymentId')
      .populate('fulfillmentId')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(parseInt(limit)),
    Order.countDocuments(filter),
  ]);

  res.json({ success: true, data: orders, total, page: parseInt(page) });
});

// ── PATCH /api/admin/orders/:id/status ───────────────────────────
router.patch('/orders/:id/status', adminAuth, async (req, res) => {
  const { status, scheduledAt } = req.body;
  const VALID = ['pending', 'scheduled', 'completed', 'cancelled'];
  if (!VALID.includes(status)) {
    return res.status(400).json({ success: false, message: '状态值无效' });
  }

  const currentOrder = await Order.findById(req.params.id);
  if (!currentOrder) return res.status(404).json({ success: false, message: '订单不存在' });
  if (status === 'cancelled') {
    if (currentOrder.checkoutGroupId) {
      try { return res.json(await require('../utils/groupPaymentActions').cancelGroupPayment(currentOrder)); }
      catch (error) { return res.status(409).json({ success: false, message: error.message }); }
    }
    if (currentOrder.paymentStatus === 'paid' || ['paid', 'fulfilling'].includes(currentOrder.tradeStatus)) {
      return res.status(409).json({ success: false, message: '已支付订单不能直接取消，请先通过微信退款流程原路退款' });
    }
    const confirmedPayment = await Payment.findOne({ ...require('../utils/checkoutAmounts').paymentOrderQuery(currentOrder._id), status: 'succeeded' }).sort({ createdAt: -1 });
    if (confirmedPayment) {
      await require('../utils/orderSettlement').confirmPayment({
        outTradeNo: confirmedPayment.outTradeNo,
        transactionId: confirmedPayment.transactionId,
        paidAt: confirmedPayment.paidAt,
        snapshot: { source: 'admin_cancel_guard', tradeState: 'SUCCESS' },
      });
      return res.status(409).json({ success: false, message: '微信已确认支付成功，不能取消；如不需要服务请发起退款' });
    }
  }
  if (status === 'completed' && (currentOrder.totalUnits || 1) > (currentOrder.usedUnits || 0)) {
    return res.status(400).json({ success: false, message: '多次服务不能直接完成，请逐次核销' });
  }

  const update = { status };
  if (status === 'scheduled' && scheduledAt) update.scheduledAt = new Date(scheduledAt);
  if (status === 'completed') update.completedAt = new Date();

  const order = await Order.findByIdAndUpdate(req.params.id, update, { new: true })
    .populate('user', 'name phone');
  if (!order) return res.status(404).json({ success: false, message: '订单不存在' });

  // 订单被取消：若之前预记过消费积分，退回
  if (status === 'cancelled') {
    await refundOrderPoints(order);
    await FollowUp.updateMany(
      { sourceType: 'order', sourceOrderId: order._id, status: { $nin: ['completed', 'cancelled'] } },
      { $set: { status: 'cancelled', cancelReason: '订单已取消' } },
    );
  }
  const fulfillmentStatus = status === 'scheduled' ? 'booked' : status === 'completed' ? 'completed' : status === 'cancelled' ? 'cancelled' : null;
  if (fulfillmentStatus) {
    const fulfillment = await Fulfillment.findOneAndUpdate(
      { order: order._id },
      { status: fulfillmentStatus, bookingTime: status === 'scheduled' ? (scheduledAt ? new Date(scheduledAt) : new Date()) : undefined, completedAt: status === 'completed' ? new Date() : undefined },
      { new: true },
    );
    if (fulfillment) {
      order.fulfillmentStatus = fulfillment.status;
      order.tradeStatus = status === 'completed' ? 'completed' : status === 'cancelled' ? 'closed' : 'fulfilling';
      await order.save();
      if (status === 'completed' && fulfillment.wechatDeliveryStatus !== 'reported') {
        try { await require('../utils/wechatOrderShipping').reportOrderFulfillment(order, fulfillment); }
        catch (err) {
          fulfillment.wechatDeliveryStatus = 'failed'; await fulfillment.save();
          return res.status(502).json({ success: false, message: `服务已完成，但微信订单履约上报失败：${err.message}`, data: order });
        }
      }
    }
  }

  res.json({ success: true, data: order, message: `订单已更新为：${status}` });
});

// ── PATCH /api/admin/orders/:id/pay — 登记线下实际收款；微信支付以回调为准 ──
router.patch('/orders/:id/pay', adminAuth, async (req, res) => {
  const { paymentMethod, paidAmount } = req.body;
  const VALID_METHODS = ['onsite', 'healthFund'];
  if (!VALID_METHODS.includes(paymentMethod)) {
    return res.status(400).json({ success: false, message: '微信支付订单必须以微信支付回调为准，后台不能手工标记；这里只允许登记线下收款' });
  }
  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ success: false, message: '订单不存在' });
  if (order.paymentId || order.paymentMethod === 'wechat') {
    return res.status(409).json({ success: false, message: '该订单已进入微信支付链路，不能改为线下已付款；请让用户继续支付或关闭后重新下单' });
  }
  if (order.paymentStatus === 'paid') return res.status(400).json({ success: false, message: '该订单已标记为已支付，请勿重复操作' });
  if (order.status === 'cancelled' || ['closed', 'refunded', 'refund_pending'].includes(order.tradeStatus)) {
    return res.status(409).json({ success: false, message: '已关闭或退款订单不能登记收款' });
  }
  const receipt = require('../utils/manualOrderPayment').validateManualOrderPayment(order, paymentMethod, paidAmount);
  if (receipt.error) return res.status(400).json({ success: false, message: receipt.error });
  if (order.marketPartnerContractReference && (paymentMethod !== 'onsite'
    || Math.round(receipt.amount * 100) !== Math.round(Number(order.servicePrice) * 100)))
    return res.status(409).json({ success: false, message: '合伙人线下合同须按核定合同金额登记现金收款' });

  order.paymentMethod = paymentMethod;
  order.paymentStatus = 'paid';
  if (order.marketPartnerContractReference) order.tradeStatus = 'paid';
  order.paidAmount = receipt.amount;
  order.paidAt = new Date();
  order.paidBy = req.admin._id;
  // 生成核销码（8位大写字母数字，供到店核销时输入/扫码比对）
  order.verifyCode = crypto.randomBytes(4).toString('hex').toUpperCase();
  await order.save();
  await require('../utils/orderSupplementArchive').ensureOrderSupplementDraft(order);

  // 与微信支付使用同一实付积分口径及已有订单去重规则。
  await require('../utils/orderPoints').awardOrderPoints(order);
  await require('../utils/packageEntitlements').ensurePackageEntitlement(order, { syncCustomerMembership: true });
  await require('../utils/packageEntitlements').ensureMemberBundleEntitlement(order);

  res.json({ success: true, data: order, message: '已标记为已支付，核销码：' + order.verifyCode });
});

// ── PATCH /api/admin/orders/:id/refund — 退款（paymentStatus 之前只定义了 refunded 枚举值，
//    从未有接口真正写入过；2026-07-13 新增：退款时把预记的消费积分退回）──
async function handleOrderRefund(req, res) {
  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ success: false, message: '订单不存在' });
  if (order.paymentStatus !== 'paid') return res.status(400).json({ success: false, message: '只有已支付的订单才能退款' });
  if (order.checkoutGroupId) {
    const groupPayment = await Payment.findOne(require('../utils/checkoutAmounts').paymentOrderQuery(order._id)).sort({ createdAt: -1 });
    if (groupPayment?.settlementLockUntil > new Date()) return res.status(409).json({ success: false, message: '合并付款正在入账，请稍后再提交退款' });
  }
  const reason = String(req.body.reason || '').trim();
  if (!reason) return res.status(400).json({ success: false, message: '请输入退款原因' });
  const payment = await Payment.findOne({ ...require('../utils/checkoutAmounts').paymentOrderQuery(order._id), status: 'succeeded', channel: 'wechat_pay' }).sort({ createdAt: -1 });
  const isFundOnly = Number(order.paidAmount || 0) === 0 && (order.healthFundAmount > 0 || order.enterpriseSharedFundAmount > 0 || !!order.checkoutGroupId);
  if (!payment?.outTradeNo && !isFundOnly) {
    return res.status(409).json({ success: false, message: '该订单没有真实微信支付流水，不能在此标记为已退款；请按历史订单流程人工核对' });
  }
  const previousRefunds = await Refund.aggregate([{ $match: { order: order._id, status: 'succeeded' } }, { $group: { _id: null, amount: { $sum: '$amount' } } }]);
  const refundable = Math.max(0, Math.round((order.paidAmount - (previousRefunds[0]?.amount || 0)) * 100) / 100);
  const amount = isFundOnly ? 0 : Number(req.body.amount ?? refundable);
  if (!isFundOnly && (!Number.isFinite(amount) || amount <= 0 || amount > refundable || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-7)) {
    return res.status(400).json({ success: false, message: '退款金额无效' });
  }
  let refund = await Refund.findOne({ order: order._id, status: { $in: ['requested', 'processing'] } });
  if (refund?.status === 'processing') return res.status(409).json({ success: false, message: '该订单退款正在微信处理中，请勿重复提交' });
  if (refund) {
    refund.requestedBy = req.admin._id;
    refund.reason = reason;
    refund.amount = amount;
    await refund.save();
  } else {
    refund = await Refund.create({
      order: order._id, payment: payment?._id || null, user: order.user,
      requestedBy: req.admin._id,
      outRefundNo: `RF${Date.now()}${order._id.toString().slice(-8)}`.slice(0, 32),
      amount, totalAmount: payment?.amount || 0, reason, status: 'requested',
    });
  }
  if (isFundOnly) {
    await require('../utils/orderSettlement').confirmRefund(refund, { source: 'health_fund_refund' });
    const updatedOrder = await Order.findById(order._id);
    return res.json({ success: true, data: { order: updatedOrder, refund }, message: '健康基金已原路退回' });
  }
  try {
    const remote = await wechatPay.requestRefund({ outTradeNo: payment.outTradeNo, outRefundNo: refund.outRefundNo, amount, totalAmount: payment.amount, reason });
    refund.refundId = remote.refund_id || '';
    if (remote.status === 'SUCCESS') {
      await refund.save();
      await require('../utils/orderSettlement').confirmRefund(refund, { source: 'refund_api' });
      res.json({ success: true, data: { order, refund }, message: '微信退款成功' });
    } else {
      refund.status = 'processing';
      await refund.save();
      order.tradeStatus = 'refund_pending'; order.refundStatus = 'processing'; await order.save();
      res.json({ success: true, data: { order, refund }, message: '退款已提交微信，等待处理结果' });
    }
  } catch (err) {
    refund.status = 'failed'; refund.failureCode = err.code || ''; refund.failureMessage = err.message; await refund.save();
    require('../utils/orderWorkItem').restoreOrderAfterRefundFailure(order);
    await order.save();
    await require('../utils/orderWorkItem').reconcileInactiveOrderWorkItems(order.user);
    res.status(502).json({ success: false, message: `微信退款提交失败：${err.message}` });
  }
}

router.patch('/orders/:id/refund', adminAuth, async (req, res) => {
  const order = await Order.findById(req.params.id);
  if (!order?.checkoutGroupId) return handleOrderRefund(req, res);
  try { return await require('../utils/groupPaymentActions').withGroupLock(order, () => handleOrderRefund(req, res)); }
  catch (error) { return res.status(409).json({ success: false, message: error.message }); }
});

router.patch('/orders/:id/service-start', adminAuth, async (req, res) => {
  if (!['superadmin', 'manager'].includes(req.admin.role)) return res.status(403).json({ success: false, message: '无权限确认服务启动' });
  const order = await Order.findById(req.params.id);
  const blocked = require('../utils/commissionLifecycle').commissionBlockReason(order);
  if (blocked) return res.status(409).json({ success: false, message: blocked });
  const evidence = String(req.body.evidence || '').trim();
  if (!evidence) return res.status(400).json({ success: false, message: '请填写实际启动说明，例如首次咨询或已开始代办的具体事项' });
  if (!order.serviceStartedAt) {
    order.serviceStartedAt = new Date(); order.serviceStartedBy = req.admin._id;
    order.serviceStartEvidence = evidence.slice(0, 1000); await order.save();
  }
  res.json({ success: true, data: order, message: '已记录实际服务启动，佣金仍需支付满7天后审核' });
});

router.patch('/orders/:id/fulfillment', adminAuth, async (req, res) => {
  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ success: false, message: '订单不存在' });
  if (order.paymentStatus !== 'paid') return res.status(409).json({ success: false, message: '订单尚未支付，不能开始履约' });
  const allowed = ['pending_assignment', 'awaiting_booking', 'booked', 'awaiting_shipment', 'shipped', 'in_service', 'completed', 'cancelled'];
  if (!allowed.includes(req.body.status)) return res.status(400).json({ success: false, message: '履约状态无效' });
  if (req.body.status === 'in_service' && !order.serviceStartedAt) {
    if (!String(req.body.note || '').trim()) return res.status(400).json({ success: false, message: '请填写实际服务启动说明' });
    order.serviceStartedAt = new Date(); order.serviceStartedBy = req.admin._id; order.serviceStartEvidence = String(req.body.note).slice(0, 1000);
  }
  let fulfillment = await Fulfillment.findOneAndUpdate(
    { order: order._id },
    { $set: {
      status: req.body.status,
      bookingTime: req.body.bookingTime || undefined,
      serviceLocation: String(req.body.serviceLocation || ''),
      deliveryCompany: String(req.body.deliveryCompany || ''),
      trackingNo: String(req.body.trackingNo || ''),
      note: String(req.body.note || ''),
      completedAt: req.body.status === 'completed' ? new Date() : undefined,
    }, $setOnInsert: { order: order._id, user: order.user, type: order.fulfillmentType || 'offline_service' } },
    { upsert: true, new: true },
  );
  if (req.body.reportToWechat && fulfillment.wechatDeliveryStatus !== 'reported') {
    try { fulfillment = await require('../utils/wechatOrderShipping').reportOrderFulfillment(order, fulfillment); }
    catch (err) { fulfillment.wechatDeliveryStatus = 'failed'; await fulfillment.save(); return res.status(502).json({ success: false, message: err.message, data: fulfillment }); }
  }
  order.fulfillmentId = fulfillment._id;
  order.fulfillmentStatus = fulfillment.status;
  if (['booked', 'shipped', 'in_service'].includes(fulfillment.status)) order.tradeStatus = 'fulfilling';
  if (fulfillment.status === 'completed') order.tradeStatus = 'completed';
  if (fulfillment.status === 'completed' && !order.completedAt) order.completedAt = fulfillment.completedAt || new Date();
  await order.save();
  res.json({ success: true, data: { order, fulfillment }, message: fulfillment.wechatDeliveryStatus === 'reported' ? '履约已更新并上报微信' : '履约已更新' });
});

// ── PATCH /api/admin/orders/:id/verify — 到店核销 ──
router.patch('/orders/:id/verify', adminAuth, async (req, res) => {
  const { verifyCode } = req.body;
  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ success: false, message: '订单不存在' });
  if (order.paymentStatus !== 'paid') return res.status(400).json({ success: false, message: '订单未支付，无法核销' });
  if (order.status === 'completed') return res.status(400).json({ success: false, message: '该订单已全部核销，请勿重复操作' });
  if (!verifyCode || verifyCode.toUpperCase() !== order.verifyCode) {
    return res.status(400).json({ success: false, message: '核销码不正确' });
  }

  const totalUnits = Math.max(1, Number(order.totalUnits) || 1);
  const usedUnits = Math.max(Number(order.usedUnits) || 0, order.redemptions?.length || 0);
  if (usedUnits >= totalUnits) return res.status(400).json({ success: false, message: '该服务已无剩余次数' });
  const sequence = usedUnits + 1;
  let serviceItem = null;
  if (order.serviceItemsSnapshot?.length) {
    serviceItem = order.serviceItemsSnapshot.find(i => i.key === req.body.serviceItemKey);
    if (!serviceItem) return res.status(400).json({ success: false, message: '请选择本次核销的服务子项目' });
    if ((serviceItem.usedUnits || 0) >= serviceItem.units) return res.status(400).json({ success: false, message: '该子项目已全部核销' });
    serviceItem.usedUnits = (serviceItem.usedUnits || 0) + 1;
  }
  order.redemptions.push({
    sequence,
    redeemedAt: new Date(),
    redeemedBy: req.admin._id,
    note: String(req.body.note || '').trim(),
    serviceItemKey: serviceItem?.key || '',
    serviceItemName: serviceItem?.name || '',
  });
  order.usedUnits = sequence;
  order.verifiedAt = new Date();
  order.verifiedBy = req.admin._id;
  order.status = sequence >= totalUnits ? 'completed' : 'scheduled';
  order.completedAt = order.status === 'completed' ? new Date() : null;
  await order.save();

  // 全部次数核销完毕后再按整单触发绩效结算；中间核销只保留服务过程。
  // settleOrderCommission 会静默跳过不生成任何记录，容易让人以为"核销成功=绩效自动生成"，
  // 2026-07-07 用户反馈需要提醒：核销时明确告知是否真的生成了绩效，避免遗漏归属导致漏发绩效却无人察觉
  const redemption = order.redemptions[order.redemptions.length - 1];
  const { settleOrderCommission, settleRedemptionCommission } = require('../utils/commissionSettlement');
  const { created } = serviceItem
    ? await settleRedemptionCommission(order, redemption)
    : (order.status === 'completed' ? await settleOrderCommission(order) : { created: [] });
  const noAttribution = !order.referrerId && !order.fulfillerId;
  const progress = `已使用${sequence}/${totalUnits}次，剩余${totalUnits - sequence}次`;

  res.json({
    success: true,
    data: order,
    message: order.status !== 'completed'
      ? `核销成功，${progress}`
      : created.length
      ? `核销成功，${progress}，已生成${created.length}条待结算绩效`
      : noAttribution
        ? `核销成功，${progress}，但该订单未设置转介绍人/服务人归属，未生成任何绩效记录`
        : `核销成功，${progress}，但该订单归属人对应的绩效规则未配置或规则为"不分佣"，未生成绩效记录`,
  });
});

// ── PATCH /api/admin/orders/:id/attribution — 设置归属；已完成订单自动补算佣金 ──
router.patch('/orders/:id/attribution', adminAuth, async (req, res) => {
  const { referrerId, fulfillerId } = req.body;
  const order = await Order.findByIdAndUpdate(
    req.params.id,
    { referrerId: referrerId || null, fulfillerId: fulfillerId || null, referralSource: referrerId ? 'manual' : 'direct' },
    { new: true }
  );
  if (!order) return res.status(404).json({ success: false, message: '订单不存在' });

  let created = [];
  if (order.status === 'completed') {
    const { settleOrderCommission, settleRedemptionCommission } = require('../utils/commissionSettlement');
    if (order.serviceItemsSnapshot?.length) {
      for (const redemption of order.redemptions || []) {
        const result = await settleRedemptionCommission(order, redemption);
        created.push(...result.created);
      }
    } else {
      ({ created } = await settleOrderCommission(order));
    }
  }

  const populated = await Order.findById(order._id)
    .populate('referrerId', 'name role')
    .populate('fulfillerId', 'name role');
  const message = created.length
    ? `绩效归属已更新，已自动生成${created.length}条待审核佣金`
    : order.status === 'completed'
      ? '绩效归属已更新；未新增佣金，请确认绩效规则已配置且金额大于0'
      : '绩效归属已更新，完成核销后将自动生成佣金';
  res.json({ success: true, data: populated, createdCount: created.length, message });
});

// ── 佣金审核打款流程 ────────────────────────────────────────────
// 状态机：pending（核销后自动生成，待审核）→ confirmed（超管/manager审核通过，待打款）→ paid（已打款）
//                                        └→ cancelled（审核驳回，不予结算）
const COMMISSION_ADMIN_ROLES = ['superadmin', 'manager'];

router.post('/earnings-statement/record-payment', adminAuth,async(req,res)=>{
  if(!['finance','superadmin'].includes(req.admin.role)||!req.admin.tenantId) return res.sendStatus(403);
  const {id,reference,paidDate}=req.body || {};
  const day=/^\d{4}-\d{2}-\d{2}$/.test(paidDate)?new Date(paidDate+'T00:00:00+08:00'):null;
  if(!mongoose.isValidObjectId(id) || typeof reference!=='string' || !reference.trim() || reference.length>100 ||
     !day || !Number.isFinite(+day) || new Date(+day+28800000).toISOString().slice(0,10)!==paidDate || day>new Date())
    return res.status(400).json({success:false,message:'请核对实际付款日期和付款流水号'});
  const row=await Commission.findOne({_id:id,tenantId:req.admin.tenantId,nodeIndex:{$type:'number'}});
  if(!row || row.status!=='confirmed' || day<row.paymentDueAt) return res.status(409).json({success:false,message:'该节点未到付款日或已处理'});
  const order=await require('../models/Order').findOne({_id:row.orderId,tenantId:req.admin.tenantId});
  const reason=require('../utils/commissionLifecycle').commissionBlockReason(order,row);
  if(reason) return res.status(409).json({success:false,message:reason});
  const result=await Commission.findOneAndUpdate({_id:id,tenantId:req.admin.tenantId,status:'confirmed'},{$set:{status:'paid',paidAt:day,paymentReference:reference.trim(),paymentRecordedBy:req.admin._id}},{new:true});
  if(!result)return res.status(409).json({success:false,message:'记录已更新，请刷新'});
  res.json({success:true});
});
router.get('/earnings-statement',adminAuth,async(req,res)=>{
  if(!['finance','superadmin'].includes(req.admin.role) || !req.admin.tenantId) return res.sendStatus(403);
  try {res.json({success:true,data:await require('../utils/earningsStatement').statement(req.admin.tenantId,null,req.query)});}
  catch(e){res.status(e.status || 500).json({success:false,message:e.status?e.message:'读取人员账单失败'});}
});
// GET /api/admin/commissions — 佣金列表（按状态/角色/员工筛选）
router.get('/commissions', adminAuth, async (req, res) => {
  if (!COMMISSION_ADMIN_ROLES.includes(req.admin.role)) {
    return res.status(403).json({ success: false, message: '无权限查看佣金数据' });
  }
  await require('../utils/commissionMaturity').refreshCommissions();
  const { status, role, staffId, page = 1, limit = 20 } = req.query;
  const filter = {};
  if (status) filter.status = status;
  if (role) filter.role = role;
  if (staffId) filter.staffId = staffId;
  const skip = (parseInt(page) - 1) * parseInt(limit);
  const [records, total] = await Promise.all([
    Commission.find(filter).sort({ createdAt: -1 }).skip(skip).limit(parseInt(limit))
      .populate('staffId', 'name role').populate('patientId', 'name phone').populate('orderId', 'serviceName servicePrice status paymentStatus refundStatus tradeStatus pushRecordId referralSource paidAt serviceStartedAt serviceStartEvidence fulfillmentStatus redemptions'),
    Commission.countDocuments(filter),
  ]);
  res.json({ success: true, data: records, total, page: parseInt(page) });
});

// 修改未打款佣金归属，记录审计并重新进入审核。
router.patch('/commissions/:id/attribution', adminAuth, async (req, res) => {
  if (!COMMISSION_ADMIN_ROLES.includes(req.admin.role)) return res.status(403).json({ success: false, message: '无权限修改佣金' });
  const { staffId, reason = '' } = req.body;
  if (!reason.trim()) return res.status(400).json({ success: false, message: '请填写修改原因' });
  const before = await Commission.findById(req.params.id);
  if (before?.orderId) await require('../utils/commissionMaturity').refreshOrderCommissions(await Order.findById(before.orderId));
  const commission = await Commission.findById(req.params.id);
  if (!commission) return res.status(404).json({ success: false, message: '记录不存在' });
  if (commission.nodeEvidence) return res.status(409).json({success:false,message:'已审核节点对应原履约人，不能变更归属'});
  if (!['estimated', 'pending', 'confirmed', 'cancelled'].includes(commission.status)) return res.status(409).json({ success: false, message: '已打款佣金不能直接修改人员' });
  const order = await Order.findById(commission.orderId);
  const blocked = require('../utils/commissionLifecycle').commissionBlockReason(order);
  if (blocked && staffId) return res.status(409).json({ success: false, message: blocked });
  if (!order) return res.status(409).json({ success: false, message: '关联订单不存在' });
  if (!staffId && commission.role !== 'referrer') return res.status(400).json({ success: false, message: '服务绩效请指定实际服务人员' });
  const staff = staffId ? await Admin.findById(staffId) : null;
  if (staffId && !staff) return res.status(400).json({ success: false, message: '人员不存在' });
  if (staff && order.tenantId && String(staff.tenantId) !== String(order.tenantId)) return res.status(400).json({ success: false, message: '请选择本机构人员' });
  if (staffId && await Commission.exists({ _id: { $ne: commission._id }, orderId: order._id, role: commission.role, staffId, redemptionSequence: commission.redemptionSequence ?? null, serviceItemKey: commission.serviceItemKey || '', status: { $ne: 'cancelled' } })) return res.status(409).json({ success: false, message: '该人员已有关联佣金，请勿重复归属' });
  let rule = order.performanceRuleSnapshot;
  if (!rule) {
    const product = /^[a-f0-9]{24}$/i.test(order.serviceId) ? await Product.findById(order.serviceId) : null;
    rule = product?.performanceRule || (await Service.findOne({ serviceId: order.serviceId }))?.performanceRule;
  }
  const personRule = staffId && commission.role === 'referrer'
    ? await require('../utils/staffCommissionRule').forOrder(order, staffId) : null;
  const amounts = staffId ? require('../utils/commissionAttribution').calculateAttribution(
    { ...commission.toObject(), orderAmount: commission.originalOrderAmount ?? commission.orderAmount },
    staff, rule, personRule) : { commissionAmount: commission.commissionAmount, commissionRate: commission.commissionRate };
  const cancelled = !staffId || amounts.commissionAmount <= 0;
  const updated = await Commission.findOneAndUpdate({ _id: commission._id, status: commission.status, updatedAt: commission.updatedAt }, {
    $set: { ...(staffId ? { staffId } : {}), ...amounts,
      staffCommissionRuleId: personRule?.sourceRuleId || null, staffCommissionRuleVersion: personRule?.sourceRuleVersion || null,
      originalOrderAmount: commission.originalOrderAmount ?? commission.orderAmount, originalCommissionAmount: amounts.commissionAmount, status: cancelled ? 'cancelled' : 'pending',
      cancellationReason: cancelled ? (!staffId ? '人工确认无转介绍人：' : '新归属人员无佣金：') + reason.trim() : '', cancelledAt: cancelled ? new Date() : null },
    $push: { attributionHistory: { previousStaffId: commission.staffId, staffId: staffId || null, previousAmount: commission.commissionAmount, amount: cancelled ? 0 : amounts.commissionAmount, changedBy: req.admin._id, changedAt: new Date(), reason: reason.trim() } },
  }, { new: true });
  if (!updated) return res.status(409).json({ success: false, message: '记录已变化，请刷新后重试' });
  if (commission.role === 'referrer') {
    order.referrerId = staffId || null; order.referralSource = staffId ? 'manual' : 'direct';
    await order.save();
  } else if (!commission.redemptionSequence && String(order.fulfillerId) === String(commission.staffId)) {
    order.fulfillerId = staffId; await order.save();
  }
  if (!cancelled) await require('../utils/commissionMaturity').refreshOrderCommissions(order);
  res.json({ success: true, data: await Commission.findById(commission._id), message: cancelled ? '归属已清除或无有效佣金，记录已取消' : '归属已修改并重算；满足服务启动及支付满7天条件后进入审核' });
});

// PATCH /api/admin/commissions/:id/confirm — 审核通过（pending → confirmed）
router.patch('/commissions/:id/confirm', adminAuth, async (req, res) => {
  if (!COMMISSION_ADMIN_ROLES.includes(req.admin.role)) {
    return res.status(403).json({ success: false, message: '无权限审核佣金' });
  }
  const before = await Commission.findById(req.params.id);
  if (before?.orderId) await require('../utils/commissionMaturity').refreshOrderCommissions(await Order.findById(before.orderId));
  const commission = await Commission.findById(req.params.id);
  if (!commission) return res.status(404).json({ success: false, message: '记录不存在' });
  if (commission.status !== 'pending') return res.status(400).json({ success: false, message: '仅待审核状态可审核通过' });
  const order = await Order.findById(commission.orderId);
  const { commissionBlockReason, cancelOrderCommissions } = require('../utils/commissionLifecycle');
  const blocked = commissionBlockReason(order, commission);
  if (blocked) {
    await cancelOrderCommissions(order);
    return res.status(409).json({ success: false, message: blocked });
  }
  const updated = await Commission.findOneAndUpdate({ _id: commission._id, status: 'pending' }, { $set: { status: 'confirmed' } }, { new: true });
  if (!updated) return res.status(409).json({ success: false, message: '佣金状态已变化，请刷新' });
  res.json({ success: true, data: updated, message: '已审核通过，待打款' });
});

// PATCH /api/admin/commissions/:id/reject — 审核驳回（pending → cancelled）
router.patch('/commissions/:id/reject', adminAuth, async (req, res) => {
  if (!COMMISSION_ADMIN_ROLES.includes(req.admin.role)) {
    return res.status(403).json({ success: false, message: '无权限审核佣金' });
  }
  const { reason } = req.body;
  const before = await Commission.findById(req.params.id);
  if (before?.orderId) await require('../utils/commissionMaturity').refreshOrderCommissions(await Order.findById(before.orderId));
  const commission = await Commission.findById(req.params.id);
  if (!commission) return res.status(404).json({ success: false, message: '记录不存在' });
  if (!['estimated', 'pending'].includes(commission.status)) return res.status(400).json({ success: false, message: '仅预估或待审核状态可驳回' });
  commission.status = 'cancelled';
  if (reason) commission.remark = reason;
  await commission.save();
  res.json({ success: true, data: commission, message: '已驳回' });
});

// PATCH /api/admin/commissions/:id/pay — 确认打款（confirmed → paid）
router.patch('/commissions/:id/pay', adminAuth, async (req, res) => {
  if (!COMMISSION_ADMIN_ROLES.includes(req.admin.role)) {
    return res.status(403).json({ success: false, message: '无权限操作打款' });
  }
  const before = await Commission.findById(req.params.id);
  if (before?.orderId) await require('../utils/commissionMaturity').refreshOrderCommissions(await Order.findById(before.orderId));
  const commission = await Commission.findById(req.params.id);
  if (!commission) return res.status(404).json({ success: false, message: '记录不存在' });
  if (commission.nodeEvidence) return res.status(409).json({success:false,message:'请在业务核算的人员服务费账单中登记付款流水'});
  if (commission.status !== 'confirmed') return res.status(400).json({ success: false, message: '仅已审核通过状态可打款' });
  const order = await Order.findById(commission.orderId);
  const { commissionBlockReason, cancelOrderCommissions } = require('../utils/commissionLifecycle');
  const blocked = commissionBlockReason(order, commission);
  if (blocked) {
    await cancelOrderCommissions(order);
    return res.status(409).json({ success: false, message: blocked });
  }
  const updated = await Commission.findOneAndUpdate({ _id: commission._id, status: 'confirmed' }, { $set: { status: 'paid', paidAt: new Date() } }, { new: true });
  if (!updated) return res.status(409).json({ success: false, message: '佣金状态已变化，请刷新' });
  res.json({ success: true, data: updated, message: '已确认打款' });
});

// PATCH /api/admin/commissions/batch-pay — 批量打款（对多条confirmed记录一次性打款）
router.patch('/commissions/batch-pay', adminAuth, async (req, res) => {
  if (!COMMISSION_ADMIN_ROLES.includes(req.admin.role)) {
    return res.status(403).json({ success: false, message: '无权限操作打款' });
  }
  const { ids } = req.body;
  if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ success: false, message: '请选择要打款的记录' });
  await require('../utils/commissionMaturity').refreshCommissions({ _id: { $in: ids } });
  const candidates = await Commission.find({ _id: { $in: ids }, status: 'confirmed' });
  const { commissionBlockReason, cancelOrderCommissions } = require('../utils/commissionLifecycle');
  if (candidates.some(c=>c.nodeEvidence)) return res.status(409).json({success:false,message:'固定节点请在人员服务费账单登记实际付款流水'});
  for (const commission of candidates) {
    const order = await Order.findById(commission.orderId);
    const blocked = commissionBlockReason(order, commission);
    if (blocked) {
      await cancelOrderCommissions(order);
      return res.status(409).json({ success: false, message: blocked });
    }
  }
  const result = await Commission.updateMany(
    { _id: { $in: candidates.map(c => c._id) }, status: 'confirmed' },
    { $set: { status: 'paid', paidAt: new Date() } }
  );
  res.json({ success: true, message: `已批量打款 ${result.modifiedCount} 条` });
});

// ── GET /api/admin/messages ───────────────────────────────────────
// 查看所有会员发给医生/健管师的留言
router.get('/messages', adminAuth, async (req, res) => {
  const { page = 1, limit = 30 } = req.query;
  const skip = (parseInt(page) - 1) * parseInt(limit);

  const [messages, total] = await Promise.all([
    Message.find({ type: 'user' })
      .populate('user', 'name phone')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(parseInt(limit)),
    Message.countDocuments({ type: 'user' }),
  ]);

  res.json({ success: true, data: messages, total });
});

// ── 服务商城 CRUD ─────────────────────────────────────────────────
// GET /api/admin/services
router.get('/services', adminAuth, async (req, res) => {
  const services = await Service.find().sort({ sortOrder: 1, createdAt: 1 });
  res.json({ success: true, data: services });
});

// POST /api/admin/services
router.post('/services', adminAuth, async (req, res) => {
  const { serviceId, category, name, subtitle, price, originalPrice,
          rating, reviewCount, tag, tagColor, icon, iconColor, features, sortOrder } = req.body;
  if (!serviceId || !name || !category) {
    return res.status(400).json({ success: false, message: '服务ID、名称、分类不能为空' });
  }
  const existing = await Service.findOne({ serviceId });
  if (existing) return res.status(400).json({ success: false, message: '服务ID已存在' });

  const service = await Service.create({
    serviceId, category, name, subtitle, price, originalPrice,
    rating, reviewCount, tag, tagColor, icon, iconColor,
    features: features || [], sortOrder: sortOrder || 0,
  });
  res.json({ success: true, data: service, message: '服务创建成功' });
});

// PUT /api/admin/services/:id
router.put('/services/:id', adminAuth, async (req, res) => {
  const { category, name, subtitle, price, originalPrice,
          rating, reviewCount, tag, tagColor, icon, iconColor, features, sortOrder, active } = req.body;
  const service = await Service.findByIdAndUpdate(
    req.params.id,
    { category, name, subtitle, price, originalPrice,
      rating, reviewCount, tag, tagColor, icon, iconColor, features, sortOrder, active },
    { new: true }
  );
  if (!service) return res.status(404).json({ success: false, message: '服务不存在' });
  res.json({ success: true, data: service, message: '服务更新成功' });
});

// PATCH /api/admin/services/:id/toggle
router.patch('/services/:id/toggle', adminAuth, async (req, res) => {
  const service = await Service.findById(req.params.id);
  if (!service) return res.status(404).json({ success: false, message: '服务不存在' });
  service.active = !service.active;
  await service.save();
  res.json({ success: true, data: service, message: service.active ? '服务已上架' : '服务已下架' });
});

// DELETE /api/admin/services/:id
router.delete('/services/:id', adminAuth, async (req, res) => {
  const service = await Service.findByIdAndDelete(req.params.id);
  if (!service) return res.status(404).json({ success: false, message: '服务不存在' });
  res.json({ success: true, message: '服务已删除' });
});

// ── 年度复查计划 ──────────────────────────────────────────────────
// GET /api/admin/patients/:id/checkup-plan?year=2025
router.get('/patients/:id/checkup-plan', adminAuth, async (req, res) => {
  const year = parseInt(req.query.year) || new Date().getFullYear();
  const plan = await CheckupPlan.findOne({ user: req.params.id, year });
  res.json({ success: true, data: plan });
});

// POST /api/admin/checkup-plans — 创建或覆盖某用户年度计划
router.post('/checkup-plans', adminAuth, async (req, res) => {
  const { userId, year = new Date().getFullYear(), title, note, items = [] } = req.body;
  if (!userId) return res.status(400).json({ success: false, message: '请指定会员ID' });

  const plan = await CheckupPlan.findOneAndUpdate(
    { user: userId, year },
    { title: title || `${year}年度复查计划`, note: note || '', items, createdBy: req.admin._id },
    { new: true, upsert: true, runValidators: true }
  );
  res.json({ success: true, data: plan, message: '复查计划已保存' });
});

// PATCH /api/admin/checkup-plans/:planId/items/:itemId — 更新单个复查项状态
router.patch('/checkup-plans/:planId/items/:itemId', adminAuth, async (req, res) => {
  const { status, note, targetDate } = req.body;
  const plan = await CheckupPlan.findById(req.params.planId);
  if (!plan) return res.status(404).json({ success: false, message: '复查计划不存在' });

  const item = plan.items.id(req.params.itemId);
  if (!item) return res.status(404).json({ success: false, message: '复查项目不存在' });

  if (status !== undefined)     item.status     = status;
  if (note !== undefined)       item.note       = note;
  if (targetDate !== undefined) item.targetDate = targetDate;

  await plan.save();
  res.json({ success: true, data: plan, message: '复查项已更新' });
});

// ── 动态问卷管理 ──────────────────────────────────────────────────

// 工具函数：规范化选项格式（兼容旧版纯字符串和新版对象格式）
// 必须用 .lean() 获取原始数据后才能正确处理字符串，否则 Mongoose 会将字符串转为空对象
function normalizeQOptions(opts) {
  return (opts || []).map(o =>
    typeof o === 'string'
      ? { label: o, allowInput: false, exclusive: false, score: 0 }
      : { label: o.label || '', allowInput: !!o.allowInput, exclusive: !!o.exclusive, score: o.score || 0 }
  );
}
function normalizeQuestions(questions) {
  return (questions || []).map(q => ({
    ...q,
    options:     normalizeQOptions(q.options),
    jumpLogic:   q.jumpLogic   || [],
    scoreEnabled: !!q.scoreEnabled,
  }));
}

// GET /api/admin/questionnaires
router.get('/questionnaires', adminAuth, async (req, res) => {
  // 用 lean() 获取原始 JS 对象，避免 Mongoose 把旧版字符串选项转为空 subdocument
  const list = await DynamicQuestionnaire.find({ deletedAt: null }).sort({ sortOrder: 1, createdAt: -1 })
    .populate('createdBy', 'name').lean();
  const withCounts = await Promise.all(list.map(async q => {
    const count = await QuestionnaireResponse.countDocuments({ questionnaire: q._id });
    return { ...q, questions: normalizeQuestions(q.questions), responseCount: count };
  }));
  res.json({ success: true, data: withCounts });
});

// GET /api/admin/archive-fields — 健康档案字段清单（问卷构建器「对应档案字段」下拉用）
router.get('/archive-fields', adminAuth, (req, res) => {
  const { groupedArchiveFields } = require('../config/archiveFields');
  res.json({ success: true, data: groupedArchiveFields() });
});

function childQuestionnaireError(questions, patientCategory, archivePurpose) {
  if (!['all', 'adult', 'child'].includes(patientCategory) || !['', 'child_health'].includes(archivePurpose)) return '问卷适用人群或档案用途无效';
  const paths = questions.map(q => q.archiveField).filter(Boolean);
  if (archivePurpose !== 'child_health') return paths.some(path => path.startsWith('childProfile.')) ? '儿童档案字段仅可用于儿童健康问卷' : '';
  if (patientCategory !== 'child' || !paths.length || paths.some(path => !path.startsWith('childProfile.') && !['bloodTypeABO', 'bloodTypeRH'].includes(path))) return '儿童健康问卷须仅面向儿童，并将档案题映射到儿童档案字段';
  if (new Set(paths).size !== paths.length) return '同一儿童档案字段只能绑定一道题';
  const { FIELD_MAP } = require('../config/archiveFields');
  if (paths.some(path => !FIELD_MAP[path])) return '包含无效的儿童档案字段';
  const compatible = { number: ['number'], date: ['date'], enum: ['radio', 'dropdown'], text: ['text', 'radio', 'dropdown'] };
  if (questions.some(q => q.archiveField && !compatible[FIELD_MAP[q.archiveField]?.type]?.includes(q.type))) return '儿童档案题型与目标字段类型不一致';
  const { ids } = require('../utils/childAgeStage');
  if (questions.some(q => q.ageStages !== undefined && (!Array.isArray(q.ageStages) || q.ageStages.some(id => !ids.has(id)) || new Set(q.ageStages).size !== q.ageStages.length))) return '儿童题目适用年龄段无效';
  return '';
}

// POST /api/admin/questionnaires
router.post('/questionnaires', adminAuth, async (req, res) => {
  const { title, description, questions, targetType, targetUsers, deadline, scoringEnabled, sortOrder, patientCategory = 'all', archivePurpose = '' } = req.body;
  if (!title || !questions?.length) {
    return res.status(400).json({ success: false, message: '问卷标题和问题不能为空' });
  }
  const childError = childQuestionnaireError(questions, patientCategory, archivePurpose);
  if (childError) return res.status(400).json({ success: false, message: childError });
  const maxDoc = await DynamicQuestionnaire.findOne().sort({ sortOrder: -1 }).select('sortOrder');
  const newSortOrder = (sortOrder !== undefined && sortOrder !== null) ? sortOrder : ((maxDoc?.sortOrder || 0) + 1);
  const q = await DynamicQuestionnaire.create({
    title, description: description || '',
    questions, targetType: targetType || 'all', patientCategory, archivePurpose,
    targetUsers: targetUsers || [],
    createdBy: req.admin._id, deadline: deadline || '',
    scoringEnabled: !!scoringEnabled,
    sortOrder: newSortOrder,
  });
  res.json({ success: true, data: q, message: '问卷创建成功' });
});

// PATCH /api/admin/questionnaires/reorder（批量更新排序）— 必须在 /:id 路由之前
router.patch('/questionnaires/reorder', adminAuth, async (req, res) => {
  const { items } = req.body; // [{ id, sortOrder }, ...]
  if (!Array.isArray(items)) return res.status(400).json({ success: false, message: 'items 必须是数组' });
  await Promise.all(items.map(({ id, sortOrder }) =>
    DynamicQuestionnaire.findByIdAndUpdate(id, { sortOrder })
  ));
  res.json({ success: true, message: '排序已更新' });
});

// POST /api/admin/questionnaires/:id/copy
router.post('/questionnaires/:id/copy', adminAuth, async (req, res) => {
  try {
    // 用 lean() 拿到原始数据，保留旧版字符串选项的实际值
    const orig = await DynamicQuestionnaire.findById(req.params.id).lean();
    if (!orig) return res.status(404).json({ success: false, message: '问卷不存在' });
    const maxDoc = await DynamicQuestionnaire.findOne().sort({ sortOrder: -1 }).select('sortOrder').lean();

    const copy = await DynamicQuestionnaire.create({
      title: orig.title + '（复制）',
      description: orig.description,
      questions: normalizeQuestions(orig.questions), // lean() 后字符串选项正确还原
      targetType: orig.targetType,
      patientCategory: orig.patientCategory || 'all', archivePurpose: orig.archivePurpose || '',
      targetUsers: orig.targetUsers || [],
      deadline: orig.deadline || '',
      scoringEnabled: orig.scoringEnabled || false,
      status: 'draft',
      createdBy: req.admin._id,
      sortOrder: (maxDoc?.sortOrder || 0) + 1,
    });
    res.json({ success: true, data: copy, message: '问卷复制成功' });
  } catch (err) {
    res.status(500).json({ success: false, message: '复制失败：' + err.message });
  }
});

// PUT /api/admin/questionnaires/:id
router.put('/questionnaires/:id', adminAuth, async (req, res) => {
  const { title, description, questions, targetType, targetUsers, deadline, scoringEnabled, sortOrder, patientCategory = 'all', archivePurpose = '' } = req.body;
  if (questions !== undefined && (!Array.isArray(questions) || questions.length === 0)) {
    return res.status(400).json({ success: false, message: '问卷至少需要包含一道题目' });
  }
  const current = await DynamicQuestionnaire.findById(req.params.id).lean();
  if (!current) return res.status(404).json({ success: false, message: '问卷不存在' });
  if (current.archivePurpose === 'child_health' && await QuestionnaireResponse.exists({ questionnaire: current._id })) {
    return res.status(409).json({ success: false, message: '该儿童问卷已有答卷。为保留原题目与档案映射，请复制为新草稿后调整' });
  }
  const effectiveQuestions = questions || current.questions;
  const childError = childQuestionnaireError(effectiveQuestions, patientCategory, archivePurpose);
  if (childError) return res.status(400).json({ success: false, message: childError });
  const updateData = { title, description, questions, targetType, targetUsers, deadline, scoringEnabled: !!scoringEnabled, patientCategory, archivePurpose };
  if (sortOrder !== undefined && sortOrder !== null) updateData.sortOrder = sortOrder;
  const q = await DynamicQuestionnaire.findByIdAndUpdate(req.params.id, updateData, { new: true });
  if (!q) return res.status(404).json({ success: false, message: '问卷不存在' });
  res.json({ success: true, data: q, message: '问卷更新成功' });
});

// PATCH /api/admin/questionnaires/:id/status
router.patch('/questionnaires/:id/status', adminAuth, async (req, res) => {
  const { status } = req.body;
  if (!['draft', 'active', 'closed'].includes(status)) {
    return res.status(400).json({ success: false, message: '状态值无效（draft/active/closed）' });
  }
  const q = await DynamicQuestionnaire.findByIdAndUpdate(req.params.id, { status }, { new: true });
  if (!q) return res.status(404).json({ success: false, message: '问卷不存在' });
  res.json({ success: true, data: q, message: '问卷状态已更新' });
});

// DELETE /api/admin/questionnaires/:id
router.delete('/questionnaires/:id', adminAuth, async (req, res) => {
  // 软删除：保留问卷与历史答卷数据（答卷只存题目id不存题干快照，物理删除会导致历史答卷无法追溯题干），
  // 置 deletedAt 后从所有列表接口中排除，效果等同于删除，但不影响已产生的推送记录/健康档案导入历史
  const q = await DynamicQuestionnaire.findByIdAndUpdate(req.params.id, { deletedAt: new Date() }, { new: true });
  if (!q) return res.status(404).json({ success: false, message: '问卷不存在' });
  res.json({ success: true, message: '问卷已删除' });
});

// GET /api/admin/questionnaires/:id/responses
router.get('/questionnaires/:id/responses', adminAuth, async (req, res) => {
  const responses = await QuestionnaireResponse.find({ questionnaire: req.params.id })
    .populate('user', 'name phone')
    .sort({ submittedAt: -1 });
  res.json({ success: true, data: responses });
});

// ── GET /api/admin/change-logs — 用户信息变更记录（#34）──────────
router.get('/change-logs', adminAuth, async (req, res) => {
  try {
    const { page = 1, limit = 50, field } = req.query;
    const filter = {};
    if (field) filter.field = field;
    const logs = await UserChangeLog.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(Number(limit));
    const total = await UserChangeLog.countDocuments(filter);
    res.json({ success: true, data: { logs, total, page: Number(page), limit: Number(limit) } });
  } catch (err) {
    res.status(500).json({ success: false, message: '获取变更记录失败', error: err.message });
  }
});

// ── 医护账号管理 ────────────────────────────────────────────────────
const STAFF_ROLES = [
  'familyDoctor', 'nutritionist', 'healthManager',
  'medicalAssistant', 'psychologist', 'rehabSpecialist',
  'tcmDoctor', 'specialist', 'healthPlanner',
  'institutionStaff',
];

// GET /api/admin/staff — 列出所有医护账号
router.get('/staff', adminAuth, async (req, res) => {
  const { role = '' } = req.query;
  const filter = { role: { $in: STAFF_ROLES } };
  if (role && STAFF_ROLES.includes(role)) filter.role = role;
  const list = await Admin.find(filter).select('-password').sort({ createdAt: -1 });
  res.json({ success: true, data: list });
});

// POST /api/admin/staff — 新建医护账号（仅 superadmin）
router.post('/staff', adminAuth, async (req, res) => {
  if (req.admin.role !== 'superadmin') {
    return res.status(403).json({ success: false, message: '仅超级管理员可创建医护账号' });
  }
  const { password, name, role, title, department, region, phone, teamId } = req.body;
  let { username } = req.body;
  if (!phone || !password || !name || !role) {
    return res.status(400).json({ success: false, message: '手机号码、密码、姓名、角色不能为空' });
  }
  if (!STAFF_ROLES.includes(role)) {
    return res.status(400).json({ success: false, message: '角色无效' });
  }
  if (!await canAddSeat(req.admin.tenantId, 'staff')) return res.status(409).json({ success: false, message: '服务人员账号额度已满，请联系平台开通额外账号' });
  // 手机号唯一检查
  const existingPhone = await Admin.findOne({ phone });
  if (existingPhone) return res.status(400).json({ success: false, message: '该手机号已被其他员工使用' });
  // 用户名：不填则自动使用手机号
  if (!username) username = phone;
  const existing = await Admin.findOne({ username });
  if (existing) {
    // 用户名与手机号相同时已被占用，附加随机后缀
    username = `${phone}_${Math.random().toString(36).slice(2, 6)}`;
  }

  const staff = await Admin.create({ username, password, name, role, title: title || '', department: department || '', region: region || '', phone, teamId: teamId || null, mustChangePassword: true });
  res.json({ success: true, data: { _id: staff._id, username: staff.username, name: staff.name, role: staff.role } });
});

// PUT /api/admin/staff/:id — 更新医护账号信息
router.put('/staff/:id', adminAuth, async (req, res) => {
  if (req.admin.role !== 'superadmin') {
    return res.status(403).json({ success: false, message: '仅超级管理员可修改医护账号' });
  }
  const { name, role, title, department, region, password, phone, teamId, mentorOfTeamId } = req.body;
  const update = {};
  if (name) update.name = name;
  if (role && STAFF_ROLES.includes(role)) update.role = role;
  if (title !== undefined) update.title = title;
  if (department !== undefined) update.department = department;
  if (region !== undefined) update.region = region;
  if (phone !== undefined) update.phone = phone;
  if (teamId !== undefined) update.teamId = teamId || null;

  const staff = await Admin.findById(req.params.id);
  if (!staff || !STAFF_ROLES.includes(staff.role)) {
    return res.status(404).json({ success: false, message: '医护账号不存在' });
  }
  if (phone && phone !== staff.phone) {
    const dup = await Admin.findOne({ phone, _id: { $ne: staff._id } });
    if (dup) return res.status(400).json({ success: false, message: '该手机号已被其他员工使用' });
  }
  staff.set(update);
  if (password) {
    staff.password = password; // triggers bcrypt pre-save
    staff.mustChangePassword = true;
  }
  await staff.save();

  // 在员工侧直接设/解除"团队负责人(导师)"：mentorOfTeamId 有值则把该团队 mentor 设为此员工；
  // 传空字符串则解除该员工当前担任的所有团队导师职务。
  if (mentorOfTeamId !== undefined) {
    if (mentorOfTeamId) {
      // 一个团队只有一个导师：先把此员工原本负责的其它团队导师清掉，再设到目标团队
      await Team.updateMany({ mentorId: staff._id, _id: { $ne: mentorOfTeamId } }, { $set: { mentorId: null } });
      await Team.findByIdAndUpdate(mentorOfTeamId, { mentorId: staff._id });
    } else {
      await Team.updateMany({ mentorId: staff._id }, { $set: { mentorId: null } });
    }
  }

  res.json({ success: true, data: { _id: staff._id, name: staff.name, role: staff.role } });
});

// DELETE /api/admin/staff/:id — 删除医护账号（仅 superadmin）
router.delete('/staff/:id', adminAuth, async (req, res) => {
  if (req.admin.role !== 'superadmin') {
    return res.status(403).json({ success: false, message: '仅超级管理员可删除医护账号' });
  }
  const staff = await Admin.findById(req.params.id);
  if (!staff || !STAFF_ROLES.includes(staff.role)) {
    return res.status(404).json({ success: false, message: '医护账号不存在' });
  }
  await staff.deleteOne();
  res.json({ success: true, message: '账号已删除' });
});

// ── 机构/租户管理（SaaS：平台超管跨机构运营）─────────────────────────
const { runWithoutTenantScope } = require('../utils/tenantScope');

// 仅平台超管可管理机构（跨租户运营方）
function requirePlatformSuper(req, res, next) {
  if (req.admin.role !== 'platformSuper') {
    return res.status(403).json({ success: false, message: '仅平台超管可管理机构' });
  }
  next();
}

// GET /api/admin/tenants — 机构列表（含每个机构的员工数/客户数）
router.get('/tenants', adminAuth, requirePlatformSuper, async (req, res) => {
  // 平台超管本就 BYPASS 隔离，这里直接查全部机构
  const tenants = await Tenant.find({}).sort({ createdAt: -1 }).lean();
  const [staffAgg, userAgg] = await Promise.all([
    runWithoutTenantScope(() => Admin.aggregate([{ $match: { tenantId: { $ne: null } } }, { $group: { _id: '$tenantId', c: { $sum: 1 } } }])),
    runWithoutTenantScope(() => User.aggregate([{ $match: { tenantId: { $ne: null } } }, { $group: { _id: '$tenantId', c: { $sum: 1 } } }])),
  ]);
  const staffMap = Object.fromEntries(staffAgg.map(x => [String(x._id), x.c]));
  const userMap = Object.fromEntries(userAgg.map(x => [String(x._id), x.c]));
  tenants.forEach(t => { t.staffCount = staffMap[String(t._id)] || 0; t.userCount = userMap[String(t._id)] || 0; });
  res.json({ success: true, data: tenants });
});

// 平台按明确选择的机构查看客户名册；每次查看先留审计记录。
router.get('/tenants/:id/customers', adminAuth, requirePlatformSuper, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ success: false, message: '机构 ID 无效' });
  const tenant = await Tenant.findById(req.params.id).select('name code').lean();
  if (!tenant) return res.status(404).json({ success: false, message: '机构不存在' });
  const page = Math.max(1, Math.min(10000, Number.parseInt(req.query.page, 10) || 1));
  const tenantId = tenant._id;
  await mongoose.connection.db.collection('platform_access_audits').insertOne({
    actorId: req.admin._id, tenantId, action: 'view_customer_roster',
    at: new Date(), ip: req.ip, page,
  });
  const filter = { tenantId, isDeleted: { $ne: true } };
  const [total, rows] = await Promise.all([
    User.countDocuments(filter),
    User.find(filter).select('name phone createdAt isRegisteredClient').sort({ createdAt: -1, _id: -1 }).skip((page - 1) * 20).limit(20).lean(),
  ]);
  res.json({ success: true, data: { tenant: { _id: tenant._id, name: tenant.name, code: tenant.code }, rows, total, page, pageSize: 20 } });
});

// POST /api/admin/tenants — 新建机构，并为其创建一个 superadmin 账号（归属该机构）
router.post('/tenants/draft', adminAuth, requirePlatformSuper, async (req, res) => {
  const code = String(req.body?.code || '').trim().toLowerCase();
  const name = String(req.body?.name || '').trim();
  const legalName = String(req.body?.legalName || '').trim();
  if (!/^[a-z][a-z0-9-]{2,39}$/.test(code) || !name || name.length > 80 || !legalName || legalName.length > 120) {
    return res.status(400).json({ success: false, message: '请填写机构名称、签约企业全称及3至40位英文机构标识' });
  }
  if (await Tenant.exists({ code })) return res.status(409).json({ success: false, message: '该机构标识已存在' });
  const tenant = await Tenant.create({ code, name, legalName, status: 'suspended',
    commercialPlan: 'standard', commercialTerms: validatePlan(await getStandardPlan()),
    serviceScope: [], note: '待接入：尚未配置和开通机构后台、医护端或客户小程序' });
  await mongoose.connection.db.collection('platform_access_audits').insertOne({ actorId: req.admin._id, tenantId: tenant._id,
    action: 'create_tenant_draft', at: new Date(), ip: req.ip });
  res.json({ success: true, data: { tenant }, message: '待接入机构已创建，尚未开放登录及客户业务' });
});

router.post('/tenants', adminAuth, requirePlatformSuper, async (req, res) => {
  if (process.env.ENABLE_EXTERNAL_TENANTS !== 'true') {
    return res.status(403).json({ success: false, message: '外部机构接入尚未开放' });
  }
  const { code, name, legalName, slogan, logo, themeColor, adminUsername, adminPassword } = req.body;
  let websiteHosts;
  try { websiteHosts = require('../utils/websiteTenant').normalizeWebsiteHosts(req.body.websiteHosts || []); }
  catch (error) { return res.status(400).json({ success: false, message: error.message }); }
  if (!code || !name) return res.status(400).json({ success: false, message: '机构标识和名称为必填项' });
  if (typeof legalName !== 'string' || !legalName.trim() || legalName.trim().length > 120) return res.status(400).json({ success: false, message: '请填写签约企业全称（最多120字）' });
  if ((adminUsername || adminPassword) && (!adminUsername || typeof adminPassword !== 'string' || adminPassword.length < 10 || adminPassword.length > 128)) {
    return res.status(400).json({ success: false, message: '创建机构管理员时须填写用户名和10至128位初始密码' });
  }
  const dup = await Tenant.findOne({ code });
  if (dup) return res.status(400).json({ success: false, message: '该机构标识已存在' });
  if (websiteHosts.length && await Tenant.exists({ websiteHosts: { $in: websiteHosts } })) return res.status(409).json({ success: false, message: '网站域名已绑定其他机构' });
  const tenant = await Tenant.create({ code, name, legalName: legalName.trim(), serviceScope: [], slogan: slogan || '', logo: logo || '', themeColor: themeColor || '#1E6B50', websiteHosts, commercialPlan: 'standard', commercialTerms: validatePlan(await getStandardPlan()) });

  // 为新机构建一个 superadmin，否则该机构无人能登录管理
  let createdAdmin = null;
  if (adminUsername && adminPassword) {
    const exists = await runWithoutTenantScope(() => Admin.findOne({ username: adminUsername }));
    if (exists) {
      await tenant.deleteOne();
      return res.status(400).json({ success: false, message: '管理员用户名已被占用，机构创建已回滚' });
    }
    createdAdmin = await Admin.create({
      username: adminUsername, password: adminPassword, name: `${name}管理员`,
      role: 'superadmin', phone: `t_${code}`, tenantId: tenant._id, mustChangePassword: true,
    });
  }
  res.json({ success: true, data: { tenant, adminId: createdAdmin?._id || null }, message: '机构创建成功' });
});

// PUT /api/admin/tenants/:id — 更新机构信息
router.put('/tenants/:id', adminAuth, requirePlatformSuper, async (req, res) => {
  const { name, slogan, logo, themeColor, status, note } = req.body;
  const update = {};
  ['name', 'slogan', 'logo', 'themeColor', 'status', 'note'].forEach(k => { if (req.body[k] !== undefined) update[k] = req.body[k]; });
  if (req.body.staffPortalName !== undefined) {
    if (typeof req.body.staffPortalName !== 'string' || req.body.staffPortalName.trim().length > 60) return res.status(400).json({ success: false, message: '医护端显示名称最多60字' });
    update.staffPortalName = req.body.staffPortalName.trim();
  }
  if (update.status === 'active' && process.env.ENABLE_EXTERNAL_TENANTS !== 'true') {
    const current = await Tenant.findById(req.params.id).select('status code').lean();
    if (!current) return res.status(404).json({ success: false, message: '机构不存在' });
    if (current.status !== 'active' && current.code !== 'jiayihui') return res.status(403).json({ success: false, message: '外部机构隔离验收前不能启用' });
  }
  if (req.body.websiteHosts !== undefined) {
    try { update.websiteHosts = require('../utils/websiteTenant').normalizeWebsiteHosts(req.body.websiteHosts); }
    catch (error) { return res.status(400).json({ success: false, message: error.message }); }
    if (update.websiteHosts.length && process.env.ENABLE_EXTERNAL_TENANTS !== 'true') {
      const current = await Tenant.findById(req.params.id).select('status code').lean();
      if (!current) return res.status(404).json({ success: false, message: '机构不存在' });
      if (current.status !== 'active' && current.code !== 'jiayihui') return res.status(403).json({ success: false, message: '待接入机构不能绑定域名' });
    }
    if (update.websiteHosts.length && await Tenant.exists({ _id: { $ne: req.params.id }, websiteHosts: { $in: update.websiteHosts } })) return res.status(409).json({ success: false, message: '网站域名已绑定其他机构' });
  }
  const tenant = await Tenant.findByIdAndUpdate(req.params.id, update, { new: true });
  if (!tenant) return res.status(404).json({ success: false, message: '机构不存在' });
  res.json({ success: true, data: tenant, message: '机构信息已更新' });
});

router.put('/tenants/:id/seats', adminAuth, requirePlatformSuper, async (req, res) => {
  const values = ['extraStaffSeats', 'extraAdminSeats'].map(key => Number(req.body?.[key]));
  if (values.some(value => !Number.isInteger(value) || value < 0 || value > 500)) return res.status(400).json({ success: false, message: '额外账号数必须为 0 至 500 的整数' });
  const tenant = await Tenant.findById(req.params.id);
  if (!tenant || tenant.commercialPlan !== 'standard') return res.status(404).json({ success: false, message: '标准套餐机构不存在' });
  const usage = await seatUsage(tenant._id);
  const terms = tenantTerms(tenant);
  if (values[0] + terms.includedStaffSeats < usage.staff || values[1] + terms.includedAdminSeats < usage.admins) {
    return res.status(409).json({ success: false, message: '不能将额度调低至当前已启用账号数以下' });
  }
  const before = { extraStaffSeats: tenant.extraStaffSeats || 0, extraAdminSeats: tenant.extraAdminSeats || 0 };
  [tenant.extraStaffSeats, tenant.extraAdminSeats] = values;
  await tenant.save();
  await mongoose.connection.db.collection('platform_access_audits').insertOne({ actorId: req.admin._id, tenantId: tenant._id,
    action: 'change_seat_quota', before, after: { extraStaffSeats: values[0], extraAdminSeats: values[1] }, at: new Date(), ip: req.ip });
  res.json({ success: true, data: tenant });
});

router.put('/tenants/:id/commercial-terms', adminAuth, requirePlatformSuper, async (req, res) => {
  let terms;
  try { terms = validatePlan(req.body?.terms); }
  catch (error) { return res.status(400).json({ success: false, message: error.message }); }
  const reason = String(req.body?.reason || '').trim();
  if (reason.length < 4 || reason.length > 500) return res.status(400).json({ success: false, message: '请填写 4 至 500 字的协商或变更依据' });
  const tenant = await Tenant.findById(req.params.id);
  if (!tenant || tenant.commercialPlan !== 'standard') return res.status(404).json({ success: false, message: '标准套餐机构不存在' });
  const usage = await seatUsage(tenant._id);
  if (terms.includedStaffSeats + (tenant.extraStaffSeats || 0) < usage.staff || terms.includedAdminSeats + (tenant.extraAdminSeats || 0) < usage.admins) {
    return res.status(409).json({ success: false, message: '协商名额不能低于当前已启用账号数' });
  }
  const before = tenantTerms(tenant);
  tenant.commercialTerms = terms;
  tenant.markModified('commercialTerms');
  await tenant.save();
  await mongoose.connection.db.collection('platform_access_audits').insertOne({ actorId: req.admin._id, tenantId: tenant._id,
    action: 'change_tenant_commercial_terms', before, after: terms, reason, at: new Date(), ip: req.ip });
  res.json({ success: true, data: { terms } });
});

// 每家签约企业的服务配置独立保存；记录配置不代表协议已签署或技术功能已开通。
router.put('/tenants/:id/service-profile', adminAuth, requirePlatformSuper, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ success: false, message: '机构 ID 无效' });
  const legalName = typeof req.body?.legalName === 'string' ? req.body.legalName.trim() : '';
  const scope = req.body?.serviceScope;
  const note = typeof req.body?.serviceScopeNote === 'string' ? req.body.serviceScopeNote.trim() : '';
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  const allowed = new Set(['admin', 'staff', 'customer', 'ai']);
  if (!legalName || legalName.length > 120 || !Array.isArray(scope) ||
      scope.length > allowed.size || scope.some(code => !allowed.has(code)) || new Set(scope).size !== scope.length ||
      note.length > 500 || reason.length < 4 || reason.length > 500) {
    return res.status(400).json({ success: false, message: '请填写签约企业全称、有效服务清单及4至500字变更依据' });
  }
  const tenant = await Tenant.findById(req.params.id);
  if (!tenant) return res.status(404).json({ success: false, message: '机构不存在' });
  const before = { legalName: tenant.legalName || '', serviceScope: tenant.serviceScope || [], serviceScopeNote: tenant.serviceScopeNote || '' };
  tenant.legalName = legalName;
  tenant.serviceScope = scope;
  tenant.serviceScopeNote = note;
  await tenant.save();
  const after = { legalName, serviceScope: scope, serviceScopeNote: note };
  await mongoose.connection.db.collection('platform_access_audits').insertOne({ actorId: req.admin._id, tenantId: tenant._id,
    action: 'change_tenant_service_profile', before, after, reason, at: new Date(), ip: req.ip });
  res.json({ success: true, data: after });
});

async function createInstitutionAdmin(req, res, tenantId) {
  const tenant = await Tenant.findById(tenantId).lean();
  if (!tenant) return res.status(404).json({ success: false, message: '机构不存在' });
  if (!['active', 'setup'].includes(tenant.status)) return res.status(409).json({ success: false, message: '待接入机构尚未开放配置账号' });
  if (!await canAddSeat(tenant._id, 'admin')) return res.status(409).json({ success: false, message: '机构管理员账号额度已满' });
  const { username, password, name, role = 'superadmin' } = req.body || {};
  if (!['superadmin', 'finance'].includes(role)) return res.status(400).json({ success: false, message: '管理员角色无效' });
  if (role === 'finance' && tenant.status !== 'active') return res.status(409).json({ success: false, message: '机构运营中才能开通财务工作台' });
  if (!username || !name || typeof password !== 'string' || password.length < 10 || password.length > 128) return res.status(400).json({ success: false, message: '填写用户名、姓名及 10 至 128 位初始密码' });
  if (await runWithoutTenantScope(() => Admin.exists({ username }))) return res.status(409).json({ success: false, message: '用户名已被占用' });
  const account = await Admin.create({ username, password, name, role, tenantId: tenant._id, mustChangePassword: true });
  await mongoose.connection.db.collection('platform_access_audits').insertOne({ actorId: req.admin._id, tenantId: tenant._id,
    action: 'create_institution_admin', createdAdminId: account._id, createdRole: role, at: new Date(), ip: req.ip });
  res.json({ success: true, data: { _id: account._id, username: account.username, name: account.name, role } });
}

router.post('/tenants/:id/admins', adminAuth, requirePlatformSuper, async (req, res) => {
  return createInstitutionAdmin(req, res, req.params.id);
});

router.post('/saas-plan/admins', adminAuth, async (req, res) => {
  if (req.admin.role !== 'superadmin' || !req.admin.tenantId) return res.status(403).json({ success: false, message: '仅机构超管可创建本机构管理员' });
  return createInstitutionAdmin(req, res, req.admin.tenantId);
});

// DELETE /api/admin/tenants/:id — 删除机构（有员工/客户时拒绝，避免误删数据）
router.delete('/tenants/:id', adminAuth, requirePlatformSuper, async (req, res) => {
  const [staffCount, userCount] = await Promise.all([
    runWithoutTenantScope(() => Admin.countDocuments({ tenantId: req.params.id })),
    runWithoutTenantScope(() => User.countDocuments({ tenantId: req.params.id })),
  ]);
  if (staffCount > 0 || userCount > 0) {
    return res.status(400).json({ success: false, message: `该机构下还有 ${staffCount} 名员工、${userCount} 名客户，请先迁移或清理后再删除` });
  }
  const tenant = await Tenant.findByIdAndDelete(req.params.id);
  if (!tenant) return res.status(404).json({ success: false, message: '机构不存在' });
  res.json({ success: true, message: '机构已删除' });
});

// ── 团队管理（导师可查看全团队客户档案）──────────────────────────────
const Team = require('../models/Team');

// GET /api/admin/teams — 团队列表（带导师姓名 + 成员数）
router.get('/teams', adminAuth, async (req, res) => {
  const teams = await Team.find({}).sort({ sortOrder: 1, createdAt: -1 }).populate('mentorId', 'name role title').lean();
  const counts = await Admin.aggregate([
    { $match: { teamId: { $ne: null } } },
    { $group: { _id: '$teamId', count: { $sum: 1 } } },
  ]);
  const countMap = Object.fromEntries(counts.map(c => [String(c._id), c.count]));
  teams.forEach(t => { t.memberCount = countMap[String(t._id)] || 0; });
  res.json({ success: true, data: teams });
});

// POST /api/admin/teams — 新建团队
router.post('/teams', adminAuth, async (req, res) => {
  if (req.admin.role !== 'superadmin') return res.status(403).json({ success: false, message: '仅超级管理员可管理团队' });
  const { name, mentorId, note, sortOrder } = req.body;
  if (!name) return res.status(400).json({ success: false, message: '团队名称不能为空' });
  if (mentorId && (!mongoose.isValidObjectId(mentorId) || !await Admin.exists({ _id: mentorId }))) return res.status(400).json({ success: false, message: '导师不属于本机构' });
  const team = await Team.create({ name, mentorId: mentorId || null, note: note || '', sortOrder: sortOrder || 0 });
  res.json({ success: true, data: team, message: '团队创建成功' });
});

// PUT /api/admin/teams/:id — 更新团队
router.put('/teams/:id', adminAuth, async (req, res) => {
  if (req.admin.role !== 'superadmin') return res.status(403).json({ success: false, message: '仅超级管理员可管理团队' });
  const { name, mentorId, note, status, sortOrder } = req.body;
  if (mentorId && (!mongoose.isValidObjectId(mentorId) || !await Admin.exists({ _id: mentorId }))) return res.status(400).json({ success: false, message: '导师不属于本机构' });
  const update = {};
  if (name !== undefined) update.name = name;
  if (mentorId !== undefined) update.mentorId = mentorId || null;
  if (note !== undefined) update.note = note;
  if (status !== undefined) update.status = status;
  if (sortOrder !== undefined) update.sortOrder = sortOrder;
  const team = await Team.findByIdAndUpdate(req.params.id, update, { new: true });
  if (!team) return res.status(404).json({ success: false, message: '团队不存在' });
  res.json({ success: true, data: team, message: '团队更新成功' });
});

// DELETE /api/admin/teams/:id — 删除团队（成员的 teamId 一并清空）
router.delete('/teams/:id', adminAuth, async (req, res) => {
  if (req.admin.role !== 'superadmin') return res.status(403).json({ success: false, message: '仅超级管理员可管理团队' });
  const team = await Team.findById(req.params.id);
  if (!team) return res.status(404).json({ success: false, message: '团队不存在' });
  await Admin.updateMany({ teamId: team._id }, { $set: { teamId: null } });
  await team.deleteOne();
  res.json({ success: true, message: '团队已删除，成员归属已清空' });
});

// ── 体检报告管理 ───────────────────────────────────────────────────

// GET /api/admin/medical-reports?status=&patientId=&page=&limit=
router.get('/medical-reports', adminAuth, async (req, res) => {
  try {
    const { status, patientId, page = 1, limit = 20 } = req.query;
    const filter = {};
    if (status) filter.audit_status = status;
    if (patientId) filter.user = patientId;

    const skip = (parseInt(page) - 1) * parseInt(limit);
    const [reports, total] = await Promise.all([
      MedicalReport.find(filter)
        .select('-content')
        .populate('user', 'name phone')
        .populate('uploadedBy', 'name')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(parseInt(limit)),
      MedicalReport.countDocuments(filter),
    ]);
    res.json({ success: true, data: { reports, total } });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET /api/admin/medical-reports/:id — 报告详情（含文件内容）
router.get('/medical-reports/:id', adminAuth, async (req, res) => {
  try {
    const report = await MedicalReport.findById(req.params.id)
      .populate('user', 'name phone')
      .populate('uploadedBy', 'name');
    if (!report) return res.status(404).json({ success: false, message: '报告不存在' });
    res.json({ success: true, data: report });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// PATCH /api/admin/medical-reports/:id/audit — 审核报告
router.patch('/medical-reports/:id/audit', adminAuth, async (req, res) => {
  try {
    const { action, rejectReason } = req.body; // action: 'approve' | 'reject'
    const report = await MedicalReport.findById(req.params.id);
    if (!report) return res.status(404).json({ success: false, message: '报告不存在' });

    if (action === 'approve') {
      report.audit_status = 'audited';
      report.audited_by = req.admin.name;
      report.audited_at = new Date();
      report.reject_reason = undefined;
    } else if (action === 'reject') {
      report.audit_status = 'rejected';
      report.audited_by = req.admin.name;
      report.audited_at = new Date();
      report.reject_reason = rejectReason || '不符合要求';
    } else {
      return res.status(400).json({ success: false, message: 'action 必须是 approve 或 reject' });
    }

    await report.save();
    res.json({ success: true, data: report });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ── 会员类型管理 ──────────────────────────────────────────────────

async function seedMemberTypes() {
  const count = await MemberType.countDocuments();
  if (count > 0) return;
  await MemberType.insertMany([
    { name: '年度会员', active: true, sortOrder: 0 },
    { name: '半年会员', active: true, sortOrder: 1 },
    { name: '季度会员', active: true, sortOrder: 2 },
  ]);
}
seedMemberTypes().catch(console.error);

// GET /api/admin/member-types
router.get('/member-types', adminAuth, async (req, res) => {
  const types = await MemberType.find().sort({ sortOrder: 1, createdAt: 1 });
  res.json({ success: true, data: types });
});

// POST /api/admin/member-types
router.post('/member-types', adminAuth, async (req, res) => {
  const { name, sortOrder } = req.body;
  if (!name) return res.status(400).json({ success: false, message: '名称不能为空' });
  const existing = await MemberType.findOne({ name });
  if (existing) return res.status(400).json({ success: false, message: '该会员类型已存在' });
  const mt = await MemberType.create({ name, sortOrder: sortOrder || 0 });
  res.json({ success: true, data: mt });
});

// PATCH /api/admin/member-types/:id/toggle
router.patch('/member-types/:id/toggle', adminAuth, async (req, res) => {
  const mt = await MemberType.findById(req.params.id);
  if (!mt) return res.status(404).json({ success: false, message: '会员类型不存在' });
  mt.active = !mt.active;
  await mt.save();
  res.json({ success: true, data: mt });
});

// DELETE /api/admin/member-types/:id
router.delete('/member-types/:id', adminAuth, async (req, res) => {
  await MemberType.findByIdAndDelete(req.params.id);
  res.json({ success: true, message: '已删除' });
});

// ── 图片上传 ──────────────────────────────────────────────────────

// POST /api/admin/upload/image
// 返回相对路径而非绝对URL——历史遗留代码曾写死 http://121.40.156.39 绝对地址，导致在
// https://jiaycare.com 页面里加载图片被浏览器 Mixed Content 策略拦截（HTTPS页面不允许加载HTTP资源），
// 图片请求被静默阻止、控制台报错但界面上只是安静地不显示。改成相对路径由前端自行拼接当前协议+域名。
// 2026-07-07修复：multer的fileFilter拒绝非图片文件时用cb(new Error(...))报错，这个错误此前没被
// 路由捕获，一路冒泡到全局错误处理器变成500"服务器内部错误"，用户完全看不出是文件格式问题。
// 现在用中间件包一层，把multer相关错误转成400+清晰提示（如iPhone拍照HEIC格式、非常规MIME类型等场景）。
router.post('/upload/image', adminAuth, (req, res, next) => {
  upload.single('image')(req, res, (err) => {
    if (err) return res.status(400).json({ success: false, message: err.message || '文件上传失败，请检查文件格式是否为常见图片格式（jpg/png/webp等）' });
    next();
  });
}, (req, res) => {
  if (!req.file) return res.status(400).json({ success: false, message: '未收到文件' });
  const url = `/api/uploads/${req.file.filename}`;
  res.json({ success: true, data: { url } });
});

// ── 商城产品分类管理 ──────────────────────────────────────────────

const DEFAULT_PRODUCT_CATEGORIES = ['检测套餐', '营养补充', '咨询服务', '上门服务', '健康课程', '中医调理', '专病管理'];

async function getProductCategories() {
  let cats = await ProductCategory.find().sort({ sortOrder: 1, createdAt: 1 });
  if (cats.length === 0) {
    await ProductCategory.insertMany(DEFAULT_PRODUCT_CATEGORIES.map((name, i) => ({ name, sortOrder: i })));
    cats = await ProductCategory.find().sort({ sortOrder: 1 });
  } else if (!cats.some(cat => cat.name === '专病管理')) {
    // Existing malls predate the specialty category. Add it without changing their order.
    try {
      await ProductCategory.findOneAndUpdate(
        { name: '专病管理' },
        { $setOnInsert: { name: '专病管理', sortOrder: Math.max(...cats.map(cat => Number(cat.sortOrder) || 0), 0) + 10 } },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      );
    } catch (error) {
      if (error.code !== 11000) throw error;
    }
    cats = await ProductCategory.find().sort({ sortOrder: 1, createdAt: 1 });
  }
  return cats;
}

// GET /api/admin/product-categories
router.get('/product-categories', adminAuth, async (req, res) => {
  const cats = await getProductCategories();
  res.json({ success: true, data: cats });
});

// POST /api/admin/product-categories
router.post('/product-categories', adminAuth, async (req, res) => {
  const { name, parentId, parent = parentId || null, sortOrder } = req.body;
  if (!name?.trim()) return res.status(400).json({ success: false, message: '分类名称不能为空' });
  const existing = await ProductCategory.findOne({ name: name.trim() });
  if (existing) return res.status(400).json({ success: false, message: '该分类名称已存在' });
  let resolvedParentId = null;
  if (parent) {
    const parentCategory = await ProductCategory.findById(parent);
    if (!parentCategory) return res.status(400).json({ success: false, message: '父级分类不存在' });
    if (parentCategory.parent) return res.status(400).json({ success: false, message: '商城分类最多支持两级' });
    resolvedParentId = parentCategory._id;
  }
  const count = await ProductCategory.countDocuments();
  const cat = await ProductCategory.create({ name: name.trim(), parent: resolvedParentId, sortOrder: Number.isFinite(Number(sortOrder)) ? Number(sortOrder) : count * 10 });
  res.json({ success: true, data: cat, message: '分类创建成功' });
});

const updateProductCategory = async (req, res) => {
  const category = await ProductCategory.findById(req.params.id);
  if (!category) return res.status(404).json({ success: false, message: '分类不存在' });
  const { name, parentId, parent = parentId, sortOrder } = req.body;
  if (name !== undefined) {
    if (!name?.trim()) return res.status(400).json({ success: false, message: '分类名称不能为空' });
    const duplicate = await ProductCategory.findOne({ name: name.trim(), _id: { $ne: category._id } });
    if (duplicate) return res.status(400).json({ success: false, message: '该分类名称已存在' });
    const previousName = category.name;
    category.name = name.trim();
    if (previousName !== category.name) await Product.updateMany({ category: previousName }, { $set: { category: category.name } });
  }
  if (parent !== undefined) {
    if (!parent) category.parent = null;
    else {
      if (String(parent) === String(category._id)) return res.status(400).json({ success: false, message: '不能选择自身作为父级分类' });
      const parentCategory = await ProductCategory.findById(parent);
      if (!parentCategory) return res.status(400).json({ success: false, message: '父级分类不存在' });
      if (parentCategory.parent) return res.status(400).json({ success: false, message: '商城分类最多支持两级' });
      if (await ProductCategory.exists({ parent: category._id })) return res.status(400).json({ success: false, message: '包含子分类的分类不能设为二级' });
      category.parent = parentCategory._id;
    }
  }
  if (sortOrder !== undefined && Number.isFinite(Number(sortOrder))) category.sortOrder = Number(sortOrder);
  await category.save();
  res.json({ success: true, data: category, message: '分类已更新' });
};

router.put('/product-categories/:id', adminAuth, updateProductCategory);
router.patch('/product-categories/:id', adminAuth, updateProductCategory);

// DELETE /api/admin/product-categories/:id
router.delete('/product-categories/:id', adminAuth, async (req, res) => {
  if (await ProductCategory.exists({ parent: req.params.id })) return res.status(400).json({ success: false, message: '请先删除该分类下的子分类' });
  await ProductCategory.findByIdAndDelete(req.params.id);
  res.json({ success: true, message: '分类已删除' });
});

// ── 商城产品管理 ──────────────────────────────────────────────────

function productPriceError({ name, category, originalPrice, status }) {
  const isIbd = category === '专病管理' && /IBD|炎症性肠病/i.test(String(name || ''));
  if (originalPrice === null || originalPrice === undefined || originalPrice === '') {
    if (isIbd && status !== 'on') return null;
    return '请填写商品原价';
  }
  if (!Number.isFinite(Number(originalPrice)) || Number(originalPrice) < 0) return '商品原价无效';
  if (isIbd && status === 'on' && Number(originalPrice) <= 0) return 'IBD 年度商品须先确认售价';
  return null;
}

function productPublicationError(product) {
  const priceError = productPriceError(product);
  if (priceError || product.status !== 'on') return priceError;
  return require('../utils/ibdServiceTerms').validatePublishedProduct(product);
}

// GET /api/admin/products
router.get('/products', adminAuth, async (req, res) => {
  const { name, category, status } = req.query;
  const filter = {};
  if (name) filter.name = new RegExp(name, 'i');
  if (category) filter.category = category;
  if (status) filter.status = status;
  const products = await Product.find(filter).select('-costPlanVersions').sort({ sortOrder: 1, createdAt: -1 }).lean();
  const { paidOrderCounts, displayedPaidOrderCount } = require('../utils/productPaidBuyers');
  const paidCounts = await paidOrderCounts(products);
  const materials = await require('../models/InventoryMaterial').find({ tenantId: req.admin.tenantId, linkedProductIds: { $in: products.map(p => p._id) } }).select('linkedProductIds').lean();
  const linkedIds = new Set(materials.flatMap(m => m.linkedProductIds.map(String)));
  res.json({ success: true, data: products.map(p => ({ ...p, usesSharedInventory: linkedIds.has(String(p._id)),
    onlinePaidOrders: paidCounts.get(String(p._id)) || 0, displayedPaidOrderCount: displayedPaidOrderCount(p, paidCounts) })) });
});

// Historical completed purchases can be entered from verified offline records; online purchases are counted from orders.
router.patch('/products/:id/historical-paid-orders', adminAuth, async (req, res) => {
  if (!['superadmin', 'manager'].includes(req.admin.role)) return res.status(403).json({ success: false, message: '无权限维护展示已购基数' });
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ success: false, message: '商品 ID 无效' });
  const body = req.body || {};
  const count = Number(body.count);
  const note = String(body.note || '').trim();
  const expectedUpdatedAt = new Date(body.expectedUpdatedAt);
  if (body.count === '' || body.count === null || body.count === undefined || !Number.isSafeInteger(count) || count < 0 || count > 1000000)
    return res.status(400).json({ success: false, message: '展示已购基数须为 0 至 1000000 的整数' });
  if (count > 0 && !note) return res.status(400).json({ success: false, message: '请填写设置依据' });
  if (note.length > 500 || Number.isNaN(expectedUpdatedAt.getTime()))
    return res.status(400).json({ success: false, message: '来源说明或商品版本无效' });
  const product = await Product.findOneAndUpdate({ _id: req.params.id, tenantId: req.admin.tenantId,
    updatedAt: expectedUpdatedAt }, { $set: { historicalPaidOrders: count,
      historicalPaidOrdersNote: note, historicalPaidOrdersUpdatedAt: new Date(),
      historicalPaidOrdersUpdatedBy: req.admin._id } }, { new: true, runValidators: true });
  if (!product) return res.status(409).json({ success: false, message: '商品已更新，请刷新后重试' });
  res.json({ success: true, data: { historicalPaidOrders: product.historicalPaidOrders }, message: '展示已购基数已更新' });
});

// 产品标准成本按版本配置；它是预算，不代替订单实际成本凭据。
router.get('/products/:id/cost-plan', adminAuth, async (req, res) => {
  if (!['superadmin', 'finance'].includes(req.admin.role)) return res.status(403).json({ success: false, message: '仅机构超管和财务可查看成本设置' });
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ success: false, message: '产品 ID 无效' });
  const product = await Product.findOne({ _id: req.params.id, tenantId: req.admin.tenantId })
    .select('name servicePrices skus costPlanVersion costPlanVersions').lean();
  if (!product) return res.status(404).json({ success: false, message: '产品不存在' });
  res.json({ success: true, data: { productId: product._id, name: product.name,
    version: product.costPlanVersion || 0,
    plan: (product.costPlanVersions || []).at(-1) || null,
    history: (product.costPlanVersions || []).map(row => ({ version: row.version, createdAt: row.createdAt, createdBy: row.createdBy })) } });
});

router.post('/products/:id/cost-plan', adminAuth, async (req, res) => {
  if (req.admin.role !== 'superadmin') return res.status(403).json({ success: false, message: '仅机构超管可设置产品标准成本' });
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ success: false, message: '产品 ID 无效' });
  const product = await Product.findOne({ _id: req.params.id, tenantId: req.admin.tenantId })
    .select('servicePrices skus costPlanVersion updatedAt').lean();
  if (!product) return res.status(404).json({ success: false, message: '产品不存在' });
  let normalized;
  try { normalized = require('../utils/productCostPlan').normalizeProductCostPlan(req.body, product); }
  catch (error) { return res.status(400).json({ success: false, message: error.message }); }
  if (normalized.expectedVersion !== (product.costPlanVersion || 0))
    return res.status(409).json({ success: false, message: '成本设置已由其他管理员更新，请刷新' });
  const nextVersion = normalized.expectedVersion + 1;
  const updated = await Product.findOneAndUpdate({ _id: product._id, tenantId: req.admin.tenantId,
    updatedAt: product.updatedAt,
    costPlanVersion: normalized.expectedVersion === 0 ? { $in: [0, null] } : normalized.expectedVersion },
  { $set: { costPlanVersion: nextVersion }, $push: { costPlanVersions: {
    version: nextVersion, defaultItems: normalized.defaultItems, scopes: normalized.scopes,
    note: normalized.note, createdBy: req.admin._id, createdAt: new Date(),
  } } }, { new: true }).select('costPlanVersion costPlanVersions').lean();
  if (!updated) return res.status(409).json({ success: false, message: '产品或成本设置已更新，请刷新后重试' });
  res.json({ success: true, data: { version: updated.costPlanVersion, plan: updated.costPlanVersions.at(-1) } });
});

// 从客户可见详情生成待人工审核的推荐规则，不落库、不自动启用。
router.post('/products/ai-draft', adminAuth, async (req, res) => {
  try {
    const { generateProductAiDraft } = require('../utils/productAiDraft');
    const draft = await generateProductAiDraft(req.body || {});
    res.json({ success: true, data: draft, message: '推荐规则草稿已生成，请审核后保存' });
  } catch (err) {
    const missing = err.message === '请先填写详情描述';
    res.status(missing ? 400 : 500).json({ success: false, message: missing ? err.message : `生成失败：${err.message}` });
  }
});

// POST /api/admin/products
async function validateProductSettlementConfig({ serviceItems, servicePrices, businessAllocations, originalPrice, staffPerformanceOverrides }, tenantId, productId = null) {
  if (businessAllocations !== undefined) {
    if (!Array.isArray(businessAllocations)) return '整单业务归属格式错误';
    if (businessAllocations.length && (servicePrices || []).length) return '有收费项目时请逐项设置业务归属';
    if (businessAllocations.length) {
      const error = await validateProductSettlementConfig({ servicePrices: [{ label: '整单', price: originalPrice, businessAllocations }] }, tenantId, productId);
      if (error) return error.replace('收费项目「整单」', '整单');
    }
  }
  if (servicePrices !== undefined) {
    if (!Array.isArray(servicePrices)) return '收费项目格式错误';
    const labels = servicePrices.map(row => String(row.label || '').trim());
    if (new Set(labels).size !== labels.length) return '收费项目名称不能重复';
    const roles = require('../utils/tenantScope').SERVICE_PERFORMER_ROLES;
    for (const price of servicePrices) {
      const performance = price.performanceConfig;
      if (performance != null) {
        const rule = performance.performanceRule || {};
        const roles = performance.servicePerformerRoles || [];
        const overrides = performance.staffPerformanceOverrides || [];
        if (performance.enabled !== true || !['none', 'percentage', 'fixedAmount'].includes(rule.ruleType)
          || !Array.isArray(roles) || !Array.isArray(overrides)
          || ['referrerRate', 'fulfillerRate'].some(key => !Number.isFinite(Number(rule[key] ?? 0)) || Number(rule[key] ?? 0) < 0 || Number(rule[key] ?? 0) > 100)
          || ['referrerAmount', 'fulfillerAmount'].some(key => !Number.isFinite(Number(rule[key] ?? 0)) || Number(rule[key] ?? 0) < 0)
          || roles.some(row => !require('../utils/tenantScope').SERVICE_PERFORMER_ROLES.includes(row.role)
            || !['none', 'percentage', 'fixedAmount'].includes(row.ruleType || 'percentage')
            || !Number.isFinite(Number(row.rate || 0)) || Number(row.rate || 0) < 0 || Number(row.rate || 0) > 100
            || !Number.isFinite(Number(row.amount || 0)) || Number(row.amount || 0) < 0))
          return `收费项目「${price.label}」的绩效规则无效`;
        const overrideError = await validateProductSettlementConfig({ staffPerformanceOverrides: overrides }, tenantId, productId);
        if (overrideError) return `收费项目「${price.label}」：${overrideError}`;
      }
      const rows = price.businessAllocations || [];
      if (!Array.isArray(rows)) return '收费项目业务归属格式错误';
      if (!rows.length) continue;
      const exactAmounts = rows.some(row => row.allocationAmountCents != null);
      const amountCents = Math.round(Number(price.price) * 100);
      if (!String(price.label || '').trim() || new Set(rows.map(row => row.key)).size !== rows.length
        || rows.some(row => !String(row.key || '').trim() || !String(row.name || '').trim()
          || !['service', 'product', 'enterprise'].includes(row.businessType || 'service')
          || (row.businessType === 'enterprise' ? row.teamRole !== 'enterpriseResource' : !roles.includes(row.teamRole))
          || !Number.isFinite(Number(row.revenueSharePercent)) || Number(row.revenueSharePercent) <= 0
          || (row.businessType === 'product' && !mongoose.isValidObjectId(row.childProductId)))
        || (exactAmounts
          ? !Number.isSafeInteger(amountCents) || amountCents <= 0
            || rows.some(row => !Number.isSafeInteger(Number(row.allocationAmountCents)) || Number(row.allocationAmountCents) <= 0)
            || rows.reduce((sum, row) => sum + Number(row.allocationAmountCents), 0) !== amountCents
          : Math.abs(rows.reduce((sum, row) => sum + Number(row.revenueSharePercent), 0) - 100) > 0.001))
        return `收费项目「${price.label}」的业务归属须完整填写且合计100%`;
      const ids = [...new Set(rows.filter(row => row.childProductId).map(row => String(row.childProductId)))];
      if (ids.some(id => !mongoose.isValidObjectId(id) || id === String(productId))) return '关联产品不能是当前产品';
      if (ids.length && await Product.countDocuments({ _id: { $in: ids }, tenantId }) !== ids.length)
        return '关联产品须来自本机构产品库';
    }
  }
  if (serviceItems !== undefined) {
    if (!Array.isArray(serviceItems)) return '子产品配置格式错误';
    const hasSeparateAllocations = (businessAllocations || []).length > 0
      || ((servicePrices || []).length > 0 && servicePrices.every(price => (price.businessAllocations || []).length > 0));
    const linked = serviceItems.filter(item => item.name || item.childProductId || Number(item.revenueSharePercent) > 0);
    if (linked.length) {
      if (linked.length !== serviceItems.length || linked.some(item => !String(item.name || '').trim())) return '团队归属项目须填写名称';
      if (!hasSeparateAllocations && Math.abs(linked.reduce((sum, item) => sum + Number(item.revenueSharePercent), 0) - 100) > 0.001)
        return '团队归属比例合计必须为100%';
      if (new Set(linked.map(item => item.key)).size !== linked.length) return '子项目标识不能重复';
      const roles = require('../utils/tenantScope').SERVICE_PERFORMER_ROLES;
      if (linked.some(item => !['service', 'product'].includes(item.businessType || 'service')
        || !roles.includes(item.teamRole) || !Number.isFinite(Number(item.revenueSharePercent))
        || Number(item.revenueSharePercent) < 0 || (!hasSeparateAllocations && Number(item.revenueSharePercent) <= 0)
        || (item.businessType === 'product' && !item.childProductId)))
        return '请为每个子项目选择团队并填写大于0的营收比例';
      const ids = linked.filter(item => item.childProductId).map(item => String(item.childProductId));
      if (ids.some(id => !mongoose.Types.ObjectId.isValid(id) || id === String(productId))) return '子产品不能是当前组合产品';
      const children = await Product.find({ _id: { $in: ids }, tenantId }).select('_id serviceItems').lean();
      if (new Set(children.map(row => String(row._id))).size !== new Set(ids).size) return '子产品必须来自本机构产品库';
      if (children.some(row => (row.serviceItems || []).some(item => item.childProductId))) return '暂不支持嵌套拆解的子产品';
    }
  }
  if (staffPerformanceOverrides !== undefined) {
    if (!Array.isArray(staffPerformanceOverrides)) return '个人佣金规则格式错误';
    const ids = staffPerformanceOverrides.map(row => String(row.staffId || ''));
    if (ids.some(id => !mongoose.Types.ObjectId.isValid(id)) || new Set(ids).size !== ids.length) return '员工规则不能重复或缺少人员';
    if (staffPerformanceOverrides.some(row => !['percentage', 'fixedAmount'].includes(row.ruleType)
      || ['referrerRate', 'fulfillerRate'].some(key => !Number.isFinite(Number(row[key] ?? 0)) || Number(row[key] ?? 0) < 0 || Number(row[key] ?? 0) > 100)
      || ['referrerAmount', 'fulfillerAmount'].some(key => !Number.isFinite(Number(row[key] ?? 0)) || Number(row[key] ?? 0) < 0)))
      return '个人佣金比例须为0–100%，固定金额不得为负';
    if (ids.length) {
      const staff = await Admin.find({ _id: { $in: ids }, tenantId }).select('_id').lean();
      if (staff.length !== ids.length) return '员工必须属于本机构';
    }
  }
  return null;
}

function productBusinessAttributionRequired({ status, servicePrices, businessAllocations, originalPrice }) {
  if (status !== 'on') return null;
  const prices = servicePrices || [];
  if (prices.length) {
    const missing = prices.find(price => Number(price.price) > 0 && !(price.businessAllocations || []).length);
    return missing ? `请先为收费项目「${missing.label}」完成业务归属拆解，再上架产品` : null;
  }
  return Number(originalPrice) > 0 && !(businessAllocations || []).length
    ? '请先完成整单业务归属拆解，再上架产品' : null;
}

router.post('/products', adminAuth, async (req, res) => {
  const { name, subtitle, images, originalPrice, servicePrices, businessAllocations, memberPrices, category, sortOrder, features, description, stock, stockLimited, status, performanceRule, servicePerformerRoles, serviceItems, staffPerformanceOverrides, fulfillmentType, paymentChannel, bookingRequired, deliveryRequired, serviceLocation, validityDays, refundPolicy, healthFundDeduction, memberBundle, skus, aiProfile, specialtyTerms } = req.body;
  const settlementError = await validateProductSettlementConfig({ serviceItems, servicePrices, businessAllocations, originalPrice, staffPerformanceOverrides }, req.admin.tenantId);
  if (settlementError) return res.status(400).json({ success: false, message: settlementError });
  const attributionError = productBusinessAttributionRequired({ status: status || 'off', servicePrices, businessAllocations, originalPrice });
  if (attributionError) return res.status(400).json({ success: false, message: attributionError });
  const fundRuleError = require('../utils/productFundRule').validateProductFundRule(healthFundDeduction)
    || (servicePrices || []).map(row => require('../utils/productFundRule').validateProductFundRule(row.healthFundDeduction)).find(Boolean);
  if (fundRuleError) return res.status(400).json({ success:false, message:fundRuleError });
  if (stock !== undefined && (!Number.isInteger(Number(stock)) || Number(stock) < 0)) return res.status(400).json({ success: false, message: '库存必须是非负整数' });
  if (!name || !category) return res.status(400).json({ success: false, message: '名称、分类为必填项' });
  const priceError = productPublicationError({ name, category, originalPrice, servicePrices, memberPrices, skus, specialtyTerms, status: status || 'off' });
  if (priceError) return res.status(400).json({ success: false, message: priceError });
  if (paymentChannel && !['wechat_pay', 'offline', 'both'].includes(paymentChannel)) {
    return res.status(400).json({ success: false, message: '真实服务商品仅支持普通微信支付或线下收款' });
  }
  const product = await Product.create({
    name, subtitle: subtitle || '', images: images || [],
    originalPrice: originalPrice === '' ? null : originalPrice, servicePrices: servicePrices || [], businessAllocations: businessAllocations || [], memberPrices: memberPrices || {},
    category, sortOrder: sortOrder ?? 999, features: features || [],
    description: description || '', stock: stock ?? 0, stockLimited: stockLimited === true || Number(stock) > 0, status: status || 'off',
    performanceRule: performanceRule || undefined,
    servicePerformerRoles: servicePerformerRoles || [],
    serviceItems: serviceItems || [],
    staffPerformanceOverrides: staffPerformanceOverrides || [],
    fulfillmentType: fulfillmentType || 'offline_service', paymentChannel: paymentChannel || 'wechat_pay',
    bookingRequired: bookingRequired !== false, deliveryRequired: !!deliveryRequired,
    serviceLocation: serviceLocation || '', validityDays: validityDays || 365,
    specialtyTerms: specialtyTerms || undefined,
    refundPolicy: refundPolicy || undefined, healthFundDeduction, memberBundle: memberBundle || undefined, skus: skus || [],
    aiProfile: require('../utils/productAiProfile').normalizeAiProfile(aiProfile),
  });
  res.json({ success: true, data: product, message: '产品创建成功' });
});

// PUT /api/admin/products/:id
router.put('/products/:id', adminAuth, async (req, res) => {
  const { name, subtitle, images, originalPrice, servicePrices, businessAllocations, memberPrices, category, sortOrder, features, description, stock, stockLimited, status, performanceRule, servicePerformerRoles, serviceItems, staffPerformanceOverrides, fulfillmentType, paymentChannel, bookingRequired, deliveryRequired, serviceLocation, validityDays, refundPolicy, healthFundDeduction, memberBundle, skus, aiProfile, specialtyTerms } = req.body;
  const fundRuleError = healthFundDeduction === undefined ? null : require('../utils/productFundRule').validateProductFundRule(healthFundDeduction);
  if (fundRuleError) return res.status(400).json({ success:false, message:fundRuleError });
  if (stock !== undefined && (!Number.isInteger(Number(stock)) || Number(stock) < 0)) return res.status(400).json({ success: false, message: '库存必须是非负整数' });
  if (paymentChannel && !['wechat_pay', 'offline', 'both'].includes(paymentChannel)) {
    return res.status(400).json({ success: false, message: '真实服务商品仅支持普通微信支付或线下收款' });
  }
  const existingProduct = await Product.findById(req.params.id);
  if (!existingProduct) return res.status(404).json({ success: false, message: '产品不存在' });
  const mergedServicePrices = servicePrices?.map(price => ({ ...price,
    healthFundDeduction: price.healthFundDeduction === undefined
      ? existingProduct.servicePrices.find(row => row.label === price.label)?.healthFundDeduction
      : price.healthFundDeduction,
    performanceConfig: price.performanceConfig === undefined
      ? existingProduct.servicePrices.find(row => row.label === price.label)?.performanceConfig || null
      : price.performanceConfig,
  }));
  const mergedServiceItems = serviceItems?.map(item => ({ ...item,
    performers: item.performers === undefined
      ? existingProduct.serviceItems.find(row => row.key === item.key)?.performers || []
      : item.performers,
  }));
  const specRuleError = (mergedServicePrices || []).map(row => require('../utils/productFundRule').validateProductFundRule(row.healthFundDeduction?.mode ? row.healthFundDeduction : existingProduct.healthFundDeduction)).find(Boolean);
  if (specRuleError) return res.status(400).json({ success:false, message:specRuleError });
  const settlementError = await validateProductSettlementConfig({ serviceItems, servicePrices, businessAllocations,
    originalPrice: originalPrice === undefined ? existingProduct.originalPrice : originalPrice,
    staffPerformanceOverrides }, req.admin.tenantId, existingProduct._id);
  if (settlementError) return res.status(400).json({ success: false, message: settlementError });
  const attributionError = productBusinessAttributionRequired({ status: status ?? existingProduct.status,
    servicePrices: servicePrices ?? existingProduct.servicePrices,
    businessAllocations: businessAllocations ?? existingProduct.businessAllocations,
    originalPrice: originalPrice ?? existingProduct.originalPrice });
  if (attributionError) return res.status(400).json({ success: false, message: attributionError });
  const sharedInventory = existingProduct.inventoryTracking?.enabled || await require('../models/InventoryMaterial').exists({ tenantId: req.admin.tenantId, linkedProductIds: existingProduct._id });
  if (sharedInventory && stock !== undefined && Number(stock) !== Number(existingProduct.stock)) return res.status(409).json({ success: false, message: '已启用物资台账，请通过入库或盘点调整库存' });
  const priceError = productPublicationError({ name: name ?? existingProduct.name, category: category ?? existingProduct.category,
    originalPrice: originalPrice === undefined ? existingProduct.originalPrice : originalPrice,
    servicePrices: servicePrices ?? existingProduct.servicePrices, memberPrices: memberPrices ?? existingProduct.memberPrices,
    skus: skus ?? existingProduct.skus,
    specialtyTerms: specialtyTerms ?? existingProduct.specialtyTerms, status: status ?? existingProduct.status });
  if (priceError) return res.status(400).json({ success: false, message: priceError });
  const updateData = { name, subtitle, images, originalPrice,
    ...(servicePrices !== undefined ? { servicePrices: mergedServicePrices } : {}),
    ...(businessAllocations !== undefined ? { businessAllocations } : {}), memberPrices, category, sortOrder, features, description, stock, status,
    ...(performanceRule !== undefined ? { performanceRule } : {}),
    ...(servicePerformerRoles !== undefined ? { servicePerformerRoles } : {}),
    ...(serviceItems !== undefined ? { serviceItems: mergedServiceItems } : {}),
    ...(staffPerformanceOverrides !== undefined ? { staffPerformanceOverrides } : {}),
    fulfillmentType, paymentChannel, bookingRequired, deliveryRequired, serviceLocation, validityDays, refundPolicy,
    ...(healthFundDeduction !== undefined ? { healthFundDeduction } : {}), memberBundle: memberBundle || { enabled:false }, skus: skus || [] };
  if (originalPrice === '') updateData.originalPrice = null;
  if (specialtyTerms !== undefined) updateData.specialtyTerms = specialtyTerms;
  if (stock !== undefined) updateData.stockLimited = stockLimited === true || Number(stock) > 0;
  if (sharedInventory) { delete updateData.stock; delete updateData.stockLimited; }
  // 兼容尚未升级的管理端：请求未携带 aiProfile 时保留原配置，避免普通产品编辑意外关闭 AI 推荐。
  if (aiProfile !== undefined) updateData.aiProfile = require('../utils/productAiProfile').normalizeAiProfile(aiProfile);
  const product = await Product.findByIdAndUpdate(req.params.id, updateData, { new: true });
  if (!product) return res.status(404).json({ success: false, message: '产品不存在' });
  res.json({ success: true, data: product, message: '产品更新成功' });
});

// Commission rules are edited independently of catalog pricing and business attribution.
router.patch('/products/:id/commission-rules', adminAuth, async (req, res) => {
  const product = await Product.findOne({ _id: req.params.id, tenantId: req.admin.tenantId });
  if (!product) return res.status(404).json({ success: false, message: '产品不存在' });
  const { expectedUpdatedAt, performanceRule, servicePerformerRoles, staffPerformanceOverrides, servicePrices, serviceItems } = req.body;
  if (!expectedUpdatedAt || !Number.isFinite(new Date(expectedUpdatedAt).getTime()))
    return res.status(400).json({ success: false, message: '缺少产品版本，请刷新后重试' });
  if (!performanceRule || !['none', 'percentage', 'fixedAmount'].includes(performanceRule.ruleType)
    || ['referrerRate', 'fulfillerRate'].some(key => !Number.isFinite(Number(performanceRule[key] ?? 0)) || Number(performanceRule[key] ?? 0) < 0 || Number(performanceRule[key] ?? 0) > 100)
    || ['referrerAmount', 'fulfillerAmount'].some(key => !Number.isFinite(Number(performanceRule[key] ?? 0)) || Number(performanceRule[key] ?? 0) < 0))
    return res.status(400).json({ success: false, message: '员工推广／服务规则无效' });
  const validRoles = require('../utils/tenantScope').SERVICE_PERFORMER_ROLES;
  const validPerformers = rows => Array.isArray(rows) && rows.every(row => validRoles.includes(row.role)
    && ['none', 'percentage', 'fixedAmount'].includes(row.ruleType || 'percentage')
    && Number.isFinite(Number(row.rate || 0)) && Number(row.rate || 0) >= 0 && Number(row.rate || 0) <= 100
    && Number.isFinite(Number(row.amount || 0)) && Number(row.amount || 0) >= 0);
  if (!validPerformers(servicePerformerRoles) || !Array.isArray(servicePrices) || !Array.isArray(serviceItems)
    || servicePrices.length !== product.servicePrices.length || serviceItems.length !== product.serviceItems.length
    || new Set(servicePrices.map(row => row.label)).size !== servicePrices.length
    || new Set(serviceItems.map(row => row.key)).size !== serviceItems.length
    || servicePrices.some(row => !product.servicePrices.some(current => current.label === row.label))
    || serviceItems.some(row => !product.serviceItems.some(current => current.key === row.key) || !validPerformers(row.performers || [])))
    return res.status(400).json({ success: false, message: '收费项目或服务子项已变化，请刷新后重试' });
  const prices = product.servicePrices.map(current => ({ ...current.toObject(),
    performanceConfig: servicePrices.find(row => row.label === current.label)?.performanceConfig || null }));
  const items = product.serviceItems.map(current => ({ ...current.toObject(),
    performers: serviceItems.find(row => row.key === current.key)?.performers || [] }));
  const error = await validateProductSettlementConfig({ servicePrices: prices, staffPerformanceOverrides }, req.admin.tenantId, product._id);
  if (error) return res.status(400).json({ success: false, message: error });
  const updated = await Product.findOneAndUpdate({ _id: product._id, tenantId: req.admin.tenantId,
    updatedAt: new Date(expectedUpdatedAt) }, { $set: { performanceRule, servicePerformerRoles,
    staffPerformanceOverrides, servicePrices: prices, serviceItems: items } }, { new: true, runValidators: true });
  if (!updated) return res.status(409).json({ success: false, message: '产品已被其他人修改，请刷新后重试' });
  res.json({ success: true, data: updated, message: '佣金规则已保存' });
});

router.patch('/products/:id/health-fund-deduction', adminAuth, async (req, res) => {
  const error = require('../utils/productFundRule').validateProductFundRule(req.body);
  if (error) return res.status(400).json({ success:false, message:error });
  const mode = req.body.mode;
  const value = mode === 'percentage' ? Number(req.body.value) : 0;
  if (req.body.specificationLabel !== undefined) {
    const label = String(req.body.specificationLabel);
    const product = await Product.findOneAndUpdate(
      { _id:req.params.id, 'servicePrices.label':label },
      { $set:{ 'servicePrices.$.healthFundDeduction':{ mode, value } } },
      { new:true, runValidators:true }
    );
    if (!product) return res.status(404).json({ success:false, message:'商品收费规格不存在，请刷新后重试' });
    return res.json({ success:true, data:product.servicePrices.find(row=>row.label===label)?.healthFundDeduction, message:'收费规格健康礼遇金抵扣规则已更新' });
  }
  const product = await Product.findByIdAndUpdate(
    req.params.id,
    { $set: { healthFundDeduction: { mode, value } } },
    { new: true, runValidators: true }
  );
  if (!product) return res.status(404).json({ success: false, message: '产品不存在' });
  res.json({ success: true, data: product.healthFundDeduction, message: '商品健康基金抵扣规则已更新' });
});

// PATCH /api/admin/products/:id/toggle
router.patch('/products/:id/toggle', adminAuth, async (req, res) => {
  const product = await Product.findById(req.params.id);
  if (!product) return res.status(404).json({ success: false, message: '产品不存在' });
  const nextStatus = product.status === 'on' ? 'off' : 'on';
  const priceError = productPublicationError({ name: product.name, category: product.category, originalPrice: product.originalPrice,
    servicePrices: product.servicePrices, memberPrices: product.memberPrices, skus: product.skus, specialtyTerms: product.specialtyTerms, status: nextStatus });
  if (priceError) return res.status(400).json({ success: false, message: priceError });
  product.status = nextStatus;
  await product.save();
  res.json({ success: true, data: product, message: product.status === 'on' ? '产品已上架' : '产品已下架' });
});

// PATCH /api/admin/products/batch-toggle
router.patch('/products/batch-toggle', adminAuth, async (req, res) => {
  const { ids, status } = req.body;
  if (!ids || !ids.length || !['on', 'off'].includes(status)) {
    return res.status(400).json({ success: false, message: '参数错误' });
  }
  if (status === 'on') {
    const selected = await Product.find({ _id: { $in: ids } });
    const blocked = selected.find(product => productPublicationError({ name: product.name, category: product.category, originalPrice: product.originalPrice,
      servicePrices: product.servicePrices, memberPrices: product.memberPrices, skus: product.skus, specialtyTerms: product.specialtyTerms, status }));
    if (blocked) return res.status(400).json({ success: false, message: `${blocked.name}：${productPublicationError({ name: blocked.name, category: blocked.category, originalPrice: blocked.originalPrice,
      servicePrices: blocked.servicePrices, memberPrices: blocked.memberPrices, skus: blocked.skus, specialtyTerms: blocked.specialtyTerms, status })}` });
  }
  await Product.updateMany({ _id: { $in: ids } }, { status });
  res.json({ success: true, message: `已批量${status === 'on' ? '上架' : '下架'} ${ids.length} 件产品` });
});

// DELETE /api/admin/products/:id
router.delete('/products/:id', adminAuth, async (req, res) => {
  const tracked = await Product.findById(req.params.id).select('inventoryTracking');
  if (tracked?.inventoryTracking?.enabled || await require('../models/InventoryMaterial').exists({ tenantId: req.admin.tenantId, linkedProductIds: req.params.id })) return res.status(409).json({ success: false, message: '已启用物资台账的商品不能删除，请下架' });
  const product = await Product.findByIdAndDelete(req.params.id);
  if (!product) return res.status(404).json({ success: false, message: '产品不存在' });
  res.json({ success: true, message: '产品已删除' });
});

// ── 合作伙伴管理 ──────────────────────────────────────────────────

// GET /api/admin/partners
router.get('/partners', adminAuth, async (req, res) => {
  const { name, category, status } = req.query;
  const filter = {};
  if (name) filter.name = new RegExp(name, 'i');
  if (category) filter.category = category;
  if (status) filter.status = status;
  const partners = await Partner.find(filter).sort({ sortOrder: 1, createdAt: -1 });
  res.json({ success: true, data: partners });
});

// POST /api/admin/partners
router.post('/partners', adminAuth, async (req, res) => {
  const { name, category, logo, description, contactPhone, sortOrder, status } = req.body;
  if (!name || !category) return res.status(400).json({ success: false, message: '名称、分类为必填项' });
  const partner = await Partner.create({
    name, category, logo: logo || '', description: description || '',
    contactPhone: contactPhone || '', sortOrder: sortOrder ?? 999, status: status || 'on',
  });
  res.json({ success: true, data: partner, message: '合作伙伴创建成功' });
});

// PUT /api/admin/partners/:id
router.put('/partners/:id', adminAuth, async (req, res) => {
  const { name, category, logo, description, contactPhone, sortOrder, status } = req.body;
  const partner = await Partner.findByIdAndUpdate(
    req.params.id,
    { name, category, logo, description, contactPhone, sortOrder, status },
    { new: true }
  );
  if (!partner) return res.status(404).json({ success: false, message: '合作伙伴不存在' });
  res.json({ success: true, data: partner, message: '合作伙伴更新成功' });
});

// PATCH /api/admin/partners/:id/toggle
router.patch('/partners/:id/toggle', adminAuth, async (req, res) => {
  const partner = await Partner.findById(req.params.id);
  if (!partner) return res.status(404).json({ success: false, message: '合作伙伴不存在' });
  partner.status = partner.status === 'on' ? 'off' : 'on';
  await partner.save();
  res.json({ success: true, data: partner, message: partner.status === 'on' ? '合作伙伴已上架' : '合作伙伴已下架' });
});

// DELETE /api/admin/partners/:id（同时删除该合作伙伴名下所有权益）
router.delete('/partners/:id', adminAuth, async (req, res) => {
  const partner = await Partner.findByIdAndDelete(req.params.id);
  if (!partner) return res.status(404).json({ success: false, message: '合作伙伴不存在' });
  await PartnerBenefit.deleteMany({ partner: req.params.id });
  res.json({ success: true, message: '合作伙伴及其权益已删除' });
});

// ── 合作伙伴权益管理 ──────────────────────────────────────────────
async function validPartnerBenefitTypeIds(values) {
  if (!Array.isArray(values) || values.length > 100) return null;
  const ids = [...new Set(values.map(String))];
  if (ids.some(id => !/^[a-f\d]{24}$/i.test(id))) return null;
  if (!ids.length) return [];
  const types = await MemberType.find({ _id: { $in: ids }, active: true }).select('_id parent').lean();
  return types.length === ids.length && types.every(type => !!type.parent) ? ids : null;
}

// GET /api/admin/partner-benefits?partnerId=
router.get('/partner-benefits', adminAuth, async (req, res) => {
  const { partnerId, status } = req.query;
  const filter = {};
  if (partnerId) filter.partner = partnerId;
  if (status) filter.status = status;
  const benefits = await PartnerBenefit.find(filter).populate('partner', 'name category logo').sort({ sortOrder: 1, createdAt: -1 });
  res.json({ success: true, data: benefits });
});

// POST /api/admin/partner-benefits
router.post('/partner-benefits', adminAuth, async (req, res) => {
  const { partner, title, subtitle, images, description, usageGuide, visibleMemberTypes, visibleMemberTypeIds, sortOrder, status } = req.body;
  if (!partner || !title) return res.status(400).json({ success: false, message: '合作伙伴、权益标题为必填项' });
  const typeIds = visibleMemberTypeIds === undefined ? [] : await validPartnerBenefitTypeIds(visibleMemberTypeIds);
  if (typeIds === null) return res.status(400).json({ success: false, message: '请选择有效的 Admin 会员类型' });
  const benefit = await PartnerBenefit.create({
    partner, title, subtitle: subtitle || '', images: images || [],
    description: description || '', usageGuide: usageGuide || '',
    visibleMemberTypes: visibleMemberTypes || [], visibleMemberTypeIds: typeIds, sortOrder: sortOrder ?? 999, status: status || 'on',
  });
  res.json({ success: true, data: benefit, message: '权益创建成功' });
});

// PUT /api/admin/partner-benefits/:id
router.put('/partner-benefits/:id', adminAuth, async (req, res) => {
  const { partner, title, subtitle, images, description, usageGuide, visibleMemberTypes, visibleMemberTypeIds, sortOrder, status } = req.body;
  const typeIds = visibleMemberTypeIds === undefined ? undefined : await validPartnerBenefitTypeIds(visibleMemberTypeIds);
  if (typeIds === null) return res.status(400).json({ success: false, message: '请选择有效的 Admin 会员类型' });
  const benefit = await PartnerBenefit.findByIdAndUpdate(
    req.params.id,
    { partner, title, subtitle, images, description, usageGuide, visibleMemberTypes, ...(typeIds === undefined ? {} : { visibleMemberTypeIds: typeIds }), sortOrder, status },
    { new: true }
  );
  if (!benefit) return res.status(404).json({ success: false, message: '权益不存在' });
  res.json({ success: true, data: benefit, message: '权益更新成功' });
});

// PATCH /api/admin/partner-benefits/:id/toggle
router.patch('/partner-benefits/:id/toggle', adminAuth, async (req, res) => {
  const benefit = await PartnerBenefit.findById(req.params.id);
  if (!benefit) return res.status(404).json({ success: false, message: '权益不存在' });
  benefit.status = benefit.status === 'on' ? 'off' : 'on';
  await benefit.save();
  res.json({ success: true, data: benefit, message: benefit.status === 'on' ? '权益已上架' : '权益已下架' });
});

// DELETE /api/admin/partner-benefits/:id
router.delete('/partner-benefits/:id', adminAuth, async (req, res) => {
  const benefit = await PartnerBenefit.findByIdAndDelete(req.params.id);
  if (!benefit) return res.status(404).json({ success: false, message: '权益不存在' });
  res.json({ success: true, message: '权益已删除' });
});

// ── 企业客户管理（B2B2C）──────────────────────────────────────────
// 仅超级管理员可维护；企业HR自身数据通过 /api/enterprise-hr 独立只读接口访问，不复用此处

// 企业共享健康基金独立于个人基金和 HR 手工台账。充值必须有真实入账依据。
router.get('/enterprises/:id/shared-funds', adminAuth, async (req, res) => {
  if (!['superadmin', 'platformSuper'].includes(req.admin.role)) return res.status(403).json({ success: false, message: '仅超级管理员可查看共享基金账本' });
  const EnterpriseSharedFund = require('../models/EnterpriseSharedFund');
  const enterprise = await Enterprise.findById(req.params.id).lean();
  if (!enterprise) return res.status(404).json({ success: false, message: '企业不存在' });
  const accounts = await EnterpriseSharedFund.find({ enterpriseId: enterprise._id }).sort({ year: -1 }).lean();
  res.json({ success: true, data: accounts.map(account => ({
    ...require('../utils/enterpriseSharedFund').summary(account, enterprise),
    credits: Object.values(account.credits || {}), entryCount: Object.keys(account.entries || {}).length,
  })) });
});

router.put('/enterprises/:id/shared-funds/:year', adminAuth, async (req, res) => {
  if (!['superadmin', 'platformSuper'].includes(req.admin.role)) return res.status(403).json({ success: false, message: '仅超级管理员可配置共享基金' });
  const year = Number(req.params.year);
  if (!Array.isArray(req.body?.policyIds) || !Array.isArray(req.body?.productIds)) return res.status(400).json({ success: false, message: '请提供保险方案和商品清单' });
  const policyIds = [...new Set(req.body.policyIds.map(String))];
  const productIds = [...new Set(req.body.productIds.map(String))];
  if (!Number.isInteger(year) || year < 2020 || year > 2100 ||
    [...policyIds, ...productIds].some(id => !mongoose.isValidObjectId(id))) return res.status(400).json({ success: false, message: '年度或关联编号无效' });
  try {
    const shared = require('../utils/enterpriseSharedFund');
    await shared.validateConfiguration(req.params.id, year, policyIds, productIds);
    if (req.body.enabled && (!policyIds.length || !productIds.length)) return res.status(400).json({ success: false, message: '启用前请逐项选择保险方案和商品' });
    const EnterpriseSharedFund = require('../models/EnterpriseSharedFund');
    // The model is loaded lazily and production can disable startup schema
    // writes. Create the unique key before the first account upsert.
    await EnterpriseSharedFund.collection.createIndex({ enterpriseId: 1, year: 1 }, { unique: true, name: 'enterpriseId_1_year_1' });
    const account = await EnterpriseSharedFund.findOneAndUpdate(
      { enterpriseId: req.params.id, year },
      { $set: { enabled: req.body.enabled === true, policyIds, productIds }, $setOnInsert: { creditedCents: 0, availableCents: 0, reservedCents: 0, spentCents: 0 } },
      { upsert: true, new: true, runValidators: true },
    );
    res.json({ success: true, data: shared.summary(account, await Enterprise.findById(req.params.id)), message: '共享基金规则已保存' });
  } catch (err) { res.status(err.status || 400).json({ success: false, message: err.message }); }
});

router.post('/enterprises/:id/shared-funds/:year/credits', adminAuth, async (req, res) => {
  if (!['superadmin', 'platformSuper'].includes(req.admin.role)) return res.status(403).json({ success: false, message: '仅超级管理员可确认基金入账' });
  const { cents } = require('../utils/checkoutAmounts');
  let amountCents;
  try { amountCents = cents(req.body.amount); }
  catch { return res.status(400).json({ success: false, message: '入账金额无效' }); }
  const key = String(req.body.reference || '').trim();
  const source = String(req.body.source || '').trim();
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || !/^[A-Za-z0-9_-]{8,64}$/.test(key) ||
    !['企业自有', '平台赠送'].includes(source) || !String(req.body.note || '').trim()) {
    return res.status(400).json({ success: false, message: '请输入正数金额、来源、入账凭证号和备注' });
  }
  const EnterpriseSharedFund = require('../models/EnterpriseSharedFund');
  const path = `credits.${key}`;
  const account = await EnterpriseSharedFund.findOneAndUpdate({ enterpriseId: req.params.id, year: Number(req.params.year), [path]: { $exists: false } }, {
    $inc: { creditedCents: amountCents, availableCents: amountCents },
    $set: { [path]: { reference: key, source, amount: amountCents / 100, note: String(req.body.note).trim(), at: new Date(), by: String(req.admin._id) } },
  }, { new: true });
  if (!account) return res.status(409).json({ success: false, message: '账本未建立或该凭证号已入账，请核对后重试' });
  res.json({ success: true, data: require('../utils/enterpriseSharedFund').summary(account, await Enterprise.findById(req.params.id)), message: '入账成功' });
});

router.post('/enterprises/:id/shared-funds/:year/reconcile', adminAuth, async (req, res) => {
  if (!['superadmin', 'platformSuper'].includes(req.admin.role)) return res.status(403).json({ success: false, message: '仅超级管理员可核对共享基金账本' });
  const account = await require('../models/EnterpriseSharedFund').findOne({ enterpriseId: req.params.id, year: Number(req.params.year) }).lean();
  if (!account) return res.status(404).json({ success: false, message: '账本不存在' });
  try { res.json({ success: true, data: await require('../utils/enterpriseSharedFund').reconcile(account) }); }
  catch (err) { res.status(409).json({ success: false, message: err.message }); }
});

// GET /api/admin/enterprises
router.get('/enterprises', adminAuth, async (req, res) => {
  const { name, status } = req.query;
  const filter = {};
  if (name) filter.name = new RegExp(name, 'i');
  if (status) filter.status = status;
  const enterprises = await Enterprise.find(filter).sort({ createdAt: -1 });
  // 附带每个企业当前已分配的员工数
  const withSeatsUsed = await Promise.all(enterprises.map(async (e) => {
    const seatsUsed = await User.countDocuments({ enterpriseId: e._id, enterpriseAssociationType: { $ne: 'dependent' } });
    const dependentsCount = await User.countDocuments({ enterpriseId: e._id, enterpriseAssociationType: 'dependent' });
    return { ...e.toObject(), seatsUsed, dependentsCount };
  }));
  res.json({ success: true, data: withSeatsUsed });
});

// POST /api/admin/enterprises
async function normalizeEnterpriseServicePackageIds(value) {
  const ids = [...new Set((Array.isArray(value) ? value : []).map(String).filter(mongoose.isValidObjectId))];
  if (!ids.length) return [];
  const rows = await ServicePackage.find({ _id: { $in: ids } }).select('_id').lean();
  if (rows.length !== ids.length) throw Object.assign(new Error('所选服务包不存在或已删除'), { statusCode: 400 });
  return rows.map(row => row._id);
}

router.post('/enterprises', adminAuth, async (req, res) => {
  const { name, creditCode, contactName, contactPhone, contactEmail, logo, contractStartAt, contractEndAt, seatsTotal, packageType, servicePackageIds, status, note, healthFundPaymentRule } = req.body;
  if (!name) return res.status(400).json({ success: false, message: '企业名称为必填项' });
  const enterprise = await Enterprise.create({
    name, creditCode: creditCode || '', contactName: contactName || '', contactPhone: contactPhone || '',
    contactEmail: contactEmail || '', logo: logo || '', contractStartAt: contractStartAt || null,
    contractEndAt: contractEndAt || null, seatsTotal: seatsTotal ?? 0, packageType: packageType || '', servicePackageIds: await normalizeEnterpriseServicePackageIds(servicePackageIds),
    status: status || 'active', note: note || '', healthFundPaymentRule: healthFundPaymentRule || undefined,
  });
  res.json({ success: true, data: enterprise, message: '企业客户创建成功' });
});

// PUT /api/admin/enterprises/:id
router.put('/enterprises/:id', adminAuth, async (req, res) => {
  const { name, creditCode, contactName, contactPhone, contactEmail, logo, contractStartAt, contractEndAt, seatsTotal, packageType, servicePackageIds, status, note, healthFundPaymentRule } = req.body;
  const enterprise = await Enterprise.findByIdAndUpdate(
    req.params.id,
    { name, creditCode, contactName, contactPhone, contactEmail, logo, contractStartAt, contractEndAt, seatsTotal, packageType, servicePackageIds: await normalizeEnterpriseServicePackageIds(servicePackageIds), status, note, healthFundPaymentRule },
    { new: true }
  );
  if (!enterprise) return res.status(404).json({ success: false, message: '企业不存在' });
  res.json({ success: true, data: enterprise, message: '企业信息已更新' });
});

// DELETE /api/admin/enterprises/:id
router.delete('/enterprises/:id', adminAuth, async (req, res) => {
  if (await EnterpriseServiceRecord.exists({ enterpriseId: req.params.id })) {
    return res.status(409).json({ success: false, message: '该企业已有历年服务记录，请保留企业档案' });
  }
  const account = await require('../models/EnterpriseSharedFund').exists({ enterpriseId: req.params.id, creditedCents: { $gt: 0 } });
  if (account) return res.status(409).json({ success: false, message: '该企业有共享基金账本，请先完成财务对账，不能直接删除' });
  const seatsUsed = await User.countDocuments({ enterpriseId: req.params.id });
  if (seatsUsed > 0) {
    return res.status(400).json({ success: false, message: `该企业名下还有 ${seatsUsed} 名员工，请先解除关联再删除` });
  }
  const enterprise = await Enterprise.findByIdAndDelete(req.params.id);
  if (!enterprise) return res.status(404).json({ success: false, message: '企业不存在' });
  await Admin.deleteMany({ enterpriseId: req.params.id, role: 'enterprise_hr' }); // 一并清理HR账号
  res.json({ success: true, message: '企业客户已删除' });
});

// PUT /api/admin/enterprises/:id/hr-data —— 录入/更新某年度的HR看板数据（体检/保险/费用，手工录入）
router.put('/enterprises/:id/hr-data', adminAuth, async (req, res) => {
  if (!['superadmin', 'platformSuper'].includes(req.admin.role)) return res.status(403).json({ success: false, message: '仅超级管理员可录入企业财务数据' });
  const { year, data } = req.body;
  if (!year) return res.status(400).json({ success: false, message: '请指定年度' });
  const enterprise = await Enterprise.findById(req.params.id);
  if (!enterprise) return res.status(404).json({ success: false, message: '企业不存在' });

  const num = (v) => (v === '' || v === null || v === undefined ? 0 : Number(v) || 0);
  const optionalAmount = (v) => (v === '' || v === null || v === undefined ? null : Number(v));
  const str = (v) => (v || '').trim();
  const insuranceAmounts = ['insurancePremiumTotal', 'insurancePaidClaimsTotal', 'insurancePendingClaimsTotal'];
  if (insuranceAmounts.some(key => {
    const value = optionalAmount(data?.[key]);
    return value !== null && (!Number.isFinite(value) || value < 0);
  })) return res.status(400).json({ success: false, message: '保费和赔付金额须为非负数字' });
  if (data?.insuranceClaimsAsOf && !/^\d{4}-\d{2}-\d{2}$/.test(data.insuranceClaimsAsOf)) {
    return res.status(400).json({ success: false, message: '赔付统计截止日格式无效' });
  }
  // 附件列表清洗：[{ name, url }]，过滤掉没有url的脏数据
  const cleanAttachments = (arr) => Array.isArray(arr)
    ? arr.filter(a => (a?.url || '').trim()).map(a => ({ name: (a?.name || '').trim() || '附件', url: a.url.trim() }))
    : [];
  const clean = {
    seatsTotal:    num(data?.seatsTotal),   // 该年度采购名额（按年度录入，不同年度采购批次/类型可能不同）
    examOrg:       (data?.examOrg || '').trim(),
    examCount:     num(data?.examCount),
    examUnitPrice: num(data?.examUnitPrice),  // 保留兼容：总体客单价
    // 客单价按人群细分（男性/已婚女性/未婚女性）
    examUnitPriceMale:          num(data?.examUnitPriceMale),
    examUnitPriceMarriedFemale: num(data?.examUnitPriceMarriedFemale),
    examUnitPriceSingleFemale:  num(data?.examUnitPriceSingleFemale),
    examTotal:     num(data?.examTotal),
    examStartAt:   str(data?.examStartAt),    // 体检服务起止（三维度时间各不相同，各自记）
    examEndAt:     str(data?.examEndAt),
    examAttachments: cleanAttachments(data?.examAttachments),   // 体检服务合约附件
    insurerName:   (data?.insurerName || '').trim(),
    insuredCount:  num(data?.insuredCount),   // 保留兼容：参保总人数
    // 参保人数按人群细分（高管/配偶/孩子）；字段名 insuredFamilyCount 沿用（改名会丢历史数据）
    insuredExecCount:   num(data?.insuredExecCount),
    insuredFamilyCount: num(data?.insuredFamilyCount),
    insuredChildCount:  num(data?.insuredChildCount),
    insuredAmount: num(data?.insuredAmount),
    insurancePremiumTotal: optionalAmount(data?.insurancePremiumTotal), // 企业实付总保费，含参保员工及家属
    insurancePaidClaimsTotal: optionalAmount(data?.insurancePaidClaimsTotal), // 截止日已核算赔付
    insurancePendingClaimsTotal: optionalAmount(data?.insurancePendingClaimsTotal), // 已报未核算/未决估算，不与已核算赔付混用
    insuranceClaimsAsOf: str(data?.insuranceClaimsAsOf),
    insuredStartAt: str(data?.insuredStartAt),  // 高端险起止
    insuredEndAt:   str(data?.insuredEndAt),
    insuredAttachments: cleanAttachments(data?.insuredAttachments),   // 保险服务合约附件
    healthMgmtCount: num(data?.healthMgmtCount),   // 健康管理服务人数
    healthMgmtFee: num(data?.healthMgmtFee),
    healthMgmtStartAt: str(data?.healthMgmtStartAt),  // 健康管理服务起止
    healthMgmtEndAt:   str(data?.healthMgmtEndAt),
    healthMgmtAttachments: cleanAttachments(data?.healthMgmtAttachments),   // 健康管理服务合约附件
    // 付费健康管理服务清单：name+频次+具体内容
    otherServices: Array.isArray(data?.otherServices)
      ? data.otherServices.filter(s => (s?.name || '').trim()).map(s => ({
          name: s.name.trim(),
          frequency: (s?.frequency || '').trim(),   // 服务频次/频率，如"每季度1次""全年4场"
          detail: (s?.detail || '').trim(),   // 具体服务内容说明
        }))
      : [],
    // 企业健康基金：充值流水（区分企业自有/平台赠送）+ 已用金额；总额/余额由系统算
    healthFund: (() => {
      const transactions = Array.isArray(data?.healthFund?.transactions)
        ? data.healthFund.transactions
            .filter(t => num(t?.amount) > 0)
            .map(t => ({
              source: ['企业自有', '平台赠送'].includes(t?.source) ? t.source : '企业自有',
              amount: num(t.amount),
              date: (t?.date || '').trim(),
              note: (t?.note || '').trim(),
            }))
        : [];
      const total = transactions.reduce((sum, t) => sum + t.amount, 0);
      const used = num(data?.healthFund?.used);
      return { transactions, used, total, balance: total - used };  // 总额-已用=余额
    })(),
  };
  // Mixed 字段整体替换该年度键（findByIdAndUpdate 对 Mixed 子键需用 markModified，这里直接读改存）
  const byYear = { ...(enterprise.hrDataByYear || {}) };
  byYear[String(year)] = clean;
  enterprise.hrDataByYear = byYear;
  enterprise.markModified('hrDataByYear');
  await enterprise.save();
  res.json({ success: true, data: enterprise.hrDataByYear, message: `${year}年度数据已保存` });
});

// GET /api/admin/enterprises/:id/employees —— 该企业下已关联的员工列表
router.get('/enterprises/:id/employees', adminAuth, async (req, res) => {
  const employees = await User.find({ enterpriseId: req.params.id })
    .select('name phone age gender healthScore onboardingCompleted createdAt enterpriseAssociationType')
    .sort({ createdAt: -1 });
  res.json({ success: true, data: employees });
});

// ── 企业高端医疗险：企业共用规则与个人参保关系分开保存，避免复制整份条款 ──
router.get('/enterprises/:id/insurance-policies', adminAuth, async (req, res) => {
  const policies = await EnterpriseInsurancePolicy.find({ enterpriseId: req.params.id }).sort({ year: -1, createdAt: -1 }).lean();
  const policyIds = policies.map(p => p._id);
  const counts = policyIds.length ? await InsuranceEnrollment.aggregate([
    { $match: { policyId: { $in: policyIds }, status: { $ne: 'terminated' } } },
    { $group: { _id: '$policyId', count: { $sum: 1 } } },
  ]) : [];
  const countMap = new Map(counts.map(item => [String(item._id), item.count]));
  res.json({ success: true, data: policies.map(p => ({ ...p, enrolledCount: countMap.get(String(p._id)) || 0 })) });
});

router.get('/enterprises/:id/insurance-operations-summary', adminAuth, async (req, res) => {
  const enterpriseId = req.params.id;
  const [enrolledMembers, cases] = await Promise.all([
    InsuranceEnrollment.countDocuments({ enterpriseId, status: 'active' }),
    InsuranceServiceCase.find({ enterpriseId }).select('status scenario createdAt claim authorization financials').lean(),
  ]);
  res.json({ success: true, data: summarizeInsuranceOperations(cases, enrolledMembers) });
});

router.post('/enterprises/:id/insurance-policies', adminAuth, async (req, res) => {
  const enterprise = await Enterprise.findById(req.params.id);
  if (!enterprise) return res.status(404).json({ success: false, message: '企业不存在' });
  const body = req.body || {};
  if (!body.name || !body.year) return res.status(400).json({ success: false, message: '方案名称和保险年度为必填项' });
  const legacy = enterprise.hrDataByYear?.[String(body.year)] || {};
  const policy = await EnterpriseInsurancePolicy.create({
    ...body,
    enterpriseId: enterprise._id,
    insurerName: body.insurerName || legacy.insurerName || '',
    startAt: body.startAt || legacy.insuredStartAt || null,
    endAt: body.endAt || legacy.insuredEndAt || null,
    attachments: Array.isArray(body.attachments) && body.attachments.length
      ? body.attachments
      : (legacy.insuredAttachments || []).map(a => ({ ...a, category: '既有保险资料' })),
    createdBy: req.admin._id,
    updatedBy: req.admin._id,
  });
  res.json({ success: true, data: policy, message: '企业保险方案已建立，既有保险附件已自动带入' });
});

router.put('/enterprises/:enterpriseId/insurance-policies/:policyId', adminAuth, async (req, res) => {
  const current = await EnterpriseInsurancePolicy.findOne({ _id: req.params.policyId, enterpriseId: req.params.enterpriseId });
  if (!current) return res.status(404).json({ success: false, message: '保险方案不存在' });
  const allowed = ['year','name','insurerName','administratorName','policyNumber','startAt','endAt','servicePhone','claimContact','directBillingMethod','preAuthorizationMethod','claimSubmissionMethod','serviceManual','hospitalBookingRules','status','rules','attachments','lastVerifiedAt','lastVerifiedByName','note'];
  allowed.forEach(key => { if (req.body[key] !== undefined) current[key] = req.body[key]; });
  current.version = Number(current.version || 1) + 1;
  current.updatedBy = req.admin._id;
  await current.save();
  res.json({ success: true, data: current, message: '保险方案已更新并保留新版本号' });
});

router.get('/enterprises/:enterpriseId/insurance-policies/:policyId/enrollments', adminAuth, async (req, res) => {
  const enrollments = await InsuranceEnrollment.find({ enterpriseId: req.params.enterpriseId, policyId: req.params.policyId })
    .populate('userId', 'name phone assignedHealthManager').sort({ createdAt: 1 });
  res.json({ success: true, data: enrollments });
});

router.put('/enterprises/:enterpriseId/insurance-policies/:policyId/enrollments', adminAuth, async (req, res) => {
  const policy = await EnterpriseInsurancePolicy.findOne({ _id: req.params.policyId, enterpriseId: req.params.enterpriseId });
  if (!policy) return res.status(404).json({ success: false, message: '保险方案不存在' });
  const entries = Array.isArray(req.body.enrollments) ? req.body.enrollments : [];
  const userIds = entries.map(item => item.userId).filter(Boolean);
  const validCount = await User.countDocuments({ _id: { $in: userIds }, enterpriseId: policy.enterpriseId });
  if (validCount !== new Set(userIds.map(String)).size) return res.status(400).json({ success: false, message: '参保人必须是该企业已关联会员' });
  await Promise.all(entries.map(item => InsuranceEnrollment.findOneAndUpdate(
    { policyId: policy._id, userId: item.userId },
    { $set: { ...item, enterpriseId: policy.enterpriseId, policyId: policy._id, startAt: item.startAt || policy.startAt, endAt: item.endAt || policy.endAt, updatedBy: req.admin._id } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  )));
  if (req.body.replace === true) {
    await InsuranceEnrollment.updateMany(
      { policyId: policy._id, ...(userIds.length ? { userId: { $nin: userIds } } : {}) },
      { $set: { status: 'terminated', updatedBy: req.admin._id } }
    );
  }
  res.json({ success: true, message: `已保存 ${entries.length} 名参保人员` });
});

// PATCH /api/admin/enterprises/:id/employees —— 批量将员工关联到该企业（body: { userIds: [] }）
router.patch('/enterprises/:id/employees', adminAuth, async (req, res) => {
  const { userIds, associationType = 'employee', servicePackageId = '' } = req.body;
  if (!Array.isArray(userIds) || userIds.length === 0) {
    return res.status(400).json({ success: false, message: '请选择要关联的员工' });
  }
  const enterprise = await Enterprise.findById(req.params.id);
  if (!enterprise) return res.status(404).json({ success: false, message: '企业不存在' });
  if (!['employee', 'dependent'].includes(associationType)) return res.status(400).json({ success: false, message: '企业关联类型无效' });
  const seatsUsed = await User.countDocuments({ enterpriseId: req.params.id, enterpriseAssociationType: { $ne: 'dependent' } });
  const alreadyLinkedEmployees = associationType === 'employee'
    ? await User.countDocuments({ _id: { $in: userIds }, enterpriseId: req.params.id, enterpriseAssociationType: { $ne: 'dependent' } })
    : 0;
  const newSeatCount = associationType === 'employee' ? userIds.length - alreadyLinkedEmployees : 0;
  if (enterprise.seatsTotal > 0 && seatsUsed + newSeatCount > enterprise.seatsTotal) {
    return res.status(400).json({ success: false, message: `超出采购名额（剩余 ${Math.max(enterprise.seatsTotal - seatsUsed, 0)} 个）` });
  }
  const configuredPackageIds = (enterprise.servicePackageIds || []).map(String);
  if (configuredPackageIds.length && !configuredPackageIds.includes(String(servicePackageId))) {
    return res.status(400).json({ success: false, message: '请从该企业合同已配置的服务包中选择权益方案' });
  }
  let servicePackage = null;
  if (servicePackageId) {
    servicePackage = await ServicePackage.findOne({ _id: servicePackageId, active: true });
    if (!servicePackage) return res.status(400).json({ success: false, message: '所选服务包未启用或不存在' });
  }
  await User.updateMany({ _id: { $in: userIds } }, { enterpriseId: req.params.id, enterpriseAssociationType: associationType });
  if (servicePackage) {
    const { grantEnterprisePackageEntitlement } = require('../utils/packageEntitlements');
    await Promise.all(userIds.map(userId => grantEnterprisePackageEntitlement({ enterprise, userId, servicePackage })));
  }
  res.json({ success: true, message: `${associationType === 'dependent' ? `已关联 ${userIds.length} 名高管家属（不占员工名额）` : `已关联 ${userIds.length} 名员工`}${servicePackage ? `，已写入「${servicePackage.name}」权益` : ''}` });
});

// POST /api/admin/enterprises/:id/service-packages/:packageId/grant-all
// 企业先选合同服务包，再由管理员明确执行一次批量补写；避免编辑模板时静默改写
// 已关联成员的权益，也支持存量企业在完成合同配置后直接启用。
router.post('/enterprises/:id/service-packages/:packageId/grant-all', adminAuth, async (req, res) => {
  const enterprise = await Enterprise.findById(req.params.id);
  if (!enterprise) return res.status(404).json({ success: false, message: '企业不存在' });
  if (!(enterprise.servicePackageIds || []).map(String).includes(String(req.params.packageId))) {
    return res.status(400).json({ success: false, message: '该服务包未配置在此企业合同中' });
  }
  const servicePackage = await ServicePackage.findOne({ _id: req.params.packageId, active: true });
  if (!servicePackage) return res.status(400).json({ success: false, message: '所选服务包未启用或不存在' });
  const users = await User.find({ enterpriseId: enterprise._id }).select('_id').lean();
  const { grantEnterprisePackageEntitlement } = require('../utils/packageEntitlements');
  await Promise.all(users.map(user => grantEnterprisePackageEntitlement({ enterprise, userId: user._id, servicePackage })));
  res.json({ success: true, data: { grantedCount: users.length }, message: `已向 ${users.length} 名已关联成员写入「${servicePackage.name}」权益` });
});

// DELETE /api/admin/enterprises/:id/employees/:userId —— 解除某员工与企业的关联
router.delete('/enterprises/:id/employees/:userId', adminAuth, async (req, res) => {
  await User.updateOne({ _id: req.params.userId, enterpriseId: req.params.id }, { enterpriseId: null, enterpriseAssociationType: 'employee' });
  await require('../utils/packageEntitlements').cancelEnterprisePackageEntitlements(req.params.id, req.params.userId);
  res.json({ success: true, message: '已解除关联' });
});

// GET /api/admin/enterprises/:id/hr-accounts —— 该企业的HR账号列表
router.get('/enterprises/:id/hr-accounts', adminAuth, async (req, res) => {
  const accounts = await Admin.find({ enterpriseId: req.params.id, role: 'enterprise_hr' }).select('-password');
  res.json({ success: true, data: accounts });
});

// POST /api/admin/enterprises/:id/hr-accounts —— 为该企业创建HR账号
router.post('/enterprises/:id/hr-accounts', adminAuth, async (req, res) => {
  if (req.admin.role !== 'superadmin') {
    return res.status(403).json({ success: false, message: '仅超级管理员可创建企业HR账号' });
  }
  const { username, password, name, phone } = req.body;
  if (!password || !name) return res.status(400).json({ success: false, message: '密码、姓名不能为空' });
  const enterprise = await Enterprise.findById(req.params.id);
  if (!enterprise) return res.status(404).json({ success: false, message: '企业不存在' });
  const finalUsername = username || `hr_${Date.now().toString(36)}`;
  const usernameExists = await Admin.findOne({ username: finalUsername });
  if (usernameExists) return res.status(400).json({ success: false, message: '用户名已存在' });
  const hr = await Admin.create({
    username: finalUsername, password, name, phone: phone || '',
    role: 'enterprise_hr', enterpriseId: req.params.id, staffStatus: 'active', mustChangePassword: true,
  });
  res.json({ success: true, data: { _id: hr._id, username: hr.username, name: hr.name }, message: 'HR账号已创建' });
});

// PATCH /api/admin/enterprises/:id/hr-accounts/:hrId/reset-password
router.patch('/enterprises/:id/hr-accounts/:hrId/reset-password', adminAuth, async (req, res) => {
  if (req.admin.role !== 'superadmin') {
    return res.status(403).json({ success: false, message: '仅超级管理员可重置企业HR密码' });
  }
  const { password } = req.body;
  if (typeof password !== 'string' || password.length < 6) {
    return res.status(400).json({ success: false, message: '新密码不能少于6位' });
  }
  const hr = await Admin.findOne({ _id: req.params.hrId, enterpriseId: req.params.id, role: 'enterprise_hr' });
  if (!hr) return res.status(404).json({ success: false, message: '该企业的HR账号不存在' });
  hr.password = password;
  hr.mustChangePassword = true;
  hr.hrTokenVersion = (hr.hrTokenVersion || 0) + 1;
  await hr.save();
  res.json({ success: true, message: 'HR账号密码已重置' });
});

// DELETE /api/admin/hr-accounts/:id —— 删除HR账号
router.delete('/hr-accounts/:id', adminAuth, async (req, res) => {
  if (req.admin.role !== 'superadmin') {
    return res.status(403).json({ success: false, message: '仅超级管理员可删除' });
  }
  const hr = await Admin.findOneAndDelete({ _id: req.params.id, role: 'enterprise_hr' });
  if (!hr) return res.status(404).json({ success: false, message: 'HR账号不存在' });
  res.json({ success: true, message: 'HR账号已删除' });
});

// ── 健康方案模板管理 ──────────────────────────────────────────────

// GET /api/admin/plan-templates?type=
router.get('/plan-templates', adminAuth, async (req, res) => {
  if (req.query.type === 'ai_case_review') await ensureAiCaseReviewTemplates();
  const { type, name } = req.query;
  const filter = {};
  if (type) filter.type = type;
  if (name) filter.name = new RegExp(name, 'i');
  const templates = await PlanTemplate.find(filter).sort({ createdAt: -1 });
  res.json({ success: true, data: templates });
});

// POST /api/admin/plan-templates
router.post('/plan-templates', adminAuth, async (req, res) => {
  const { type, name, status, content, clientBrand } = req.body;
  const clientBrands = [...new Set((Array.isArray(req.body.clientBrands) ? req.body.clientBrands : [clientBrand || content?.clientBrand]).filter(value => ['jiayiguanjia', 'jinyisen'].includes(value)))];
  if (!type || !name) return res.status(400).json({ success: false, message: '类型和名称不能为空' });
  const duplicate = status !== 'inactive' && await PlanTemplate.findOne({ type, name: name.trim(), status: 'active' }).select('_id');
  if (duplicate) return res.status(409).json({ success: false, message: '同类型下已存在同名启用模板，请编辑现有模板' });
  const tpl = await PlanTemplate.create({ type, name: name.trim(), status: status || 'active', clientBrand: clientBrands.length === 1 ? clientBrands[0] : '', clientBrands, content: { ...(content || {}), clientBrands } });
  res.json({ success: true, data: tpl, message: '模板创建成功' });
});

// PUT /api/admin/plan-templates/:id
router.put('/plan-templates/:id', adminAuth, async (req, res) => {
  const { name, status, content, clientBrand } = req.body;
  const clientBrands = [...new Set((Array.isArray(req.body.clientBrands) ? req.body.clientBrands : [clientBrand || content?.clientBrand]).filter(value => ['jiayiguanjia', 'jinyisen'].includes(value)))];
  const existing = await PlanTemplate.findById(req.params.id).select('type');
  if (!existing) return res.status(404).json({ success: false, message: '模板不存在' });
  if (!String(name || '').trim()) return res.status(400).json({ success: false, message: '模板名称不能为空' });
  const duplicate = status !== 'inactive' && await PlanTemplate.findOne({ _id: { $ne: req.params.id }, type: existing.type, name: String(name).trim(), status: 'active' }).select('_id');
  if (duplicate) return res.status(409).json({ success: false, message: '同类型下已存在同名启用模板，请合并或停用后再保存' });
  const tpl = await PlanTemplate.findByIdAndUpdate(
    req.params.id,
    { name: String(name).trim(), status, clientBrand: clientBrands.length === 1 ? clientBrands[0] : '', clientBrands, content: { ...(content || {}), clientBrands } },
    { new: true }
  );
  if (!tpl) return res.status(404).json({ success: false, message: '模板不存在' });
  res.json({ success: true, data: tpl, message: '模板更新成功' });
});

// POST /api/admin/plan-templates/:id/copy
router.post('/plan-templates/:id/copy', adminAuth, async (req, res) => {
  const src = await PlanTemplate.findById(req.params.id);
  if (!src) return res.status(404).json({ success: false, message: '模板不存在' });
  const copy = await PlanTemplate.create({ type: src.type, name: src.name + '（副本）', status: 'inactive', clientBrand: src.clientBrand || '', clientBrands: src.clientBrands || [], content: src.content });
  res.json({ success: true, data: copy, message: '模板已复制' });
});

// PATCH /api/admin/plan-templates/:id/toggle
router.patch('/plan-templates/:id/toggle', adminAuth, async (req, res) => {
  const tpl = await PlanTemplate.findById(req.params.id);
  if (!tpl) return res.status(404).json({ success: false, message: '模板不存在' });
  if (tpl.status !== 'active') {
    const duplicate = await PlanTemplate.findOne({ _id: { $ne: tpl._id }, type: tpl.type, name: tpl.name, status: 'active' }).select('_id');
    if (duplicate) return res.status(409).json({ success: false, message: '同类型下已有同名启用模板，不能重复启用' });
  }
  tpl.status = tpl.status === 'active' ? 'inactive' : 'active';
  await tpl.save();
  res.json({ success: true, data: tpl });
});

// DELETE /api/admin/plan-templates/:id
router.delete('/plan-templates/:id', adminAuth, async (req, res) => {
  await PlanTemplate.findByIdAndDelete(req.params.id);
  res.json({ success: true, message: '模板已删除' });
});

// GET /api/admin/followup-plans — 随访方案列表（供健康管理方案模板选用）
router.get('/followup-plans', adminAuth, async (req, res) => {
  try {
    const plans = await FollowUpPlan.find({ status: 'active' }).sort({ name: 1 }).lean();
    res.json({ success: true, data: plans });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 将已经在线上跑通的医护端服务方案反向登记到 Admin 产品流程。
// 此处只建立显式映射和展示差异，不自动改写现有岗位节点，避免影响运行中的服务。
router.get('/service-workflow-reverse-model', adminAuth, async (_req, res) => {
  try {
    const { buildReverseModelRows } = require('../utils/serviceWorkflowReverseModel');
    const [templates, products] = await Promise.all([
      PlanTemplate.find({ type: 'medical_assist' }).sort({ updatedAt: -1 }).lean(),
      Product.find({ name: /代约检|约检|专家约诊|陪同就医|陪诊服务|医疗代诊|体检一站式|门诊一站式/ }).sort({ name: 1 }).lean(),
    ]);
    res.json({ success: true, data: buildReverseModelRows(templates, products) });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

router.patch('/service-workflow-reverse-model/:templateId/link', adminAuth, async (req, res) => {
  try {
    const { productId, familyKey } = req.body || {};
    if (!mongoose.Types.ObjectId.isValid(productId)) return res.status(400).json({ success: false, message: '请选择有效的服务产品' });
    const [template, product] = await Promise.all([
      PlanTemplate.findOne({ _id: req.params.templateId, type: 'medical_assist' }),
      Product.findById(productId).lean(),
    ]);
    if (!template || !product) return res.status(404).json({ success: false, message: '服务方案或产品不存在' });
    template.content = { ...(template.content || {}), serviceProductId: product._id, serviceProductName: product.name, serviceFamilyKey: String(familyKey || ''), serviceWorkflowLinkedAt: new Date(), serviceWorkflowLinkSource: 'reverse_model_from_proven_flow' };
    template.markModified('content');
    await template.save();
    res.json({ success: true, data: { templateId: template._id, productId: product._id }, message: '已建立映射；未改动现有服务流程和运行中任务' });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

// ── 系统配置 / 健康评分权重 ─────────────────────────────────────
const DEFAULT_SCORING = {
  base: 60,
  perRecord: 2,
  maxRecordBonus: 20,
  taskRateWeight: 0.1,
  dangerPenalty: 10,
  warningPenalty: 5,
};

// GET /api/admin/system-config/scoring
router.get('/system-config/scoring', adminAuth, async (req, res) => {
  try {
    const cfg = await SystemConfig.findOne({ key: 'health_scoring' });
    res.json({ success: true, data: cfg ? cfg.value : DEFAULT_SCORING });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET /api/admin/system-config/daily-care —— 高频每日关怀暂时停用，由血压/体重系统提醒替代
router.get('/system-config/daily-care', adminAuth, async (req, res) => {
  try {
    res.json({ success: true, data: { enabled: false, temporarilyPaused: true, pausedReason: '已改用血压和体重系统提醒，避免累积未读消息' } });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/system-config/health-assistant', adminAuth, async (_req, res) => {
  try {
    const cfg = await SystemConfig.findOne({ key: 'healthAssistant' });
    res.json({ success: true, data: normalizeHealthAssistant(cfg?.value || DEFAULT_HEALTH_ASSISTANT) });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

router.put('/system-config/health-assistant', adminAuth, async (req, res) => {
  try {
    const value = normalizeHealthAssistant(req.body);
    await SystemConfig.findOneAndUpdate({ key: 'healthAssistant' }, { key: 'healthAssistant', value, label: '健康规划师与健康服务团队配置' }, { upsert: true, new: true });
    res.json({ success: true, data: value, message: '健康助手配置已保存并实时生效' });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

router.patch('/products/:id/service-workflow', adminAuth, async (req, res) => {
  const allowedKeys = ['', 'annual_management', 'health_record_management', 'health_assessment', 'nutrition_intervention', 'checkup', 'medical_assist', 'medical_proxy', 'expert_consultation', 'mdt_consultation', 'rehab', 'tcm', 'psychology', 'medication_supply', 'supplement_supply', 'generic_followup', 'fulfillment_only'];
  if (!allowedKeys.includes(req.body?.key)) return res.status(400).json({ success: false, message: '请选择有效的服务流程' });
  const key = req.body.key;
  const workflowProduct = await Product.findById(req.params.id).select('name').lean();
  if (!workflowProduct) return res.status(404).json({ success: false, message: '产品不存在' });
  if ((/医疗代诊/.test(workflowProduct.name) && key !== 'medical_proxy') || (key === 'medical_proxy' && !/医疗代诊/.test(workflowProduct.name))) {
    return res.status(400).json({ success: false, message: '医疗代诊商品必须使用专属医疗代诊流程' });
  }
  const closureMode = ['medical_assist', 'medical_proxy', 'checkup'].includes(key)
    ? 'planner_review'
    : (['automatic', 'planner_review'].includes(req.body?.closureMode) ? req.body.closureMode : 'planner_review');
  const questionnaireId = key === 'checkup' ? (req.body?.questionnaireId || null) : null;
  if (questionnaireId && !mongoose.Types.ObjectId.isValid(questionnaireId)) return res.status(400).json({ success: false, message: '问卷参数无效' });
  if (questionnaireId && !await DynamicQuestionnaire.exists({ _id: questionnaireId, status: 'active', deletedAt: null })) {
    return res.status(400).json({ success: false, message: '关联问卷不存在或未启用' });
  }
  const requestedPlanIds = Array.isArray(req.body?.followUpPlanIds)
    ? req.body.followUpPlanIds
    : (req.body?.followUpPlanId ? [req.body.followUpPlanId] : []);
  const followUpPlanIds = [...new Set(requestedPlanIds.filter(Boolean).map(String))];
  if (followUpPlanIds.some(id => !mongoose.Types.ObjectId.isValid(id))) return res.status(400).json({ success: false, message: '随访方案参数无效' });
  if (followUpPlanIds.length && await FollowUpPlan.countDocuments({ _id: { $in: followUpPlanIds }, status: 'active' }) !== followUpPlanIds.length) {
    return res.status(400).json({ success: false, message: '关联的随访方案不存在或已停用' });
  }
  const allowedModes = new Set(['fixed', 'conditional', 'manual']);
  const allowedTriggers = new Set(['', 'report_uploaded', 'abnormal_found', 'exam_order_found', 'followup_instruction_found', 'documents_incomplete', 'customer_request']);
  const rawModules = Array.isArray(req.body?.modules) ? req.body.modules : followUpPlanIds.map((planId, sequence) => ({ planId, mode: 'fixed', trigger: '', sequence }));
  if (key === 'medical_proxy' && rawModules.length) return res.status(400).json({ success: false, message: '医疗代诊岗位任务由订单流程统一生成，无需重复关联随访任务模块' });
  const modules = rawModules.map((item, sequence) => ({
    planId: String(item?.planId || ''), mode: String(item?.mode || 'fixed'), trigger: String(item?.trigger || ''),
    sequence: Number.isFinite(Number(item?.sequence)) ? Number(item.sequence) : sequence,
  }));
  if (modules.some(item => !mongoose.Types.ObjectId.isValid(item.planId) || !allowedModes.has(item.mode) || !allowedTriggers.has(item.trigger))) {
    return res.status(400).json({ success: false, message: '流程模块配置无效' });
  }
  if (modules.some(item => item.mode === 'conditional' && !item.trigger)) {
    return res.status(400).json({ success: false, message: '条件模块必须选择识别条件' });
  }
  const modulePlanIds = [...new Set(modules.map(item => item.planId))];
  if (modulePlanIds.length && await FollowUpPlan.countDocuments({ _id: { $in: modulePlanIds }, status: 'active' }) !== modulePlanIds.length) {
    return res.status(400).json({ success: false, message: '流程模块关联的随访方案不存在或已停用' });
  }
  const product = await Product.findByIdAndUpdate(req.params.id, { $set: { serviceWorkflow: {
    key, questionnaireId, followUpPlanId: modulePlanIds[0] || null, followUpPlanIds: modulePlanIds, modules, closureMode, notes: String(req.body?.notes || '').trim().slice(0, 500),
  } } }, { new: true, runValidators: true });
  if (!product) return res.status(404).json({ success: false, message: '产品不存在' });
  res.json({ success: true, data: product.serviceWorkflow, message: '产品服务流程已关联' });
});

// 药品/营养素定期补充服务流程。医疗安全门禁与专业审核岗位固定，运营参数保存后实时生效。
router.get('/system-config/supply-workflow', adminAuth, async (_req, res) => {
  try {
    const { getSupplyWorkflowConfig } = require('../utils/supplyWorkflowConfig');
    res.json({ success: true, data: await getSupplyWorkflowConfig() });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

router.put('/system-config/supply-workflow', adminAuth, async (req, res) => {
  try {
    const { normalizeSupplyWorkflowConfig } = require('../utils/supplyWorkflowConfig');
    const value = normalizeSupplyWorkflowConfig(req.body);
    await SystemConfig.findOneAndUpdate(
      { key: 'supplyWorkflow' },
      { key: 'supplyWorkflow', value, label: '药品与营养素补充流程' },
      { upsert: true, new: true }
    );
    res.json({ success: true, data: value, message: '药品与营养素补充流程已保存并实时生效' });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

router.get('/system-config/review-experience', adminAuth, async (_req, res) => {
  const { reviewAccessState } = require('../utils/reviewExperienceAccess');
  const { enabled, requestedEnabled, credentialsValid, expiresAt } = await reviewAccessState();
  res.json({ success: true, data: { enabled, requestedEnabled, credentialsValid, expiresAt } });
});

router.put('/system-config/review-experience', adminAuth, async (req, res) => {
  const value = { enabled: req.body.enabled === true };
  await SystemConfig.findOneAndUpdate({ key: 'reviewExperience' }, { key: 'reviewExperience', value, label: '小程序审核账号登录' }, { upsert: true, new: true });
  const { reviewAccessState } = require('../utils/reviewExperienceAccess');
  const { enabled, requestedEnabled, credentialsValid, expiresAt } = await reviewAccessState();
  res.json({ success: true, data: { enabled, requestedEnabled, credentialsValid, expiresAt },
    message: enabled ? '审核账号登录已开放' : value.enabled ? '管理开关已开启，但审核凭证未生效' : '审核账号登录已关闭' });
});

const DEFAULT_HEALTH_FUND_POLICY = {
  title: '健康基金使用规则',
  description: '健康基金可用于符合条件的健康管理服务抵扣；退款审核通过后按原来源退回。',
  personalPriority: true,
  personalDeductionType: 'unlimited',
  personalDeductionValue: 0,
  corporateDeductionType: 'percentage',
  corporateDeductionValue: 20,
  minOrderAmount: 0,
  eligibleCategories: [],
  eligibleProductIds: [],
  allowCouponStacking: true,
  couponDeductionType: 'unlimited',
  couponDeductionValue: 0,
  refundToOriginalSource: true,
  enabled: false,
  sharerAmount: 0,
  recipientAmount: 0,
  inviteEnabled: false,
  inviterAmount: 0,
  inviteeAmount: 0,
  firstLoginEnabled: true,
  firstLoginAmount: 100,
  firstQuestionnaireEnabled: true,
  firstQuestionnaireAmount: 50,
  pointsExchangeEnabled: true,
  pointsPerYuan: 100,
  healthCheckinPoints: 5,
};

router.get('/system-config/health-fund', adminAuth, async (req, res) => {
  try {
    const cfg = await SystemConfig.findOne({ key:'healthFundPolicy' });
    res.json({ success:true, data:{ ...DEFAULT_HEALTH_FUND_POLICY, ...(cfg?.value||{}), corporateDeductionType:'percentage', corporateDeductionValue:20, pointsPerYuan:100, healthCheckinPoints:Math.min(5, Math.max(0, Number(cfg?.value?.healthCheckinPoints ?? 5))) } });
  } catch (err) { res.status(500).json({ success:false, message:err.message }); }
});

// 服务团队向客户推送产品的完整推广轨迹；未成交也展示，成交后关联订单及佣金。
router.get('/promotion-records', adminAuth, async (req, res) => {
  if (!COMMISSION_ADMIN_ROLES.includes(req.admin.role)) return res.status(403).json({ success: false, message: '无权限查看推广数据' });
  const pushes = await PushRecord.find({ type: 'product' }).sort({ createdAt: -1 }).limit(500)
    .populate('staffId', 'name role').populate('patientId', 'name phone').lean();
  const rows = await Promise.all(pushes.map(async push => {
    const ids = [...new Set([push.productId, ...(push.products || []).map(p => p.productId)].filter(Boolean).map(String))];
    const order = ids.length ? await Order.findOne({
      user: push.patientId?._id, referrerId: push.staffId?._id,
      serviceId: { $in: ids }, createdAt: { $gte: push.createdAt },
    }).sort({ createdAt: 1 }).select('serviceName paymentStatus paidAmount status createdAt').lean() : null;
    const commission = order ? await Commission.findOne({ orderId: order._id, staffId: push.staffId?._id, role: 'referrer' }).select('status commissionAmount').lean() : null;
    return { ...push, order, commission, stage: commission ? 'commissioned' : order?.paymentStatus === 'paid' ? 'paid' : order ? 'ordered' : push.readAt ? 'read' : 'pushed' };
  }));
  res.json({ success: true, data: rows, total: rows.length });
});

router.get('/system-config/health-fund/referrals', adminAuth, async (req, res) => {
  try {
    const rows = await User.find({ invitedBy: { $ne: null } })
      .select('name phone invitedBy invitedAt referralRewardGrantedAt lastLoginAt')
      .populate('invitedBy', 'name phone')
      .sort({ referralRewardGrantedAt: -1 }).limit(500).lean();
    res.json({ success: true, data: rows.map(row => ({
      _id: row._id,
      inviter: row.invitedBy ? { _id: row.invitedBy._id, name: row.invitedBy.name, phone: row.invitedBy.phone } : null,
      invitee: { _id: row._id, name: row.name, phone: row.phone },
      firstLoginAt: row.lastLoginAt,
      invitedAt: row.invitedAt,
      rewardedAt: row.referralRewardGrantedAt,
    })) });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

router.put('/system-config/health-fund', adminAuth, async (req, res) => {
  try {
    const types = ['unlimited', 'percentage', 'fixedAmount'];
    const value = { ...DEFAULT_HEALTH_FUND_POLICY, ...req.body };
    ['personalDeductionType','corporateDeductionType','couponDeductionType'].forEach(k => { if (!types.includes(value[k])) value[k] = 'unlimited'; });
    ['personalDeductionValue','corporateDeductionValue','couponDeductionValue','minOrderAmount','sharerAmount','recipientAmount','inviterAmount','inviteeAmount','firstLoginAmount','firstQuestionnaireAmount','healthCheckinPoints'].forEach(k => { value[k] = Math.max(0, Number(value[k]) || 0); });
    value.pointsPerYuan = 100;
    value.healthCheckinPoints = Math.min(5, value.healthCheckinPoints);
    value.corporateDeductionType = 'percentage';
    value.corporateDeductionValue = 20;
    value.eligibleCategories = Array.isArray(value.eligibleCategories) ? value.eligibleCategories.map(String).map(v=>v.trim()).filter(Boolean) : [];
    value.eligibleProductIds = Array.isArray(value.eligibleProductIds) ? [...new Set(value.eligibleProductIds.map(String).filter(Boolean))] : [];
    await SystemConfig.findOneAndUpdate({ key:'healthFundPolicy' }, { key:'healthFundPolicy', value, label:'健康基金使用与退款规则' }, { upsert:true, new:true });
    res.json({ success:true, data:value, message:'健康基金规则已保存' });
  } catch (err) { res.status(500).json({ success:false, message:err.message }); }
});

// PUT /api/admin/system-config/daily-care —— 开关AI每日关怀
router.put('/system-config/daily-care', adminAuth, async (req, res) => {
  try {
    const value = { enabled: false, temporarilyPaused: true };
    await SystemConfig.findOneAndUpdate(
      { key: 'dailyCare' },
      { key: 'dailyCare', value, label: 'AI每日健康关怀开关' },
      { upsert: true, new: true }
    );
    res.json({ success: true, data: value, message: '每日健康关怀暂时停用，当前使用血压和体重系统提醒' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// PUT /api/admin/system-config/scoring
router.put('/system-config/scoring', adminAuth, async (req, res) => {
  try {
    const value = { ...DEFAULT_SCORING, ...req.body };
    await SystemConfig.findOneAndUpdate(
      { key: 'health_scoring' },
      { key: 'health_scoring', value, label: '健康评分权重配置' },
      { upsert: true, new: true }
    );
    res.json({ success: true, message: '配置已保存' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ── 年度健康管理方案 ────────────────────────────────────────────────────

// GET /api/admin/annual-plans — 列出所有年度管理方案（供方案模板页展示）
router.get('/annual-plans', adminAuth, async (req, res) => {
  try {
    const { name } = req.query;
    const filter = {};
    if (name) {
      // patientId 是关联字段，先按姓名/手机号查出匹配的用户ID再过滤
      const matchedUsers = await User.find({
        $or: [{ name: new RegExp(name, 'i') }, { phone: new RegExp(name, 'i') }],
      }).select('_id');
      filter.patientId = { $in: matchedUsers.map(u => u._id) };
    }
    const plans = await AnnualPlan.find(filter)
      .sort({ updatedAt: -1 })
      .limit(200)
      .populate('patientId', 'name phone');
    res.json({ success: true, data: plans });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/patients/:id/annual-plan', adminAuth, async (req, res) => {
  try {
    const { year } = req.query;
    const query = { patientId: req.params.id };
    if (year) query.year = parseInt(year);
    const plan = await AnnualPlan.findOne(query).sort({ year: -1 });
    res.json({ success: true, data: plan || null });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.put('/patients/:id/annual-plan', adminAuth, (_req, res) => {
  res.status(410).json({ success: false, message: '请从医护端年度管理方案保存草稿，已发布的方案请使用局部修订。' });
});

// ── 年度方案模板（无需绑定会员） ────────────────────────────────────────
router.get('/annual-plan-templates', adminAuth, async (req, res) => {
  try {
    const templates = await AnnualPlanTemplate.find().sort({ createdAt: -1 });
    res.json({ success: true, data: templates });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/annual-plan-templates', adminAuth, async (req, res) => {
  try {
    const { name, planType, moduleData, notes, year } = req.body;
    const template = await AnnualPlanTemplate.create({
      name: name || '年度管理方案模板',
      planType, moduleData: moduleData || {}, notes: notes || '',
      year: year || new Date().getFullYear(),
      createdBy: req.admin._id,
    });
    res.json({ success: true, data: template });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/annual-plan-templates/:id', adminAuth, async (req, res) => {
  try {
    const template = await AnnualPlanTemplate.findById(req.params.id);
    if (!template) return res.status(404).json({ success: false, message: '模板不存在' });
    res.json({ success: true, data: template });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.put('/annual-plan-templates/:id', adminAuth, async (req, res) => {
  try {
    const { name, planType, moduleData, notes, year } = req.body;
    const template = await AnnualPlanTemplate.findByIdAndUpdate(
      req.params.id,
      { name, planType, moduleData: moduleData || {}, notes: notes || '', year: year || new Date().getFullYear(), createdBy: req.admin._id },
      { new: true }
    );
    if (!template) return res.status(404).json({ success: false, message: '模板不存在' });
    res.json({ success: true, data: template });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
