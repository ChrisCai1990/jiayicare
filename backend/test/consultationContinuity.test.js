const test = require('node:test');
const assert = require('node:assert/strict');
const { nextDate } = require('../src/utils/consultationCadence');
const { consultationTodos } = require('../src/utils/consultationTodos');

test('only the assigned care team can send a completed case to its original expert', async t => {
  const mongoose = require('mongoose');
  const Case = require('../src/models/ExpertConsultationCase');
  const Report = require('../src/models/MedicalReport');
  const router = require('../src/routes/expertConsultations');
  const handle = router.stack.find(l => l.route?.path === '/staff/:id/recheck').route.stack.at(-1).handle;
  const oid = () => new mongoose.Types.ObjectId();
  const manager = oid(), expert = oid(), report = oid();
  const row = new Case({ _id:oid(), tenantId:oid(), patientId:oid(), managerId:manager, type:'single', status:'completed',
    members:[{ staffId:expert, expertId:oid(), repliedAt:new Date() }] });
  t.mock.method(Case, 'findOne', () => ({select:async()=>row}));
  t.mock.method(row, 'save', async()=>row);
  t.mock.method(Report, 'find', f => ({ select(){return this}, sort(){return this}, limit(){return this},
    lean:async()=> f.audit_status==='audited' && f._id?.$in?.length ? [{_id:report,title:'复查'}] : [] }));
  async function call(actor, body) {
    const res = {code:200,status(n){this.code=n;return this},json(){return this}};
    await handle({params:{id:String(row._id)},staff:{_id:actor},body},res);
    return res.code;
  }
  const body = {expertStaffId:String(expert),reportIds:[String(report)]};
  assert.equal(await call(oid(),body),403);
  assert.equal(await call(manager,{...body,expertStaffId:String(oid())}),400);
  assert.equal(await call(manager,body),200);
  assert.equal(await call(manager,body),409);
  const roundId = String(row.rechecks[0]._id);
  assert.equal(await call(manager,{roundId,reply:'反馈'}),403);
  assert.equal(await call(expert,{roundId,reply:'反馈'}),200);
  assert.equal(await call(manager,{roundId,acknowledge:true}),200);
  assert.equal(row.status,'completed');
  assert.equal(row.annualCycle,undefined);
});

test('annual consult uses actual Shanghai completion, clamps month end and stops after eight', () => {
  assert.equal(nextDate('2027-01-30T16:00Z', 1), '2027-02-28');
  assert.equal(nextDate('2027-03-18T06:00Z', 5), '2027-04-18');
  assert.equal(nextDate('2027-05-31T06:00Z', 6), '2027-08-31');
  assert.equal(nextDate('2027-08-31T06:00Z', 7), '2027-11-30');
  assert.equal(nextDate('2027-11-30T06:00Z', 8), '');
});
test('post-completion materials reach the recipient, then return to the sender', () => {
  const round = {_id:'r', expertStaffId:'e', senderId:'m', sentAt:new Date()};
  const row = {_id:'case',status:'completed',patientId:{_id:'p'},rechecks:[round]};
  const tasks = _id => consultationTodos([row],{_id});
  assert.equal(tasks('e').length, 1);
  assert.equal(tasks('m').length, 0);
  assert.equal(tasks('other').length, 0);
  round.repliedAt = new Date();
  assert.equal(tasks('e').length, 0);
  assert.equal(tasks('m').length, 1);
  round.acknowledgedAt = new Date();
  assert.equal(tasks('m').length, 0);
});
