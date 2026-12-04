const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const router = require('../src/routes/expertConsultations');
const Case = require('../src/models/ExpertConsultationCase');
const Referral = require('../src/models/Referral');
const FollowUp = require('../src/models/FollowUp');
const MedicalExpert = require('../src/models/MedicalExpert');
const Admin = require('../src/models/Admin');

const oid = () => new mongoose.Types.ObjectId();
const handler = action => router.stack.find(layer => layer.route?.path === `/staff/:id/${action}` && layer.route.methods.post).route.stack.at(-1).handle;
const response = () => ({ statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });

test('initiator edits the same consultation and removes it only before dispatch and outside an order', async t => {
  const actor = oid(), patientId = oid(), diseaseId = oid();
  const row = new Case({ tenantId: oid(), patientId, type: 'single', status: 'intake', initiationSource: 'staff',
    initiatedByStaff: actor, clientRequest: '旧问题', __v: 3 });
  t.mock.method(Case, 'findById', async () => row);
  t.mock.method(row, 'save', () => row.validate());
  t.mock.method(require('../src/models/User'), 'findOne', () => ({ select: async () => ({
    _id: patientId, diseaseRecords: [{ _id: diseaseId, name: '测试专病' }],
  }) }));
  const call = async (name, who, body) => {
    const res = response();
    await handler(name)({ params: { id: row.id }, staff: { _id: who }, body }, res);
    return res.statusCode;
  };
  const change = { expectedVersion: 3, type: 'mdt', expertCount: 2, request: '新问题', reportIds: [], linkedDiseaseRecordIds: [String(diseaseId)] };
  assert.equal(await call('edit', actor, change), 200);
  assert.equal(row.clientRequest, '新问题');
  assert.equal(row.type, 'mdt');
  assert.equal(String(row.linkedDiseases[0].recordId), String(diseaseId));
  assert.equal(await call('delete', oid(), change), 403);
  assert.equal(await call('delete', actor, {expectedVersion: 2}), 409);
  row.orderId = oid();
  assert.equal(await call('delete', actor, change), 409);
  row.orderId = null; row.status = 'expert';
  assert.equal(await call('delete', actor, change), 409);
  row.status = 'advisor';
  assert.equal(await call('delete', actor, change), 200);
  assert.ok(row.deletedAt);
  assert.equal(row.status, 'cancelled');
  assert.equal(await call('delete', actor, change), 404);
});

for (const [type, stage] of [['single', 'intake'], ['mdt', 'advisor'], ['single', 'planner']]) {
  test(`dispatch without availability: ${type} from ${stage}`, async t => {
    const managerId = oid(), advisorId = oid();
    const experts = Array.from({ length: type === 'mdt' ? 2 : 1 }, () => ({
      _id: oid(), linkedStaffId: oid(), serviceModes: [type === 'mdt' ? 'mdt' : 'single_consultation'],
    }));
    const row = new Case({ tenantId: oid(), patientId: oid(), managerId, advisorId, type,
      status: stage, initiationSource: 'staff', referralId: oid(),
      confirmedExpertIds: stage === 'planner' ? experts.map(x => x._id) : [],
      expertsConfirmedAt: stage === 'planner' ? new Date() : null });
    const referral = { reason: '测试', questionList: '测试问题', medicalExpertId: experts[0]._id };
    t.mock.method(Case, 'findById', async () => row);
    t.mock.method(Referral, 'findOne', async () => referral);
    t.mock.method(Referral, 'findById', async () => referral);
    t.mock.method(MedicalExpert, 'find', () => ({ lean: async () => experts }));
    t.mock.method(Admin, 'find', () => ({ select: () => ({ lean: async () => experts.map(x => ({ _id: x.linkedStaffId })) }) }));
    t.mock.method(row, 'save', () => row.validate());
    const send = async (actor, reviewed) => {
      const res = response();
      await handler('assign')({ params: { id: row.id }, staff: { _id: actor }, body: {
        withoutSchedule: true, materialsReviewed: reviewed, members: experts.map(x => ({ expertId: x._id })),
      } }, res);
      return res;
    };
    const reviewed = stage !== 'planner';
    assert.equal((await send(oid(), reviewed)).statusCode, 403);
    const actor = reviewed ? advisorId : managerId;
    assert.equal((await send(actor, reviewed)).statusCode, 200);
    assert.equal(row.status, 'expert');
    assert.deepEqual(row.members.map(m => String(m.staffId)), experts.map(x => String(x.linkedStaffId)));
    assert.ok(row.members.every(m => m.dispatchedAt && m.reminderStatus === 'queued' && !m.startAt && !m.endAt && !m.slotId));
    assert.equal((await send(actor, reviewed)).statusCode, 409);
  });
}

test('consultation links one existing patient referral and rejects duplicate free-text or mismatched experts', async () => {
  const original = { findById: Case.findById, findOneAndUpdate: Referral.findOneAndUpdate,
    findOne: Referral.findOne, updateOne: Referral.updateOne, updateMany: FollowUp.updateMany,
    expertsFind: MedicalExpert.find, adminsFind: Admin.find };
  const caseId = oid(), tenantId = oid(), patientId = oid(), advisorId = oid(), plannerId = oid(), referralId = oid(), expertId = oid(), expertStaffId = oid(), otherExpertId = oid();
  const row = { _id: caseId, tenantId, patientId, advisorId, plannerId, type: 'single', status: 'advisor', clientRequest: '原问题', members: [], history: [],
    async save() { this.saved = true; } };
  let claimFilter;
  Case.findById = async () => row;
  Referral.findOneAndUpdate = async filter => { claimFilter = filter; return { _id: referralId }; };
  Referral.findOne = () => ({ lean:async()=>({medicalExpertId:expertId}), select: () => ({ lean: async () => ({ medicalExpertId: expertId }) }) });
  MedicalExpert.find = () => ({ select: () => ({ lean: async () => [{ _id: expertId, linkedStaffId: expertStaffId }] }) });
  Admin.find = () => ({ select: () => ({ lean: async () => [{ _id: expertStaffId }] }) });
  Referral.updateOne = async () => ({ modifiedCount: 1 });
  FollowUp.updateMany = async () => ({ modifiedCount: 0 });
  try {
    const call = async (action, staffId, body) => {
      const res = response();
      await handler(action)({ params: { id: String(caseId) }, staff: { _id: staffId }, body }, res);
      return res;
    };
    const freeText = await call('referral', advisorId, { purpose: '另写一份', questions: '重复问题' });
    assert.equal(freeText.statusCode, 400);
    assert.equal(row.saved, undefined);
    const edited = await call('edit', advisorId, { request: '核实后的咨询问题' });
    assert.equal(edited.statusCode, 200);
    assert.equal(row.clientRequest, '核实后的咨询问题');
    const linked = await call('referral', advisorId, { referralId: String(referralId) });
    assert.equal(linked.statusCode, 200);
    assert.equal(String(claimFilter.patientId), String(patientId));
    assert.deepEqual(claimFilter.$and, [{ $or: [{ fromStaffId: advisorId }, { expertConsultationCaseId: caseId }] }]);
    assert.deepEqual(claimFilter.expertConsultationCaseId.$in.map(x=>x && String(x)), [null,String(caseId)]);
    assert.equal(String(row.referralId), String(referralId));
    assert.equal(row.status, 'advisor');
    Referral.findOne = async () => ({ medicalExpertId: expertId });
    const mismatch = await call('confirm-experts', advisorId, { expertIds: [otherExpertId] });
    assert.equal(mismatch.statusCode, 409);
    assert.match(mismatch.body.message, /部分专家/);
  } finally {
    Case.findById = original.findById;
    Referral.findOneAndUpdate = original.findOneAndUpdate;
    Referral.findOne = original.findOne;
    Referral.updateOne = original.updateOne;
    FollowUp.updateMany = original.updateMany;
    MedicalExpert.find = original.expertsFind;
    Admin.find = original.adminsFind;
  }
});
