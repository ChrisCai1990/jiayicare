import React, { useEffect, useRef, useState } from 'react'
import Taro, { useRouter, useShareAppMessage } from '@tarojs/taro'
import { Button, Input, Text, Textarea, View } from '@tarojs/components'
import { serviceNeedsAPI } from '../../services/api'

import cover from './share-cover.png'
import './index.less'

export default function ServiceNeeds() {
  const from = useRouter().params?.from || ''
  const [form, setForm] = useState(null)
  const [answers, setAnswers] = useState({})
  const [phone, setPhone] = useState('')
  const [budget, setBudget] = useState('')
  const [monthlyBudget, setMonthlyBudget] = useState('')
  const [note, setNote] = useState('')
  const [consent, setConsent] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  useShareAppMessage(() => ({ title: '您想先解决哪件就医或健康上的事？', imageUrl: cover, path: '/pages/service-needs/index' + (from ? '?from=' + encodeURIComponent(from) : '') }))
  useEffect(() => {
    let current = true
    setError('')
    serviceNeedsAPI.form(from).then(r => current && setForm(r.data)).catch(e => current && setError(e.message))
    return () => { current = false }
  }, [from, attempt])
  if (!form || result) return <View className="needs"><View className="needs-card">
    <View className="needs-heading">{result ? '感谢您，问卷已提交' : '健康服务需求问卷'}</View>
    <View className="needs-description">{result || error || '正在打开问卷…'}</View>
    {result && <Button className="needs-share" openType="share">转发空白问卷</Button>}
    {!result && error && <Button onClick={() => setAttempt(v => v + 1)}>重新加载</Button>}
  </View></View>
  const wantsHelp = answers.goal !== form.noNeed
  const visible = wantsHelp ? form.questions : form.questions.slice(0, 2)
  function choose(q, option) {
    setAnswers(previous => {
      const list = previous[q.key] || []
      let value = option
      if (q.multi) {
        const exclusive = q.exclusive || '目前还不确定'
        if (list.includes(option)) value = list.filter(x => x !== option)
        else if (option === exclusive) value = [exclusive]
        else value = [...list.filter(x => x !== exclusive), option]
      }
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
      const r = await serviceNeedsAPI.submit({ from: from || undefined, receipt: form.receipt, answers, phone, budget, monthlyBudget, note, consent })
      setResult(r.data.summary)
    } catch (e) { setError(e.message) }
    finally { lock.current = false; setBusy(false) }
  }
  return <View className="needs">
    <View className="needs-hero"><View className="needs-brand">嘉医汇健康管家</View>
      <View className="needs-title">就医与健康服务需求问卷</View>
      <View className="needs-intro">可为自己或家人填写。答卷由{form.contact}查看，有服务需求时会与您联系。</View>
      <Button className="needs-share" size="mini" openType="share">转发空白问卷 ↗</Button>
    </View>
    {visible.map(q => <View key={q.key} className="needs-card">
      <View className="needs-heading">{q.title.replace('（可多选）', '')}</View>
      {q.multi && <View className="needs-description">可多选。“目前还不确定”请单独选择。</View>}
      {q.key === 'payment' && <View className="needs-fees">
        <View><Text className="needs-fee-label">公益指导</Text>挂号方式、选医思路</View>
        <View><Text className="needs-fee-label">按次服务</Text>约 300–2000 元 / 次</View>
        <View className="needs-caption">评估后确定方案，以商城对应产品价格为准。</View>
      </View>}
      {q.options.map(option => {
        const selected = q.multi ? answers[q.key]?.includes(option) : answers[q.key] === option
        return <View key={option} ariaRole={q.multi ? 'checkbox' : 'radio'} ariaChecked={!!selected}
          className={'needs-option' + (selected ? ' is-selected' : '')} onClick={() => choose(q, option)}>
          <Text className={'needs-mark' + (q.multi ? ' is-square' : '')}>{selected ? '✓' : ''}</Text><Text>{option}</Text>
        </View>
      })}
    </View>)}
    {wantsHelp && <>
      <View className="needs-card"><View className="needs-heading">服务预算</View>
        <View className="needs-description">两项均为选填，可只填写您考虑的服务。</View>
        <View className="needs-label">单次服务预算上限</View>
        <View className="needs-field"><Input type="number" maxlength={7} value={budget} placeholder="请输入金额" onInput={e => setBudget(e.detail.value)}/><Text>元/次</Text></View>
        <View className="needs-label">长期管理预算上限</View>
        <View className="needs-field"><Input type="number" maxlength={7} value={monthlyBudget} placeholder="请输入每月金额" onInput={e => setMonthlyBudget(e.detail.value)}/><Text>元/月</Text></View>
      </View>
      <View className="needs-card"><View className="needs-heading">联系与补充</View>
        <View className="needs-label">您的联系电话</View><View className="needs-field"><Input type="number" maxlength={11} value={phone} placeholder="填写本人的手机号" onInput={e => setPhone(e.detail.value)}/></View>
        <View className="needs-label">还有什么希望我们知道？（选填）</View>
        <Textarea className="needs-note" maxlength={200} value={note} placeholder="例如希望何时安排" onInput={e => setNote(e.detail.value)}/>
        <View className={'needs-consent' + (consent ? ' is-selected' : '')} onClick={() => setConsent(!consent)}><Text className="needs-mark is-square">{consent ? '✓' : ''}</Text>我同意工作人员查看本次答卷并联系我。</View>
      </View>
    </>}
    {error && <View className="needs-error">{error}</View>}
    <Button className="needs-submit" loading={busy} disabled={busy} onClick={submit}>提交问卷</Button>
  </View>
}
