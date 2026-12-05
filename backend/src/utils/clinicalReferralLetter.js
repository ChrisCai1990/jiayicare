const mongoose = require('mongoose');
const MedicalReport = require('../models/MedicalReport');

module.exports = async function prepareLetter(body, patientId) {
  const letter = body.clinicalLetter;
  if (!letter) return {};
  const fields = ['history', 'treatment', 'effect', 'focus'];
  const questions = letter.questions;
  if (typeof body.reason !== 'string' || !body.reason.trim() || body.reason.length > 500 ||
      !Array.isArray(questions) || !questions.length || questions.length > 30 ||
      questions.some(q => typeof q !== 'string' || !q.trim() || q.length > 2000) ||
      fields.some(key => typeof letter[key] !== 'string' || letter[key].length > 5000))
    return { error: '请填写主诉和至少一条会诊诉求，并核对各栏长度' };
  const reportIds = letter.reportIds;
  if (!Array.isArray(reportIds) || reportIds.length > 30 || reportIds.some(id => !mongoose.isObjectIdOrHexString(id)))
    return { error: '请选择有效的会员资料，每次最多30份' };
  const ids = [...new Set(reportIds)];
  const reports = ids.length ? await MedicalReport.find({ user: patientId, _id: { $in: ids }, audit_status: 'audited' }).select('title checkDate').lean() : [];
  if (reports.length !== ids.length) return { error: '所选资料须属于本会员并已审核，请刷新后重新选择' };
  return { value: { ...Object.fromEntries(fields.map(key => [key, letter[key].trim()])), questions: questions.map(q => q.trim()),
    reports: reports.map(r => ({ reportId: r._id, title: r.title, checkDate: r.checkDate })) } };
};
