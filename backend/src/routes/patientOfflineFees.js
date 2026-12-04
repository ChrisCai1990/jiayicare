const { createHash } = require('node:crypto');
const express = require('express');
const mongoose = require('mongoose');
const staffAuth = require('../middleware/staffAuth');
const checkPermission = require('../middleware/checkPermission');
const User = require('../models/User');
const Fee = require('../models/PatientOfflineFee');

const assignmentFields = Object.values(require('../../../shared/offlineFeeRoles.cjs'));

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value);
}

const teamNames = new Map(require('../../../shared/productAllocationRoles.cjs').map(team => [team.value, team.label + '团队']));

function attributionLabel(row) {
  if (row.businessType === 'productUse') return '产品使用';
  if (row.businessType === 'expertCollaboration') return '专家协同';
  if (row.businessType === 'enterprise') return '企业资源';
  const team = teamNames.get(row.teamRole || row.role);
  if (row.businessType === 'product') return [row.productName || '产品', team].filter(Boolean).join(' · ');
  return team || (row.businessType ? '服务团队' : '个人服务业绩');
}

function recipientLabel(row) {
  if (row.businessType === 'productUse') return row.productName + ' × ' + row.quantity;
  if (row.businessType === 'expertCollaboration') return row.expertName + ' · ' + row.collaboration;
  return row.staffName || (row.businessType === 'enterprise' ? '企业' : '未记录个人');
}

async function activePromoter(id, tenantId) {
  if (!mongoose.isObjectIdOrHexString(id)) return null;
  return require('../models/Admin').findOne({ _id: id, tenantId, staffStatus: { $in: [null, 'active'] } }).select('name role').lean();
}

function personalTotals(fee, rows) {
  const totals = new Map();
  const roles = new Map((fee.allocations || []).map(r => [String(r.staffId), r.role]));
  for (const share of rows) {
    if (!share.staffId || !share.amountFen) continue;
    const id = String(share.staffId);
    const entry = totals.get(id) || { staffId: share.staffId, staffName: share.staffName, role: roles.get(id) || share.teamRole, amountFen: 0 };
    entry.amountFen += share.amountFen;
    totals.set(id, entry);
  }
  return [...totals.values()];
}

async function hydratePromotionHistory(fees, staffId, tenantId) {
  const ids = new Set();
  const owned = fees.filter(fee => String(fee.recordedBy) === String(staffId));
  for (const fee of owned) {
    for (const log of fee.promotionHistory || []) {
      for (const id of [log.fromId, log.toId, log.actorId]) if (id) ids.add(String(id));
    }
  }
  if (!ids.size) return;
  const people = await require('../models/Admin').find({ tenantId, _id: { $in: [...ids] } }).select('name role').lean();
  const byId = new Map(people.map(person => [String(person._id), person]));
  for (const fee of owned) {
    for (const log of fee.promotionHistory || []) {
      for (const prefix of ['from', 'to', 'actor']) {
        const person = byId.get(String(log[prefix + 'Id']));
        if (!log[prefix + 'Name']) log[prefix + 'Name'] = person?.name;
        if (!log[prefix + 'Role']) log[prefix + 'Role'] = person?.role;
      }
    }
    fee.promoterRole ||= byId.get(String(fee.promoterId))?.role;
  }
}

function receiptForStaff(fee, staffId) {
  const { _id, item, amountFen, listPriceFen, discountReason, method, paidOn, reference, recorderName, createdAt } = fee;
  const myVolumeFen = (fee.allocations || []).reduce((sum, share) =>
    String(share.staffId) === String(staffId) ? sum + share.amountFen : sum, 0);
  const shares = fee.businessAllocations?.length ? fee.businessAllocations : fee.allocations || [];
  const attributionLabels = [...new Set(shares.map(attributionLabel))];
  const isRecorder = fee.recordedBy && staffId && String(fee.recordedBy) === String(staffId);
  const recorderShares = isRecorder ? shares.map(row => ({
    adjustable: !!teamNames.has(row.teamRole || row.role) || row.role === 'healthPlanner',
    label: attributionLabel(row), recipient: recipientLabel(row),
    amountFen: row.amountFen, percent: row.shareBps != null ? row.shareBps / 100 : 100 * row.amountFen / amountFen,
  })) : undefined;
  return { _id, item, promoterRole: fee.promoterRole, promoterName: fee.promoterName || fee.recorderName, specificationLabel: fee.specificationLabel, amountFen, listPriceFen, discountReason, method, paidOn, reference, recorderName, createdAt, myVolumeFen, attributionLabels, ...(isRecorder && { recorderShares, promotionHistory: (fee.promotionHistory || []).map(({ at, reason, fromName, fromRole, toName, toRole, actorName }) =>
    ({ at, reason, fromName, fromRole, toName, toRole, actorName })), promoterId: fee.promoterId || fee.recordedBy, handoffRevision: fee.handoffRevision || 0, handoffs: (fee.handoffs || []).map(({ at, actorName, label, fromName, toName, amountFen, previousFen, reason }) => ({ at, actorName, label, fromName, toName, amountFen, previousFen, reason })) }) };
}

module.exports = ({ getVisiblePlanPatientIds }) => {
  const router = express.Router();
  const path = '/:id/offline-fees';
  async function authorize(req, res, next) {
    try {
      if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: '客户编号无效' });
      const scope = await getVisiblePlanPatientIds(req.staff);
      if (scope && !scope.some(id => String(id) === req.params.id)) return res.status(403).json({ message: '无此客户权限' });
      const patient = await User.findOne({ _id: req.params.id, tenantId: req.staff.tenantId, isDeleted: { $ne: true } }).select(['tenantId', ...assignmentFields].join(' ')).lean();
      if (!patient) return res.status(404).json({ message: '客户不存在' });
      req.feePatient = patient;
      req.feeTeam = new Set(assignmentFields.map(field => patient[field]).filter(Boolean).map(String));
      req.feeScope = { patientId: patient._id, tenantId: patient.tenantId };
      next();
    } catch (error) { next(error); }
  }
  router.get(path, staffAuth, checkPermission('patients', 'view', { failClosed: true }), authorize, async (req, res, next) => {
    try {
      const data = await Fee.find(req.feeScope).sort({ paidOn: -1, createdAt: -1 }).lean();
      await hydratePromotionHistory(data, req.staff._id, req.feeScope.tenantId);
      res.set('Cache-Control', 'no-store').json({ success: true, data: data.map(fee => receiptForStaff(fee, req.staff._id)) });
    } catch (error) { next(error); }
  });
  router.post(path, staffAuth, checkPermission('patients', 'edit', { failClosed: true }), authorize, async (req, res, next) => {
    const { item, itemProductId, amount, method, paidOn, listPrice = amount, discountReason = '', reference = '', submissionId = '' } = req.body || {};
    if (typeof reference !== 'string' || reference.length > 160
      || (!reference.trim() && (typeof submissionId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(submissionId)))
      || typeof amount !== 'string' || !/^\d{1,9}(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0
      || typeof item !== 'string' || !item.trim() || (!itemProductId && item.length > 80) || (itemProductId !== undefined && !mongoose.isObjectIdOrHexString(itemProductId)) || !['转账', '扫码收款'].includes(method)
      || !validDate(paidOn) || typeof listPrice !== 'string' || !/^\d{1,9}(\.\d{1,2})?$/.test(listPrice) || Number(listPrice) <= 0
      || typeof discountReason !== 'string' || discountReason.length > 500) {
      return res.status(400).json({ message: '请核对收费项目、定价、实收和到账日期' });
    }
    const listPriceFen = Math.round(Number(listPrice) * 100);
    const amountFen = Math.round(Number(amount) * 100);
    if (amountFen < listPriceFen && !discountReason.trim()) return res.status(400).json({ message: '实收低于定价，请填写折扣原因' });
    const shares = req.body.allocations ?? [];
    if (!Array.isArray(shares) || shares.length > 100 || shares.some(row =>
      !row || typeof row.staffId !== 'string' || !/^[0-9a-f]{24}$/.test(row.staffId) ||
      !Number.isSafeInteger(row.amountFen) || row.amountFen <= 0) ||
      new Set(shares.map(row => row.staffId)).size !== shares.length ||
      (shares.length && shares.reduce((sum, row) => sum + row.amountFen, 0) !== amountFen)) {
      return res.status(400).json({ message: '请选择不同的参与员工，分摊金额须为正数且合计等于实收' });
    }
    const business = require('../utils/offlineFeeBusinessAllocations');
    let businessRows;
    if (req.body.businessAllocations !== undefined) {
      if (shares.length) return res.status(400).json({ message: '请使用一种归属方式' });
      try { businessRows = business.normalizeRows(req.body.businessAllocations, amountFen); }
      catch (error) { return res.status(400).json({ message: error.message }); }
    }
    const specificationLabel = req.body.specificationLabel ?? '';
    if (typeof specificationLabel !== 'string' || (itemProductId && (shares.length || businessRows?.length)))
      return res.status(400).json({ message: '商城商品由系统自动归属，请刷新后登记' });
    const receiptNumber = reference.normalize('NFKC').trim().toUpperCase();
    const receiptKey = receiptNumber ? [String(req.feeScope.tenantId), receiptNumber]
      : [String(req.feeScope.tenantId), String(req.feeScope.patientId), 'submission', submissionId.toLowerCase()];
    const receiptId = createHash('sha256').update(JSON.stringify(receiptKey)).digest('hex');
    const fields = { item: item.trim(), amountFen, listPriceFen, discountReason: amountFen < listPriceFen ? discountReason.trim() : '', method, paidOn, reference: receiptNumber };
    const promoterId = req.body.promoterId || req.staff._id;
    const sameReceipt = data => {
      if (data && String(data.initialPromoterId || data.recordedBy) !== String(promoterId)) return false;
      const matches = data && String(data.itemProductId || '') === String(itemProductId || '') && Object.entries(fields).every(([key, value]) => {
        if (key === 'listPriceFen') return (data.listPriceFen ?? data.amountFen) === value;
        if (key === 'discountReason') return (data.discountReason || '') === value;
        return data[key] === value;
      });
      const original = data?.originalAttribution || data;
      const savedShares = new Map((original?.allocations || []).map(row => [String(row.staffId), row.amountFen]));
      if (!matches) return false;
      if (itemProductId) return (data.specificationLabel || '') === specificationLabel;
      if (businessRows) {
        const previous = (original.businessAllocations || []).map(row => ({ businessType: row.businessType, teamRole: row.teamRole, amountFen: row.amountFen, childProductId: String(row.childProductId || ''), shareBps: row.shareBps }));
        return (original.businessAllocations || !savedShares.size) && JSON.stringify(previous) === JSON.stringify(businessRows);
      }
      return !original.businessAllocations?.length && savedShares.size === shares.length && shares.every(row => savedShares.get(row.staffId) === row.amountFen);
    };
    try {
      let businessAllocations, allocations;
      if (itemProductId || businessRows?.length) {
        const previous = await Fee.findOne({ _id: receiptId, ...req.feeScope }).lean();
        if (previous) return sameReceipt(previous) ? res.json({ success: true, data: receiptForStaff(previous, req.staff._id) }) : res.status(409).json({ message: '该笔收费已登记，请核对收费明细' });
      }
      if (itemProductId) {
        const product = await require('../models/Product').findOne({ _id: itemProductId, tenantId: req.feeScope.tenantId, status: 'on' }).select('name businessAllocations servicePrices serviceItems').lean();
        if (!product || product.name.trim() !== fields.item) return res.status(400).json({ message: '商城产品已变更，请重新打开登记并选择' });
        if ((product.servicePrices?.length || specificationLabel) && !product.servicePrices?.some(row => row.label === specificationLabel))
          return res.status(400).json({ message: '请选择有效的收费规格' });
        businessRows = business.catalogRows(product, specificationLabel, amountFen);
      }
      if (businessRows?.length) {
        ({ businessAllocations, allocations } = await business.resolveRows(businessRows, req.feePatient));
      }
      if (shares.length) {
        if (shares.some(row => !req.feeTeam.has(row.staffId))) return res.status(400).json({ message: '客户服务团队已变化，请刷新后核对分摊岗位' });
        const staff = await require('../models/Admin').find({ tenantId: req.feeScope.tenantId,
          _id: { $in: shares.map(row => row.staffId) }, staffStatus: { $in: ['active', null] },
        }).select('name role').lean();
        const byId = new Map(staff.map(person => [String(person._id), person]));
        if (byId.size !== shares.length) return res.status(400).json({ message: '参与员工已停用或不属于当前机构，请重新选择' });
        allocations = shares.map(({ staffId, amountFen }) => ({
          staffId, amountFen, staffName: byId.get(staffId).name, role: byId.get(staffId).role,
        }));
      }
      const promoter = String(promoterId) === String(req.staff._id) ? req.staff : await activePromoter(promoterId, req.feeScope.tenantId);
      if (!promoter) return res.status(400).json({ message: '请选择本机构在岗的推广人' });
      const data = await Fee.create({ initialPromoterId: promoter._id, promoterId: promoter._id, promoterName: promoter.name, promoterRole: promoter.role, _id: receiptId, ...req.feeScope, ...fields, itemProductId, specificationLabel, businessAllocations, allocations, recordedBy: req.staff._id, recorderName: req.staff.name });
      res.status(201).json({ success: true, data: receiptForStaff(data, req.staff._id) });
    } catch (error) {
      if (error.statusCode === 400) return res.status(400).json({ message: error.message });
      if (error.code !== 11000) return next(error);
      try {
        const data = await Fee.findOne({ _id: receiptId, ...req.feeScope }).lean();
        if (!sameReceipt(data)) return res.status(409).json({ message: '该笔收费已登记，请核对收费明细' });
        res.json({ success: true, data: receiptForStaff(data, req.staff._id) });
      } catch (lookupError) { next(lookupError); }
    }
  });
  router.get(path + '/catalog', staffAuth, checkPermission('patients', 'edit', { failClosed: true }), authorize, async (req, res, next) => {
    try {
      const products = await require('../models/Product').find({ tenantId: req.feeScope.tenantId, status: 'on' })
        .sort({ sortOrder: 1 }).select('name category subtitle originalPrice businessAllocations servicePrices serviceItems').lean();
      const { catalogRules } = require('../utils/offlineFeeBusinessAllocations');
      res.set('Cache-Control', 'no-store').json({ success: true, data: { products: products.map(p => ({
        id: String(p._id), name: p.name, category: p.category, subtitle: p.subtitle, price: p.originalPrice,
        configured: !!catalogRules(p, '').length, servicePrices: (p.servicePrices || []).map(row => ({
          label: row.label, price: row.price, configured: !!catalogRules(p, row.label).length,
        })),
      })) } });
    } catch (error) { next(error); }
  });
  const promotionAccess = [staffAuth, checkPermission('patients', 'edit', { failClosed: true }), authorize];
  router.get(path + '/allocation-options', ...promotionAccess, async (req, res, next) => {
    try {
      const { tenantId } = req.feeScope;
      const [products, experts] = await Promise.all([
        require('../models/Product').find({ tenantId, status: 'on' }).select('name subtitle').sort({ name: 1 }).lean(),
        require('../models/MedicalExpert').find({ tenantId, status: 'active' }).select('name title organizationName').sort({ name: 1 }).lean(),
      ]);
      res.set('Cache-Control', 'no-store').json({ success: true, data: { products, experts } });
    } catch (err) { next(err); }
  });
  router.get(path + '/promoters', ...promotionAccess, async (req, res, next) => {
    try {
      const data = await require('../models/Admin').find({ tenantId: req.feeScope.tenantId, staffStatus: { $in: [null, 'active'] } }).select('name role').sort({ name: 1, role: 1 }).lean();
      res.set('Cache-Control', 'no-store').json({ success: true, data });
    } catch (err) { next(err); }
  });
  router.post(path + '/:feeId/promoter', ...promotionAccess, async (req, res, next) => {
    try {
      const { promoterId, previousId, reason } = req.body;
      if (!mongoose.isObjectIdOrHexString(previousId) || previousId === promoterId || typeof reason !== 'string' || !reason.trim() || reason.length > 300)
        return res.status(400).json({ message: '请核对实际推广人并填写更正原因' });
      const person = await activePromoter(promoterId, req.feeScope.tenantId);
      if (!person) return res.status(400).json({ message: '请选择本机构在岗的推广人' });
      const prior = await require('../models/Admin').findOne({ tenantId: req.feeScope.tenantId, _id: previousId }).select('name role').lean();
      const data = await Fee.findOneAndUpdate({ ...req.feeScope, _id: req.params.feeId, recordedBy: req.staff._id,
        $or: [{ promoterId: previousId }, ...(String(req.staff._id) === previousId ? [{ promoterId: null }] : [])] },
        { $set: { promoterId: person._id, promoterName: person.name, promoterRole: person.role }, $push: { promotionHistory: {
          fromName: prior?.name, fromRole: prior?.role, toName: person.name, toRole: person.role, actorName: req.staff.name, fromId: previousId, toId: person._id, actorId: req.staff._id, at: new Date(), reason: reason.trim(),
        } } }, { new: true }).lean();
      if (!data) return res.status(409).json({ message: '仅原经办人可更正，请刷新后核对当前归属' });
      await hydratePromotionHistory([data], req.staff._id, req.feeScope.tenantId);
      res.json({ success: true, data: receiptForStaff(data, req.staff._id) });
    } catch (err) { next(err); }
  });
  const handoffPath = path + '/:feeId/shares/:index/handoff';
  const handoffAccess = [staffAuth, checkPermission('patients', 'edit', { failClosed: true }), authorize, async (req, res, next) => {
    try {
      const fee = await Fee.findOne({ ...req.feeScope, _id: req.params.feeId, recordedBy: req.staff._id }).lean();
      if (!fee) return res.status(403).json({ message: '仅经办人可调整该笔收费' });
      const rows = fee.businessAllocations?.length ? fee.businessAllocations : (fee.allocations || []).map(row => ({
        ...row, businessType: 'service', teamRole: row.role,
      }));
      const index = Number(req.params.index);
      const row = Number.isInteger(index) && rows[index];
      if (!row || !Object.hasOwn(require('../../../shared/offlineFeeRoles.cjs'), row.teamRole))
        return res.status(400).json({ message: '请选择人员归属项' });
      req.handoff = { fee, rows, row, index };
      next();
    } catch (err) { next(err); }
  }];
  function candidateFilter(req) {
    return { tenantId: req.feeScope.tenantId, role: req.handoff.row.teamRole, staffStatus: { $in: ['active', null] } };
  }
  router.get(handoffPath, ...handoffAccess, async (req, res, next) => {
    try {
      const people = await require('../models/Admin').find({ ...candidateFilter(req), _id: { $ne: req.handoff.row.staffId || null } }).select('name').sort({ name: 1 }).lean();
      res.set('Cache-Control', 'no-store').json({ success: true, data: people });
    } catch (err) { next(err); }
  });
  router.post(handoffPath, ...handoffAccess, async (req, res, next) => {
    try {
      const { fee, rows, row, index } = req.handoff;
      const { toId, amountFen, reason, revision } = req.body || {};
      if (revision !== (fee.handoffRevision || 0)) return res.status(409).json({ message: '归属已更新，请刷新后重试' });
      if (!mongoose.isObjectIdOrHexString(toId) || String(toId) === String(row.staffId) || !Number.isSafeInteger(amountFen)
          || amountFen < (row.amountFen === 0 ? 0 : 1) || amountFen > row.amountFen || typeof reason !== 'string' || !reason.trim() || reason.length > 300)
        return res.status(400).json({ message: '请核对接手人、转交金额和原因' });
      const person = await require('../models/Admin').findOne({ ...candidateFilter(req), _id: toId }).select('name role').lean();
      if (!person) return res.status(400).json({ message: '请选择本机构在岗的同岗位员工' });
      const originalAttribution = fee.originalAttribution || { businessAllocations: fee.businessAllocations?.slice(), allocations: fee.allocations };
      const replacement = { ...row, staffId: person._id, staffName: person.name, amountFen };
      delete replacement.fallbackTeam;
      if (amountFen === row.amountFen) rows.splice(index, 1, replacement);
      else {
        delete replacement.shareBps;
        rows.splice(index, 1, { ...row, amountFen: row.amountFen - amountFen, shareBps: undefined }, replacement);
      }
      const saved = await Fee.findOneAndUpdate({ ...req.feeScope, _id: fee._id, recordedBy: req.staff._id,
        handoffRevision: revision || { $in: [null, 0] } }, {
        $set: { businessAllocations: rows, allocations: personalTotals(fee, rows), handoffRevision: revision + 1, originalAttribution },
        $push: { handoffs: { at: new Date(), actorId: req.staff._id, actorName: req.staff.name, label: attributionLabel(row),
          fromName: row.staffName || '未记录个人', fromId: row.staffId, toName: person.name, toId, amountFen, reason: reason.trim() } },
      }, { new: true, runValidators: true }).lean();
      if (!saved) return res.status(409).json({ message: '归属已更新，请刷新后重试' });
      await hydratePromotionHistory([saved], req.staff._id, req.feeScope.tenantId);
      res.json({ success: true, data: receiptForStaff(saved, req.staff._id) });
    } catch (err) { next(err); }
  });
  router.post(path + '/:feeId/amounts', ...promotionAccess, async (req, res, next) => {
    try {
      const scope = { ...req.feeScope, _id: req.params.feeId, recordedBy: req.staff._id };
      const fee = await Fee.findOne(scope).lean();
      if (!fee) return res.status(403).json({ message: '仅经办人可调整分摊金额' });
      const { amounts, revision, reason, additions = [] } = req.body || {};
      if (revision !== (fee.handoffRevision || 0)) return res.status(409).json({ message: '归属已更新，请刷新后重试' });
      const rows = fee.businessAllocations?.length ? fee.businessAllocations : (fee.allocations || []).map(row => ({
        ...row, businessType: 'service', teamRole: row.role,
      }));
      if (!Array.isArray(additions) || additions.length > 100 || !Array.isArray(amounts) || amounts.length !== rows.length + additions.length || amounts.some(n => !Number.isSafeInteger(n) || n < 0 || n > fee.amountFen)
          || amounts.reduce((sum, n) => sum + n, 0) !== fee.amountFen || typeof reason !== 'string' || !reason.trim() || reason.length > 300)
        return res.status(400).json({ message: '请填写调整原因，各项金额合计须等于实收' });
      const at = new Date();
      const added = [];
      for (const item of additions) {
        if (!item || !mongoose.isObjectIdOrHexString(item.id) || amounts[rows.length + added.length] <= 0)
          return res.status(400).json({ message: '新增项须选择产品或专家并填写正金额' });
        const lookup = { _id: item.id, tenantId: req.feeScope.tenantId };
        if (item.type === 'productUse' && Number.isSafeInteger(item.quantity) && item.quantity > 0) {
          const product = await require('../models/Product').findOne({ ...lookup, status: 'on' }).select('name').lean();
          if (!product) return res.status(400).json({ message: '所选产品已不可用' });
          added.push({ businessType: item.type, childProductId: product._id, productName: product.name, quantity: item.quantity });
        } else if (item.type === 'expertCollaboration' && typeof item.collaboration === 'string' && item.collaboration.trim() && item.collaboration.length <= 160) {
          const expert = await require('../models/MedicalExpert').findOne({ ...lookup, status: 'active' }).select('name linkedStaffId').lean();
          if (!expert) return res.status(400).json({ message: '所选专家已不可用' });
          const staff = expert.linkedStaffId && await activePromoter(expert.linkedStaffId, lookup.tenantId);
          added.push({ businessType: item.type, expertId: expert._id, expertName: expert.name, collaboration: item.collaboration.trim(),
            ...(staff && { staffId: staff._id, staffName: staff.name }) });
        } else return res.status(400).json({ message: '请核对产品数量或专家协同事项' });
      }
      const allRows = [...rows, ...added];
      const changes = allRows.flatMap((row, i) => row.amountFen === amounts[i] ? [] : [{
        at, actorId: req.staff._id, actorName: req.staff.name, label: (i >= rows.length ? '新增 · ' : '') + attributionLabel(row),
        toName: recipientLabel(row),
        previousFen: row.amountFen ?? 0, amountFen: amounts[i], reason: reason.trim(),
      }]);
      if (!changes.length) return res.status(400).json({ message: '请先修改分摊金额' });
      const revised = allRows.map((row, i) => ({ ...row, amountFen: amounts[i], shareBps: undefined }));
      const saved = await Fee.findOneAndUpdate({ ...scope, handoffRevision: revision || { $in: [null, 0] } }, {
        $set: { businessAllocations: revised, allocations: personalTotals(fee, revised), handoffRevision: revision + 1,
          originalAttribution: fee.originalAttribution || { businessAllocations: fee.businessAllocations, allocations: fee.allocations } },
        $push: { handoffs: { $each: changes } },
      }, { new: true, runValidators: true }).lean();
      if (!saved) return res.status(409).json({ message: '归属已更新，请刷新后重试' });
      await hydratePromotionHistory([saved], req.staff._id, req.feeScope.tenantId);
      res.json({ success: true, data: receiptForStaff(saved, req.staff._id) });
    } catch (err) { next(err); }
  });
  return router;
};
