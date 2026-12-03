import React, { useEffect, useState } from 'react'
import { staffAPI } from '../api'

export default function MonitoringHistory({ patientId, revision, children }) {
  const [page, setPage] = useState(1)
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    setResult(null)
    setError('')
    staffAPI.getPatientHealthRecords(patientId, { dayPage: page }).then(response => {
      if (!active) return
      if (response.page !== page) setPage(response.page)
      else setResult(response)
    }).catch(err => {
      if (active) setError(err.message || '记录加载失败')
    })
    return () => { active = false }
  }, [patientId, page, revision, attempt])

  if (error) return <div className="card-body" role="alert">{error} <button className="btn btn-secondary btn-sm" onClick={() => setAttempt(n => n + 1)}>重试</button></div>
  if (!result) return <div className="card-body" role="status">正在加载监测记录…</div>
  if (!result.totalDays) return <div className="card-body">暂无健康数据记录</div>

  return <div>
    <div className="card-body" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
      <span>共 {result.totalDays} 天有记录 · 每页最多 10 天</span>
      <button className="btn btn-secondary btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页</button>
      <span aria-live="polite">第 {page} / {result.pages} 页</span>
      <button className="btn btn-secondary btn-sm" disabled={page >= result.pages} onClick={() => setPage(page + 1)}>下一页</button>
    </div>
    {children(result.data)}
  </div>
}
