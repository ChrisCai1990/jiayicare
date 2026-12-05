const mongoose = require('mongoose');
const Order = require('../models/Order');
const Rule = require('../models/StaffCommissionRule');
const Commission = require('../models/Commission');
const { commissionBlockReason } = require('./commissionLifecycle');
const { dueDate, orderPlan } = require('./serviceNodePlan');
function reject(message) { throw Object.assign(new Error(message),{status:400}); }

async function options(tenantId, orderId) {
  if (!mongoose.isValidObjectId(orderId)) reject('请输入有效订单编号');
  const order = await Order.findOne({_id:orderId,tenantId}).lean();
  if (!order || commissionBlockReason(order) || !order.paidAt) reject('需选择本机构已支付且有效的订单');
  const productId = order.annualServiceSnapshot?.packageId || order.serviceId;
  if (!mongoose.isValidObjectId(productId)) reject('此订单未绑定可配置的产品');
  const rules = await Rule.find({tenantId,productIds:productId,effectiveFrom:{$lte:order.paidAt},
    $or:[{effectiveUntil:null},{effectiveUntil:{$gt:order.paidAt}}]}).sort({effectiveFrom:-1,version:-1}).populate('staffId','name').lean();
  const seen = new Set();
  const people = rules.filter(r => {
    const key=String(r.staffId?._id || '');
    if (!key || seen.has(key)) return false;
    seen.add(key);
    r.nodePlan = orderPlan(r.nodePlan, order);
    return !!r.nodePlan;
  });
  const base={tenantId,patientId:order.user};
  const ids=people.map(r=>r.staffId._id);
  const [cases,records,therapy,booked] = await Promise.all([
    require('../models/ExpertConsultationCase').find({...base,status:'completed',deletedAt:null,'members.staffId':{$in:ids}, followupReviewedAt:{$gte:order.paidAt},$or:[{orderId:null},{orderId:order._id}]}).select('members.staffId members.repliedAt followupReviewedAt').lean(),
    require('../models/ServiceRecord').find({...base,staffId:{$in:ids},date:{$gte:order.paidAt},aiStatus:{$ne:'pending'},'writeback.status':{$ne:'pending_review'},$or:[{sourceOrderId:null},{sourceOrderId:order._id}]}).select('staffId date type writeback.reviewedAt').lean(),
    require('../models/PsychologyCare').find({...base,'sessions.authorId':{$in:ids}}).select('sessions._id sessions.date sessions.authorId').lean(),
    Commission.find({tenantId,orderId:order._id,nodeIndex:{$exists:true}}).select('nodeIndex nodeRole').lean()
  ]);
  const evidence=[];
  const add=(key,person,date,label,approvedAt)=>{ if (date && new Date(date)>=order.paidAt && new Date(date)<=new Date()) evidence.push({key,staffId:String(person),date,label,approvedAt}); };
  for(const c of cases) for(const m of c.members) if(m.repliedAt) add('consultation/'+c._id,m.staffId,c.followupReviewedAt,'已审核专家会诊',c.followupReviewedAt);
  for(const r of records) add('record/'+r._id,r.staffId,r.date,'已提交服务记录',r.writeback?.reviewedAt);
  for(const c of therapy) for(const s of c.sessions) if(s.authorId) add('psychology/'+s._id,s.authorId,s.date,'心理咨询会谈');
  return {order,people,evidence,booked};
}
async function book(tenantId, adminId, body) {
  const {order,people,evidence,booked}=await options(tenantId,body.orderId);
  const rule=people.find(r=>String(r._id)===body.ruleId);
  const proof=evidence.find(e=>e.key===body.evidence && e.staffId===String(rule?.staffId._id));
  const index=body.nodeIndex, node=rule?.nodePlan.nodes[index];
  if(!Number.isInteger(index)||!node||!proof) reject('请选择该人员的履约凭据和有效节点');
  if(booked.some(b=>b.nodeIndex===index && b.nodeRole===rule.nodePlan.role)) reject('本岗位该订单节点已入账');
  if(await Commission.exists({tenantId,orderId:order._id,staffId:rule.staffId._id,role:'fulfiller',nodeEvidence:{$exists:false},status:{$ne:'cancelled'}})) reject('该执行人已有旧规则服务费，请先核对');
  const approvedAt=proof.approvedAt || new Date();
  return Commission.create({tenantId,staffId:rule.staffId._id,role:'fulfiller',patientId:order.user,orderId:order._id,
    status:'confirmed',productName:order.serviceName,serviceItemName:node.label,orderAmount:rule.nodePlan.budgetCents/100,
    commissionRate:node.bps/10000,commissionAmount:node.amountCents/100,calculationType:'fixedAmount',nodeIndex:index,
    nodeRole:rule.nodePlan.role,nodeEvidence:proof.key,nodeApprovedAt:approvedAt,nodeBookedBy:adminId,
    paymentDueAt:dueDate(approvedAt,rule.nodePlan.paymentDay),staffCommissionRuleId:rule._id,staffCommissionRuleVersion:rule.version});
}
function publicOptions({order,people,evidence,booked}) {
  return {product:order.serviceName, people:people.map(r=>({id:String(r._id),name:r.staffId.name,role:r.nodePlan.role,
    nodes:r.nodePlan.nodes.map((n,i)=>({...n,index:i,booked:booked.some(b=>b.nodeIndex===i && b.nodeRole===r.nodePlan.role)})),
    evidence:evidence.filter(e=>e.staffId===String(r.staffId._id)).map(({key,date,label})=>({key,date,label}))}))};
}
module.exports={options,book,publicOptions};