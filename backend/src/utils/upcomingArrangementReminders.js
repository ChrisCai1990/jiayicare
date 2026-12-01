const { createHash } = require('node:crypto');
const { Types } = require('mongoose');
const Task = require('../models/Task');
const FollowUp = require('../models/FollowUp');
const CareFlow = require('../models/CareFlow');
const User = require('../models/User');
const Message = require('../models/Message');
const { dayOf } = require('./serviceAccess');
const { projectTasks } = require('./careFlowClientPlans');
const { enabledForPatient } = require('./healthManagementRollout');
const { isStaffOnlyFollowUpWithScheme } = require('./staffOnlyFollowUp');
const { customerAnnualFollowUp } = require('../../../shared/customerAnnualFollowUp.cjs');
const { enqueueNativePush } = require('./nativePush');

const DAY = 86400000;
// Start with deadlines from the rollout date; do not bulk-notify historical arrears.
const FIRST_DAY = '2026-12-01';
const active = ['planned', 'in_progress', 'missed'];
const prefix = 'upcoming-arrangement:';
const taskFilter = { status: 'pending', sourceTaskKey: { $not: /^(?:client_plan_execution$|nutrition:)/ } };
const followFilter = {
  status: { $in: active }, clientVisible: { $ne: false }, completedByUser: { $ne: true },
  isBlocked: { $ne: true }, aiStatus: { $nin: ['pending', 'rejected'] },
  repeatDaily: { $ne: true }, repeatWeekly: { $ne: true }, aiNoResponse: null,
  tags: { $nin: ['人工跟进'] }, 'formData.healthDataPlan.enabled': { $ne: true },
  sourceScheduleKey: { $not: /^(?:health-data|monitoring|medication-day-slot):/ },
  'formData.autoEndedAt': null, 'formData.reminderKind': { $ne: 'medication' },
  'serviceTracking.status': { $ne: 'waiting' }, customerFormSubmittedAt: null,
  'checkInItems.0': { $exists: false }, taskRole: { $nin: ['executor', 'supervisor'] },
  sourceType: { $nin: ['symptom', 'annual_service', 'annual_coordination', 'annual_preparation',
    'medication_reminder', 'supply_reminder', 'ai_no_response'] },
  $nor: [{ workflowKey: /^(?:nutrition:|medication:)/ },
    { sourceType: 'order', workflowKey: { $ne: 'medical_reminder:documents' } }],
};

function deadline(day, time) {
  if (!day || day < FIRST_DAY || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
  const clock = (time || '08:00').trim().padStart(5, '0');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(clock)) return;
  const at = new Date(`${day}T${clock}:00+08:00`);
  if (Number.isFinite(+at) && dayOf(at) === day) return at;
}

async function source(kind, id) {
  let row, patientId, due, title;
  if (kind === 'task') {
    row = await Task.findOne({ _id: id, ...taskFilter }).lean();
    if (!row || /^(?:medication|monitoring|weight_checkin|exercise_checkin)$/.test(row.category || row.type)
      || /每日|每天|每周/.test(row.title) && /测量|血压|体重|服药|用药|打卡/.test(row.title)) return;
    patientId = row.user;
    due = deadline(row.dueDate, row.dueTime);
    title = row.title;
  } else if (kind === 'followup') {
    row = await FollowUp.findOne({ _id: id, ...followFilter }).lean();
    if (!row || row.careFlowId || require('../../../shared/annualNutrition.cjs').isTask(row)
      || await isStaffOnlyFollowUpWithScheme(row)) return;
    if (require('./followUpContinuity').requiresOutcomeReview(row) && !row.followUpSchemeId) return;
    patientId = row.patientId;
    due = deadline(dayOf(row.date));
    title = customerAnnualFollowUp(row)?.title || row.theme || '随访计划';
  } else if (kind === 'upload') {
    row = await CareFlow.findById(id).lean();
    if (!row || !enabledForPatient(row.patientId)) return;
    const upload = projectTasks(row).find(item => item.uploadReminder && item.customerActionRequired !== false);
    if (!upload) return;
    patientId = row.patientId;
    due = deadline(upload.dueDate);
    title = upload.title;
  } else return;
  if (!due || !patientId) return;
  const patient = await User.findOne({ _id: patientId, isDeleted: { $ne: true } }).select('assignedHealthManager tenantId').lean();
  if (!patient || (row.tenantId && String(row.tenantId) !== String(patient.tenantId))) return;
  return { patient, due, title };
}

function deliveryKey(message) {
  return `${message.dedupeKey}:${+new Date(message.action.due)}:${message.action.attempt}`;
}

async function validDelivery(message, key) {
  if (!message || !message.action?.open || deliveryKey(message) !== key) return false;
  const item = await source(message.action.kind, message.action.sourceId);
  return !!item && String(item.patient._id) === String(message.user) && +item.due === +new Date(message.action.due);
}

async function queueRound(message) {
  if (message?.unread && !message.action.queued && await enqueueNativePush(message, deliveryKey(message))) {
    await Message.updateOne({ _id: message._id, 'action.due': message.action.due, 'action.attempt': message.action.attempt },
      { $set: { 'action.queued': true } });
  }
}

async function processItem(kind, id, now) {
  const dedupeKey = prefix + kind + ':' + id;
  const item = await source(kind, id);
  const previous = await Message.findOne({ dedupeKey }).lean();
  const old = previous?.action;
  const current = item && +item.due <= +now;
  const same = current && (old?.open || old?.handoffId) && +new Date(old.due) === +item.due && String(previous.user) === String(item.patient._id);
  const match = previous ? { _id: previous._id, 'action.attempt': old.attempt, 'action.due': old.due, 'action.open': old.open } : { dedupeKey };
  if (!current) {
    if (old?.open) await Message.updateOne(match, { $set: { 'action.open': false, unread: false, readAt: now } });
    return;
  }
  if (same && (!old.open || +new Date(old.nextAt) > +now)) {
    // Recover an enqueue interrupted after the inbox write within the delivery window.
    if (old.open && +now - +previous.createdAt < DAY) await queueRound(previous);
    return;
  }
  const count = same ? old.attempt : 0;
  if (count === 3) {
    const manager = item.patient.assignedHealthManager;
    if (!manager) return; // Retry assignment on the next scan without issuing a fourth reminder.
    const handoffId = new Types.ObjectId(createHash('sha256').update(deliveryKey(previous)).digest('hex').slice(0, 24));
    const content = `“${item.title}”到期后已提醒三次，仍待完成。请联系客户核实进展并记录处理结果。`;
    await FollowUp.updateOne({ _id: handoffId }, { $setOnInsert: {
      patientId: item.patient._id, tenantId: item.patient.tenantId, staffId: manager, assignedTo: manager,
      clientVisible: false, sourceId: id, workflowKey: 'upcoming-arrangement-handoff', type: 'other',
      status: 'planned', date: now, remindAt: now, theme: `近期安排待人工跟进 · ${item.title}`,
      content, plannedContent: content, tags: ['人工跟进'],
    } }, { upsert: true }).catch(async error => {
      if (error.code !== 11000 || !await FollowUp.exists({ _id: handoffId, patientId: item.patient._id })) throw error;
    });
    await Message.updateOne(match, { $set: { 'action.open': false, 'action.handoffId': handoffId, unread: false, readAt: now } });
    return;
  }
  const attempt = count + 1;
  const fields = {
    user: item.patient._id, sender: '嘉医管家', type: 'system', pushCategory: 'system',
    title: '近期安排到期提醒', content: `您的“${item.title}”已到期，请在首页“近期安排”中查看并完成。（第${attempt}/3次提醒）`,
    createdAt: now, updatedAt: now, unread: true, readAt: null,
    action: { type: 'upcoming_arrangement', kind, sourceId: id, due: item.due, attempt, open: true,
      nextAt: new Date(+now + 2 * DAY) },
  };
  // The conditional write also preserves reads during concurrent scans of the same round.
  const message = previous
    ? await Message.findOneAndUpdate(match, [{ $replaceWith: { $mergeObjects: ['$$ROOT', { $literal: fields }] } }], { new: true, timestamps: false })
    : await Message.findOneAndUpdate({ dedupeKey }, { $setOnInsert: fields }, { new: true, upsert: true, timestamps: false });
  await queueRound(message);
}

async function scan(now = new Date()) {
  const day = dayOf(now);
  const filters = [
    ['task', Task, { ...taskFilter, dueDate: { $gte: FIRST_DAY, $lte: day } }],
    ['followup', FollowUp, { ...followFilter, date: { $gte: new Date(FIRST_DAY + 'T00:00:00+08:00'), $lt: new Date(day + 'T23:59:59.999+08:00') } }],
    ['upload', CareFlow, { 'state.stage': { $in: ['upload', 'audit'] } }],
  ];
  const seen = new Set();
  async function visit(kind, id) {
    const key = kind + ':' + id;
    if (seen.has(key)) return;
    seen.add(key);
    try { await processItem(kind, id, now); }
    catch (error) { console.error('[upcoming-arrangement]', key, error.message); }
  }
  for (const [kind, Model, filter] of filters) {
    for await (const row of Model.find(filter).select('_id').lean().cursor()) await visit(kind, row._id);
  }
  for await (const row of Message.find({ dedupeKey: /^upcoming-arrangement:/, 'action.open': true }).select('action').lean().cursor()) {
    await visit(row.action.kind, row.action.sourceId);
  }
}

function start() {
  let busy = false;
  async function run() {
    if (busy) return;
    busy = true;
    try { await scan(); }
    catch (error) { console.error('[upcoming-arrangement] scan failed', error.message); }
    finally { busy = false; }
  }
  setTimeout(run, 15000).unref();
  setInterval(run, 60000).unref();
}
module.exports = { start, scan, processItem, validDelivery };
