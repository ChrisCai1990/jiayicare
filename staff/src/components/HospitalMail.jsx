import React, { useEffect, useState } from 'react'
import { staffAPI } from '../api'

const mail = staffAPI.hospitalMail
const labels = { pending: '提交中，请核对后再操作', submitted: '发件服务器已接收', unknown: '结果待核实', failed: '未提交，可重试' }

export function HospitalMailSettings({ role }) {
  const admin = role === 'superadmin'
  const path = admin ? '/settings' : '/binding'
  const [config, setConfig] = useState(null)
  const [packages, setPackages] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  useEffect(() => {
    let active = true
    mail(path).then(({ data }) => {
      if (active) { setConfig(data); setPackages((data.packages || []).join('\n')) }
    }).catch(err => { if (active) setMessage(err.message) })
    return () => { active = false }
  }, [path])
  async function save(remove = false) {
    setBusy(true)
    setMessage('')
    try {
      const body = admin ? { recipient: config.recipient, packages: packages.split('\n') } : { code }
      const { data } = await mail(path, remove ? 'DELETE' : 'PUT', remove ? undefined : body)
      setConfig(prev => ({ ...prev, ...data, ...(!admin && remove ? { email: '' } : {}) }))
      setMessage(admin ? '医院设置已保存' : remove ? '邮箱已解绑' : '已向本人邮箱提交测试邮件，绑定成功')
    } catch (err) { setMessage(err.message) }
    finally { setCode(''); setBusy(false) }
  }
  return <section className="card" style={{ padding: 20 }}>
    <h3>{admin ? '邵逸夫医院体检对接' : '我的体检发件邮箱'}</h3>
    {config && (admin ? <>
      <label>医院正式收件邮箱<input className="form-input" type="email" value={config.recipient}
        onChange={e => setConfig({ ...config, recipient: e.target.value })} /></label>
      <label>医院套餐名称（每行一个）<textarea className="form-input" value={packages} onChange={e => setPackages(e.target.value)} /></label>
      <button className="btn btn-primary" disabled={busy} onClick={() => save()}>保存医院设置</button>
    </> : <>
      <p>员工企业邮箱　{config.staffEmail || '请管理员先在员工资料中登记'}</p>
      {config.email && <p>已绑定　{config.email}</p>}
      <label>客户端授权码<input className="form-input" type="password" autoComplete="new-password" value={code}
        onChange={e => setCode(e.target.value)} /></label>
      <button className="btn btn-primary" disabled={busy || !code || !config.staffEmail} onClick={() => save()}>发测试邮件并绑定</button>
      {config.email && <button className="btn btn-secondary" disabled={busy} onClick={() => save(true)}>解绑</button>}
    </>)}
    {message && <p role="status">{message}</p>}
  </section>
}

const states = { ready: '待规划师发送', sending: '正在提交', submitted: '已提交医院邮箱', unknown: '发送结果待核实' }

export function HospitalMailHandoff({ plan }) {
  const path = '/plans/' + plan._id + '/handoff'
  const [config, setConfig] = useState(null)
  const [packageName, setPackageName] = useState('')
  const [addons, setAddons] = useState(() => (plan.items || []).filter(i => i.itemGroup === 'addon' && i.status !== 'skipped').map(i => i.name).join('、'))
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let active = true
    mail(path).then(({ data }) => {
      if (!active) return
      setConfig(data)
      setPackageName(data.packages.includes(plan.content?.packageName) ? plan.content.packageName : data.packages.length === 1 ? data.packages[0] : '')
      setMessage(states[data.prior?.state] || '')
    }).catch(err => { if (active) setMessage(err.message) })
    return () => { active = false }
  }, [path, plan.content?.packageName])
  async function handoff() {
    setBusy(true)
    try {
      const { data } = await mail(path, 'POST', { packageName, addons, planVersion: plan.updatedAt })
      setMessage('已交给' + config.planner + ' · ' + states[data.state])
    } catch (err) { setMessage(err.message) } finally { setBusy(false) }
  }
  return <section style={{ padding: 20 }}><h3>交给健康规划师对接邵逸夫医院</h3>
    {config && <><label>医院套餐<select className="form-input" value={packageName} onChange={e => setPackageName(e.target.value)}>
      <option value="">选择套餐</option>{config.packages.map(p => <option key={p}>{p}</option>)}</select></label>
      <label>本次附加项<textarea className="form-input" maxLength={2500} value={addons} onChange={e => setAddons(e.target.value)} /></label>
      <button className="btn btn-primary" disabled={busy || !packageName} onClick={handoff}>推送给{config.planner}</button></>}
    {message && <p role="status">{message}</p>}</section>
}

export function HospitalMailInbox() {
  const [rows, setRows] = useState([])
  const [open, setOpen] = useState('')
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    let active = true
    async function load() {
      try { const { data } = await mail('/inbox'); if (active) { setRows(data); setError('') } }
      catch (err) { if (active) setError(err.message) }
    }
    load()
    const timer = setInterval(load, 60000)
    return () => { active = false; clearInterval(timer) }
  }, [refresh])
  return <section className="card" style={{ padding: 20 }}><h3>待发医院的体检方案</h3>
    <button className="btn btn-secondary btn-sm" onClick={() => setRefresh(n => n + 1)}>刷新待办</button>
    {error && <p role="alert">{error}</p>}
    {!error && !rows.length && <p>暂无待发方案</p>}
    {rows.map(row => <div key={row._id}><button className="btn btn-secondary" onClick={() => setOpen(open === row._id ? '' : row._id)}>
      {row.customer} · {row.title} · {states[row.state]}</button>
      {open === row._id && <HospitalPlanMail key={row.revision} planId={row._id} onSent={() => setRefresh(n => n + 1)} />}</div>)}
  </section>
}

function HospitalPlanMail({ planId, onSent }) {
  const path = '/plans/' + planId
  const [config, setConfig] = useState(null)
  const [packageName, setPackageName] = useState('')
  const [addons, setAddons] = useState('')
  const [preview, setPreview] = useState(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  useEffect(() => {
    let active = true
    mail(path).then(({ data }) => {
      if (!active) return
      setConfig(data)
      setPackageName(data.packageName)
      setAddons(data.addons)
    }).catch(err => { if (active) setMessage(err.message) })
    return () => { active = false }
  }, [path])
  async function submit(send) {
    setBusy(true)
    setMessage('')
    try {
      const { data } = await mail(path + (send ? '/send' : '/preview'), 'POST', { packageName, addons, token: preview?.token })
      if (send) { setPreview(null); setMessage('邮件已提交给发件服务器'); onSent() }
      else setPreview(data)
    } catch (err) { setPreview(null); setMessage(err.message) }
    finally {
      if (send) {
        try { setConfig((await mail(path)).data) } catch { /* Submission result remains visible. */ }
      }
      setBusy(false)
    }
  }
  return <section style={{ padding: 20 }}>
    <h3>发送至邵逸夫医院</h3>
    {config && <>
      <p>客户　{config.name}　身份证尾号 {config.idTail || '缺失'}　手机尾号 {config.phoneTail || '缺失'}</p>
      <p>发件　{config.email || '请在个人中心绑定本人邮箱'}　收件　{config.recipient || '请管理员配置医院邮箱'}</p>
      <p>医院套餐　{packageName}</p><p>本次附加项　{addons || '无'}</p>
      <button className="btn btn-secondary" disabled={busy || config.state !== 'ready' || !packageName || !config.recipient} onClick={() => submit(false)}>生成预约附件</button>
      {preview && <>
        <a className="btn btn-secondary" download="邵医体检（嘉医汇）.xlsx"
          href={'data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,' + preview.file}>下载核对 Excel</a>
        <button className="btn btn-primary" disabled={busy || !preview.email} onClick={() => {
          if (window.confirm('确认使用 ' + preview.email + ' 将这份客户名单发送给 ' + preview.recipient + '？')) submit(true)
        }}>确认并用本人邮箱发送</button>
      </>}
      {config.history.map(row => <p key={row._id}>{new Date(row.createdAt).toLocaleString()}　{row.email} → {row.recipient}　{labels[row.state]}</p>)}
    </>}
    {message && <p role="status">{message}</p>}
  </section>
}
