const Commission = require('../models/Commission');
async function statement(tenantId, staffId, query) {
  const month=String(query.month || '');
  if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(month)) throw Object.assign(new Error('请选择有效账期'),{status:400});
  const [year,m]=month.split('-').map(Number);
  const range={$gte:new Date(Date.UTC(year,m-1,1)-28800000),$lt:new Date(Date.UTC(year,m,1)-28800000)};
  const match={tenantId,...(staffId ? {staffId} : {}),$or:[{nodeApprovedAt:range},{nodeApprovedAt:null,createdAt:range}]};
  const page=Math.max(1,Math.min(100000,Number.parseInt(query.page)||1)),limit=50;
  const [totals,count,records]=await Promise.all([
    Commission.aggregate([{$match:match},{$group:{_id:{staff:'$staffId',role:'$role',status:'$status'},amount:{$sum:'$commissionAmount'},count:{$sum:1}}}]),
    Commission.countDocuments(match),Commission.find(match).select('staffId role patientId orderId productName serviceItemName orderAmount commissionRate commissionAmount staffCommissionRuleVersion status nodeIndex nodeApprovedAt paymentDueAt paidAt paymentReference createdAt').populate('patientId','name').populate('staffId','name').sort({createdAt:-1,_id:-1}).skip((page-1)*limit).limit(limit).lean()
  ]);
  const names=await require('../models/Admin').find({tenantId,_id:{$in:totals.map(t=>t._id.staff)}}).select('name').lean();
  const people=new Map();
  for (const t of totals) {
    const id=String(t._id.staff);
    if (!people.has(id)) people.set(id,{id,name:names.find(n=>String(n._id)===id)?.name || '历史人员',promotion:0,service:0,confirmed:0,paid:0});
    const person=people.get(id);
    if (!['confirmed','paid'].includes(t._id.status)) continue;
    person[t._id.role==='fulfiller'?'service':'promotion']+=t.amount;person[t._id.status]+=t.amount;
  }
  return {people:[...people.values()],count,page,limit,records};
}
async function products(tenantId, staffId) {
  const rules=await require('../models/StaffCommissionRule').find({tenantId,staffId,effectiveUntil:null}).sort({effectiveFrom:-1,version:-1}).lean();
  const ids=rules.flatMap(r=>r.productIds);
  const catalogs=await Promise.all([require('../models/Product'),require('../models/ServicePackage')].map(Model=>Model.find({_id:{$in:ids}}).select('name').lean()));
  const names=new Map(catalogs.flat().map(x=>[String(x._id),x.name]));
  const seen=new Set(),result=[];
  for(const rule of rules) for(const item of rule.productIds){
    const id=String(item);if(seen.has(id))continue;seen.add(id);
    if(rule.referrerRate || rule.fulfillerRate || rule.nodePlan)result.push({id,name:names.get(id)||'历史产品',promotion:rule.referrerRate,service:rule.fulfillerRate,plan:rule.nodePlan});
  }
  return result;
}
module.exports={statement,products};
