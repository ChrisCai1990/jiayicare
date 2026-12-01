const Reminder = require('../models/Reminder');
const User = require('../models/User');
const AnnualPlan = require('../models/AnnualPlan');

const BP_RE = /血压|高血压|收缩压|舒张压/i;
const WEIGHT_RE = /体重|减重|肥胖|超重|BMI|体脂/i;
const HYPERTENSION_RE = /高血压|血压偏高|血压升高/i;
const METABOLIC_RE = /肥胖|超重|代谢综合征|糖尿病|高脂血症|脂肪肝/i;
const EXTRA_METRICS = {
  bloodSugar: '血糖', waist: '腰围', heartRate: '心率', sleep: '睡眠', mood: '情绪',
  diet: '饮食', exercise: '运动', water: '饮水', bowel: '排便', smoking: '吸烟', alcohol: '饮酒',
};
const metricFromSourceKey = key => key === 'blood_pressure' ? 'bloodPressure' : key;

function patientAge(patient, now = new Date()) {
  const explicit = Number(patient?.age);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  const raw = patient?.birthDate || patient?.birthday || patient?.dateOfBirth;
  const birth = raw ? new Date(raw) : null;
  if (!birth || Number.isNaN(birth.getTime())) return null;
  let age = now.getFullYear() - birth.getFullYear();
  if (now.getMonth() < birth.getMonth() || (now.getMonth() === birth.getMonth() && now.getDate() < birth.getDate())) age -= 1;
  return age;
}

function patientText(patient) {
  return [...(patient?.chronicDiseases || []), ...(patient?.medicalHistory || []),
    ...(patient?.healthProfile?.medicalHistory || []), patient?.healthConcern].filter(Boolean).join('；');
}

function scheduleFromFrequency(frequency, daily) {
  const text = String(frequency || '').replace(/\s+/g, '');
  if (/每日|每天|一天/.test(text)) return { daysOfWeek: [], customEveryNDays: 1 };
  if (/每周2次|每周两次|一周2次|一周两次/.test(text)) return { daysOfWeek: ['Mon', 'Thu'] };
  if (/每周|一周/.test(text)) return { daysOfWeek: [], rollingWeekly: true };
  const days = text.match(/每(\d+)天/);
  if (days) return { daysOfWeek: [], customEveryNDays: Math.max(1, Number(days[1])) };
  return daily ? { daysOfWeek: [], customEveryNDays: 1 } : { daysOfWeek: [], rollingWeekly: true };
}

function reminderTime(value, fallback = '08:00') {
  const match = String(value || '').match(/(?:^|\D)([01]?\d|2[0-3])[:：]([0-5]\d)/);
  return match ? `${String(match[1]).padStart(2, '0')}:${match[2]}` : fallback;
}

// 体重：所有已建档客户每周提醒；有体重/代谢风险时每周两次。
// 血压：已建档且同意的客户每周；有高血压或130/80以上读数每周两次；近30天出现140/90以上则每日。
function buildMonitoringReminderSpecs(patient, moduleData = {}, recentBloodPressure = []) {
  const records = moduleData.monitoring?.enabled !== false && Array.isArray(moduleData.monitoring?.records) ? moduleData.monitoring.records : [];
  const text = patientText(patient);
  const hasHypertension = HYPERTENSION_RE.test(text);
  const bpValues = recentBloodPressure.map(row => ({
    sys: Number(row?.extra?.sys || String(row?.value || '').split('/')[0]),
    dia: Number(row?.extra?.dia || String(row?.value || '').split('/')[1]),
  })).filter(row => row.sys > 0 && row.dia > 0);
  const hasHighReading = bpValues.some(row => row.sys >= 140 || row.dia >= 90);
  const hasElevatedReading = bpValues.some(row => row.sys >= 130 || row.dia >= 80);
  const bmi = Number(patient?.height) > 0 && Number(patient?.weight) > 0
    ? Number(patient.weight) / ((Number(patient.height) / 100) ** 2) : null;
  const needsWeightFocus = METABOLIC_RE.test(text) || (bmi && bmi >= 24);
  const explicitBp = records.find(row => BP_RE.test(`${row.items || ''} ${row.purpose || ''}`));
  const explicitWeight = records.find(row => WEIGHT_RE.test(`${row.items || ''} ${row.purpose || ''}`));
  const specs = [];
  {
    const bpSchedule = explicitBp
      ? scheduleFromFrequency(explicitBp.frequency, false)
      : (hasHighReading ? { daysOfWeek: [], customEveryNDays: 1 }
        : ((hasHypertension || hasElevatedReading) ? { daysOfWeek: ['Mon', 'Thu'] } : { daysOfWeek: [], rollingWeekly: true }));
    specs.push({
      sourceKey: 'blood_pressure', category: 'monitoring', title: '测量血压',
      description: [explicitBp?.measurementPeriod, explicitBp?.precautions || explicitBp?.notes].filter(Boolean).join('；') || (hasHypertension ? '按固定时段测量并记录；如有不适或读数异常，请及时联系专业人员。' : '建议在上次测量约一周后再次测量并记录。'),
      reminderTime: reminderTime(explicitBp?.time), ...bpSchedule,
    });
  }
  const weightSchedule = explicitWeight
    ? scheduleFromFrequency(explicitWeight.frequency, false)
    : (needsWeightFocus ? { daysOfWeek: ['Mon', 'Thu'] } : { daysOfWeek: [], rollingWeekly: true });
  specs.push({
    sourceKey: 'weight', category: 'weight_checkin', title: '记录体重',
    description: [explicitWeight?.measurementPeriod || '晨起', explicitWeight?.precautions || explicitWeight?.notes || '穿着相近衣物测量并记录，用于观察长期趋势。'].join('；'),
    reminderTime: reminderTime(explicitWeight?.time), ...weightSchedule,
  });
  for (const [type, label] of Object.entries(EXTRA_METRICS)) {
    const row = records.find(record => String(record.items || '').split(/[、,，]/).some(item => item.trim() === label));
    if (!row) continue;
    specs.push({ sourceKey: type, category: type === 'sleep' ? 'sleep' : ['smoking', 'alcohol'].includes(type) ? 'substance' : 'monitoring',
      title: `记录${label}`, description: [row.measurementPeriod, row.precautions || row.notes].filter(Boolean).join('；') || `按年度方案记录${label}。`,
      reminderTime: reminderTime(row.time), ...scheduleFromFrequency(row.frequency, false), });
  }
  return specs;
}

async function syncServiceCycleMonitoringReminders(userId) {
  const patient = await User.findById(userId)
    .select('age birthDate birthday dateOfBirth height weight chronicDiseases medicalHistory healthProfile.medicalHistory healthConcern serviceStartDate serviceExpiry createdAt onboardingCompleted onboardingCompletedAt healthMonitoringConsentAt healthMonitoringPreference isDeleted').lean();
  if (!patient) return { created: 0, updated: 0 };
  if (!await require('./monitoringPreference').monitoringEnabled(patient)) {
    await Reminder.updateMany({ user: patient._id, systemManaged: true, sourceKey: /^service-cycle:/ }, { $set: { enabled: false } });
    await clearMonitoringSystemMessage(patient._id);
    return { created: 0, updated: 0, paused: true };
  }
  const access = await require('./serviceAccess').resolveServiceAccess(patient);
  const annualPlan = access.active ? await AnnualPlan.findOne({ patientId: patient._id, confirmedAt: { $ne: null } }).sort({ confirmedAt: -1 }).select('_id moduleData').lean() : null;
  const HealthRecord = require('../models/HealthRecord');
  const recentBloodPressure = await HealthRecord.find({ user: patient._id, type: 'bloodPressure', recordedAt: { $gte: new Date(Date.now() - 30 * 86400000) } })
    .sort({ recordedAt: -1 }).limit(14).select('value extra recordedAt').lean();
  const specs = buildMonitoringReminderSpecs(patient, annualPlan?.moduleData || {}, recentBloodPressure);
  const recordTypes = [...new Set(specs.map(item => metricFromSourceKey(item.sourceKey)))];
  const latestRows = await Promise.all(recordTypes.map(type =>
    HealthRecord.findOne({ user: patient._id, type, deletedAt: null }).sort({ recordedAt: -1 }).select('recordedAt').lean()));
  const latestByType = Object.fromEntries(recordTypes.map((type, index) => [type, latestRows[index]?.recordedAt || null]));
  const activeKeys = specs.map(item => item.sourceKey);
  const startDate = patient.onboardingCompletedAt || patient.createdAt || new Date();
  const endDate = null; // 免费基础监测不随付费服务期结束；年度方案仅覆盖个性化频次。
  let created = 0; let updated = 0;
  for (const spec of specs) {
    const sourceKey = `service-cycle:${spec.sourceKey}`;
    const latest = latestByType[metricFromSourceKey(spec.sourceKey)];
    const anchor = latest && new Date(latest) >= new Date(startDate) ? latest : startDate;
    const anchorDay = new Date(new Date(anchor).getTime() + 8 * 3600000).toISOString().slice(0, 10);
    const nextDueDate = new Date(`${anchorDay}T00:00:00+08:00`);
    if (latest && new Date(latest) >= new Date(startDate)) nextDueDate.setUTCDate(nextDueDate.getUTCDate() + 7);
    const existing = await Reminder.findOne({ user: patient._id, sourceKey, systemManaged: true }).select('userDisabled').lean();
    const result = await Reminder.updateOne(
      { user: patient._id, sourceKey, systemManaged: true },
      { $set: { category: spec.category, title: spec.title, description: spec.description,
        scheduleType: 'recurring', reminderTime: spec.reminderTime, daysOfWeek: spec.daysOfWeek || [],
        customEveryNDays: spec.customEveryNDays, rollingWeekly: !!spec.rollingWeekly,
        nextDueDate: spec.rollingWeekly ? nextDueDate : null,
        startDate, endDate, enabled: !existing?.userDisabled, systemManaged: true,
        sourceAnnualPlanId: annualPlan?._id || null },
        $setOnInsert: { user: patient._id, sourceKey } },
      { upsert: true },
    );
    if (result.upsertedCount) created += 1; else if (result.modifiedCount) updated += 1;
  }
  await Reminder.updateMany(
    { user: patient._id, systemManaged: true, sourceKey: { $regex: '^service-cycle:', $nin: activeKeys.map(key => `service-cycle:${key}`) } },
    { $set: { enabled: false } },
  );
  await syncMonitoringSystemMessage(patient._id);
  return { created, updated };
}

function activeToday(reminder, now = new Date()) {
  if (!reminder?.enabled) return false;
  const { chinaDay, dayOf } = require('./serviceAccess');
  const today = chinaDay(now);
  const start = dayOf(reminder.startDate);
  const end = dayOf(reminder.endDate);
  if (start && start > today) return false;
  if (end && end < today) return false;
  if (reminder.rollingWeekly) return !!reminder.nextDueDate && dayOf(reminder.nextDueDate) <= today;
  if (reminder.customEveryNDays && start) {
    return Math.floor((new Date(today) - new Date(start)) / 86400000) % reminder.customEveryNDays === 0;
  }
  if (!reminder.daysOfWeek?.length) return true;
  return reminder.daysOfWeek.includes(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(`${today}T00:00:00Z`).getUTCDay()]);
}

async function clearMonitoringSystemMessage(userId) {
  // 仅收起固定监测通知的未读，不删除消息、不影响复查及其他重要通知。
  await require('../models/Message').updateOne({ user: userId, dedupeKey: `health-monitoring:${userId}`, unread: true }, { $set: { unread: false, readAt: new Date() } });
}

async function syncMonitoringSystemMessage(userId, now = new Date(), { sendPush = false } = {}) {
  const Message = require('../models/Message');
  const HealthRecord = require('../models/HealthRecord');
  const patient = await User.findById(userId).select('onboardingCompleted healthMonitoringConsentAt healthMonitoringPreference isDeleted').lean();
  if (!await require('./monitoringPreference').monitoringEnabled(patient)) { await clearMonitoringSystemMessage(userId); return null; }
  const reminders = await Reminder.find({ user: userId, systemManaged: true, sourceKey: /^service-cycle:/, enabled: true }).lean();
  const due = reminders.filter(item => activeToday(item, now));
  if (!due.length) { await clearMonitoringSystemMessage(userId); return null; }
  const cstDay = new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10);
  const dayStart = new Date(`${cstDay}T00:00:00+08:00`);
  const dayEnd = new Date(`${cstDay}T23:59:59.999+08:00`);
  const dueTypes = due.map(item => metricFromSourceKey(item.sourceKey.replace(/^service-cycle:/, '')));
  const completedTypes = await HealthRecord.distinct('type', { user: userId, type: { $in: dueTypes }, recordedAt: { $gte: dayStart, $lte: dayEnd } });
  const pending = due.filter(item => !completedTypes.includes(metricFromSourceKey(item.sourceKey.replace(/^service-cycle:/, ''))));
  const labels = pending.map(item => item.title);
  const completed = pending.length === 0;
  const content = completed ? '今日健康监测已完成，数据已记录。' : `今日请完成：${labels.join('、')}。完成后数据将用于更新健康趋势。`;
  // Evaluate against the stored document in the same write as the refresh so a
  // concurrent inbox read is preserved. An overdue weekly item keeps its due date.
  const { dayOf } = require('./serviceAccess');
  const newOccurrence = { $or: pending.map(item => ({
    $or: [
      { $lt: [{ $ifNull: ['$action.date', ''] }, item.rollingWeekly ? dayOf(item.nextDueDate) : cstDay] },
      { $not: [{ $in: [metricFromSourceKey(item.sourceKey.replace(/^service-cycle:/, '')), { $ifNull: ['$action.dueTypes', []] }] }] },
    ],
  })) };
  // The launcher push and inbox rollover share one Beijing-day delivery key.
  // A page refresh (or a retry in the scheduler's five-minute window) must
  // preserve the time the patient sees and any read since that delivery.
  const scheduled = sendPush && !completed;
  const firstDeliveryToday = scheduled
    ? { $lt: [{ $ifNull: ['$action.lastDeliveryDay', ''] }, cstDay] }
    : false;
  const markUnread = { $or: [firstDeliveryToday, newOccurrence] };
  const message = await Message.findOneAndUpdate(
    { dedupeKey: `health-monitoring:${userId}` },
    [{ $set: {
      user: patient._id, type: 'system', sender: '嘉医汇', title: '今日健康监测', content: { $literal: content }, pushCategory: 'measurement',
      createdAt: { $cond: [firstDeliveryToday, now, { $ifNull: ['$createdAt', now] }] },
      unread: completed ? false : { $cond: [markUnread, true, '$unread'] },
      readAt: completed ? { $ifNull: ['$readAt', '$$NOW'] } : { $cond: [markUnread, null, '$readAt'] },
      action: {
        type: 'health_monitoring', route: 'AddRecord', dueTypes: { $literal: dueTypes }, date: cstDay,
        firstCreatedAt: { $ifNull: ['$action.firstCreatedAt', { $ifNull: ['$createdAt', now] }] },
        lastDeliveryDay: { $cond: [firstDeliveryToday, cstDay, '$action.lastDeliveryDay'] },
      },
    } }],
    { upsert: true, new: true },
  );
  if (scheduled && message.unread && message.action.lastDeliveryDay === cstDay) {
    await require('./nativePush').enqueueNativePush(message, `monitor:${userId}:${cstDay}`);
  }
  return message;
}

module.exports = { patientAge, buildMonitoringReminderSpecs, activeToday, syncMonitoringSystemMessage, syncServiceCycleMonitoringReminders };
