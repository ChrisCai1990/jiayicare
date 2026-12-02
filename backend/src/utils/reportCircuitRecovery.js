const { randomUUID } = require('crypto');
const { ObjectId } = require('mongoose').Types;
const { collection } = require('./aiBudgetStore');

const pageKey = /:report:([a-f0-9]{24}):page:[1-9]\d*$/;
const eligible = { audit_status: { $ne: 'audited' }, archiveOnly: { $ne: true },
  aiStatus: { $in: ['pending', 'failed'] }, 'pageParseStatus.status': { $ne: 'processing' } };

async function listRecoverableReports(tenantId) {
  const paused = await collection('ai_circuits').find({ paused: true, _id: pageKey }, { projection: { _id: 1 } }).toArray();
  const ids = [...new Set(paused.map(row => row._id.match(pageKey)[1]))].map(id => new ObjectId(id));
  return collection('medicalreports').find({ tenantId, ...eligible, $or: [
    { 'parseJob.status': 'paused' },
    { _id: { $in: ids }, 'parseJob.status': 'failed', 'reportItems.0': { $exists: false } },
  ] }, { projection: { title: 1, date: 1, checkDate: 1, 'parseJob.status': 1, 'parseJob.message': 1,
    'parseJob.pauseCode': 1, 'parseJob.progress.nextPage': 1 } }).sort({ updatedAt: -1, _id: -1 }).limit(50).toArray();
}

async function queueReportRecovery(tenantId, id, actorId) {
  if (!(id instanceof ObjectId) || !tenantId || !actorId) throw new Error('缺少报告恢复身份');
  const reports = collection('medicalreports');
  const circuits = collection('ai_circuits');
  const audit = collection('ai_control_audit');
  const scope = { _id: id, tenantId, ...eligible };
  const report = await reports.findOne(scope, { projection: { 'parseJob.status': 1, reviewRevision: 1 } });
  if (!report) return false;
  const legacy = report.parseJob?.status === 'failed';
  const circuitFilter = { paused: true, _id: new RegExp(':report:' + id.toHexString() + ':page:[1-9]\\d*$') };
  if (legacy ? !await circuits.findOne(circuitFilter) : report.parseJob?.status !== 'paused') return false;
  const token = randomUUID();
  const now = new Date();
  const revision = report.reviewRevision ?? null;
  const guard = { ...scope, reviewRevision: revision, 'parseJob.status': report.parseJob.status,
    ...(legacy ? { 'reportItems.0': { $exists: false } } : {}),
    $or: [{ 'parseJob.recoveryAt': { $exists: false } }, { 'parseJob.recoveryAt': { $lt: new Date(now - 60000) } }] };
  await audit.insertOne({ _id: token, action: 'resume_report', target: String(id), tenantId: String(tenantId),
    actorId, at: now, status: 'pending' });
  const claim = await reports.updateOne(guard, { $set: { 'parseJob.status': 'paused', 'parseJob.recoveryAt': now,
    'parseJob.recoveryToken': token } });
  if (!claim.modifiedCount) {
    await audit.updateOne({ _id: token }, { $set: { status: 'conflict' } });
    return false;
  }
  const released = await circuits.updateMany(circuitFilter, { $set: { failures: 0, paused: false, updatedAt: now } });
  const queued = await reports.updateOne({ ...scope, reviewRevision: revision, 'parseJob.recoveryToken': token,
    'parseJob.status': 'paused' }, { $set: { aiStatus: 'processing', 'parseJob.status': 'processing',
    'parseJob.message': '已恢复排队，等待继续识别', 'parseJob.resumedBy': actorId, 'parseJob.resumedAt': now },
    $unset: { 'parseJob.recoveryAt': '', 'parseJob.recoveryToken': '' } });
  await audit.updateOne({ _id: token }, { $set: { status: queued.modifiedCount ? 'applied' : 'conflict',
    releasedPageCircuits: released.modifiedCount } });
  return Boolean(queued.modifiedCount);
}

module.exports = { listRecoverableReports, queueReportRecovery };
