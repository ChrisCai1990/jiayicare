const express = require('express');
const crypto = require('crypto');
const mongoose = require('mongoose');
const auth = require('../middleware/auth');
const staffAuth = require('../middleware/staffAuth');
const checkPermission = require('../middleware/checkPermission');
const Admin = require('../models/Admin');
const Tenant = require('../models/Tenant');
const { hasTenantChannel } = require('../utils/tenantChannel');
const { questions, noNeed, readAnswers, recommendation, inboxScope } = require('../utils/serviceNeeds');
const { serviceNeedsLink } = require('../utils/wechatMiniProgramCode');
const id = mongoose.Schema.Types.ObjectId;
const shareSchema = new mongoose.Schema({ _id: String, tenantId: { type: id, required: true }, sender: { type: id, required: true }, token: { type: String, unique: true, required: true } });
const Share = mongoose.model('ServiceNeedsShare', shareSchema);
const Reply = require('../models/ServiceNeedsReply');
const router = express.Router();
const random = () => crypto.randomBytes(16).toString('hex');
async function source(token) {
  if (token !== undefined && (typeof token !== 'string' || !/^[a-f0-9]{32}$/.test(token))) return null;
  const share = token ? await Share.findOne({ token }).lean() : null;
  if (token && !share) return null;
  const tenant = await Tenant.findOne(share ? { _id: share.tenantId, status: 'active' } : { code: 'jiayihui', status: 'active' }).lean();
  if (!hasTenantChannel(tenant, 'staff')) return null;
  if (!share) return { tenantId: tenant._id, sender: null, contact: tenant.name + '健康规划师' };
  const staff = await Admin.findOne({ _id: share.sender, tenantId: tenant._id, staffStatus: { $ne: 'inactive' } }).select('name').lean();
  return staff && { tenantId: tenant._id, sender: staff._id, contact: tenant.name + '健康规划师' };
}
router.get('/form', async (req, res) => {
  const owner = await source(req.query.from);
  if (!owner) return res.status(404).json({ message: '此分享入口已失效' });
  res.set('Cache-Control', 'no-store').json({ data: { questions, noNeed, receipt: random(), contact: owner.contact } });
});
router.post('/submit', auth, async (req, res) => {
  const { from, receipt, budget = '', monthlyBudget = '', annualBudget = '', note = '', consent } = req.body;
  const owner = await source(from);
  if (!owner) return res.status(404).json({ message: '此分享入口已失效' });
  if (String(owner.tenantId) !== String(req.user.tenantId)) return res.status(403).json({ message: '请使用该机构的账号填写问卷' });
  if (req.body.contactChannel !== 'planner_chat') return res.status(400).json({ message: '问卷已升级，请打开新版小程序填写' });
  const answers = readAnswers(req.body.answers);
  if (!answers || typeof receipt !== 'string' || !/^[a-f0-9]{32}$/.test(receipt)) return res.status(400).json({ message: '请填写完整后提交' });
  const wantsHelp = answers.goal !== noNeed;
  if (wantsHelp && consent !== true) return res.status(400).json({ message: '请确认由健康规划师通过站内会话跟进' });
  if (typeof note !== 'string' || note.length > 200 || ![budget, monthlyBudget, annualBudget].every(amount => typeof amount === 'string' && /^\d{0,7}$/.test(amount))) return res.status(400).json({ message: '请检查预算或补充说明' });
  try {
    await Reply.create({ _id: receipt, tenantId: owner.tenantId, sender: owner.sender, answers, customer: req.user._id, followUpRequested: wantsHelp, budget: wantsHelp ? budget : '', monthlyBudget: wantsHelp ? monthlyBudget : '', annualBudget: wantsHelp ? annualBudget : '', note: wantsHelp ? note : '', handled: !wantsHelp });
  } catch (error) {
    if (error.code !== 11000) throw error;
    const prior = await Reply.findOne({ _id: receipt, tenantId: owner.tenantId, sender: owner.sender, customer: req.user._id }).select('answers').lean();
    if (!prior) return res.status(409).json({ message: '请重新打开问卷' });
    return res.json({ data: { summary: recommendation(prior.answers) } });
  }
  res.json({ data: { summary: recommendation(answers) } });
});
const staffRouter = express.Router();
staffRouter.use(staffAuth, checkPermission('questionnaires', 'view'));
staffRouter.post('/share', checkPermission('questionnaires', 'send'), async (req, res) => {
  const scope = { _id: String(req.staff.tenantId) + '/' + String(req.staff._id), tenantId: req.staff.tenantId, sender: req.staff._id };
  let share;
  try {
    share = await Share.findOneAndUpdate(scope, { $setOnInsert: { ...scope, token: random() } }, { upsert: true, new: true });
  } catch (error) {
    if (error.code !== 11000) throw error;
    share = await Share.findOne(scope);
  }
  try {
    res.set('Cache-Control', 'no-store').json({ data: await serviceNeedsLink(share.token) });
  } catch {
    res.status(502).json({ message: '微信分享入口暂时不可用，请稍后重试。' });
  }
});
staffRouter.use((req, res, next) => req.staff.role === 'healthPlanner'
  ? next() : res.status(403).json({ message: '答卷仅供本机构健康规划师查看' }));
staffRouter.get('/pending-count', async (req, res) => {
  const count = await Reply.countDocuments({ ...inboxScope(req.staff), handled: false });
  res.set('Cache-Control', 'no-store').json({ data: { count } });
});
staffRouter.get('/replies', async (req, res) => {
  const page = Math.max(1, Math.min(100000, parseInt(req.query.page, 10) || 1));
  const filter = inboxScope(req.staff);
  const rows = await Reply.find(filter).populate({ path: 'customer', select: 'name', match: { tenantId: req.staff.tenantId, isDeleted: { $ne: true } } }).sort({ handled: 1, createdAt: -1, _id: -1 }).skip((page - 1) * 20).limit(21).select('-tenantId').lean();
  res.set('Cache-Control', 'no-store').json({ data: { rows: rows.slice(0, 20), more: rows.length > 20, questions } });
});
staffRouter.put('/replies/:id/handled', async (req, res) => {
  if (!/^[a-f0-9]{32}$/.test(req.params.id)) return res.status(400).json({ message: '无效记录' });
  const updated = await Reply.updateOne({ ...inboxScope(req.staff), _id: req.params.id }, { $set: { handled: true } });
  if (!updated.matchedCount) return res.status(404).json({ message: '找不到这份答卷' });
  res.json({ success: true });
});
module.exports = { router, staffRouter };
