const test = require('node:test');
const assert = require('node:assert/strict');
const { monthRange, partnerSelfOverview } = require('../src/utils/partnerSelfOverview');
const Admin = require('../src/models/Admin');
const MarketPartner = require('../src/models/MarketPartner');
const PartnerTeam = require('../src/models/PartnerTeam');
const PartnerTeamRelation = require('../src/models/PartnerTeamRelation');
const PartnerTeamEarning = require('../src/models/PartnerTeamEarning');
const Order = require('../src/models/Order');

test('monthly business range uses Beijing calendar month, including year boundary', () => {
  const { from, to } = monthRange('2026-12');
  assert.equal(from.toISOString(), '2026-11-30T16:00:00.000Z');
  assert.equal(to.toISOString(), '2026-12-31T16:00:00.000Z');
  assert.throws(() => monthRange('2026-13'), /月份格式无效/);
});

test('self view includes only the logged-in leader and current members', async t => {
  const from = new Date('2026-11-01T00:00:00+08:00');
  const relation = { _id: 'relation-1', leaderType: 'partner', leaderId: 'partner-1',
    memberType: 'partner', memberId: 'partner-2', effectiveFrom: from, effectiveUntil: null };
  t.mock.method(PartnerTeam, 'findOne', () => ({ lean: async () => ({ _id: 'team-1' }) }));
  t.mock.method(PartnerTeamRelation, 'findOne', () => ({ lean: async () => null }));
  t.mock.method(PartnerTeamRelation, 'find', () => ({ sort: () => ({ lean: async () => [relation] }) }));
  t.mock.method(Admin, 'find', () => ({ select: () => ({ lean: async () => [] }) }));
  t.mock.method(MarketPartner, 'find', () => ({ select: () => ({ lean: async () => [
    { _id: 'partner-1', name: '负责人' }, { _id: 'partner-2', name: '成员' },
  ] }) }));
  t.mock.method(PartnerTeamEarning, 'find', () => ({ select: () => ({ lean: async () => [] }) }));
  let orderFilter;
  t.mock.method(Order, 'find', filter => {
    orderFilter = filter;
    return { select: () => ({ lean: () => ({ cursor: async function* () {
      yield { _id: 'own', paidAt: new Date('2026-11-10T00:00:00+08:00'),
        paidAmount: 100, paymentStatus: 'paid', marketPartnerId: 'partner-1' };
      yield { _id: 'member', paidAt: new Date('2026-11-11T00:00:00+08:00'),
        paidAmount: 200, paymentStatus: 'paid', marketPartnerId: 'partner-2' };
      yield { _id: 'outsider', paidAt: new Date('2026-11-11T00:00:00+08:00'),
        paidAmount: 900, paymentStatus: 'paid', marketPartnerId: 'partner-3' };
    } }) }) };
  });
  const result = await partnerSelfOverview({ tenantId: 'tenant-1', personType: 'partner',
    personId: 'partner-1', month: '2026-11' });
  assert.deepEqual(orderFilter.$or, [{ marketPartnerId: { $in: ['partner-1', 'partner-2'] } }]);
  assert.equal(result.self.promotionCents, 10000);
  assert.equal(result.team.promotionCents, 20000);
  assert.equal(result.members.length, 1);
  assert.equal(result.members[0].name, '成员');
  assert.equal(JSON.stringify(result).includes('partner-3'), false);
});

test('offline receipts count only selected staff shares within the requested paid-date range', async t => {
  const Fee = require('../src/models/PatientOfflineFee');
  const { offlineServiceVolume } = require('../src/utils/offlineServiceVolume');
  t.mock.method(Fee, 'find', filter => {
    assert.deepEqual(filter, { tenantId: 'tenant', 'allocations.staffId': { $in: ['one'] },
      paidOn: { $gte: '2026-12-01', $lte: '2026-12-31' } });
    return { select: () => ({ lean: () => ({ cursor: async function* () {
      yield { _id: 'receipt', paidOn: '2026-12-01', allocations: [
        { staffId: 'one', amountFen: 10000 }, { staffId: 'two', amountFen: 2000 },
      ] };
    } }) }) };
  });
  const results = [];
  for await (const share of offlineServiceVolume({ tenantId: 'tenant', staffIds: ['one'], from: '2026-12-01', to: '2026-12-31' })) results.push(share);
  assert.deepEqual(results, [{ feeId: 'receipt', staffId: 'one', amountFen: 10000, at: new Date('2026-11-30T16:00:00Z') }]);
});

test('staff detail reconciles personal totals and scopes patient names', async t => {
  const Fee = require('../src/models/PatientOfflineFee');
  const User = require('../src/models/User');
  const select = rows => ({ select: () => ({ lean: async () => rows }) });
  const cursor = rows => ({ select: () => ({ lean: () => ({ cursor: () => rows }) }) });
  for (const model of [PartnerTeam, PartnerTeamRelation]) t.mock.method(model, 'findOne', () => ({ lean: async () => null }));
  for (const model of [MarketPartner, PartnerTeamEarning]) t.mock.method(model, 'find', () => select([]));
  t.mock.method(Admin, 'find', () => select([{ _id: 'staff', name: '推广甲' }]));
  t.mock.method(User, 'find', q => { assert.deepEqual(q._id.$in, ['visible']); return select([{ _id: 'visible', name: '客户乙' }]); });
  const order = { _id: 'one', paidAt: new Date('2026-12-01T12:00:00Z'), paymentStatus: 'paid', paidAmount: 100, refundedAmount: 20,
    serviceName: '咨询', referrerId: 'staff', user: 'hidden', beneficiaryName: '不可见客户' };
  t.mock.method(Order, 'find', () => cursor([order, { ...order, _id: 'two', referrerId: 'other' }]));
  t.mock.method(Fee, 'find', () => cursor([{ _id: 'three', paidOn: '2026-12-02', patientId: 'visible', item: '服务费', amountFen: 10000, recordedBy: 'planner', recorderName: '代录人', promoterId: 'staff', promoterName: '推广甲',
    allocations: [{ staffId: 'staff', amountFen: 5000 }, { staffId: 'other', amountFen: 5000 }] }]));
  const result = await partnerSelfOverview({ tenantId: 'tenant', personType: 'staff', personId: 'staff', month: '2026-12', visiblePatients: ['visible'] });
  const [fee, sale] = result.personalDetails;
  assert.equal(result.personalDetails.length, 2);
  assert.equal(fee.customer, '客户乙');
  assert.equal(fee.service, result.self.serviceCents);
  assert.equal(fee.service, 5000);
  assert.equal(sale.customer, '客户姓名受限');
  assert.equal(sale.promoter, '推广甲');
  assert.equal(fee.promotion, 10000);
  assert.equal(fee.promoter, '推广甲');
  assert.equal(sale.promotion + fee.promotion, result.self.promotionCents);
  assert.equal(sale.promotion, 8000);
  assert.ok(!JSON.stringify(result.personalDetails).includes('不可见客户'));
});

test('custom reporting period includes both Shanghai calendar dates', () => {
  const { dateRange } = require('../src/utils/partnerSelfOverview');
  const cross = dateRange('2026-11-25', '2026-12-02');
  assert.equal(cross.from.toISOString(), '2026-11-24T16:00:00.000Z');
  assert.equal(cross.to.toISOString(), '2026-12-02T16:00:00.000Z');
  const same = dateRange('2024-02-29', '2024-02-29');
  assert.equal(same.to - same.from, 86400000);
  assert.throws(() => dateRange('2026-02-29', '2026-03-01'));
  assert.throws(() => dateRange('2026-12-02', '2026-11-25'));
  assert.throws(() => dateRange(undefined, '2026-11-25'));
});
