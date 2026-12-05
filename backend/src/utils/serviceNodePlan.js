const payDay = { specialist:10, psychologist:10, rehabSpecialist:10, familyDoctor:20, nutritionist:20, medicalAssistant:20, healthManager:20 };

function orderPlan(plan, order) {
  if (plan?.periodPlans?.length) {
    const period = plan.periodPlans.find(p=>order.skuCode ? p.skuCodes.includes(order.skuCode) : p.label===order.specificationLabel);
    return period ? {...period,role:plan.role,paymentDay:plan.paymentDay} : null;
  }
  if (!plan?.specFees?.length) return plan;
  const key = order.skuCode ? 'sku:'+order.skuCode : 'price:'+order.specificationLabel;
  const fee = plan.specFees.find(item=>item.key===key);
  if (!fee) return null;
  return {role:plan.role,paymentDay:plan.paymentDay,budgetCents:fee.amountCents,
    nodes:[{label:fee.label,bps:10000,amountCents:fee.amountCents}]};
}
function normalizePlan(input, role, product) {
  if (!input) return null;
  if (input.periodPlans != null) {
    const labels = new Set([...(product?.servicePrices || []), ...(product?.skus || []).filter(s=>s.active!==false)].map(o=>o.label).filter(Boolean));
    const plans = input.periodPlans;
    if (!Array.isArray(plans) || !plans.length || plans.length>labels.size || plans.some(p=>!labels.has(p?.label)) ||
        new Set(plans.map(p=>p.label)).size!==plans.length) throw new Error('请选择有效的服务周期');
    return {role,paymentDay:payDay[role],periodPlans:plans.map(p=>{
      let normalized;
      try { normalized=normalizePlan({budgetCents:p.budgetCents,nodes:p.nodes},role); }
      catch(error) { throw new Error(p.label+'：'+error.message); }
      return {label:p.label,budgetCents:normalized.budgetCents,nodes:normalized.nodes,
        skuCodes:(product.skus || []).filter(s=>s.active!==false && s.label===p.label).map(s=>s.code)};
    })};
  }
  if (input.specFees != null) {
    const options = new Map([...(product?.servicePrices || []).filter(p=>p.label).map(p=>['price:'+p.label,p.label]),
      ...(product?.skus || []).filter(p=>p.active!==false && p.code).map(p=>['sku:'+p.code,p.label])]);
    const fees = input.specFees;
    if (!payDay[role] || !Array.isArray(fees) || !fees.length || fees.length>options.size ||
        fees.some(f=>!options.has(f?.key) || !Number.isSafeInteger(f.amountCents) || f.amountCents<1 || f.amountCents>100000000) ||
        new Set(fees.map(f=>f.key)).size!==fees.length) throw new Error('请核对收费规格及对应的服务费');
    return {role,paymentDay:payDay[role],specFees:fees.map(f=>({key:f.key,label:options.get(f.key),amountCents:f.amountCents}))};
  }
  const cents = input.budgetCents, nodes = input.nodes;
  if (!payDay[role] || !Number.isSafeInteger(cents) || cents < 1 || cents > 100000000 ||
      !Array.isArray(nodes) || !nodes.length || nodes.length > 60 ||
      nodes.some(n => typeof n?.label !== 'string' || !n.label.trim() || n.label.length > 60 || !Number.isInteger(n.bps) || n.bps < 1) ||
      nodes.reduce((sum,n) => sum+n.bps,0) !== 10000) throw new Error('请检查岗位、服务费总额和节点，节点比例合计须为100%');
  let previous = 0, bps = 0;
  return { budgetCents:cents, role, paymentDay:payDay[role], nodes:nodes.map(n => {
    bps += n.bps;
    const cumulative = Math.round(cents*bps/10000), amountCents = cumulative-previous;
    if (amountCents < 1) throw new Error('每个节点金额须至少为一分钱');
    previous = cumulative;
    return { label:n.label.trim(), bps:n.bps, amountCents };
  }) };
}

function dueDate(at, day) {
  const local = new Date(new Date(at).getTime()+28800000);
  return new Date(Date.UTC(local.getUTCFullYear(),local.getUTCMonth()+1,day)-28800000);
}
module.exports = { normalizePlan, dueDate, orderPlan };
