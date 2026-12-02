import React, { useEffect, useState } from 'react'
import { staffAPI } from '../api'
import { useStaff } from '../App'
import './CommissionPage.css'
import Pagination from '../components/Pagination'

const DETAIL_PAGE_SIZE = 10
const STATUS_LABEL = { estimated:'预估/待满足条件', pending:'待审核', confirmed:'已确认', paid:'已结算', cancelled:'已取消' }
const STATUS_COLOR = { estimated:'#888', pending:'#D97706', confirmed:'#0077B6', paid:'#22A06B', cancelled:'#aaa' }

export default function CommissionPage() {
  const { staff } = useStaff()
  const [records, setRecords] = useState([])
  const [total, setTotal] = useState(0)
  const [totalEarned, setTotalEarned] = useState(0)
  const [loading, setLoading] = useState(true)
  const [referralCode, setReferralCode] = useState('')
  const [page, setPage] = useState(1)
  const [copied, setCopied] = useState(false)
  const [products, setProducts] = useState([])
  const [shareProductId, setShareProductId] = useState('')
  const [productSharePath, setProductSharePath] = useState('')
  const [limit, setLimit] = useState(20)
  const [overview, setOverview] = useState(null)
  const [detailPage, setDetailPage] = useState(1)
  const [detailFilter, setDetailFilter] = useState('all')
  const [overviewError, setOverviewError] = useState('')
  const [month, setMonth] = useState(() => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit' }).format(new Date()))

  const [mode, setMode] = useState('month')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  function changeMode(next) {
    if (next === 'range' && !startDate && month) {
      const [year, number] = month.split('-').map(Number)
      setStartDate(month + '-01')
      setEndDate(month + '-' + new Date(Date.UTC(year, number, 0)).getUTCDate())
    }
    setMode(next)
  }
  useEffect(() => {
    let current = true
    setDetailPage(1)
    setOverview(null)
    setOverviewError('')
    if (mode === 'range' && (!startDate || !endDate || endDate < startDate)) {
      setOverviewError(!startDate || !endDate ? '请选择起止日期' : '结束日期须在开始日期当天或之后')
      return
    }
    if (mode === 'month' && !month) { setOverviewError('请选择月份'); return }
    staffAPI.getMyPartnerOverview(mode === 'month' ? month : { startDate, endDate }).then(result => { if (current) setOverview(result.data) })
      .catch(error => { if (current) setOverviewError(error.message || '业务量加载失败') })
    return () => { current = false }
  }, [mode, month, startDate, endDate])

  useEffect(() => {
    Promise.all([
      staffAPI.getMyCommission({ page, limit }),
      staffAPI.getReferralCode(),
      staffAPI.getCommissionShareProducts(),
    ]).then(([c, r, p]) => {
      setRecords(c.data.records)
      setTotal(c.data.total)
      setTotalEarned(c.data.totalEarned)
      setReferralCode(r.data.referralCode)
      setProducts(p.data || [])
    }).catch(console.error).finally(() => setLoading(false))
  }, [page, limit])

  const copyCode = () => {
    navigator.clipboard.writeText(referralCode).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000) })
  }

  const shareLink = `http://121.40.156.39?ref=${referralCode}`

  const createProductShare = async () => {
    if (!shareProductId) return
    const res = await staffAPI.createCommissionProductShare(shareProductId)
    setProductSharePath(res.data.path)
    await navigator.clipboard.writeText(res.data.path)
    alert('产品小程序路径已生成并复制，可用于生成小程序卡片：\n' + res.data.path)
  }

  const detailRows = (overview?.personalDetails || []).filter(row => detailFilter === 'all' || row[detailFilter] > 0)
  const detailStart = (detailPage - 1) * DETAIL_PAGE_SIZE
  const pageRows = detailRows.slice(detailStart, detailStart + DETAIL_PAGE_SIZE)
  const money = cents => '¥' + (cents / 100).toFixed(2)
  if (loading) return <div className="page-loading">加载中...</div>

  return (
    <div className="page">
      <div className="page-header">
        <h1 className="page-title">分佣中心</h1>
      </div>

      <div className="card commission-report">
        <div className="card-header"><div className="card-title">我的业务业绩</div>
          <div className="commission-month">
            <select aria-label="统计周期" value={mode} onChange={event => changeMode(event.target.value)}>
              <option value="month">按月份</option><option value="range">自定义日期</option>
            </select>
            {mode === 'month' ? <input aria-label="查看月份" type="month" value={month} onChange={event => setMonth(event.target.value)} />
              : <><label>从 <input aria-label="开始日期" type="date" value={startDate} onChange={event => setStartDate(event.target.value)} /></label>
                <label>至 <input aria-label="结束日期" type="date" min={startDate} value={endDate} onChange={event => setEndDate(event.target.value)} /></label></>}
          </div>
        </div>
        <div className="card-body">
          {overviewError && <p role="alert">{overviewError}</p>}
          {overview && <>
            <div className="commission-personal">
              <section><h2>我的服务业绩</h2><strong>¥{(overview.self.serviceCents / 100).toFixed(2)}</strong>
                <p>已完成服务的归属金额，含线下收费分摊。</p>
                <small>其中线下收费分摊 ¥{((overview.self.offlineServiceCents || 0) / 100).toFixed(2)}</small>
              </section>
              <section><h2>我的推广成交额</h2><strong>¥{(overview.self.promotionCents / 100).toFixed(2)}</strong>
                <p>本人推广的商城订单净实收，加上归属本人的线下实收。</p>
              </section>
            </div>
            <p className="commission-personal-note">商城订单按付款日期统计，线下收费按到账日期统计。本人推广并提供服务时，同一笔订单可分别计入两项。</p>
            <div className="commission-detail-head"><h2>逐笔业绩明细</h2>
              <select aria-label="筛选业绩明细" value={detailFilter} onChange={e => { setDetailPage(1); setDetailFilter(e.target.value) }}>
                <option value="all">全部明细</option><option value="service">服务业绩</option><option value="promotion">推广成交</option>
              </select><span>{detailRows.length} 笔</span></div>
            <div className="commission-detail-scroll" tabIndex={0}><table className="commission-detail" aria-label="逐笔业绩明细"><thead><tr>
              {['支付／到账时间','客户','服务／产品','净实收','推广人','服务归属人','我的服务业绩','我的推广成交额'].map(label => <th scope="col" key={label}>{label}</th>)}
            </tr></thead><tbody>{pageRows.map(row => <tr key={row.id}>
              <td>{row.source === '线下收费' ? row.paidAt : new Date(row.paidAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}</td>
              <td>{row.customer}</td><td>{row.item || '项目未记录'}<small>{[row.source, row.method, row.reference].filter(Boolean).join(' · ')}</small></td>
              <td>{money(row.netCents)}</td><td>{row.promoter}</td><td>{row.performers}</td>
              <td>{row.service ? money(row.service) : '—'}</td><td>{row.promotion ? money(row.promotion) : '—'}</td>
            </tr>)}
              {detailRows.length === 0 && <tr><td colSpan={8} className="commission-detail-empty">当前周期及筛选条件下暂无明细</td></tr>}
            </tbody><tfoot><tr><th scope="row" colSpan={3}>筛选结果合计 · {detailRows.length} 笔</th>
              <td>{money(detailRows.reduce((sum, row) => sum + row.netCents, 0))}</td><td colSpan={2}></td>
              <td>{money(detailRows.reduce((sum, row) => sum + row.service, 0))}</td>
              <td>{money(detailRows.reduce((sum, row) => sum + row.promotion, 0))}</td>
            </tr></tfoot></table></div>
            <Pagination compact page={detailPage} totalPages={Math.ceil(detailRows.length / DETAIL_PAGE_SIZE)} onChange={setDetailPage} />
            {overview.role === 'member' && <p>所属团队负责人：{overview.leader?.name || '—'}</p>}
            {overview.role === 'leader' && <details><summary>团队业务与负责人收益（{overview.team.memberCount} 位成员）</summary>
            <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', marginTop: 12 }}>
              <div>成员推广业务量 <strong>¥{(overview.team.promotionCents / 100).toFixed(2)}</strong></div>
              <div>成员服务业务量 <strong>¥{(overview.team.serviceCents / 100).toFixed(2)}</strong></div>
              <div>负责人收益应计／已发 <strong>¥{(overview.leaderEarnings.accruedCents / 100).toFixed(2)}／¥{(overview.leaderEarnings.paidCents / 100).toFixed(2)}</strong></div>
            </div>
            {overview.members.length > 0 && <div style={{ marginTop: 16 }}><strong>团队成员</strong>
              {overview.members.map(item => <p key={`${item.personType}:${item.personId}`}>{item.name}（{item.personType === 'staff' ? '员工' : '市场'}） · 推广 ¥{(item.promotionCents / 100).toFixed(2)} · 服务 ¥{(item.serviceCents / 100).toFixed(2)}</p>)}
            </div>}
            </details>}
          </>}
        </div>
      </div>

      <div className="card" style={{ marginBottom: 24 }}>
        <div className="card-header"><div className="card-title">📤 分享具体服务产品</div></div>
        <div className="card-body">
          <div style={{ display:'flex', gap:10, alignItems:'center' }}>
            <select className="form-input" value={shareProductId} onChange={e=>setShareProductId(e.target.value)} style={{maxWidth:420}}>
              <option value="">选择要分享的产品</option>
              {products.map(p=><option key={p._id} value={p._id}>{p.name}</option>)}
            </select>
            <button className="btn btn-primary" disabled={!shareProductId} onClick={createProductShare}>生成专属分享路径</button>
          </div>
          {productSharePath && <div style={{marginTop:10,fontSize:12,color:'#4A6558',wordBreak:'break-all'}}>{productSharePath}</div>}
          <p style={{fontSize:12,color:'#8AA89C'}}>客户通过此产品路径下单后，订单自动归属当前销售，按产品营收分配规则结算。</p>
        </div>
      </div>

      {/* 统计卡片 */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 16, marginBottom: 24 }}>
        <div className="card" style={{ padding: 20, textAlign: 'center' }}>
          <div style={{ fontSize: 28, fontWeight: 800, color: '#1E6B50' }}>¥{totalEarned.toFixed(2)}</div>
          <div style={{ fontSize: 13, color: '#8AA89C', marginTop: 4 }}>累计佣金（已结算）</div>
        </div>
        <div className="card" style={{ padding: 20, textAlign: 'center' }}>
          <div style={{ fontSize: 28, fontWeight: 800, color: '#D97706' }}>
            ¥{records.filter(r => r.status === 'pending').reduce((s, r) => s + r.commissionAmount, 0).toFixed(2)}
          </div>
          <div style={{ fontSize: 13, color: '#8AA89C', marginTop: 4 }}>待结算佣金</div>
        </div>
        <div className="card" style={{ padding: 20, textAlign: 'center' }}>
          <div style={{ fontSize: 28, fontWeight: 800, color: '#4A6558' }}>{total}</div>
          <div style={{ fontSize: 13, color: '#8AA89C', marginTop: 4 }}>推荐订单总数</div>
        </div>
      </div>

      {/* 推荐码 */}
      <div className="card" style={{ marginBottom: 24 }}>
        <div className="card-header"><div className="card-title">💰 我的推荐码</div></div>
        <div className="card-body">
          <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
            <div style={{ background: '#f0f4f8', borderRadius: 12, padding: '16px 24px', textAlign: 'center' }}>
              <div style={{ fontSize: 32, fontWeight: 800, letterSpacing: 4, color: '#1E6B50', fontFamily: 'monospace' }}>{referralCode}</div>
              <div style={{ fontSize: 12, color: '#8AA89C', marginTop: 4 }}>专属推荐码</div>
            </div>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 13, color: '#4A6558', marginBottom: 12 }}>
                客户通过本次推广入口支付后生成预估佣金；实际服务启动且支付满7天后进入审核。退款处理中暂停，取消或全额退款撤销。
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button className="btn btn-primary btn-sm" onClick={copyCode}>
                  {copied ? '✓ 已复制' : '📋 复制推荐码'}
                </button>
                <button className="btn btn-secondary btn-sm" onClick={() => {
                  navigator.clipboard.writeText(shareLink)
                  alert('分享链接已复制：\n' + shareLink)
                }}>
                  🔗 复制分享链接
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 分佣记录 */}
      <div className="card">
        <div className="card-header"><div className="card-title">分佣记录</div></div>
        {records.length === 0 ? (
          <div style={{ padding: 40, textAlign: 'center', color: '#aaa' }}>暂无分佣记录</div>
        ) : (
          <table className="table">
            <thead><tr><th>产品</th><th>客户</th><th>订单金额</th><th>分佣比例</th><th>分佣金额</th><th>状态</th><th>时间</th></tr></thead>
            <tbody>
              {records.map(r => (
                <tr key={r._id}>
                  <td>
                    <div style={{ fontWeight: 500 }}>{r.productName || '-'}</div>
                    <div style={{ fontSize: 11, color: '#aaa' }}>{r.productType}</div>
                  </td>
                  <td>{r.patientId?.name || '-'} <div style={{ fontSize: 11, color: '#aaa' }}>{r.patientId?.phone}</div></td>
                  <td style={{ fontWeight: 600 }}>¥{r.orderAmount?.toFixed(2)}</td>
                  <td style={{ color: '#4A6558' }}>{(r.commissionRate * 100).toFixed(0)}%</td>
                  <td style={{ fontWeight: 700, color: '#1E6B50' }}>¥{r.commissionAmount?.toFixed(2)}</td>
                  <td><span style={{ color: STATUS_COLOR[r.status], fontWeight: 500, fontSize: 13 }}>{STATUS_LABEL[r.status]}</span>{r.eligibilityReason && <div style={{ fontSize: 11 }}>{r.eligibilityReason}</div>}{r.eligibleAt && <div style={{ fontSize: 11 }}>支付满7天：{new Date(r.eligibleAt).toLocaleString('zh-CN')}</div>}</td>
                  <td style={{ fontSize: 12, color: '#aaa' }}>{new Date(r.createdAt).toLocaleDateString('zh-CN')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <Pagination page={page} totalPages={Math.ceil(total / limit)} onChange={setPage}
        pageSize={limit} onPageSizeChange={size => { setLimit(size); setPage(1) }} />
    </div>
  )
}
