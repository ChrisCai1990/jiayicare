import { useEntryView } from '../../../shared/useEntryView'
import React, { useEffect, useState, useCallback, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { staffAPI } from '../api'
import { usePermission } from '../App'
import Pagination from '../components/Pagination'

const DISEASE_TAGS = ['高血压', '糖尿病', '高血脂', '冠心病', '慢阻肺', '骨质疏松']
const TYPE_LABEL = { regular: '普通', vip: 'VIP', trial: '试用', '': '全部' }

// ── 分配已有会员弹窗 ──────────────────────────────────────────────
function AssignModal({ onClose, onSuccess }) {
  const [q, setQ] = useState('')
  const [results, setResults] = useState([])
  const [searching, setSearching] = useState(false)
  const [assigning, setAssigning] = useState(null)
  const [msg, setMsg] = useState('')
  const timer = useRef(null)

  const search = async (val) => {
    if (!val.trim()) { setResults([]); return }
    setSearching(true)
    try {
      const res = await staffAPI.searchRegistered(val)
      setResults(res.data || [])
    } catch { setResults([]) }
    finally { setSearching(false) }
  }

  const handleInput = (val) => {
    setQ(val)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => search(val), 400)
  }

  const handleAssign = async (user) => {
    setAssigning(user._id)
    try {
      await staffAPI.assignPatient({ userId: user._id })
      setMsg(`已将「${user.name}」分配给您`)
      setResults(prev => prev.filter(u => u._id !== user._id))
      onSuccess()
    } catch (err) {
      setMsg(err.message || '分配失败')
    } finally {
      setAssigning(null)
    }
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ background: '#fff', borderRadius: 12, padding: 28, width: 520, maxHeight: '80vh', display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>分配已有会员</h3>
          <button className="btn btn-secondary btn-sm" onClick={onClose}>关闭</button>
        </div>
        <p style={{ margin: 0, fontSize: 13, color: '#8AA89C' }}>搜索已在用户端注册的会员，直接分配到您名下，无需重复录入。</p>
        <input
          className="form-input"
          placeholder="输入姓名、手机号或客户编号搜索"
          value={q}
          onChange={e => handleInput(e.target.value)}
          autoFocus
        />
        {msg && <div style={{ fontSize: 13, color: '#22A06B', background: '#E8F5EF', padding: '8px 12px', borderRadius: 8 }}>{msg}</div>}
        <div style={{ overflowY: 'auto', flex: 1 }}>
          {searching && <div style={{ padding: 20, textAlign: 'center', color: '#aaa' }}>搜索中…</div>}
          {!searching && q && results.length === 0 && (
            <div style={{ padding: 20, textAlign: 'center', color: '#aaa' }}>未找到匹配的已注册会员</div>
          )}
          {results.map(u => (
            <div key={u._id} style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '10px 12px', borderBottom: '1px solid #f0ede8',
            }}>
              <div>
                <span style={{ fontWeight: 600, fontSize: 14 }}>{u.name}</span>
                <span style={{ marginLeft: 8, fontSize: 13, color: '#8AA89C' }}>{u.phone}</span>
                <span style={{ marginLeft: 8, fontSize: 12, color: '#aaa' }}>{u.gender} {u.age ? `${u.age}岁` : ''}</span>
                {u.assignedHealthManager && <span style={{ marginLeft: 8, fontSize: 11, color: '#D97706' }}>已有健管</span>}
              </div>
              <button
                className="btn btn-primary btn-sm"
                disabled={assigning === u._id}
                onClick={() => handleAssign(u)}
              >
                {assigning === u._id ? '分配中…' : '分配给我'}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

function MemberTableViewport({ children }) {
  const viewport = useRef(null)
  const [maximum, setMaximum] = useState(0)
  const [position, setPosition] = useState(0)

  useEffect(() => {
    const el = viewport.current
    const measure = () => {
      setMaximum(el.scrollWidth - el.clientWidth)
      setPosition(el.scrollLeft)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    observer.observe(el.firstElementChild)
    measure()
    return () => observer.disconnect()
  }, [])

  return <>
    {maximum > 0 && <label className="member-table-slider">
      左右查看
      <input type="range" min="0" max={maximum} value={position}
        onChange={e => { viewport.current.scrollLeft = e.currentTarget.valueAsNumber }} />
    </label>}
    <div className="member-table-viewport" ref={viewport} tabIndex={0} role="region" aria-label="会员列表"
      onScroll={e => setPosition(e.currentTarget.scrollLeft)}>
      {children}
    </div>
  </>
}

// ── 主页面 ────────────────────────────────────────────────────────
export default function PatientsPage() {
  const nav = useNavigate()
  const can = usePermission()
  const [patients, setPatients] = useState([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useEntryView('page', 1)
  const [search, setSearch] = useEntryView('search', '')
  const [disease, setDisease] = useEntryView('disease', '')
  const [loading, setLoading] = useState(true)
  const [showAssign, setShowAssign] = useState(false)
  const [isMentor, setIsMentor] = useState(false) // 是否团队导师，决定要不要显示"我的客户/团队客户"Tab
  const [scope, setScope] = useEntryView('scope', 'team') // mine=只看自己名下 team=看全团队（默认，与此前行为一致）
  const [limit, setLimit] = useEntryView('limit', 20)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await staffAPI.getPatients({ page, limit, search, disease, scope })
      setPatients(res.data.patients)
      setTotal(res.data.total)
      setIsMentor(!!res.data.isMentor)
    } catch (err) {
      console.error(err)
    } finally {
      setLoading(false)
    }
  }, [page, limit, search, disease, scope])

  useEffect(() => { load() }, [load])

  const handleSearch = (e) => {
    e.preventDefault()
    setPage(1)
    load()
  }

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">我的会员</h1>
          <p className="page-subtitle">共 {total} 位会员</p>
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          <button className="btn btn-secondary" onClick={() => nav('/patients/card-custody')}>医保卡台账</button>
          {can('patients', 'create') && <button className="btn btn-secondary" onClick={() => setShowAssign(true)}>分配已有会员</button>}
          {can('patients', 'create') && <button className="btn btn-primary" onClick={() => nav('/patients/new')}>＋ 新增会员</button>}
        </div>
      </div>

      {/* 搜索与过滤 */}
      <div className="card" style={{ marginBottom: 20 }}>
        <div className="card-body">
          <form onSubmit={handleSearch} style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div className="form-group" style={{ flex: '1 1 200px', marginBottom: 0 }}>
              <label className="form-label">搜索</label>
              <input
                className="form-input"
                placeholder="姓名 / 手机号 / 客户编号 / 会员类型"
                value={search}
                onChange={e => setSearch(e.target.value)}
              />
            </div>
            <div className="form-group" style={{ flex: '1 1 160px', marginBottom: 0 }}>
              <label className="form-label">慢病筛选</label>
              <input
                className="form-input"
                placeholder="输入慢病名称，如高尿酸"
                value={disease}
                onChange={e => { setDisease(e.target.value); setPage(1) }}
              />
            </div>
            <button type="submit" className="btn btn-primary" style={{ height: 38 }}>搜索</button>
            <button type="button" className="btn btn-secondary" style={{ height: 38 }}
              onClick={() => { setSearch(''); setDisease(''); setPage(1) }}>
              重置
            </button>
          </form>
        </div>
      </div>

      {/* 团队导师专属：区分"我的客户"和"团队客户"，避免混在一起看不出是谁管理的（2026-07-17反馈） */}
      {isMentor && (
        <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
          <button
            className={scope === 'mine' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
            onClick={() => { setScope('mine'); setPage(1) }}
          >我的客户</button>
          <button
            className={scope === 'team' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
            onClick={() => { setScope('team'); setPage(1) }}
          >团队客户（含我）</button>
        </div>
      )}

      {/* 会员列表 */}
      <div className="card">
        {loading ? (
          <div style={{ padding: 40, textAlign: 'center', color: '#aaa' }}>加载中...</div>
        ) : patients.length === 0 ? (
          <div style={{ padding: 40, textAlign: 'center', color: '#aaa' }}>
            暂无会员数据，<span style={{ color: '#1E6B50', cursor: 'pointer' }} onClick={() => nav('/patients/new')}>点击新增会员</span>
            {' 或 '}<span style={{ color: '#1E6B50', cursor: 'pointer' }} onClick={() => setShowAssign(true)}>分配已有会员</span>
          </div>
        ) : (
          <MemberTableViewport>
          <table className="table">
            <thead>
              <tr>
                <th>姓名</th>
                <th>手机号</th>
                <th>会员类型</th>
                <th>服务到期日</th>
                <th>App 下载</th>
                <th>小程序绑定</th>
                <th>健管专员</th>
                <th>健康顾问</th>
                <th>健康规划师</th>
                <th>性别/年龄</th>
                <th>建档日期</th>
                <th>操作</th>
                <th>慢病</th>
              </tr>
            </thead>
            <tbody>
              {patients.map(p => (
                <tr key={p._id} onClick={() => nav(`/patients/${p._id}`)} style={{ cursor: 'pointer' }}>
                  <td>
                    <strong>{p.name}</strong>
                    {p.patientType === 'vip' && <span className="badge badge-warning" style={{ marginLeft: 6 }}>VIP</span>}
                  </td>
                  <td style={{ color: '#666' }}>{p.phone}</td>
                  <td>
                    {p.memberType || p.servicePackage
                      ? <span className="badge badge-success">{p.memberType || p.servicePackage}</span>
                      : <span style={{ color: '#ccc' }}>-</span>}
                  </td>
                  <td>
                    <span style={{ whiteSpace: 'nowrap' }}>{p.serviceAccess?.endDate || '未记录'}</span>
                    {p.serviceAccess?.reason && <div>{p.serviceAccess.reason}</div>}
                  </td>
                  <td style={{ whiteSpace: 'nowrap' }} title="根据此会员的 App 登录、浏览或设备记录确认">{p.hasAppActivity ? '已使用' : '未确认'}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{p.miniProgramBound == null ? '未确认' : p.miniProgramBound ? '已绑定' : '未绑定'}</td>
                  <td style={{ color: '#666' }}>{p.assignedHealthManager?.name || '-'}</td>
                  <td style={{ color: '#666' }}>{p.assignedFamilyDoctor?.name || '-'}</td>
                  <td style={{ color: '#666' }}>{p.assignedHealthPlanner?.name || '-'}</td>
                  <td style={{ color: '#666' }}>{p.gender} {p.age ? `${p.age}岁` : '-'}</td>
                  <td style={{ color: '#666', whiteSpace: 'nowrap' }}>{p.createdAt ? new Date(p.createdAt).toLocaleDateString('zh-CN') : '-'}</td>
                  <td>
                    <button className="btn btn-secondary btn-sm"
                      onClick={e => { e.stopPropagation(); nav(`/patients/${p._id}`) }}>
                      查看
                    </button>
                  </td>
                  <td>
                    {p.chronicDiseases?.length > 0
                      ? p.chronicDiseases.map(d => (
                          <span key={d} className="badge badge-danger" style={{ marginRight: 4 }}>{d}</span>
                        ))
                      : <span style={{ color: '#ccc' }}>-</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </MemberTableViewport>
        )}
      </div>

      {/* 分页 */}
      <Pagination page={page} totalPages={Math.ceil(total / limit)} onChange={setPage}
        pageSize={limit} onPageSizeChange={size => { setLimit(size); setPage(1) }} />

      {/* 分配已有会员弹窗 */}
      {showAssign && (
        <AssignModal
          onClose={() => setShowAssign(false)}
          onSuccess={load}
        />
      )}
    </div>
  )
}
