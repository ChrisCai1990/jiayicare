const { createHash } = require('node:crypto');
const express = require('express');
const mongoose = require('mongoose');
const staffAuth = require('../middleware/staffAuth');
const checkPermission = require('../middleware/checkPermission');
const User = require('../models/User');
const Fee = require('../models/PatientOfflineFee');

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value);
}

module.exports = ({ getVisiblePlanPatientIds }) => {
  const router = express.Router();
  const path = '/:id/offline-fees';
  async function authorize(req, res, next) {
    try {
      if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: '客户编号无效' });
      const scope = await getVisiblePlanPatientIds(req.staff);
      if (scope && !scope.some(id => String(id) === req.params.id)) return res.status(403).json({ message: '无此客户权限' });
      const patient = await User.findOne({ _id: req.params.id, tenantId: req.staff.tenantId, isDeleted: { $ne: true } }).select('tenantId').lean();
      if (!patient) return res.status(404).json({ message: '客户不存在' });
      req.feeScope = { patientId: patient._id, tenantId: patient.tenantId };
      next();
    } catch (error) { next(error); }
  }
  router.get(path, staffAuth, checkPermission('patients', 'view', { failClosed: true }), authorize, async (req, res, next) => {
    try {
      const data = await Fee.find(req.feeScope).sort({ paidOn: -1, createdAt: -1 }).lean();
      res.set('Cache-Control', 'no-store').json({ success: true, data });
    } catch (error) { next(error); }
  });
  router.post(path, staffAuth, checkPermission('patients', 'edit', { failClosed: true }), authorize, async (req, res, next) => {
    const { item, amount, method, paidOn, listPrice = amount, discountReason = '', reference = '', submissionId = '' } = req.body || {};
    if (typeof reference !== 'string' || reference.length > 160
      || (!reference.trim() && (typeof submissionId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(submissionId)))
      || typeof amount !== 'string' || !/^\d{1,9}(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0
      || typeof item !== 'string' || !item.trim() || item.length > 80 || !['转账', '扫码收款'].includes(method)
      || !validDate(paidOn) || typeof listPrice !== 'string' || !/^\d{1,9}(\.\d{1,2})?$/.test(listPrice) || Number(listPrice) <= 0
      || typeof discountReason !== 'string' || discountReason.length > 500) {
      return res.status(400).json({ message: '请核对收费项目、定价、实收和到账日期' });
    }
    const listPriceFen = Math.round(Number(listPrice) * 100);
    const amountFen = Math.round(Number(amount) * 100);
    if (amountFen < listPriceFen && !discountReason.trim()) return res.status(400).json({ message: '实收低于定价，请填写折扣原因' });
    const receiptNumber = reference.normalize('NFKC').trim().toUpperCase();
    const receiptKey = receiptNumber ? [String(req.feeScope.tenantId), receiptNumber]
      : [String(req.feeScope.tenantId), String(req.feeScope.patientId), 'submission', submissionId.toLowerCase()];
    const receiptId = createHash('sha256').update(JSON.stringify(receiptKey)).digest('hex');
    const fields = { item: item.trim(), amountFen, listPriceFen, discountReason: amountFen < listPriceFen ? discountReason.trim() : '', method, paidOn, reference: receiptNumber };
    try {
      const data = await Fee.create({ _id: receiptId, ...req.feeScope, ...fields, recordedBy: req.staff._id, recorderName: req.staff.name });
      res.status(201).json({ success: true, data });
    } catch (error) {
      if (error.code !== 11000) return next(error);
      try {
        const data = await Fee.findOne({ _id: receiptId, ...req.feeScope }).lean();
        const matches = data && Object.entries(fields).every(([key, value]) => {
          if (key === 'listPriceFen') return (data.listPriceFen ?? data.amountFen) === value;
          if (key === 'discountReason') return (data.discountReason || '') === value;
          return data[key] === value;
        });
        if (!matches) return res.status(409).json({ message: '该笔收费已登记，请核对收费明细' });
        res.json({ success: true, data });
      } catch (lookupError) { next(lookupError); }
    }
  });
  return router;
};
