const router = require('express').Router();
const mongoose = require('mongoose');
const crypto = require('node:crypto');
const path = require('node:path');
const childProcess = require('node:child_process');
const HealthPlan = require('../models/HealthPlan');
const User = require('../models/User');
const Admin = require('../models/Admin');
const { isValidIdCard } = require('../utils/idCard');
const realName = require('../utils/realName');
const staffAuth = require('../middleware/staffAuth');

const { ObjectId } = mongoose.Schema.Types;
const schema = fields => new mongoose.Schema(fields, { timestamps: true });
const Settings = mongoose.model('HospitalMailSettings', schema({ _id: ObjectId, recipient: String, packages: [String], planner: ObjectId }));
const Handoff = mongoose.model('HospitalMailHandoff', schema({
  _id: ObjectId, tenant: ObjectId, planner: ObjectId, advisor: ObjectId, patient: ObjectId,
  title: String, customer: String, packageName: String, addons: String, revision: String, state: String,
}));
const Binding = mongoose.model('HospitalMailBinding', schema({ _id: ObjectId, tenant: ObjectId, email: String, credential: String }));
const Delivery = mongoose.model('HospitalMailDelivery', schema({
  _id: String, tenant: ObjectId, plan: ObjectId, sender: ObjectId, email: String, recipient: String,
  state: String, attachment: String,
}));
const emailPattern = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;
const fail = (status, message) => { throw Object.assign(new Error(message), { publicStatus: status }); };
const endpoint = (role, action) => async (req, res, next) => {
  try {
    if (req.staff.role !== role) fail(403, '当前岗位无权操作');
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, data: await action(req) });
  } catch (err) {
    if (err.publicStatus) return res.status(err.publicStatus).json({ success: false, message: err.message });
    next(err);
  }
};

function key() {
  const secret = process.env.HOSPITAL_MAIL_SECRET || process.env.JWT_SECRET;
  if (!secret) fail(503, '发件服务缺少加密配置');
  return crypto.hkdfSync('sha256', secret, 'jiayicare', 'hospital-mail-v1', 32);
}
function seal(value, context) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  cipher.setAAD(Buffer.from(context));
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
}
function unseal(value, context) {
  const bytes = Buffer.from(value, 'base64');
  const cipher = crypto.createDecipheriv('aes-256-gcm', key(), bytes.subarray(0, 12));
  cipher.setAAD(Buffer.from(context));
  cipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8');
}
function worker(input) {
  return new Promise((resolve, reject) => {
    const proc = childProcess.execFile(process.env.HOSPITAL_MAIL_PYTHON || 'python3',
      [path.join(__dirname, '../../scripts/hospital_mail.py')], { timeout: 45000 }, (err, stdout) => {
        if (err) {
          const rejected = err.code === 3 || err.code === 'ENOENT';
          const message = rejected ? '邮件未提交，请检查邮箱授权或联系管理员后重试' : '未取得发信成功回执，请核对发件记录';
          return reject(Object.assign(new Error(input.action === 'render' ? '医院附件生成失败' : message), { publicStatus: 502, rejected }));
        }
        resolve(stdout.trim());
      });
    proc.stdin.on('error', () => {});
    proc.stdin.end(JSON.stringify(input));
  });
}
router.use(staffAuth);
router.get('/settings', endpoint('superadmin', async ({ staff }) =>
  await Settings.findById(staff.tenantId).select('recipient packages').lean() || { recipient: '', packages: [] }));
router.put('/settings', endpoint('superadmin', async ({ staff, body }) => {
  const recipient = String(body.recipient || '').trim();
  const packages = Array.isArray(body.packages) ? [...new Set(body.packages.map(p => String(p).trim()).filter(Boolean))] : [];
  if (!emailPattern.test(recipient) || !packages.length || packages.length > 200 || packages.some(p => p.length > 100))
    fail(400, '请填写医院正式收件邮箱和套餐名称');
  await Settings.updateOne({ _id: staff.tenantId }, { $set: { recipient, packages } }, { upsert: true });
  return { recipient, packages };
}));
const bindingFilter = staff => ({ _id: staff._id, tenant: staff.tenantId });
router.get('/binding', endpoint('healthPlanner', async ({ staff }) => {
  const binding = await Binding.findOne(bindingFilter(staff)).select('email').lean();
  return { email: binding?.email || '', staffEmail: staff.email || '' };
}));
router.put('/binding', endpoint('healthPlanner', async ({ staff, body }) => {
  const email = String(staff.email || '').trim().toLowerCase();
  const code = body.code;
  if (!emailPattern.test(email)) fail(400, '请管理员先在员工资料中登记本人的企业邮箱');
  if (typeof code !== 'string' || !code.trim() || code.length > 256) fail(400, '请输入客户端授权码');
  const credential = seal(code, String(staff._id));
  await worker({ action: 'test', email, code, to: email });
  await Binding.updateOne(bindingFilter(staff), { $set: { email, credential } }, { upsert: true });
  return { email };
}));
router.delete('/binding', endpoint('healthPlanner', async ({ staff }) => {
  await Binding.deleteOne(bindingFilter(staff));
  return {};
}));

async function findPlan(req) {
  if (!mongoose.isValidObjectId(req.params.id)) fail(404, '体检方案不存在');
  const plan = await HealthPlan.findOne({ _id: req.params.id, type: { $in: ['annual_checkup', 'checkup'] }, status: { $ne: 'cancelled' } }).lean();
  if (!plan) fail(404, '未找到可提交的体检方案');
  return plan;
}
async function advisorContext(req) {
  const plan = await findPlan(req);
  const { staff } = req;
  const patient = await User.findOne({ _id: plan.patientId, tenantId: staff.tenantId, assignedFamilyDoctor: staff._id }).select('name').lean();
  if (!patient) fail(403, '仅客户负责的健康顾问可交接方案');
  const settings = await Settings.findById(staff.tenantId).lean();
  const planner = settings?.planner && await Admin.findOne({ _id: settings.planner, tenantId: staff.tenantId, role: 'healthPlanner', staffStatus: 'active' }).select('name').lean();
  if (!planner) fail(409, '本机构尚未配置有效的接单规划师');
  return { plan, patient, settings, planner };
}
router.get('/plans/:id/handoff', endpoint('familyDoctor', async req => {
  const { settings, planner } = await advisorContext(req);
  const prior = await Handoff.findOne({ _id: req.params.id, tenant: req.staff.tenantId }).select('state updatedAt').lean();
  return { planner: planner.name, packages: settings.packages, prior };
}));
router.post('/plans/:id/handoff', endpoint('familyDoctor', async req => {
  const { plan, patient, settings, planner } = await advisorContext(req);
  const { packageName, addons } = req.body;
  if (!settings.packages.includes(packageName) || typeof addons !== 'string' || addons.length > 2500 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(addons)) fail(400, '请核对医院套餐和附加项');
  if (String(req.body.planVersion) !== String(new Date(plan.updatedAt).toISOString())) fail(409, '方案已更新，请刷新后重新核对');
  const revision = crypto.createHash('sha256').update(JSON.stringify([String(planner._id), packageName, addons.trim(), req.body.planVersion])).digest('hex');
  const filter = { _id: plan._id, tenant: req.staff.tenantId };
  const old = await Handoff.findOne(filter).lean();
  if (old?.revision === revision) return { state: old.state };
  if (old && ['sending', 'unknown'].includes(old.state)) fail(409, '前一版的发送结果待核实');
  const fields = { tenant: req.staff.tenantId, planner: planner._id, advisor: req.staff._id, patient: plan.patientId,
    title: plan.title, customer: patient.name, packageName, addons: addons.trim(), revision, state: 'ready' };
  try {
    if (!old) await Handoff.create({ _id: plan._id, ...fields });
    else if (!(await Handoff.updateOne({ ...filter, revision: old.revision, state: old.state }, { $set: fields })).modifiedCount)
      fail(409, '交接状态已变化，请刷新');
  } catch (err) { if (err.code === 11000) fail(409, '该方案已交接，请刷新'); throw err; }
  return { state: 'ready' };
}));
router.get('/inbox', endpoint('healthPlanner', async ({ staff }) =>
  Handoff.find({ tenant: staff.tenantId, planner: staff._id, state: { $ne: 'submitted' } }).sort({ updatedAt: -1 }).select('title customer state revision').lean()));
async function context(req) {
  const plan = await findPlan(req);
  const staff = req.staff;
  const task = await Handoff.findOne({ _id: plan._id, tenant: staff.tenantId, planner: staff._id, patient: plan.patientId }).lean();
  if (!task) fail(403, '仅本次方案的接单规划师可查看名单');
  const patient = await User.findOne({ _id: plan.patientId, tenantId: staff.tenantId })
    .select('name idType idNumber phone').lean();
  if (!patient) fail(403, '仅客户当前负责的健康规划师可提交体检名单');
  const settings = await Settings.findById(staff.tenantId).lean();
  const binding = await Binding.findOne(bindingFilter(staff)).lean();
  const email = binding && binding.email === String(staff.email || '').trim().toLowerCase() ? binding.email : '';
  return { plan, patient, settings, binding, email, task };
}
router.get('/plans/:id', endpoint('healthPlanner', async req => {
  const { plan, patient, settings, email, task } = await context(req);
  const history = await Delivery.find({ plan: plan._id, tenant: req.staff.tenantId }).sort({ createdAt: -1 })
    .limit(5).select('createdAt state email recipient').lean();
  return { email, recipient: settings?.recipient || '', packageName: task.packageName, addons: task.addons, state: task.state, name: patient.name,
    idTail: patient.idNumber?.slice(-4), phoneTail: patient.phone?.slice(-4), history };
}));
async function snapshot(req) {
  const { plan, patient, settings, binding, email, task } = await context(req);
  const { packageName, addons } = req.body;
  if (task.state !== 'ready' || task.packageName !== packageName || task.addons !== addons) fail(409, '交接内容或状态已更新，请重新打开待办');
  if (!settings?.packages.includes(packageName) || !settings.recipient) fail(400, '请选择已配置的邵逸夫医院套餐');
  if (!realName(patient.name) || patient.idType === 'passport' || !isValidIdCard(patient.idNumber || '') ||
      !/^1\d{10}$/.test(patient.phone || '')) fail(400, '请核对档案中的客户姓名、身份证号码和手机号码');
  if (typeof addons !== 'string' || addons.length > 2500 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(addons))
    fail(400, '附加项内容无效');
  const fields = { name: patient.name, idNumber: patient.idNumber, phone: patient.phone, packageName, addons: addons.trim() };
  const file = await worker({ action: 'render', fields });
  const token = crypto.createHmac('sha256', key()).update(JSON.stringify([String(plan._id), String(req.staff._id), task.revision, email, settings.recipient, file])).digest('hex');
  return { token, file, email, recipient: settings.recipient, binding, task };
}
router.post('/plans/:id/preview', endpoint('healthPlanner', async req => {
  const { token, file, recipient, email } = await snapshot(req);
  return { token, file, recipient, email };
}));
router.post('/plans/:id/send', endpoint('healthPlanner', async req => {
  const { token, file, email, recipient, binding, task } = await snapshot(req);
  if (!email) fail(400, '请先在个人中心绑定本人的企业邮箱');
  if (token !== req.body.token) fail(409, '名单或发件设置已变化，请重新预览附件');
  const code = unseal(binding.credential, String(req.staff._id));
  const scope = { _id: task._id, revision: task.revision, planner: req.staff._id, tenant: req.staff.tenantId };
  if (!(await Handoff.updateOne({ ...scope, state: 'ready' }, { $set: { state: 'sending' } })).modifiedCount)
    fail(409, '此版本已处理或已更新');
  try {
    await Delivery.create({ _id: token, tenant: req.staff.tenantId, plan: req.params.id, sender: req.staff._id,
      email, recipient, state: 'pending', attachment: seal(file, token) });
  } catch (err) {
    if (err.code !== 11000) { await Handoff.updateOne(scope, { $set: { state: 'ready' } }); throw err; }
    const retry = await Delivery.updateOne({ _id: token, state: 'failed' }, { $set: { state: 'pending' } });
    if (!retry.modifiedCount) fail(409, '本版名单已有发送记录，请核对记录后处理');
  }
  try {
    await worker({ action: 'send', email, code, to: recipient, file });
  } catch (err) {
    await Delivery.updateOne({ _id: token }, { $set: { state: err.rejected ? 'failed' : 'unknown' } });
    await Handoff.updateOne(scope, { $set: { state: err.rejected ? 'ready' : 'unknown' } });
    throw err;
  }
  await Delivery.updateOne({ _id: token }, { $set: { state: 'submitted' } });
  await Handoff.updateOne(scope, { $set: { state: 'submitted' } });
  return { state: 'submitted' };
}));
module.exports = router;
