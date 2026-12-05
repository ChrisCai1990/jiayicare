import React,{useEffect,useState} from 'react'
const states={estimated:'预估',pending:'待审核',confirmed:'已确认待付',paid:'已付款',cancelled:'已取消'}
const date=v=>v?new Date(v).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'}):'—'
const money=v=>'¥'+Number(v||0).toFixed(2)
const fields=['人员','费用类型','会员','产品／服务节点','金额','状态','账期凭据日期','应付日期','实付日期','流水号','订单编号']
const cells=r=>[r.staffId?.name,r.role==='fulfiller'?'业务服务费':'业绩推广费',r.patientId?.name,[r.productName,r.serviceItemName].filter(Boolean).join(' · '),money(r.commissionAmount),states[r.status],date(r.nodeApprovedAt||r.createdAt),date(r.paymentDueAt),date(r.paidAt),r.paymentReference||'—',r.orderId]
function csv(rows,file){
  const quote=v=>'"'+String(v??'').replace(/^([=+@\-\t\r])/,"'$1").replaceAll('"','""')+'"'
  const url=URL.createObjectURL(new Blob(['\uFEFF'+rows.map(r=>r.map(quote).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}))
  const a=document.createElement('a'); a.href=url;a.download=file;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
}
export default function EarningsStatement({load,recordPayment,personal=false,refresh=0}){
  const [month,setMonth]=useState(()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit'}).format(new Date()))
  const [page,setPage]=useState(1),[data,setData]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[revision,setRevision]=useState(0)
  useEffect(()=>{let live=true;setData(null);setError('')
    load({month,page}).then(r=>{if(live)setData(r.data)}).catch(e=>{if(live)setError(e.message)})
    return()=>{live=false}
  },[load,month,page,revision,refresh])
  async function exportRows(){
    setBusy(true)
    try{
      const all=[]
      for(let p=1;p<=Math.ceil(data.count/data.limit);p++){const r=await load({month,page:p});all.push(...r.data.records.map(cells))}
      csv([fields,...all],month+'人员费用明细.csv')
    }catch(e){setError(e.message)}finally{setBusy(false)}
  }
  async function paid(row){
    const reference=window.prompt('实际付款的银行或支付流水号')
    if(!reference?.trim())return
    const paidDate=window.prompt('实际付款日期（YYYY-MM-DD）',new Date(Date.now()+28800000).toISOString().slice(0,10))
    if(!paidDate)return
    setBusy(true);try{await recordPayment({id:row._id,reference,paidDate});setRevision(v=>v+1)}catch(e){setError(e.message)}finally{setBusy(false)}
  }
  return <section className="card" style={{padding:18,marginBottom:16}}><h2>{personal?'我的产品与收入':'人员费用核算'}</h2>
    <label>核算月份 <input type="month" value={month} onChange={e=>{if(e.target.value){setMonth(e.target.value);setPage(1)}}}/></label>
    {error&&<p role="alert">{error}</p>}
    {data&&<>{personal&&<details><summary>本人产品规则（{data.products.length}）</summary>
      {data.products.map(p=><div key={p.id}><strong>{p.name}</strong>{p.promotion>0&&' · 推广 '+p.promotion+'%'}{p.service>0&&' · 服务 '+p.service+'%'}
        {p.plan&&<p>固定服务费 {money(p.plan.budgetCents/100)} · 次月{p.plan.paymentDay}日付款<br/>{p.plan.nodes.map(n=>n.label+' '+money(n.amountCents/100)).join('，')}</p>}</div>)}
    </details>}
    {data.people.map(p=><p key={p.id}><strong>{p.name}</strong> · 已确认推广 {money(p.promotion)} · 已确认服务 {money(p.service)} · 待付 {money(p.confirmed)} · 已付 {money(p.paid)}</p>)}
    <div style={{overflowX:'auto'}}><table className="table"><thead><tr>{fields.map(f=><th key={f}>{f}</th>)}{recordPayment&&<th>付款登记</th>}</tr></thead>
    <tbody>{data.records.map(r=><tr key={r._id}>{cells(r).map((v,i)=><td key={i}>{v||'—'}</td>)}{recordPayment&&<td>{r.status==='confirmed'&&r.paymentDueAt&&<button disabled={busy} onClick={()=>paid(r)}>登记已付款</button>}</td>}</tr>)}</tbody></table></div>
    {!data.count&&<p>本月暂无费用记录。</p>}
    {data.count>data.limit&&<p><button disabled={page===1} onClick={()=>setPage(page-1)}>上一页</button> {page} / {Math.ceil(data.count/data.limit)} <button disabled={page*data.limit>=data.count} onClick={()=>setPage(page+1)}>下一页</button></p>}
    {!personal&&data.count>0&&<><button disabled={busy} onClick={exportRows}>导出月度明细</button> <button onClick={()=>csv([['姓名','推广费','服务费','待付','已付'],...data.people.map(p=>[p.name,p.promotion,p.service,p.confirmed,p.paid])],month+'人员费用汇总.csv')}>导出按人汇总</button></>}
    </>}
    {!data&&!error&&<p role="status">正在读取账单…</p>}
  </section>
}