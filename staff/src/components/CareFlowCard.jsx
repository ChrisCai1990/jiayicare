import NextMedicalAssistance from './NextMedicalAssistance'
import { AssistanceTemplateSummary } from './AssistanceTemplateField'
import DateField from '../../../shared/DateField.jsx'
import React,{useEffect,useState,useRef} from 'react'
import {formatChineseDateTime} from '../utils/date'
import {careFlowAPI} from '../api'
import config from '../../../shared/careFlow.cjs'
import booking from '../../../shared/annualBookingPlan.cjs'
import {bookingBrief} from '../../../shared/annualBookingDisplay.cjs'
import briefTools from '../../../shared/annualConsultationBrief.cjs'
import CareFlowHandoff from './CareFlowHandoff'
import CareFlowReviewEvidence from './CareFlowReviewEvidence'
import CareFlowReportUploads from './CareFlowReportUploads'
import CareFlowExaminations,{initialExaminations} from './CareFlowExaminations'

export default function CareFlowCard({task,staff,initialData=null,onCompleted}){
  const [data,setData]=useState(initialData),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  const [form,setForm]=useState({}),[back,setBack]=useState({}),[confirmed,setConfirmed]=useState(false),[correction,setCorrection]=useState('')
  const [fieldError,setFieldError]=useState('')
  const [uploadBusy,setUploadBusy]=useState(false),[uploadPending,setUploadPending]=useState(false)
  const topRef=useRef(null),formRef=useRef(null),returnRef=useRef(null)
  const errorRef=useRef(null)
  useEffect(()=>{if(fieldError){formRef.current?.querySelector('[aria-invalid="true"]')?.focus();formRef.current?.scrollIntoView({block:'center',behavior:'smooth'})}},[fieldError])
  useEffect(()=>{if(error)errorRef.current?.scrollIntoView({block:'center',behavior:'smooth'})},[error,busy])
  useEffect(()=>{if(initialData)topRef.current?.scrollIntoView({block:'start'})},[initialData])
  const receive=r=>{setData(r.data);setForm({});setConfirmed(false);setCorrection('');setBack({});setFieldError('')}
  useEffect(()=>{if(initialData)return;let active=true;careFlowAPI.task(task._id).then(r=>{if(active)receive(r)}).catch(e=>{if(active)setError(e.message)});return()=>{active=false}},[task._id,initialData])
  const act=async (fn,completed=false)=>{setBusy(true);setError('');try{const response=await fn();receive(response);if(completed)onCompleted?.(response.data)}catch(e){setError(e.message);if(data?._id)try{setData((await careFlowAPI.get(data._id)).data)}catch{}}finally{setBusy(false)}}
  if(!data)return <p role={error?'alert':undefined}>{error||'正在加载服务流程…'}</p>
  if(data.unstarted)return <section><h3>完整就医协助流程</h3><p>启用后，本次事项进入执行、资料上传、健管审核、随访草稿和顾问审核流程。各环节支持定向回退、修订直返，年度方案保持不变。</p><button className="btn btn-primary" disabled={busy} onClick={()=>act(()=>careFlowAPI.start(task._id))}>进入本次完整流程</button>{error&&<p role="alert">{error}</p>}</section>
  const s=data.state,stage=s.stage,current=s.people[config.roles[stage]],mine=staff?.role==='superadmin'||(staff?.role===current?.role&&String(staff?._id)===String(current?.id))
  const reviewable=config.singleResultReview(s)
  const planner=staff?.role==='superadmin'||(staff?.role==='healthPlanner'&&String(staff._id)===String(s.people.healthPlanner?.id))
  const reviewResult=reviewable && planner && (form.reviewResult ?? Boolean(s.visitHandoff?.note))
  const closureNote=form.closureNote ?? s.visitHandoff?.note ?? ''
  const existing=s.data[stage]||{},get=(key,fallback='')=>form[key]??existing[key]??fallback,set=(key,value)=>setForm(p=>({...p,[key]:value}))
  const plan=booking.careFlowPlan(s),slots=booking.bookingSlots(plan)
  const returned=s.returns?.at(-1)
  const advisorReturn=stage==='advisor'&&returned&&s.mode!=='reminder'
  const departmentFor=slot=>form.departments?.[slot.id]??slot.department
  const departmentReturn=advisorReturn&&returned.from==='booking'&&returned.reason?.includes('科室')
  const missingDepartments=slots.filter(slot=>!departmentFor(slot)?.trim())
  const correctionBlocked=advisorReturn&&(Object.values(form.departments||{}).some(value=>!value.trim())||(departmentReturn&&missingDepartments.length>0))
  const brief=briefTools.consultationBrief({},plan)
  const input=(key,label,rows=3,fallback='')=><label style={{display:'grid',gap:6}}>{label}<textarea aria-invalid={key==='note'&&!!fieldError} aria-describedby={key==='note'&&fieldError?'care-flow-note-error':undefined} className="form-input" rows={rows} value={get(key,fallback)} onChange={e=>{set(key,e.target.value);if(key==='note')setFieldError('')}} maxLength={key==='note'?(stage==='audit'?5000:3000):10000}/></label>
  const entries=slots.map(slot=>({id:slot.id,mode:'prebook',date:'',time:'',note:'',hospital:slot.hospital,...s.data.booking?.entries?.find(e=>e.id===slot.id),...form.entries?.find(e=>e.id===slot.id)}))
  const reportChoices=[...(data.reports||[]),...(data.availableReports||[]).filter(r=>!(data.reports||[]).some(v=>String(v._id)===String(r._id)))];
  const changeEntry=(id,key,value)=>set('entries',entries.map(e=>e.id===id?{...e,[key]:value}:e))
  const noDocuments=stage==='upload'&&!!s.customerUpload?.declaration&&get('noDocuments',false)
  const verifying=['upload','audit'].includes(stage)
  const auditedNoDocuments=stage==='audit'&&s.data.upload?.noDocuments===true&&!(data.reports||[]).length
  const canConfirm=confirmed||noDocuments
  const complete=()=>{
    if(verifying&&!noDocuments&&!get('note').trim()){setFieldError(stage==='audit'?'请填写本次核实意见。':'请填写资料完整性说明。');return}
    setFieldError('')
    let value={...existing,...form}
    if(advisorReturn){
      const revisedSlots=booking.bookingSlots({...plan,plannedContent:get('text')})
      value.departments=revisedSlots.flatMap(slot=>{
        const department=departmentFor(slot)?.trim()
        return department?[{id:slot.id,department}]:[]
      })
    }
    if(stage==='booking')value={entries:entries.map(e=>({id:e.id,mode:e.mode,date:e.date,time:e.time,note:e.note,hospital:e.hospital}))}
    if(stage==='planner')value={assigneeId:get('assigneeId'),note:get('note')}
    if(stage==='execute')value={...value,examinations:get('examinations',initialExaminations(s))}
    if(stage==='upload')value={noDocuments:get('noDocuments',false),reportIds:get('reportIds',s.data.upload?.reportIds||[]),note:noDocuments?(get('note').trim()||`已核实客户反馈：${s.customerUpload.declaration.label}${s.customerUpload.declaration.note?'；'+s.customerUpload.declaration.note:''}`):get('note')}
    if(stage==='review')value={content:get('content',s.data.draft?.content||''),date:get('date',s.data.draft?.date||''),note:get('note')}
    return act(()=>careFlowAPI.action(data._id,{action:'complete',revision:data.revision,confirmed:canConfirm,correction,value}),true)
  }
  return <section className="care-flow-card" ref={topRef} style={{display:'grid',gap:16,fontSize:14,lineHeight:1.6}}>
    <header><h3 style={{margin:0}}>{advisorReturn?'核对本次就医交接':s.title}</h3><p style={{margin:'6px 0 0',color:'#65776F'}}>当前：{stage==='closed'&&!s.finalized?'顾问已通过，待同步随访任务':reviewable && s.visitHandoff?.note && stage==='planner'?'规划师核实办理结果':config.labels[stage]}{current&&` · ${current.name}`}</p></header>

    {s.visitHandoff && <section><b>健管专员已提交就医情况</b><div style={{whiteSpace:'pre-wrap'}}>{s.visitHandoff.note}</div><small>{s.visitHandoff.name} · {formatChineseDateTime(s.visitHandoff.at)}</small></section>}
    {s.singleServiceClosure && <section><b>单项服务已核实结案</b><p style={{whiteSpace:'pre-wrap'}}>{s.singleServiceClosure.note}</p><small>{s.singleServiceClosure.name} · {formatChineseDateTime(s.singleServiceClosure.at)}</small></section>}
    {stage==='closed' && s.finalized && s.mode!=='reminder' && <NextMedicalAssistance patient={data.patientId} role={staff?.role} />}
    {reviewable && planner && <section style={{display:'grid',gap:8}}>
      <label>办理情况<select className="form-input" value={reviewResult?'done':'pending'} onChange={e=>{set('reviewResult',e.target.value==='done');set('closureConfirmed',false)}}><option value="pending">仍有事项待办理</option><option value="done">已经办完，核实结果并结案</option></select></label>
      {reviewResult && <><label>实际办理结果及客户反馈<textarea className="form-input" rows={4} maxLength={5000} value={closureNote} onChange={e=>set('closureNote',e.target.value)}/></label>
        <label><input type="checkbox" checked={!!form.closureConfirmed} onChange={e=>set('closureConfirmed',e.target.checked)}/> 已核实本次委托全部完成，结果已反馈客户</label>
        <button className="btn btn-primary" disabled={busy||!closureNote.trim()||!form.closureConfirmed} onClick={()=>act(()=>careFlowAPI.action(data._id,{action:'close_verified_service',revision:data.revision,note:closureNote,confirmed:true}),true)}>确认办理结果并结案</button></>}
    </section>}
    {config.canRecordVisit(s, staff) && <section style={{display:'grid',gap:8}}>
      <label>记录代诊或就医情况<textarea className="form-input" rows={3} maxLength={3000} placeholder="请填写实际办理日期、办理人及已核实的结果" value={form.visitNote || ''} onChange={e=>set('visitNote',e.target.value)} /></label>
      <button className="btn btn-primary" disabled={busy || !form.visitNote?.trim()} onClick={()=>act(()=>careFlowAPI.action(data._id,{action:'record_visit',revision:data.revision,note:form.visitNote.trim()}))}>{reviewable || stage==='planner'?'提交记录，交规划师核对':'提交记录，交就医专员核对'}</button>
      <small>{reviewable?`已办完可由规划师${s.people.healthPlanner?.name || ''}核实结果并结案。`:stage==='planner'?`下一步由规划师${current?.name || ''}核对记录并确认办理人。`:`下一步由就医专员${current?.name || ''}核对并提交办理结果。`}</small>
    </section>}
    {s.assistanceTemplate && <AssistanceTemplateSummary row={s.assistanceTemplate} moduleKey={s.assistanceTemplate.moduleKey} patientId={data.patientId?._id || data.patientId} />}
    {s.customerUpload?.declaration&&<section style={{background:'#EDF6F1',padding:16,borderRadius:12,marginBottom:0}}><b>客户资料反馈 · {s.data.upload?.noDocuments?'已核实无资料':'待核实'}</b><div>客户提交：{formatChineseDateTime(s.customerUpload.declaration.submittedAt)||'时间未记录'}</div><p>{s.customerUpload.declaration.label}</p><p style={{whiteSpace:'pre-wrap'}}>{s.customerUpload.declaration.note}</p></section>}
    {error&&<div ref={errorRef} role="alert" style={{color:'#B91C1C',background:'#FFF1F2',padding:16,borderRadius:12}}>提交未完成：{error}。已填写的内容仍保留，请核对后重试。</div>}
    {s.returns?.length>0&&<div role="status" style={{background:'#FFF7E6',padding:12}}>退回修订：{s.returns.at(-1).reason}<br/>修订后直接返回：{config.labels[s.returns.at(-1).from]} · {s.returns.at(-1).name}</div>}
    {s.lastCorrection&&<div style={{background:'#EFF8F3',padding:12}}>最新修订：{s.lastCorrection.correction}（原内容保留在下方记录）</div>}
    {s.bookingStale&&<p role="alert">顾问要求已变化，请定向退回健管预约核对，再直返本环节。</p>}
    {(data.reports||[]).length>0&&<section><h4>本次资料</h4>{data.reports.map(r=><div key={r._id}><a href={r.url} target="_blank" rel="noreferrer">{r.title}</a> · {r.audit_status==='audited'?'已审核':'待审核'}</div>)}</section>}
    {mine&&!reviewResult&&stage!=='closed'&&<div ref={formRef} className="care-flow-form" style={{display:'grid',gap:12,scrollMarginTop:16}}>
      {advisorReturn&&<section style={{display:'grid',gap:10}}>
        <b>逐项核对预约科室</b>
        {departmentReturn&&<div role="status">{missingDepartments.length?`还有 ${missingDepartments.length} 项需要填写科室。请确认每项检查实际办理的科室。`:'各项科室已齐全，请填写修订说明并核对后提交。'}</div>}
        {[...slots].sort((a,b)=>Number(Boolean(a.department))-Number(Boolean(b.department))).map(slot=><label key={slot.id}><b>{slot.title}</b> · {slot.type==='exam'?'检查科室':'预约科室'}{slot.orderDepartment&&<small>（开单科室：{slot.orderDepartment}）</small>}
          <input className="form-input" aria-label={slot.title+'预约科室'} placeholder="填写该事项的预约科室" maxLength={200} value={departmentFor(slot)} onChange={e=>set('departments',{...form.departments,[slot.id]:e.target.value})}/>
        </label>)}
        <details><summary>查看或修订其他交接内容</summary>{input('text','顾问交接原文',6)}</details>
      </section>}
      {stage==='advisor'&&!advisorReturn&&input('text','修订本次顾问交接',6)}
      {stage==='booking'&&<div style={{display:'grid',gap:10}}><div><b>本次任务要求</b><p>{bookingBrief(task,slots)}</p></div><b>本次需核对并安排 {slots.length} 项</b>{slots.map((slot,i)=>{const e=entries[i];return <section key={slot.id} style={{background:'#F6FBF8',border:'1px solid #DCE8E2',borderRadius:10,padding:14,display:'grid',gap:9}}><b>{i+1}. {slot.title}</b><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(160px,1fr))',gap:8}}>{[['医院',slot.hospital||'医院待顾问明确'],['科室',slot.department||'科室待顾问明确'],['专家',slot.expert||'未指定专家']].map(([label,value])=><div key={label} style={{background:'#fff',padding:'7px 10px',borderRadius:7}}><small style={{color:'#65776F'}}>{label}</small><div>{value}</div></div>)}</div>{slot.type==='exam'&&(slot.orderDepartment||slot.orderExpert)&&<div style={{color:'#4A6558'}}>先就诊／开单：{slot.orderDepartment||'科室待明确'} · {slot.orderExpert||'专家未指定'}{slot.examDepartment&&slot.examDepartment!==slot.orderDepartment?`；实际检查科室：${slot.examDepartment}`:''}</div>}<label>预约方式<select className="form-input" value={e.mode} onChange={ev=>changeEntry(slot.id,'mode',ev.target.value)}><option value="prebook">提前预约</option>{slot.type==='exam'&&<option value="onsite">现场预约</option>}<option value="not_required">无需预约（说明依据）</option></select></label>{e.mode==='prebook'&&<><label>实际预约日期<DateField aria-label={`${slot.title}预约日期`} type="date" className="form-input" value={e.date} onChange={ev=>changeEntry(slot.id,'date',ev.target.value)}/></label><label>实际预约时间<input aria-label={`${slot.title}预约时间`} type="time" className="form-input" value={e.time} onChange={ev=>changeEntry(slot.id,'time',ev.target.value)}/></label>{!slot.hospital&&<input placeholder="实际医院" className="form-input" value={e.hospital} onChange={ev=>changeEntry(slot.id,'hospital',ev.target.value)}/>}</>}<textarea aria-label={`${slot.title}预约备注或现场交接要求`} placeholder="预约备注或现场交接要求" className="form-input" value={e.note} onChange={ev=>changeEntry(slot.id,'note',ev.target.value)}/></section>})}</div>}
      {stage==='planner'&&<><label>办理人员<select className="form-input" value={get('assigneeId')} onChange={e=>set('assigneeId',e.target.value)}><option value="">请选择就医专员</option>{data.assistants.map(a=><option key={a._id} value={a._id}>{a.name}</option>)}</select></label>{input('note','派单说明（选填）')}</>}
      {stage==='execute'&&<>{input('text','专家沟通与实际办理结果',5)}<CareFlowExaminations rows={get('examinations',initialExaminations(s))} onChange={rows=>set('examinations',rows)}/></>}
      {stage==='upload'&&<>{s.customerUpload?.declaration&&<label><input type="checkbox" checked={get('noDocuments',false)} disabled={uploadBusy||uploadPending||(s.data.upload?.reportIds||[]).length>0||(data.reports||[]).length>0||get('reportIds',[]).length>0} onChange={e=>set('noDocuments',e.target.checked)}/>已核实本次无可提供资料</label>}{!noDocuments&&<><CareFlowReportUploads flowId={data._id} onBusyChange={setUploadBusy} onPendingChange={setUploadPending} onUploaded={r=>{setData(r.data);setForm(p=>({...p,reportIds:[...new Set([...(p.reportIds||s.data.upload?.reportIds||[]),...r.data.state.data.upload.reportIds])]}))}}/><p>可勾选客户已上传的本次报告，无需重复上传；请核对报告名称和检查日期。</p><a href={`/patients/${data.patientId}?tab=reports`} target="_blank" rel="noreferrer">查看并审核客户报告</a>{reportChoices.map(r=><label key={r._id}><input type="checkbox" checked={get('reportIds',s.data.upload?.reportIds||[]).includes(String(r._id))} onChange={e=>set('reportIds',e.target.checked?[...get('reportIds',s.data.upload?.reportIds||[]),String(r._id)]:get('reportIds',s.data.upload?.reportIds||[]).filter(v=>v!==String(r._id)))}/>{r.title} · {r.checkDate||''} · {r.audit_status==='audited'?'已审核':'待审核'}（取消仅移出本次交接，原件保留）</label>)}</>}{noDocuments?<><p style={{color:'#1E6B50'}}>将按客户上述反馈记录本次无资料的核实结果，无需上传文件。</p>{input('note','补充核实意见（选填）')}</>:input('note','资料完整性说明、尚缺内容或补传说明')}</>}
      {stage==='audit'&&<>{auditedNoDocuments?<p style={{margin:0,color:'#65776F'}}>本次已核实无资料，请填写核实意见后提交。</p>:<p style={{margin:0}}>请先完成每份报告的审核。<a href={`/patients/${data.patientId}?tab=reports`} target="_blank" rel="noreferrer">打开客户报告管理 →</a></p>}{input('note',auditedNoDocuments?'本次核实意见':'本次资料审核意见',3)}</>}
      {stage==='followup'&&<><p style={{margin:0}}>健管专员已完成资料审核。请判断本次是否需要健康顾问继续制定随访计划。</p><div style={{display:'flex',gap:16,flexWrap:'wrap'}}><label><input type="radio" name="followupNeeded" checked={get('followupNeeded','')===true} onChange={()=>set('followupNeeded',true)}/> 需要后续随访</label><label><input type="radio" name="followupNeeded" checked={get('followupNeeded','')===false} onChange={()=>set('followupNeeded',false)}/> 不需要后续随访，结束本次服务</label></div>{input('note','判断说明（必填）',3)}</>}
      {fieldError&&<small id="care-flow-note-error" role="alert" style={{color:'#B91C1C'}}>{fieldError}</small>}
      {(stage==='draft'||(stage==='review'&&s.draftStale))&&<><p>{s.generationError||'资料已审核，等待生成随访草稿。生成失败不会结束服务。'}</p><button disabled={busy} onClick={()=>act(()=>careFlowAPI.generate(data._id))}>生成 / 重试随访草稿</button></>}
      {stage==='review'&&!s.draftStale&&<><CareFlowReviewEvidence reports={s.data.audit?.reports}/>{input('content','审核修订随访计划',8,s.data.draft?.content||'')}<label>随访日期<DateField type="date" className="form-input" value={get('date',s.data.draft?.date||'')} onChange={e=>set('date',e.target.value)}/></label>{input('note','顾问审核意见')}</>}
      {s.returns?.length>0&&<label>本次修订说明（必填）<textarea className="form-input" value={correction} onChange={e=>setCorrection(e.target.value)} maxLength={3000}/></label>}
      {stage!=='draft'&&!(stage==='review'&&s.draftStale)&&<>{!noDocuments&&<label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> 我已核对本次交接及修订内容</label>}</>}
    </div>}
    <details className="care-flow-reference"><summary>就医安排与交接详情</summary><CareFlowHandoff state={s}/>
    {s.mode!=='reminder'&&<details style={{background:'#F6FBF8',padding:12}}><summary>就医目的与专家沟通（本次顾问交接）</summary><div style={{whiteSpace:'pre-wrap'}}>{brief.reason||'就医原因未明确，请退回顾问补充。'}{brief.basis&&`\n依据：${brief.basis}`}{brief.communication&&`\n明确沟通要求：${brief.communication}`}</div><p>向专家说明上述目的与既往检查记录，{brief.items?`请专家评估本次项目：${brief.items}。`:'请围绕上述就医目的核对专家意见。'}记录专家意见、开单和后续要求，不自行新增医疗判断。</p></details>}

    <details><summary>本次交接与各环节结果（年度方案不覆盖）</summary>{Object.entries(s.data).map(([k,v])=><div key={k}><h4>{config.labels[k]}</h4><pre style={{whiteSpace:'pre-wrap',wordBreak:'break-word',fontFamily:'inherit'}}>{k==='advisor'?v?.text:k==='booking'?(v?.entries||[v]).filter(Boolean).map(e=>`${e.title||''} ${e.hospital||''} ${e.department||''} ${e.expert||''} ${e.date||'现场或无需预约'} ${e.time||''} ${e.note||''}`).join('\n'):k==='audit'?v?.note:k==='upload'?v?.note:typeof v?.content==='string'?v.content: v?.text||v?.note||''}</pre></div>)}</details>
    </details>
      {mine&&config.targets(s).length>0&&<details ref={returnRef} aria-label="退回修订" style={{borderTop:"1px solid #E0D9CE",paddingTop:12}}><summary style={{cursor:"pointer",color:"#65776F"}}>信息有误？退回修订</summary><p>①选择退回环节和负责人　②选择问题分类并填写原因　③确认回退。修订完成后直接返回本环节，原年度方案不覆盖。</p><div style={{display:'grid',gap:8}}><select className="form-input" value={back.target||''} onChange={e=>setBack({...back,target:e.target.value,category:"",reason:""})}><option value="">选择责任环节</option>{config.targets(s).map(k=><option key={k} value={k}>{config.labels[k]} · {s.people[config.roles[k]]?.name||'尚未分配'}</option>)}</select><select className="form-input" disabled={!back.target} value={back.category||''} onChange={e=>setBack({...back,category:e.target.value})}><option value="">问题分类（非责任认定）</option>{Object.entries(back.target?config.problemLabels(back.target):{}).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select><textarea className="form-input" placeholder="具体问题及需修订内容（必填）" value={back.reason||''} onChange={e=>setBack({...back,reason:e.target.value})} maxLength={2000}/><button disabled={busy||!back.target||!back.category||!back.reason?.trim()} onClick={()=>act(()=>careFlowAPI.action(data._id,{action:'return',revision:data.revision,...back}))}>确认回退并留痕</button></div></details>}
    {!mine&&!reviewResult&&!config.canRecordVisit(s,staff)&&stage!=='closed'&&<p>等待当前负责人处理；其他岗位不能越级提交。</p>}

    <details><summary>完整流转及修订记录（{data.events.length}）</summary>{data.events.map((e,i)=><div key={i} style={{borderBottom:'1px solid #ddd',padding:10}}><b>{config.labels[e.stage]||e.stage} · {({close_verified_service:'核实办理结果并结案',record_visit:'健管补记就医情况',start:'接入',reminder_visit_completed:'已就医，转资料收集',complete:'完成交接',return:'回退',correct:'修订直返',upload:'上传',draft_requested:'生成草稿',draft_generated:'草稿生成完成',draft_failed:'生成未完成',quality_review:'质量复核',upload_owner_updated:'报告承接岗位调整',customer_report_uploaded:'客户上传资料',customer_documents_declared:'客户提交资料情况',customer_upload_completed:'客户确认资料已上传完毕'})[e.action]||e.action}</b><div>{e.name||e.role||'系统'} · {new Date(e.at).toLocaleString('zh-CN')}</div>{['record_visit','close_verified_service'].includes(e.action)&&<p style={{whiteSpace:'pre-wrap'}}>{e.note}</p>}{e.action==='upload_owner_updated'&&<div>{e.reason}（原负责人：{e.previousAssignee}；现负责人：{e.assignedTo}）</div>}{e.action==='customer_documents_declared'&&<div>{e.declaration?.label}：{e.declaration?.note}</div>}{e.action==='customer_report_uploaded'&&<div>资料：{e.title}</div>}{e.action==='customer_upload_completed'&&<div>本次共 {e.reportIds?.length||0} 份资料，仍需健管审核。</div>}{e.reason&&e.action!=='upload_owner_updated'&&<div>问题：{e.reason}；责任环节：{config.labels[e.targetStage]} · {e.targetName}（归因待复核）</div>}{e.correction&&<div>修订：{e.correction}；返回{config.labels[e.returnTo]}；耗时{Math.round(e.durationMs/60000)}分钟</div>}{(e.before||e.after)&&<details><summary>修订前后原文</summary><pre style={{whiteSpace:'pre-wrap',wordBreak:'break-word'}}>{JSON.stringify({修订前:e.before,修订后:e.after},null,2)}</pre></details>}</div>)}</details>
    <details><summary>任务同步</summary>    <button disabled={busy} onClick={()=>act(()=>careFlowAPI.action(data._id,{action:'sync'}))}>刷新并同步本环节任务（不重复创建）</button></details>
    {mine&&!reviewResult&&stage!=='closed'&&stage!=='draft'&&!(stage==='review'&&s.draftStale)&&<div className="care-flow-actions">{config.targets(s).length>0&&<button className="btn btn-secondary" disabled={busy} onClick={()=>{if(returnRef.current){returnRef.current.open=true;returnRef.current.scrollIntoView({block:'center',behavior:'smooth'})}}}>退回修订</button>}<button className="btn btn-primary" disabled={busy||uploadBusy||uploadPending||correctionBlocked||!canConfirm||(s.returns?.length>0&&!correction.trim())} onClick={complete}>{returned?`提交修订，返回${config.labels[returned.from]}`:stage==='review'?'审核通过，生成随访任务并结束服务':stage==='followup'?(get('followupNeeded','')===false?'确认无需随访并结束服务':'确认转健康顾问制定随访'):stage==='planner'?'确认派单，交就医专员':verifying?'确认核实并提交':'完成本环节，交下一步'}</button></div>}
  </section>
}
