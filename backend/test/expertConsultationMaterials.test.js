const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const router = require('../src/routes/expertConsultations');
const Case = require('../src/models/ExpertConsultationCase');
const User = require('../src/models/User');
const Admin = require('../src/models/Admin');
const MedicalReport = require('../src/models/MedicalReport');

const oid = () => new mongoose.Types.ObjectId();
const handler = (method, path) => router.stack.find(layer => layer.route?.path === path && layer.route.methods[method]).route.stack.at(-1).handle;
const response = () => ({ statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });

test('staff consultation shares selected check order and brings its reviewed report to the assigned expert', async () => {
  const original = { user: User.findOne, admin: Admin.exists, count: MedicalReport.countDocuments,
    reports: MedicalReport.find, create: Case.create, case: Case.findById };
  const tenantId = oid(), patientId = oid(), otherPatientId = oid(), managerId = oid(), expertId = oid();
  const orderId = oid(), reportId = oid(), unrelatedId = oid(), caseId = oid();
  const order = { _id: orderId, title: '检验检查单', documentCategory: 'prescription_order', sourceOrderId: oid(), fileUrl: 'https://example.test/order.png' };
  const report = { _id: reportId, title: '检验结果', documentCategory: 'lab_report', sourceOrderId: order.sourceOrderId, audit_status: 'audited', fileUrl: 'https://example.test/report.png' };
  const unrelated = { _id: unrelatedId, title: '其他报告', documentCategory: 'exam_report', fileUrl: 'https://example.test/other.png' };
  const all = [order, report, unrelated];
  const chain = rows => ({ select() { return this; }, sort() { return this; }, limit() { return this; }, async lean() { return rows; } });
  const disease = { _id: oid(), name: '甲状腺功能亢进' };
  let row;
  User.findOne = () => ({ select: () => ({ lean: async () => ({ _id: patientId, assignedHealthManager: managerId, diseaseRecords: [disease] }), then: (resolve) => Promise.resolve({ _id: patientId, assignedHealthManager: managerId, diseaseRecords: [disease] }).then(resolve) }) });
  Admin.exists = async () => true;
  MedicalReport.countDocuments = async filter => all.filter(item => filter._id.$in.some(value => String(value) === String(item._id)) && String(filter.user) === String(patientId)).length;
  MedicalReport.find = filter => chain(all.filter(item => {
    if (filter._id && !filter._id.$in.some(value => String(value) === String(item._id))) return false;
    if (filter.sourceOrderId && String(item.sourceOrderId) !== String(filter.sourceOrderId.$in[0])) return false;
    if (filter.audit_status && item.audit_status !== filter.audit_status) return false;
    return true;
  }));
  Case.create = async data => { row = { ...data, _id: caseId, members: [{ staffId: expertId }] }; return row; };
  Case.findById = () => ({ select: async () => row });
  try {
    const request = { staff: { _id: managerId, tenantId, role: 'healthManager' }, body: { patientId: String(patientId), type: 'single', request: '请看检查结果', reportIds: [String(orderId)], linkedDiseaseRecordIds: [String(disease._id)] } };
    const denied = response();
    await handler('post', '/staff')({ ...request, body: { ...request.body, reportIds: [String(otherPatientId)] } }, denied);
    assert.equal(denied.statusCode, 400);
    const invalidArchive = response();
    await handler('post', '/staff')({ ...request, body: { ...request.body, linkedDiseaseRecordIds: [String(otherPatientId)] } }, invalidArchive);
    assert.equal(invalidArchive.statusCode, 400);
    const options = response();
    await handler('get', '/staff/material-options/:patientId')({ ...request, params: { patientId } }, options);
    assert.deepEqual(options.body.diseases, [disease]);
    const created = response();
    await handler('post', '/staff')(request, created);
    assert.equal(created.statusCode, 201);
    assert.deepEqual(row.linkedDiseases, [{ recordId: disease._id, name: disease.name }]);
    assert.deepEqual(row.materialReportIds, [String(orderId)]);
    const materials = response();
    await handler('get', '/staff/:id/materials')({ params: { id: String(caseId) }, staff: { _id: expertId, tenantId, role: 'specialist' } }, materials);
    assert.equal(materials.statusCode, 200);
    assert.deepEqual(materials.body.data.map(item => String(item._id)).sort(), [String(orderId), String(reportId)].sort());
    assert.equal(materials.body.data.find(item => String(item._id) === String(reportId)).automaticallyIncluded, true);
    assert.ok(materials.body.data.every(item => item.files.length === 1));
    assert.equal(materials.body.consultation, undefined);
    row.advisorId = oid();
    row.materialSummary = '已核实资料';
    const draft = response();
    await handler('get', '/staff/:id/materials')({ params: { id: String(caseId) }, staff: { _id: row.advisorId, tenantId, role: 'familyDoctor' } }, draft);
    assert.equal(draft.body.consultation.patientId, patientId);
    assert.equal(draft.body.consultation.caseId, caseId);
    assert.equal(draft.body.consultation.clientRequest, request.body.request);
    assert.equal(draft.body.consultation.materialSummary, row.materialSummary);
    assert.deepEqual(draft.body.consultation.linkedDiseases, row.linkedDiseases);
    assert.equal(draft.body.data.filter(report => report.shared).length, 2);
  } finally {
    User.findOne = original.user; Admin.exists = original.admin; MedicalReport.countDocuments = original.count;
    MedicalReport.find = original.reports; Case.create = original.create; Case.findById = original.case;
  }
});

test('advisor can answer the open request with only this patient’s reviewed report', async t => {
  const patientId = oid(), advisorId = oid(), expertId = oid(), requestId = oid(), reportId = oid();
  const row = new Case({ _id: oid(), patientId, advisorId, status: 'expert', members: [{ staffId: expertId }],
    correspondence: [{ _id: requestId, question: '请补检查报告' }] });
  t.mock.method(Case, 'findById', async () => row);
  t.mock.method(row, 'save', async () => row);
  t.mock.method(require('../src/models/Referral'), 'findOne', () => ({ select: async () => null }));
  t.mock.method(MedicalReport, 'find', filter => {
    assert.equal(String(filter.user), String(patientId));
    assert.equal(filter.audit_status, 'audited');
    return { select: () => ({ lean: async () => filter._id.$in.includes(String(reportId)) ? [{ _id: reportId, title: '甲功五项' }] : [] }) };
  });
  const reply = async (staffId, reportIds) => {
    const res = response();
    await handler('post', '/staff/:id/correspondence')({ params: { id: String(row._id) }, staff: { _id: staffId },
      body: { requestId: String(requestId), reportIds } }, res);
    return res.statusCode;
  };
  assert.equal(await reply(expertId, [String(reportId)]), 403);
  assert.equal(await reply(advisorId, []), 400);
  assert.equal(await reply(advisorId, [String(oid())]), 400);
  assert.equal(row.correspondence[0].answers.length, 0);
  assert.equal(await reply(advisorId, [String(reportId)]), 200);
  assert.equal(row.status, 'expert');
  assert.equal(row.correspondence[0].answers[0].reports[0].title, '甲功五项');
});

