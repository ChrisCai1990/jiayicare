import React, { useEffect, useRef, useState } from 'react'

const undated = '日期待核对'

function PresentationRecord({ record }) {
  return <article style={{ padding: '0.65em 0', borderBottom: '1px solid #ccdcd3' }}>
            <strong>{[record.checkDate || '日期待核对', record.hospital].filter(Boolean).join(' · ')}</strong>
            {[...new Set([record.note, ...Object.values(record.examMainConclusions || {}), record.examConclusion, record.examDescription].filter(Boolean))].map(line => <div key={line}>{line}</div>)}
            {(record.reportItems || []).map((item, index) => <div key={index} style={{ marginTop: '0.35em' }}>
              <b>{item.name}</b>
              {[...new Set([item.conclusion, item.diagnosis, item.findings, [item.value, item.unit].filter(v => v != null && v !== '').join(' ')].filter(Boolean))].map(line => <div key={line}>{line}</div>)}
              {item.referenceRange && <div>参考范围：{item.referenceRange}</div>}
            </div>)}
          </article>
}

export default function ScreeningPresentation({ categories, tree, sortRecords }) {
  const title = '专项筛查 · 历年对比'
  const [category, setCategory] = useState('')
  const [hiddenYears, setHiddenYears] = useState([])
  const dialog = useRef(null)
  const ownsFullscreen = useRef(false)
  const [open, setOpen] = useState(false)
  const [size, setSize] = useState(32)

  const groups = open ? categories.flatMap(({ key, label }) =>
    Object.entries(tree[key]).flatMap(([sub, projects]) => Object.entries(projects).map(([name, records]) => {
      const byYear = {}
      for (const record of sortRecords(records)) {
        const year = String(record.checkDate || '').trim().match(/^((?:19|20)\d{2})(?=$|[-/.年\sT])/)?.[1] || undated
        if (!byYear[year]) byYear[year] = []
        byYear[year].push(record)
      }
      return { key: JSON.stringify([key, sub, name]), category: key, path: label + ' / ' + sub, title: name, byYear }
    }))
  ) : []
  const years = [...new Set(groups.flatMap(group => Object.keys(group.byYear)))].sort()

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
    setCategory('')
    setHiddenYears([])
    setOpen(true)
    dialog.current.showModal()
  }

  return <>
    <button type="button" className="btn btn-secondary btn-sm" onClick={present}>全屏讲解 · 历年对比</button>
    <dialog ref={dialog} aria-label={title + '全屏讲解'} onClose={() => { setOpen(false); releaseFullscreen() }}
      style={{ inset: 0, width: '100%', height: '100%', maxWidth: '100%', maxHeight: '100%', boxSizing: 'border-box', margin: 0, padding: 0, border: 0, overscrollBehavior: 'contain', color: '#18392d', background: '#fff', fontWeight: 400 }}>
      {open && <>
        <header style={{ position: 'sticky', top: 0, background: '#f4f8f5', padding: '10px 3vw', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <strong style={{ marginRight: 'auto', fontSize: 22 }}>{title}</strong>
          <button type="button" className="btn btn-secondary" disabled={size <= 24} onClick={() => setSize(size - 4)}>字号－</button>
          <button type="button" className="btn btn-secondary" disabled={size >= 64} onClick={() => setSize(size + 4)}>字号＋</button>
          <button type="button" className="btn btn-secondary" onClick={() => dialog.current.close()}>退出讲解</button>
                  <div style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 16 }}>
            <select aria-label="筛查分类" value={category} onChange={event => setCategory(event.target.value)}>
              <option value="">全部筛查分类</option>
              {categories.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
            </select>
            {years.map(year => <label key={year}><input type="checkbox" checked={!hiddenYears.includes(year)}
              disabled={!hiddenYears.includes(year) && years.filter(y => !hiddenYears.includes(y)).length === 1}
              onChange={() => setHiddenYears(prev => prev.includes(year) ? prev.filter(y => y !== year) : [...prev, year])} /> {year}</label>)}
          </div>
        </header>
        <div style={{ maxWidth: '48em', margin: 'auto', padding: '0 4vw 4vh', fontSize: size, lineHeight: 1.55, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {groups.filter(group => category === '' || group.category === category).map(group => <section key={group.key} style={{ marginTop: '1em' }}>
            <div style={{ fontSize: '0.65em', color: '#486b5e' }}>{group.path}</div>
            <h2 style={{ fontSize: '1.1em', margin: '0 0 0.3em' }}>{group.title}</h2>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 14em), 1fr))', gap: '0.5em' }}>
              {years.filter(year => !hiddenYears.includes(year)).map(year => <section key={year} style={{ minWidth: 0, borderTop: '3px solid #347b62', padding: '0.35em', background: '#f7faf8' }}>
                <strong>{year === undated ? year : year + '年'}</strong>
                {group.byYear[year]?.map(record => <PresentationRecord key={record._id} record={record} />) || <div style={{ color: '#586a62' }}>无对应记录</div>}
              </section>)}
            </div>
          </section>)}
        </div>
      </>}
    </dialog>
  </>
}
