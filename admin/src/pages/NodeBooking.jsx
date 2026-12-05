import React,{useState} from 'react'
import {adminAPI} from '../api'
export default function NodeBooking({onBooked}){
  const [id,setId]=useState(''),[data,setData]=useState(null),[rule,setRule]=useState(''),[node,setNode]=useState(''),[proof,setProof]=useState(''),[msg,setMsg]=useState(''),[busy,setBusy]=useState(false)
  const person=data?.people.find(r=>r.id===rule)
  async function load(){setBusy(true);setMsg('');setData(null);setRule('');setNode('');setProof('')
    try{setData((await adminAPI.nodeOptions(id.trim())).data)}catch(e){setMsg(e.message)}finally{setBusy(false)}}
  async function book(){setBusy(true);setMsg('')
    try{await adminAPI.bookNode({orderId:id.trim(),ruleId:rule,nodeIndex:Number(node),evidence:proof});setData(null);setMsg('该节点已入账');onBooked()}
    catch(e){setMsg(e.message)}finally{setBusy(false)}}
  return <details className="card" style={{padding:18}}><summary>审核固定服务节点</summary><fieldset disabled={busy}><label>已支付订单编号 <input value={id} onChange={e=>{setId(e.target.value);setData(null)}}/></label> <button onClick={load}>读取规则和履约记录</button>
  {data&&<div><b>{data.product}</b>{!data.people.length?<p>订单开通时没有适用的固定节点规则。</p>:<>
    <label>实际执行人<select value={rule} onChange={e=>{setRule(e.target.value);setNode('');setProof('')}}><option value="">选择人员</option>{data.people.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    {person&&<><label>服务节点<select value={node} onChange={e=>setNode(e.target.value)}><option value="">选择节点</option>{person.nodes.map(n=><option key={n.index} disabled={n.booked} value={n.index}>{n.label} ¥{(n.amountCents/100).toFixed(2)} {n.booked?'已入账':''}</option>)}</select></label>
    <label>本订单对应的履约凭据<select value={proof} onChange={e=>setProof(e.target.value)}><option value="">选择凭据</option>{person.evidence.map(e=><option key={e.key} value={e.key}>{new Date(e.date).toLocaleDateString('zh-CN')} · {e.label} · {e.key.slice(-8)}</option>)}</select></label>
    {!person.evidence.length&&<p>暂无该人员为本会员完成的履约凭据。</p>}
    <button disabled={node===''||!proof} onClick={book}>确认履约并记入应付</button></>}
  </>}</div>}</fieldset>{msg&&<p role="status">{msg}</p>}</details>
}