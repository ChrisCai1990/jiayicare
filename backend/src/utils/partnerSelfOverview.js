const Admin = require('../models/Admin');
const MarketPartner = require('../models/MarketPartner');
const PartnerTeam = require('../models/PartnerTeam');
const PartnerTeamRelation = require('../models/PartnerTeamRelation');
const PartnerTeamEarning = require('../models/PartnerTeamEarning');
const Order = require('../models/Order');
const { deliveredServiceShares } = require('./partnerTeamEarning');
const { cancellationReason } = require('./commissionLifecycle');

const key = (type, id) => `${type}:${id}`;
const monthRange = month => {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month || '')) throw new Error('月份格式无效');
  const [year, value] = month.split('-').map(Number);
  const from = new Date(`${month}-01T00:00:00+08:00`);
  const next = new Date(Date.UTC(year, value, 1) - 8 * 3600000);
  return { from, to: next };
};

function dateRange(startDate, endDate) {
  function midnight(day) {
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('请选择有效的起止日期');
    const utc = new Date(day + 'T00:00:00Z');
    if (!Number.isFinite(utc.getTime()) || !utc.toISOString().startsWith(day)) throw new Error('日期无效');
    return utc.getTime() - 8 * 3600000;
  }
  const start = midnight(startDate);
  const end = midnight(endDate);
  if (end < start) throw new Error('结束日期须在开始日期当天或之后');
  return { from: new Date(start), to: new Date(end + 86400000) };
}

async function partnerSelfOverview({ tenantId, personType, personId, month, startDate, endDate, visiblePatients }) {
  if (!['staff', 'partner'].includes(personType)) throw new Error('人员类型无效');
  const period = month || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai',
    year: 'numeric', month: '2-digit' }).format(new Date());
  const custom = startDate !== undefined || endDate !== undefined;
  const { from, to } = custom ? dateRange(startDate, endDate) : monthRange(period);
  const [team, parentRelation] = await Promise.all([
    PartnerTeam.findOne({ tenantId, leaderType: personType, leaderId: personId,
      effectiveUntil: null }).lean(),
    PartnerTeamRelation.findOne({ tenantId, memberType: personType, memberId: personId,
      effectiveUntil: null }).lean(),
  ]);
  const relations = team ? await PartnerTeamRelation.find({ tenantId, leaderType: personType,
    leaderId: personId, effectiveUntil: null }).sort({ effectiveFrom: 1 }).lean() : [];
  const people = [{ personType, personId }, ...relations.map(row => ({ personType: row.memberType,
    personId: row.memberId }))];
  const staffIds = people.filter(row => row.personType === 'staff').map(row => row.personId);
  const partnerIds = people.filter(row => row.personType === 'partner').map(row => row.personId);
  const [staff, partners, earnings] = await Promise.all([
    Admin.find({ tenantId, _id: { $in: [...staffIds, ...(parentRelation?.leaderType === 'staff'
      ? [parentRelation.leaderId] : [])] } }).select('_id name').lean(),
    MarketPartner.find({ tenantId, _id: { $in: [...partnerIds, ...(parentRelation?.leaderType === 'partner'
      ? [parentRelation.leaderId] : [])] } }).select('_id name').lean(),
    PartnerTeamEarning.find({ tenantId, leaderType: personType, leaderId: personId,
      createdAt: { $gte: from, $lt: to } }).select('accruedCents paidCents recoveredCents status').lean(),
  ]);
  const names = new Map([...staff.map(row => [key('staff', row._id), row.name]),
    ...partners.map(row => [key('partner', row._id), row.name])]);
  const totals = new Map(people.map(row => [key(row.personType, row.personId),
    { promotionCents: 0, serviceCents: 0 }]));
  const memberRelations = new Map(relations.map(row => [key(row.memberType, row.memberId), row]));
  const add = (type, id, activity, amount, at) => {
    const personKey = key(type, id);
    const entry = totals.get(personKey);
    if (!entry || !amount) return;
    const relation = memberRelations.get(personKey);
    if (relation && (at < relation.effectiveFrom || (relation.effectiveUntil && at >= relation.effectiveUntil))) return;
    entry[activity === 'promotion' ? 'promotionCents' : 'serviceCents'] += amount;
  };
  const details = [];
  const includeDetails = personType === 'staff' && visiblePatients !== undefined;
  const sources = [
    ...(partnerIds.length ? [{ marketPartnerId: { $in: partnerIds } }] : []),
    ...(staffIds.length ? [{ referrerId: { $in: staffIds } },
      { 'servicePerformers.staffId': { $in: staffIds } },
      { fulfillerId: { $in: staffIds } }] : []),
  ];
  const cursor = Order.find({ tenantId, paidAt: { $gte: from, $lt: to },
    paidAmount: { $gt: 0 }, paymentStatus: { $in: ['paid', 'refunded'] }, $or: sources })
    .select('user beneficiaryName serviceName specificationLabel orderNo _id status tradeStatus paidAt paidAmount refundedAmount paymentStatus refundStatus marketPartnerId referrerId verifiedAt completedAt redemptions totalUnits servicePerformers fulfillerId businessAllocationsSnapshot serviceItemsSnapshot')
    .lean().cursor();
  for await (const order of cursor) {
    if (cancellationReason(order)) continue;
    const netCents = Math.max(0, Math.round((Number(order.paidAmount || 0)
      - Number(order.refundedAmount || 0)) * 100));
    if (!netCents) continue;
    if (order.marketPartnerId) add('partner', order.marketPartnerId, 'promotion', netCents, order.paidAt);
    else if (order.referrerId) add('staff', order.referrerId, 'promotion', netCents, order.paidAt);
    const serviceShares = deliveredServiceShares(order);
    for (const share of serviceShares)
      add('staff', share.staffId, 'service', share.basisCents, share.evidenceAt);
    if (includeDetails) {
      const promotion = !order.marketPartnerId && String(order.referrerId) === String(personId) ? netCents : 0;
      const service = serviceShares.find(row => String(row.staffId) === String(personId))?.basisCents || 0;
      if (promotion || service) details.push({
        id: String(order._id), patientId: order.user, snapshot: order.beneficiaryName,
        source: '商城订单', reference: order.orderNo, item: [order.serviceName, order.specificationLabel].filter(Boolean).join(' · '),
        paidAt: order.paidAt, netCents, service, promotion,
        promoterId: order.marketPartnerId || order.referrerId, partner: Boolean(order.marketPartnerId),
        performerIds: serviceShares.map(row => row.staffId),
      });
    }
  }
  const { chinaDay } = require('./serviceAccess');
  let offlineServiceCents = 0;
  const offlineDetails = new Map();
  for await (const share of require('./offlineServiceVolume').offlineServiceVolume({
    tenantId, details: includeDetails, staffIds: personType === 'staff' ? [personId] : [], from: chinaDay(from), to: chinaDay(new Date(to.getTime() - 1)),
  })) {
    if (includeDetails) offlineDetails.set(String(share.feeId), { promoterName: share.promoterName, id: String(share.feeId), patientId: share.patientId, source: '线下收费',
      item: share.item, method: share.method, paidAt: share.paidOn, netCents: share.netCents,
      service: share.amountFen, promotion: 0, performerIds: [personId] });
    offlineServiceCents += share.amountFen;
    add('staff', share.staffId, 'service', share.amountFen, share.at);
  }
  for await (const fee of require('./offlineServiceVolume').offlinePromotions({
    tenantId, staffIds, from: chinaDay(from), to: chinaDay(new Date(to.getTime() - 1)),
  })) {
    const promoterId = fee.promoterId || fee.recordedBy;
    add('staff', promoterId, 'promotion', fee.amountFen, new Date(fee.paidOn + 'T00:00:00+08:00'));
    if (includeDetails && String(promoterId) === String(personId)) {
      const id = String(fee._id);
      const row = offlineDetails.get(id) || { id, patientId: fee.patientId, source: '线下收费', item: fee.item, method: fee.method,
        paidAt: fee.paidOn, netCents: fee.amountFen, service: 0, performerIds: (fee.allocations || []).map(a => a.staffId) };
      offlineDetails.set(id, { ...row, promotion: fee.amountFen, promoterName: fee.promoterName || fee.recorderName, promoterId });
    }
  }
  for (const row of offlineDetails.values()) details.push(row);
  let personalDetails;
  if (includeDetails) {
    const visible = visiblePatients && new Set(visiblePatients.map(String));
    const allowed = id => id && (!visible || visible.has(String(id)));
    async function nameMap(model, ids) {
      const keys = [...new Set(ids.filter(Boolean).map(String))];
      if (!keys.length) return new Map();
      const rows = await model.find({ tenantId, _id: { $in: keys } }).select('_id name').lean();
      return new Map(rows.map(row => [String(row._id), row.name]));
    }
    const [users, staffNames, partnerNames] = await Promise.all([
      nameMap(require('../models/User'), details.map(row => row.patientId).filter(allowed)),
      nameMap(Admin, details.flatMap(row => [...row.performerIds, !row.partner && row.promoterId])),
      nameMap(MarketPartner, details.filter(row => row.partner).map(row => row.promoterId)),
    ]);
    personalDetails = details.map(({ patientId, snapshot, promoterId, partner, performerIds, ...row }) => ({
      ...row, customer: allowed(patientId) ? snapshot || users.get(String(patientId)) || '姓名未记录' : '客户姓名受限',
      promoter: row.promoterName || (promoterId ? (partner ? partnerNames : staffNames).get(String(promoterId)) || '姓名未记录' : '未记录'),
      performers: performerIds.map(id => staffNames.get(String(id)) || '姓名未记录').join('、') || '未记录',
    })).sort((a, b) => {
      const time = row => new Date(row.source === '线下收费' ? row.paidAt + 'T00:00:00+08:00' : row.paidAt).getTime();
      return time(b) - time(a);
    });
  }
  const self = totals.get(key(personType, personId));
  const members = relations.map(row => ({ personType: row.memberType,
    personId: String(row.memberId), name: names.get(key(row.memberType, row.memberId)) || '已停用人员',
    effectiveFrom: row.effectiveFrom, ...totals.get(key(row.memberType, row.memberId)) }));
  return { ...(includeDetails && { personalDetails }), month: custom ? null : period, ...(custom && { startDate, endDate }), role: team ? 'leader' : parentRelation ? 'member' : 'independent',
    leader: parentRelation ? { personType: parentRelation.leaderType,
      name: names.get(key(parentRelation.leaderType, parentRelation.leaderId)) || '已停用人员' } : null,
    self: { ...self, offlineServiceCents }, members, team: { memberCount: members.length,
      promotionCents: members.reduce((sum, row) => sum + row.promotionCents, 0),
      serviceCents: members.reduce((sum, row) => sum + row.serviceCents, 0) },
    leaderEarnings: { accruedCents: earnings.reduce((sum, row) => sum + row.accruedCents, 0),
      paidCents: earnings.reduce((sum, row) => sum + row.paidCents - row.recoveredCents, 0) } };
}

module.exports = { partnerSelfOverview, monthRange, dateRange };
