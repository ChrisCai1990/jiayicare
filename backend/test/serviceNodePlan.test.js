const test=require('node:test'),assert=require('node:assert/strict');
const {normalizePlan,dueDate}=require('../src/utils/serviceNodePlan');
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
