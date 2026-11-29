import React, { useEffect, useRef, useState } from 'react'
import Taro, { useRouter, useShareAppMessage } from '@tarojs/taro'
import { Button, Input, Text, Textarea, View } from '@tarojs/components'
import { serviceNeedsAPI } from '../../services/api'

export default function ServiceNeeds() {
  const from = useRouter().params?.from || ''
  const [form, setForm] = useState(null)
  const [answers, setAnswers] = useState({})
  const [phone, setPhone] = useState('')
  const [budget, setBudget] = useState('')
  const [note, setNote] = useState('')
  const [consent, setConsent] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  useShareAppMessage(() => ({ title: '您想先解决哪件就医或健康上的事？', path: '/pages/service-needs/index' + (from ? '?from=' + encodeURIComponent(from) : '') }))
  useEffect(() => {
    let current = true
    setError('')
    serviceNeedsAPI.form(from).then(r => current && setForm(r.data)).catch(e => current && setError(e.message))
    return () => { current = false }
  }, [from, attempt])
  if (!form) return <View style={{padding:'24px'}}>{error || '正在打开问卷…'}{error && <Button onClick={() => setAttempt(v => v + 1)}>重试</Button>}</View>
  if (result) return <View style={{padding:'24px'}}><View style={{fontSize:'22px',marginBottom:'16px'}}>问卷已提交</View><View>{result}</View><Button openType="share">转发这份空白问卷</Button></View>
  const wantsHelp = answers.goal !== form.noNeed
  const visible = wantsHelp ? form.questions : form.questions.slice(0, 2)
  const box = { padding:'15px', backgroundColor:'#fff', borderRadius:'12px', marginBottom:'12px' }
  function choose(q, option) {
    setAnswers(previous => {
      const list = previous[q.key] || []
      const value = q.multi ? (list.includes(option) ? list.filter(x => x !== option) : [...list, option]) : option
      return { ...previous, [q.key]: value }
    })
    setError('')
  }
  async function submit() {
    if (lock.current) return
    const missing = visible.find(q => !answers[q.key]?.length)
    if (missing) return setError('请先回答：' + missing.title)
    if (wantsHelp && !/^1\d{10}$/.test(phone)) return setError('请填写可联系到您的手机号码')
    if (wantsHelp && !consent) return setError('请确认同意工作人员就本次需求联系您')
    lock.current = true
    setBusy(true)
    try {
      const r = await serviceNeedsAPI.submit({ from: from || undefined, receipt: form.receipt, answers, phone, budget, note, consent })
      setResult(r.data.summary)
    } catch (e) { setError(e.message) }
    finally { lock.current = false; setBusy(false) }
  }
  return <View style={{padding:'16px', backgroundColor:'#f2f6f3', minHeight:'100vh'}}>
    <View style={box}><View style={{fontSize:'22px',fontWeight:'bold'}}>就医与健康服务需求问卷</View>
      <Text>可为自己或家人填写。答卷由{form.contact}查看，有服务需求时会与您联系。</Text>
      <Button size="mini" openType="share">转发问卷</Button></View>
    {visible.map(q => <View key={q.key} style={box}><View style={{fontWeight:'bold'}}>{q.title}</View>
      {q.key === 'payment' && <Text>公益指导包括挂号方式和选医思路。按次服务约 300–1000 元，评估后确定方案，具体以商城价格为准。</Text>}
      {q.options.map(option => {
        const selected = q.multi ? answers[q.key]?.includes(option) : answers[q.key] === option
        return <View key={option} onClick={() => choose(q, option)} style={{padding:'11px',marginTop:'7px',borderRadius:'8px',backgroundColor:selected?'#d7eee1':'#f5f6f5'}}>{selected?'✓  ':''}{option}</View>
      })}</View>)}
    {wantsHelp && <View style={box}><View>您的联系电话</View><Input type="number" maxlength={11} value={phone} placeholder="填写本人的手机号" onInput={e => setPhone(e.detail.value)}/>
      <View>单次预算上限（元，选填）</View><Input type="number" maxlength={7} value={budget} placeholder="例如 300" onInput={e => setBudget(e.detail.value)}/>
      <View>还有什么希望我们知道？（选填）</View><Textarea maxlength={200} value={note} placeholder="例如希望何时安排" onInput={e => setNote(e.detail.value)}/>
      <View onClick={() => setConsent(!consent)} style={{padding:'10px 0'}}>{consent?'☑':'□'} 我同意工作人员查看本次答卷并联系我。</View></View>}
    {error && <View style={{color:'#993a24',padding:'10px'}}>{error}</View>}
    <Button type="primary" loading={busy} disabled={busy} onClick={submit}>提交问卷</Button>
  </View>
}
