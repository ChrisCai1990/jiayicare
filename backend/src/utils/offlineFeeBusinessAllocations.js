const Admin = require('../models/Admin');
const Product = require('../models/Product');
const Team = require('../models/Team');
const assignmentFields = require('../../../shared/offlineFeeRoles.cjs');
const teams = require('../../../shared/productAllocationRoles.cjs');
const roles = new Set(teams.map(team => team.value));
const invalid = message => Object.assign(new Error(message), { statusCode: 400 });

function normalizeRows(rows, total) {
  if (!Array.isArray(rows) || rows.length > 100) throw invalid('业务归属项目无效');
  const result = rows.map(row => {
    if (!row || !Number.isSafeInteger(row.amountFen) || row.amountFen <= 0) throw invalid('请填写有效的归属金额');
    const { businessType, teamRole, amountFen } = row;
    if (businessType === 'enterprise') return { businessType, teamRole: 'enterpriseResource', amountFen, childProductId: '' };
    if (!['product', 'service'].includes(businessType) || !roles.has(teamRole)) throw invalid('请选择有效的业务类型和服务团队');
    if (businessType === 'product' && (typeof row.childProductId !== 'string' || !/^[a-f0-9]{24}$/.test(row.childProductId))) throw invalid('请选择关联商城产品');
    return { businessType, teamRole, amountFen, childProductId: businessType === 'product' ? row.childProductId : '' };
  });
  if (rows.some(row => row.shareBps !== undefined)) {
    const weights = rows.map(row => row.shareBps ?? 0);
    const percentSum = weights.reduce((sum, n) => sum + n, 0);
    if (rows.some(row => row.shareBps !== undefined && (!Number.isInteger(row.shareBps) || row.shareBps <= 0)) ||
        percentSum > 10000 || (weights.every(Boolean) && percentSum !== 10000)) throw invalid('各项分摊比例须合计 100%');
    const amounts = require('../../../shared/offlineFeePercent.cjs').splitFeeByPercent(total, weights);
    result.forEach((row, index) => {
      if (!weights[index]) return;
      if (row.amountFen !== amounts[index]) throw invalid('归属金额与分摊比例不一致');
      row.shareBps = weights[index];
    });
  }
  if (result.length && result.reduce((sum, row) => sum + row.amountFen, 0) !== total) throw invalid('各项归属金额合计须等于实收');
  return result;
}

function catalogRules(product, label) {
  const rows = require('./productBusinessAllocations').snapshot(product, label);
  if (rows.length) return rows;
  return product.serviceItems?.some(row => row.revenueSharePercent > 0) ? product.serviceItems : [];
}

function catalogRows(product, label, amountFen) {
  const rules = catalogRules(product, label);
  if (!rules.length) return [];
  const shares = require('./businessRevenueAllocation').allocations({ businessAllocationsSnapshot: rules }, amountFen);
  if (!shares) throw invalid('商城商品的业务归属配置不完整，请核对后再登记');
  return normalizeRows(shares.filter(row => row.amountCents !== 0).map(row => ({
    businessType: row.businessType, teamRole: row.teamRole, childProductId: String(row.childProductId || ''), amountFen: row.amountCents,
  })), amountFen);
}

async function resolveRows(rows, patient) {
  const tenantId = patient.tenantId;
  const ids = [...new Set(rows.map(row => row.childProductId).filter(Boolean))];
  const products = ids.length ? await Product.find({ tenantId, _id: { $in: ids }, status: 'on' }).select('name').lean() : [];
  const names = new Map(products.map(p => [String(p._id), p.name]));
  if (names.size !== ids.length) throw invalid('关联商城产品已下架或不存在');
  const target = new Map();
  for (const row of rows) {
    if (row.businessType !== 'enterprise') target.set(row.teamRole, patient[assignmentFields[row.teamRole]] || null);
  }
  let fallback = false;
  if (target.has('medicalAssistant') && !target.get('medicalAssistant')) {
    const matching = await Team.find({ tenantId, name: '金霞组', status: 'active' }).select('mentorId').limit(2).lean();
    if (matching.length !== 1 || !matching[0].mentorId) throw invalid('请在员工团队设置中确认金霞组及负责人');
    target.set('medicalAssistant', matching[0].mentorId);
    fallback = true;
  }
  const staffIds = [...target.values()].filter(Boolean);
  const staff = staffIds.length ? await Admin.find({ tenantId, _id: { $in: staffIds }, staffStatus: { $in: ['active', null] } }).select('name role').lean() : [];
  const people = new Map(staff.map(s => [String(s._id), s]));
  const byPerson = new Map();
  const businessAllocations = rows.map(row => {
    const personId = target.get(row.teamRole);
    const person = people.get(String(personId));
    if (personId && !person) throw invalid('负责员工已停用或不属于当前机构，请核对配置');
    if (person) {
      const key = String(person._id);
      const entry = byPerson.get(key) || { staffId: person._id, staffName: person.name, role: person.role, amountFen: 0 };
      entry.amountFen += row.amountFen;
      byPerson.set(key, entry);
    }
    return { ...row, childProductId: row.childProductId || undefined, productName: names.get(row.childProductId),
      staffId: person?._id, staffName: person?.name, fallbackTeam: fallback && row.teamRole === 'medicalAssistant' ? '金霞组' : undefined };
  });
  return { businessAllocations, allocations: [...byPerson.values()] };
}

module.exports = { normalizeRows, resolveRows, catalogRules, catalogRows };
