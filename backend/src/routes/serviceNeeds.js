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
const { bindInvitationAtLogin } = require('../utils/invitationBinding');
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
async function needsSubject(actor, memberId) {
  if (memberId === undefined) return { customer: actor, kind: 'self' };
  if (typeof memberId !== 'string' || !/^[a-f0-9]{24}$/i.test(memberId)) return null;
  const child = await require('../utils/guardianChildAccess').guardianChild(actor, memberId);
  if (child) return { customer: child.child, kind: 'child' };
  const member = await require('../utils/authorizedFamilyMember').authorizedFamilyMember(actor, memberId);
  if (member?.familyLinks.some(link => String(link.linkedUser) === String(actor._id) && link.needsProxyAllowed === true)) return { customer: member, kind: 'adult' };
  return null;
}
router.get('/form', auth, async (req, res) => {
  const owner = await source(req.query.from);
  if (!owner) return res.status(404).json({ message: '此分享入口已失效' });
  if (String(owner.tenantId) !== String(req.user.tenantId)) return res.sendStatus(403);
  const subject = await needsSubject(req.user, req.query.memberId);
  if (!subject) return res.status(403).json({ message: '请先确认家庭关系和代填授权' });
  const page = Math.max(1, Math.min(100000, parseInt(req.query.page, 10) || 1));
  const historyFilter = { tenantId: owner.tenantId, customer: subject.customer._id };
  if (subject.kind === 'self') historyFilter.$or = [{ submittedBy: { $ne: null } }, { 'answers.subject': { $ne: '家人' } }];
  else historyFilter.submittedBy = req.user._id;
  const history = await Reply.find(historyFilter).sort({ createdAt: -1, _id: -1 }).skip((page-1)*10).limit(11).select('createdAt answers budget annualBudget monthlyBudget note handled followUpRequested').lean();
  res.set('Cache-Control', 'no-store').json({ data: { history: history.slice(0,10), more: history.length > 10, subjectName: subject.customer.name || '本人', kind: subject.kind, questions, noNeed, receipt: random(), contact: owner.contact } });
});
router.post('/submit', auth, async (req, res) => {
  const { from, receipt, budget = '', monthlyBudget = '', annualBudget = '', note = '', consent } = req.body;
  const owner = await source(from);
  if (!owner) return res.status(404).json({ message: '此分享入口已失效' });
  if (String(owner.tenantId) !== String(req.user.tenantId)) return res.status(403).json({ message: '请使用该机构的账号填写问卷' });
  if (req.body.contactChannel !== 'planner_chat') return res.status(400).json({ message: '问卷已升级，请打开新版小程序填写' });
  const subject = await needsSubject(req.user, req.body.memberId);
  if (!subject) return res.status(403).json({ message: '家庭关系或代填授权已失效，请返回档案' });
  if (!req.body.memberId && req.body.answers?.subject === '家人') return res.status(400).json({ message: '请从家人的健康档案打开新版问卷' });
  const answers = readAnswers({ ...req.body.answers, subject: subject.kind === 'self' ? '自己' : '家人' });
  const contact = subject.kind === 'child' || (subject.kind === 'adult' && req.body.contactPerson === 'submitter') ? req.user._id : subject.customer._id;
  if (!answers || typeof receipt !== 'string' || !/^[a-f0-9]{32}$/.test(receipt)) return res.status(400).json({ message: '请填写完整后提交' });
  const wantsHelp = answers.goal !== noNeed;
  if (wantsHelp && consent !== true) return res.status(400).json({ message: '请确认由健康规划师通过站内会话跟进' });
  if (typeof note !== 'string' || note.length > 200 || ![budget, monthlyBudget, annualBudget].every(amount => typeof amount === 'string' && /^\d{0,7}$/.test(amount))) return res.status(400).json({ message: '请检查预算或补充说明' });
  if (!req.user.invitedBy && (req.user.pendingInviteCode || req.user.pendingInviter)) await bindInvitationAtLogin(req.user);
  let saved = { answers, contactUser: contact, followUpRequested: wantsHelp };
  try {
    await Reply.create({ _id: receipt, tenantId: owner.tenantId, sender: owner.sender, answers, customer: subject.customer._id, submittedBy: req.user._id, contactUser: contact, followUpRequested: wantsHelp, budget: wantsHelp ? budget : '', monthlyBudget: wantsHelp ? monthlyBudget : '', annualBudget: wantsHelp ? annualBudget : '', note: wantsHelp ? note : '', handled: !wantsHelp });
  } catch (error) {
    if (error.code !== 11000) throw error;
    const prior = await Reply.findOne({ _id: receipt, tenantId: owner.tenantId, sender: owner.sender, customer: subject.customer._id, submittedBy: req.user._id }).select('answers contactUser followUpRequested').lean();
    if (!prior) return res.status(409).json({ message: '请重新打开问卷' });
    saved = prior;
  }
  if (saved.followUpRequested && saved.contactUser) {
    const conversationId = saved.contactUser + '_planner';
    const opening = require('../utils/serviceNeedsDialogue').opening(saved.answers);
    const key = 'needs-receipt:' + receipt;
    const message = { user: saved.contactUser, type: 'planner', sender: '健康规划师 · 自动接待', conversationId,
      action: { type:'service_needs_dialogue', receipt, step:'confirm' }, content: opening };
    const Message = require('../models/Message');
    try { await Message.updateOne({ dedupeKey: key }, { $setOnInsert: message }, { upsert: true }); }
    catch (e) { if (e.code !== 11000 || !await Message.exists({ dedupeKey: key })) throw e; }
  }
  res.json({ data: { summary: saved.followUpRequested ? '问卷已收到，健康规划师会通过选定联系人的会话确认需求。' : recommendation(saved.answers), openPlanner: !!saved.followUpRequested && String(saved.contactUser) === String(req.user._id) } });
});
const staffRouter = express.Router();
staffRouter.use(staffAuth, checkPermission('followups', 'view'));
staffRouter.use((req, res, next) => req.staff.role === 'healthPlanner'
  ? next() : res.status(403).json({ message: '答卷仅供本机构健康规划师查看' }));
staffRouter.get('/pending-count', async (req, res) => {
  const count = await Reply.countDocuments({ ...inboxScope(req.staff), handled: false });
  res.set('Cache-Control', 'no-store').json({ data: { count } });
});
staffRouter.get('/replies', async (req, res) => {
  const page = Math.max(1, Math.min(100000, parseInt(req.query.page, 10) || 1));
  const filter = inboxScope(req.staff);
  const customer = req.query.customer;
  if (req.query.queue === 'pending') filter.handled = false;
  if (req.query.queue === 'processed') filter.handled = true;
  const queue = req.query.queue;
  if (['unstarted', 'active', 'completed'].includes(queue)) {
    filter.followUpRequested = { $ne: false };
    filter['answers.goal'] = { $ne: noNeed };
    filter.handled = queue === 'completed';
    if (queue === 'unstarted') filter.followUpStartedAt = null;
    if (queue === 'active') filter.followUpStartedAt = { $ne: null };
  }
  if (queue === 'unneeded') {
    filter.$and = [{ $or: [{ followUpRequested: false }, { 'answers.goal': noNeed }] }];
  }
  if (customer !== undefined) {
    if (typeof customer !== 'string' || !/^[0-9a-f]{24}$/i.test(customer)) return res.status(400).json({ message: '无效的客户档案' });
    filter.customer = customer;
    filter.$or = [{ submittedBy: { $ne: null } }, { 'answers.subject': { $ne: '家人' } }];
  }
  const rows = await Reply.find(filter).populate({ path: 'customer', select: 'name', match: { tenantId: req.staff.tenantId, isDeleted: { $ne: true } } }).populate({ path: 'submittedBy contactUser', select: 'name', match: { tenantId: req.staff.tenantId, isDeleted: { $ne: true } } }).sort(customer ? { createdAt: -1, _id: -1 } : { handled: 1, createdAt: -1, _id: -1 }).skip((page - 1) * 20).limit(21).select('-tenantId').lean();
  res.set('Cache-Control', 'no-store').json({ data: { rows: rows.slice(0, 20), more: rows.length > 20, questions } });
});
staffRouter.put('/replies/:id/follow-up', async (req, res) => {
  const { previous, next } = req.body;
  const states = {
    pending: { handled: false, followUpStartedAt: null },
    active: { handled: false, followUpStartedAt: { $ne: null } },
    completed: { handled: true },
  };
  const allowed = (next === 'active' && ['pending', 'completed'].includes(previous))
    || (previous === 'active' && next === 'completed');
  if (!/^[a-f0-9]{32}$/.test(req.params.id) || !allowed) return res.status(400).json({ message: '无效的跟进状态变更' });
  const scope = { ...inboxScope(req.staff), _id: req.params.id, followUpRequested: { $ne: false }, 'answers.goal': { $ne: noNeed } };
  const update = next === 'active' ? { handled: false, followUpStartedAt: new Date() } : { handled: true };
  const result = await Reply.updateOne({ ...scope, ...states[previous] }, { $set: update });
  if (!result.matchedCount) return res.status(409).json({ message: '状态已更新或答卷无需跟进，请刷新答卷' });
  res.json({ success: true });
});
staffRouter.put('/replies/:id/handled', async (req, res) => {
  if (!/^[a-f0-9]{32}$/.test(req.params.id)) return res.status(400).json({ message: '无效记录' });
  const updated = await Reply.updateOne({ ...inboxScope(req.staff), _id: req.params.id }, { $set: { handled: true } });
  if (!updated.matchedCount) return res.status(404).json({ message: '找不到这份答卷' });
  res.json({ success: true });
});
module.exports = { router, staffRouter };
