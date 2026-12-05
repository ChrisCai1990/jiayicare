import ConsultationDictation from './ConsultationDictation'
import React, { useState } from 'react'
export default function ExpertReplyForm({ patientId, caseId, member, referral, busy, onSubmit }) {
 const [editing,setEditing] = useState(!member?.repliedAt)
 const questions = referral?.clinicalLetter?.questions || (referral?.questionList || '').split(/\r?\n/).map(q => q.trim()).filter(Boolean)
 const [answers,setAnswers] = useState(() => questions.map((question, i) => ({
   question, answer: member?.questionAnswers?.[i]?.question === question ? member.questionAnswers[i].answer : '',
 })))
 const [form,setForm]=useState({opinion:member?.opinion || '',nextStep:member?.nextStep || '',noBetterOption:!!member?.noBetterOption,reviewMode:member?.reviewMode || '',reviewNote:member?.reviewNote || '',reviewRecommendations:member?.reviewRecommendations?.length ? member.reviewRecommendations : [{time:'',items:''}]})
 const set=(key,value)=>setForm(old=>({...old,[key]:value}))
 const valid=answers.every(item => item.answer.trim()) && form.opinion.trim() && form.nextStep.trim() && form.reviewMode && (form.reviewMode==='needed' ? form.reviewRecommendations.length && form.reviewRecommendations.every(row=>row.time.trim()&&row.items.trim()) : form.reviewNote.trim())
 if (!editing) return <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setEditing(true)}>修改正式回复并重发</button>
 return <section className="card" style={{padding:20,marginTop:20}}><h3>{member?.repliedAt ? '修改正式转介回复' : '填写标准转介回复'}</h3>
 <ConsultationDictation {...{patientId,caseId}} disabled={busy} fields={[
   ['opinion','专家评估',form.opinion,v=>set('opinion',v),4000],
   ...answers.map((item,i)=>['a'+i,'问题 '+(i+1),item.answer,v=>setAnswers(old=>old.map((a,j)=>i===j?{...a,answer:v}:a)),4000]),
   ['nextStep','处理建议与注意事项',form.nextStep,v=>set('nextStep',v),4000],
   ...(form.reviewMode==='needed' ? form.reviewRecommendations.flatMap((r,i)=>[['time','何时复查'],['items','复查项目']].map(([k,l])=>[k+i,l+' '+(i+1),r[k],v=>set('reviewRecommendations',form.reviewRecommendations.map((row,j)=>j===i?{...row,[k]:v}:row)),k==='time'?100:500])) : form.reviewMode ? [['reviewNote','复查说明',form.reviewNote,v=>set('reviewNote',v),1000]] : []),
 ]} />
 <fieldset className="expert-reply-block"><legend>专家评估</legend><label>判断、依据与资料局限<textarea className="form-input" rows={4} value={form.opinion} onChange={e=>set('opinion',e.target.value)} /></label>
 </fieldset><fieldset className="expert-reply-block"><legend>逐项答复</legend>
 {answers.length ? answers.map((item,i) => <label key={i} style={{display:'block',marginBottom:10}}>问题 {i+1} · {item.question}<textarea className="form-input" rows={3} maxLength={4000} value={item.answer} onChange={e => setAnswers(current => current.map((a,j) => i === j ? {...a,answer:e.target.value} : a))}/></label>) : <p>原转介信未列出单独的问题，可在专家评估中说明。</p>}
 </fieldset><fieldset className="expert-reply-block"><legend>处理建议与注意事项</legend><label>下一步处理及需要留意的情况<textarea className="form-input" rows={4} value={form.nextStep} onChange={e=>set('nextStep',e.target.value)} /></label>
 <label><input type="checkbox" checked={form.noBetterOption} onChange={e=>set('noBetterOption',e.target.checked)} /> 暂无更合适方案（仍需说明依据与下一步）</label>
 </fieldset><fieldset className="expert-reply-block"><legend>复查与随访</legend><select className="form-input" aria-label="复查安排" value={form.reviewMode} onChange={e=>set('reviewMode',e.target.value)}><option value="">请选择</option><option value="needed">需要复查</option><option value="not_needed">暂不需要复查</option><option value="to_confirm">需要进一步确认</option></select>
 {form.reviewMode==='needed' ? <div>{form.reviewRecommendations.map((row,i)=><div key={i} style={{display:'flex',gap:8,flexWrap:'wrap',marginTop:12}}><label style={{flex:'1 1 180px'}}>何时复查<input className="form-input" placeholder="具体日期或明确时间间隔" value={row.time} onChange={e=>set('reviewRecommendations',form.reviewRecommendations.map((r,j)=>i===j?{...r,time:e.target.value}:r))}/></label><label style={{flex:'2 1 260px'}}>复查项目<textarea className="form-input" rows={2} value={row.items} onChange={e=>set('reviewRecommendations',form.reviewRecommendations.map((r,j)=>i===j?{...r,items:e.target.value}:r))}/></label><button className="btn btn-secondary" onClick={()=>set('reviewRecommendations',form.reviewRecommendations.filter((_,j)=>i!==j))}>移除此条</button></div>)}<button className="btn btn-secondary" disabled={form.reviewRecommendations.length>=20} onClick={()=>set('reviewRecommendations',[...form.reviewRecommendations,{time:'',items:''}])}>＋ 添加复查安排</button></div> : form.reviewMode && <label>原因说明<textarea className="form-input" value={form.reviewNote} onChange={e=>set('reviewNote',e.target.value)}/></label>}
 </fieldset><p>提交后自动整理随访草稿，由健康顾问审核后发布。</p><button className="btn btn-primary" disabled={busy||!valid} onClick={()=>onSubmit({...form,questionAnswers:answers,expectedRepliedAt:member?.repliedAt})}>{member?.repliedAt ? '重新发送正式回复给顾问' : '提交正式转介回复'}</button>{member?.repliedAt && <button type="button" className="btn btn-secondary" disabled={busy} onClick={()=>setEditing(false)}>收起编辑</button>}</section>
}
