const test = require('node:test');
const assert = require('node:assert/strict');
const { consultationTodos } = require('../src/utils/consultationTodos');
const { visibleTodo } = require('../src/utils/humanWorkbench');
test('notification summary includes outstanding supplement and review work for the assigned advisor', async t => {
  const Case = require('../src/models/ExpertConsultationCase');
  const notifications = require('../src/utils/consultationNotifications');
  const patientId = { name: '测试会员' };
  const rows = [
    { _id:'a', status:'expert', advisorId:'me', patientId, correspondence:[{answers:[]},{answers:[{at:new Date()}]}] },
    { _id:'b', status:'reconcile', advisorId:'me', patientId },
    { _id:'c', status:'expert', advisorId:'other', patientId, correspondence:[{answers:[]}] },
    { _id:'d', status:'expert', advisorId:'me', patientId:null },
  ];
  t.mock.method(Case, 'find', filter => {
    assert.equal(filter.tenantId, 'tenant');
    assert.equal(filter.deletedAt, null);
    assert.deepEqual(filter.$or, [
      {status:'completed', rechecks:{$elemMatch:{expertStaffId:'me',repliedAt:null}}},
      {status:'completed', rechecks:{$elemMatch:{senderId:'me',repliedAt:{$ne:null},acknowledgedAt:null}}},
      {status:'expert', members:{$elemMatch:{staffId:'me',repliedAt:null}}},
      {status:'expert', advisorId:'me', correspondence:{$elemMatch:{supersededBy:null,'answers.0':{$exists:false}}}},
      {status:'reconcile', advisorId:'me', followupReviewedAt:null},
    ]);
    return {select(){return this},populate(){return this},sort(){return this},lean:async()=>rows};
  });
  const reminders = await notifications({_id:'me',tenantId:'tenant'});
  assert.deepEqual(reminders.map(row => row.kind), ['supplement','review','dispatch']);
  assert.match(reminders[0].label, /1项/);
});
test('confirmed referral reaches only assigned manager; booking removes pending task', () => {
  const row = {_id:'case',patientId:{_id:'patient',name:'测试'},managerId:'manager',advisorId:'advisor',plannerId:'planner',status:'planner',expertsConfirmedAt:new Date()};
  const manager = {_id:'manager',role:'healthManager'};
  const todos = consultationTodos([row],manager);
  assert.equal(todos.length,1);
  assert.equal(todos[0].label,'转介信待推送');
  assert.equal(todos[0].link,'/expert-consultations?caseId=case');
  assert.equal(visibleTodo(todos[0],manager,()=>false),true);
  assert.equal(consultationTodos([row],{_id:'other',role:'healthManager'}).length,0);
  assert.equal(consultationTodos([row],{_id:'planner',role:'healthPlanner'}).length,0);
  assert.equal(consultationTodos([{...row,status:'expert'}],manager).length,0);
  assert.equal(consultationTodos([{...row,expertsConfirmedAt:null}],manager).length,0);
  assert.equal(consultationTodos([{...row,expertsConfirmedAt:null}],{_id:'advisor',role:'familyDoctor'}).length,1);
});

test('dispatched experts each get a scoped reply task, removed only after their own reply',()=>{
 const row={_id:'c',status:'expert',patientId:{_id:'p',name:'测试'},members:[{staffId:'a'},{staffId:'b',repliedAt:new Date()}]};
 const staff={_id:'a',role:'specialist'};
 const todos=consultationTodos([row],staff);
 assert.equal(todos.length,1);assert.equal(visibleTodo(todos[0],staff,()=>false),true);
 assert.equal(consultationTodos([row],{_id:'b',role:'specialist'}).length,0);
 assert.equal(consultationTodos([row],{_id:'other',role:'specialist'}).length,0);
});

test('today includes only the receiving expert and their Shanghai dispatch day', () => {
  const { issuedConsultations } = require('../src/utils/consultationTodos');
  const range = { $gte: new Date('2026-12-02T16:00:00Z'), $lt: new Date('2026-12-03T16:00:00Z') };
  const row = { _id: 'case', type: 'mdt', patientId: { name: '测试' }, members: [
    { staffId: 'a', dispatchedAt: range.$gte, repliedAt: new Date() },
    { staffId: 'b', dispatchedAt: range.$lt },
  ] };
  assert.equal(issuedConsultations([row], 'a', range)[0].status, 'completed');
  assert.deepEqual(issuedConsultations([row], 'b', range), []);
  assert.deepEqual(issuedConsultations([row], 'other', range), []);
});
