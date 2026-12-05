const test=require('node:test'),assert=require('node:assert/strict');
const {normalizePlan,dueDate,orderPlan}=require('../src/utils/serviceNodePlan');
const {eligibility}=require('../src/utils/commissionEligibility');
const input={budgetCents:120000,nodes:[1,2,3,4,5,6,9,12].map((m,i)=>({label:String(m),bps:i?1000:3000}))};
test('approved node fees have the agreed separate next-month dates',()=>{
  for(const [role,day] of Object.entries({specialist:10,psychologist:10,rehabSpecialist:10,familyDoctor:20,healthManager:20,nutritionist:20,medicalAssistant:20})){
    const plan=normalizePlan(input,role); assert.equal(plan.paymentDay,day);assert.deepEqual(plan.nodes.map(n=>n.amountCents),[36000,12000,12000,12000,12000,12000,12000,12000]);
    const at=dueDate('2026-12-31T15:59:59Z',day);assert.equal(at.toISOString(),new Date('2027-01-'+day+'T00:00:00+08:00').toISOString());
    assert.equal(eligibility({}, {nodeEvidence:'receipt',paymentDueAt:at},new Date(+at-1)).ready,false);
    assert.equal(eligibility({}, {nodeEvidence:'receipt',paymentDueAt:at},at).ready,true);
  }
});
test('invalid allocation and unsupported role are rejected',()=>{
 assert.throws(()=>normalizePlan({...input,nodes:[{label:'a',bps:5000}]},'specialist'));
 assert.throws(()=>normalizePlan(input,'finance'));
 const small=normalizePlan({budgetCents:101,nodes:[{label:'a',bps:5000},{label:'b',bps:5000}]},'psychologist');
 assert.equal(small.nodes.reduce((s,n)=>s+n.amountCents,0),101);
});

test('fixed fees resolve against the purchased specification and skip unconfigured options',()=>{
  const product={servicePrices:[{label:'图文'},{label:'视频'}],skus:[{code:'deep',label:'深度解析'}]};
  const fees=[{key:'price:图文',amountCents:1000},{key:'price:视频',amountCents:2000},{key:'sku:deep',amountCents:3000}];
  const plan=normalizePlan({specFees:fees},'specialist',product);
  assert.equal(orderPlan(plan,{specificationLabel:'图文'}).nodes[0].amountCents,1000);
  assert.equal(orderPlan(plan,{specificationLabel:'视频'}).nodes[0].amountCents,2000);
  assert.equal(orderPlan(plan,{skuCode:'deep',specificationLabel:'视频'}).nodes[0].amountCents,3000);
  assert.equal(orderPlan(plan,{specificationLabel:'未配置'}),null);
  assert.throws(()=>normalizePlan({specFees:[{key:'price:其他',amountCents:1}]},'specialist',product));
  assert.throws(()=>normalizePlan({specFees:[fees[0],fees[0]]},'specialist',product));
  assert.equal(orderPlan(input,{}),input);
});

test('period plans select only the purchased term by sku or checkout label',()=>{
  const product={servicePrices:[{label:'半年服务'},{label:'一年服务'}],skus:[{label:'半年服务',code:'half'},{label:'一年服务',code:'annual'}]};
  const plans=[{label:'半年服务',budgetCents:60000,nodes:[{label:'首评',bps:10000}]},{label:'一年服务',...input}];
  const rule=normalizePlan({periodPlans:plans},'specialist',product);
  assert.equal(orderPlan(rule,{skuCode:'half'}).budgetCents,60000);
  assert.equal(orderPlan(rule,{specificationLabel:'一年服务'}).nodes.length,8);
  assert.equal(orderPlan(rule,{skuCode:'other',specificationLabel:'半年服务'}),null);
  assert.throws(()=>normalizePlan({periodPlans:[{...plans[0],nodes:[]}]},'specialist',product));
});
