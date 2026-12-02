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
    const { item, amount, method, paidOn, serviceFrom = '', serviceTo = '', reference = '' } = req.body || {};
    if (typeof reference !== 'string' || !reference.trim() || reference.length > 160
      || typeof amount !== 'string' || !/^\d{1,9}(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0
      || typeof item !== 'string' || !item.trim() || item.length > 80 || !['转账', '扫码收款'].includes(method)
      || !validDate(paidOn)
      || ((serviceFrom !== '' || serviceTo !== '') && !(validDate(serviceFrom) && validDate(serviceTo) && serviceFrom <= serviceTo))) {
      return res.status(400).json({ message: '请核对交易流水号、收费项目、金额、到账日期和服务起止日期' });
    }
    const receiptNumber = reference.normalize('NFKC').trim().toUpperCase();
    const receiptId = createHash('sha256').update(JSON.stringify([String(req.feeScope.tenantId), receiptNumber])).digest('hex');
    const fields = { item: item.trim(), amountFen: Math.round(Number(amount) * 100), method, paidOn, serviceFrom, serviceTo, reference: receiptNumber };
    try {
      const data = await Fee.create({ _id: receiptId, ...req.feeScope, ...fields, recordedBy: req.staff._id, recorderName: req.staff.name });
      res.status(201).json({ success: true, data });
    } catch (error) {
      if (error.code !== 11000) return next(error);
      try {
        const data = await Fee.findOne({ _id: receiptId, ...req.feeScope, ...fields }).lean();
        if (!data) return res.status(409).json({ message: '该交易流水号已登记，请核对原始回单' });
        res.json({ success: true, data });
      } catch (lookupError) { next(lookupError); }
    }
  });
  return router;
};
