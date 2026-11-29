import React, { useEffect, useRef, useState } from 'react'
import Taro, { useRouter } from '@tarojs/taro'
import { Button, Input, Text, Textarea, View } from '@tarojs/components'
import { serviceNeedsAPI } from '../../services/api'

import { useAuth } from '../../context/AuthContext'
import './index.less'

export default function ServiceNeeds() {
  const params = useRouter().params || {}
  const memberId = params.memberId
  const [contactPerson,setContactPerson] = useState('self')
  const from = params.from || params.scene || ''
  const [page, setPage] = useState(1)
  const [newEntry, setNewEntry] = useState(false)
  const [expanded, setExpanded] = useState('')
  const [form, setForm] = useState(null)
  const [answers, setAnswers] = useState({})
  const { token, loading } = useAuth()
  const [budget, setBudget] = useState('')
  const [annualBudget, setAnnualBudget] = useState('')
  const [note, setNote] = useState('')
  const [consent, setConsent] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  useEffect(() => {
    let current = true
    setError('')
    if (!token) return
    setForm(null)
    serviceNeedsAPI.form(from, memberId, page).then(r => current && setForm(r.data)).catch(e => current && setError(e.message))
    return () => { current = false }
  }, [from, attempt, token, memberId, page])
  if (!token) return <View className="needs"><View className="needs-card">
    <View className="needs-heading">就医与健康服务需求问卷</View>
    <View className="needs-description">为自己或家人选择需要的帮助。登录后，健康规划师可以在小程序里回复您。</View>
    <Button className="needs-submit" disabled={loading} onClick={() => Taro.navigateTo({ url: '/pages/auth/login/index' })}>登录并填写</Button>
  </View></View>
  if (!form || result) return <View className="needs"><View className="needs-card">
    <View className="needs-heading">{result ? '感谢您，问卷已提交' : '健康服务需求问卷'}</View>
    <View className="needs-description">{result || error || '正在打开问卷…'}</View>
    {result && (form.kind !== 'adult' || contactPerson === 'submitter') && answers.goal !== form?.noNeed && <Button className="needs-submit" onClick={() => Taro.navigateTo({ url: '/pages/messages/index?conversation=planner' })}>打开健康规划师对话</Button>}
    {result && <Button className="needs-share" onClick={() => Taro.navigateTo({ url: '/pages/profile/invite/index' })}>分享健康给朋友</Button>}
    {!result && error && <Button onClick={() => setAttempt(v => v + 1)}>重新加载</Button>}
  </View></View>
  if (form.history?.length && !newEntry) return <View className="needs">
    <View className="needs-hero"><View className="needs-title">{form.subjectName}的需求问卷</View><View className="needs-intro">点击记录查看当时填写的内容。</View></View>
    {form.history.map(row => <View key={row._id} className="needs-card">
      <View onClick={() => setExpanded(expanded === row._id ? '' : row._id)}><View className="needs-description">{new Date(row.createdAt).toLocaleString()} 提交</View><View className="needs-heading">{row.answers.goal}</View><Text>{expanded === row._id ? '收起' : '查看答卷 ›'}</Text></View>
      {expanded === row._id && <View>{form.questions.filter(q => row.answers[q.key]).map(q => <View className="needs-label" key={q.key}>{q.title} · {[].concat(row.answers[q.key]).join('、')}</View>)}
        {row.budget && <View>单次预算 {row.budget} 元</View>}{row.annualBudget && <View>年度预算 {row.annualBudget} 元</View>}{row.monthlyBudget && <View>历史月预算 {row.monthlyBudget} 元</View>}{row.note && <View>补充说明：{row.note}</View>}</View>}
    </View>)}
    {page > 1 && <Button onClick={() => setPage(page-1)}>上一页</Button>}{form.more && <Button onClick={() => setPage(page+1)}>下一页</Button>}
    <Button className="needs-submit" onClick={() => setNewEntry(true)}>有新需求，再次填写</Button></View>
  const wantsHelp = answers.goal !== form.noNeed
  const visible = (wantsHelp ? form.questions : form.questions.slice(0, 2)).filter(q => q.key !== 'subject')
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
    if (wantsHelp && !consent) return setError('请确认同意健康规划师通过站内对话跟进')
    lock.current = true
    setBusy(true)
    try {
      const r = await serviceNeedsAPI.submit({ from: from || undefined, receipt: form.receipt, memberId, contactPerson, answers: { ...answers, subject: memberId ? '家人' : '自己' }, contactChannel: 'planner_chat', budget, annualBudget, note, consent })
      setResult(r.data.summary)
      if (r.data.openPlanner) Taro.redirectTo({url:'/pages/messages/index?conversation=planner'}).catch(() => Taro.showToast({title:'问卷已收到，可点击下方按钮进入会话',icon:'none'}))
    } catch (e) { setError(e.message) }
    finally { lock.current = false; setBusy(false) }
  }
  return <View className="needs">
    <View className="needs-hero"><View className="needs-brand">嘉医汇健康管家</View>
      <View className="needs-title">就医与健康服务需求问卷</View>
      <View className="needs-intro">正在为{form.subjectName}填写。答卷归入此人的健康档案，由{form.contact}查看，有服务需求时，规划师会通过站内会话跟进。</View>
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
        <View className="needs-label">长期管理年度预算上限</View>
        <View className="needs-field"><Input type="number" maxlength={7} value={annualBudget} placeholder="请输入全年预算" onInput={e => setAnnualBudget(e.detail.value)}/><Text>元/年</Text></View>
      </View>
      {form.kind === 'adult' && <View className="needs-card"><View className="needs-heading">希望规划师联系谁？</View>{[['self',form.subjectName + '（服务对象）'],['submitter','我（代填人）']].map(([value,label]) => <View key={value} className={'needs-option' + (contactPerson === value ? ' is-selected' : '')} onClick={() => setContactPerson(value)}>{label}</View>)}</View>}
      {form.kind === 'child' && <View className="needs-description">规划师将通过您的监护人账号跟进。</View>}
      <View className="needs-card"><View className="needs-heading">补充说明</View>
        <View className="needs-label">还有什么希望我们知道？（选填）</View>
        <Textarea className="needs-note" maxlength={200} value={note} placeholder="例如希望何时安排" onInput={e => setNote(e.detail.value)}/>
        <View className={'needs-consent' + (consent ? ' is-selected' : '')} onClick={() => setConsent(!consent)}><Text className="needs-mark is-square">{consent ? '✓' : ''}</Text>我同意本机构健康规划师查看答卷，并通过站内对话跟进。</View>
      </View>
    </>}
    {error && <View className="needs-error">{error}</View>}
    <Button className="needs-submit" loading={busy} disabled={busy} onClick={submit}>提交问卷</Button>
  </View>
}
