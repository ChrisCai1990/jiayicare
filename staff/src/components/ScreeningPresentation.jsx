import './ScreeningPresentation.css'
import React, { useEffect, useRef, useState } from 'react'

const undated = '日期待核对'

function yearOf(record) {
  return String(record.checkDate || '').trim().match(/^((?:19|20)\d{2})(?=$|[-/.年\sT])/)?.[1] || undated
}

function PresentationRecord({ record }) {
  const items = record.reportItems || []
  const summaries = [...new Set([record.note, ...Object.values(record.examMainConclusions || {}), record.examConclusion].filter(Boolean))]
  const details = items.map(item => ({
    name: item.name, status: item.status,
    lines: [...new Set([item.conclusion, item.diagnosis, item.findings,
      [item.value, item.unit].filter(v => v != null && v !== '').join(' '),
      item.referenceRange && '参考范围：' + item.referenceRange].filter(Boolean))],
  }))
  const abnormal = details.filter(item => item.status === 'abnormal')
  const other = details.filter(item => item.status !== 'abnormal')
  const hasDetails = record.examDescription || other.some(item => item.name || item.lines.length)
  const detailContent = <>
    {record.examDescription && <p>{record.examDescription}</p>}
    {other.map((item, index) => <div key={index}><b>{item.name}</b>{item.lines.map(line => <p key={line}>{line}</p>)}</div>)}
  </>
  return <article className="screening-slide-record">
    <div><b>{record.checkDate || undated}</b>{record.hospital && <small>{record.hospital}</small>}</div>
    <div>{summaries.map(line => <p key={line}>{line}</p>)}
      {abnormal.map((item, index) => <div key={index} className="screening-result-abnormal">
        <strong>异常 · {item.name}</strong>{item.lines.map(line => <p key={line}>{line}</p>)}
      </div>)}
      {hasDetails && (summaries.length ? <details><summary>查看检查明细</summary>{detailContent}</details> : detailContent)}
      {!abnormal.length && !hasDetails && !summaries.length && <p>未记录检查结论</p>}
    </div>
  </article>
}

export default function ScreeningPresentation({ categories, tree, sortRecords, activeCategory, activeSubcategory }) {
  const [page, setPage] = useState(0)
  const [hiddenYears, setHiddenYears] = useState([])
  const dialog = useRef(null)
  const ownsFullscreen = useRef(false)
  const [open, setOpen] = useState(false)
  const [size, setSize] = useState(28)
  const pages = categories.flatMap(({ key, label, node }) => {
    const subs = tree[key]
    const names = new Set([...(node?.children || []).map(child => child.label), ...Object.keys(subs)])
    return [...names].filter(sub => subs[sub]).flatMap(sub => Object.entries(subs[sub]).map(([name, records]) =>
      ({ category: key, label, sub, name, records })))
  })
  const current = pages[Math.min(page, pages.length - 1)]
  const records = open && current ? sortRecords(current.records) : []
  const years = [...new Set(records.map(yearOf))].sort()

  function go(next) {
    setPage(next)
    setHiddenYears([])
    dialog.current?.scrollTo(0, 0)
  }
  function releaseFullscreen() {
    if (ownsFullscreen.current && document.fullscreenElement === document.documentElement) {
      document.exitFullscreen().catch(() => {})
    }
    ownsFullscreen.current = false
  }

  useEffect(() => {
    function fullscreenChanged() {
      if (ownsFullscreen.current && !document.fullscreenElement) dialog.current?.close()
    }
    document.addEventListener('fullscreenchange', fullscreenChanged)
    return () => {
      document.removeEventListener('fullscreenchange', fullscreenChanged)
      releaseFullscreen()
    }
  }, [])

  async function present() {
    if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
      try {
        await document.documentElement.requestFullscreen()
        ownsFullscreen.current = true
      } catch { /* Window-sized presentation remains available. */ }
    }
    if (!dialog.current) { releaseFullscreen(); return }
    let first = pages.findIndex(item => item.category === activeCategory && item.sub === activeSubcategory)
    if (first < 0) first = pages.findIndex(item => item.category === activeCategory)
    setPage(Math.max(0, first))
    setHiddenYears([])
    setOpen(true)
    dialog.current.showModal()
  }

  return <>
    <button type="button" className="btn btn-secondary btn-sm" onClick={present}>全屏讲解 · 历年对比</button>

    <dialog ref={dialog} className="screening-slide" aria-label="专项筛查分页讲解" onClose={() => { setOpen(false); releaseFullscreen() }}>
      {open && current && <>
        <header>
          <span>{current.label} / {current.sub}</span>
          <nav aria-label="讲解翻页">
            <button type="button" disabled={page <= 0} onClick={() => go(page - 1)}>上一页</button>
            <span>{page + 1} / {pages.length}</span>
            <button type="button" disabled={page >= pages.length - 1} onClick={() => go(page + 1)}>下一页</button>
          </nav>
          <div>
            <button type="button" disabled={size <= 20} onClick={() => setSize(size - 4)}>字号－</button>
            <button type="button" disabled={size >= 52} onClick={() => setSize(size + 4)}>字号＋</button>
            <button type="button" onClick={() => dialog.current.close()}>退出讲解</button>
          </div>
        </header>
        <section key={page} className="screening-slide-body" style={{ fontSize: size }}>
          <h2>{current.name}</h2>
          {years.length > 1 && <div className="screening-slide-years" aria-label="显示年份">{years.map(year =>
            <label key={year}><input type="checkbox" checked={!hiddenYears.includes(year)}
              disabled={!hiddenYears.includes(year) && hiddenYears.length === years.length - 1}
              onChange={() => setHiddenYears(prev => prev.includes(year) ? prev.filter(y => y !== year) : [...prev, year])} /> {year}</label>)}</div>}
          <div className="screening-year-columns" aria-label="按年份左右对比" tabIndex={0}>
            {years.filter(year => !hiddenYears.includes(year)).map(year => <section key={year} className="screening-year-column">
              <h3>{year === undated ? year : year + '年'}</h3>
              {records.filter(record => yearOf(record) === year).map(record => <PresentationRecord key={record._id} record={record} />)}
            </section>)}
          </div>
        </section>
      </>}
    </dialog>
  </>
}