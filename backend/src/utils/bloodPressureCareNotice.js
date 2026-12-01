const DAY = 24 * 60 * 60 * 1000;

async function notifyBloodPressure(record) {
  if (record?.type !== 'bloodPressure' || record.deletedAt || !record.user) return;
  const now = Date.now();
  const time = new Date(record.recordedAt).getTime();
  if (!(time > now - DAY && time <= now)) return;
  const HealthRecord = require('../models/HealthRecord');
  const latest = await HealthRecord.findOne({ user: record.user, type: 'bloodPressure', recordedAt: { $lte: new Date(now) } })
    .sort({ recordedAt: -1, _id: -1 }).select('extra value').lean();
  if (!latest || String(latest._id) !== String(record._id)) return;
  const sys = parseFloat(latest.extra?.sys || latest.value);
  if (!(sys >= 130)) return;
  const title = sys >= 140 ? '血压异常提醒' : '血压偏高提醒';
  const content = sys >= 140
    ? `您最近一次血压记录收缩压为 ${sys} mmHg，已超出常用参考范围（≥140 mmHg）。本提示不作诊断或用药建议，请携带记录咨询为您诊疗的医疗机构或执业医师。`
    : `您最近一次血压收缩压为 ${sys} mmHg，处于偏高区间（130–139 mmHg）。建议控制钠盐摄入、保持规律作息，并持续监测。`;
  const Message = require('../models/Message');
  const previous = await Message.findOne({ user: record.user, type: 'system', title })
    .sort({ createdAt: -1, _id: -1 }).select('createdAt').lean();
  if (previous && +previous.createdAt > now - DAY) return;
  // Concurrent writers observing the same previous notice compete for one unique key.
  const dedupeKey = `bp-care:${record.user}:${title}:${previous?._id || 'first'}`;
  try {
    await Message.updateOne({ dedupeKey }, { $setOnInsert: {
      user: record.user, type: 'system', sender: '系统通知', title, content, unread: true, pushCategory: 'measurement',
    } }, { upsert: true });
  } catch (error) {
    if (error.code !== 11000 || !error.keyPattern?.dedupeKey) throw error;
  }
}

module.exports = { notifyBloodPressure };
