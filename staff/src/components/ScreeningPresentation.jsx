import React, { useEffect, useRef, useState } from 'react'

export default function ScreeningPresentation({ title, records }) {
  const dialog = useRef(null)
  const ownsFullscreen = useRef(false)
  const [open, setOpen] = useState(false)
  const [size, setSize] = useState(32)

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
    setOpen(true)
    dialog.current.showModal()
  }

  return <>
    <button type="button" className="btn btn-secondary btn-sm" onClick={present}>全屏讲解</button>
    <dialog ref={dialog} aria-label={title + '全屏讲解'} onClose={() => { setOpen(false); releaseFullscreen() }}
      style={{ inset: 0, width: '100%', height: '100%', maxWidth: '100%', maxHeight: '100%', boxSizing: 'border-box', margin: 0, padding: 0, border: 0, overscrollBehavior: 'contain', color: '#18392d', background: '#fff', fontWeight: 400 }}>
      {open && <>
        <header style={{ position: 'sticky', top: 0, background: '#f4f8f5', padding: '10px 3vw', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <strong style={{ marginRight: 'auto', fontSize: 22 }}>{title}</strong>
          <button type="button" className="btn btn-secondary" disabled={size <= 24} onClick={() => setSize(size - 4)}>字号－</button>
          <button type="button" className="btn btn-secondary" disabled={size >= 64} onClick={() => setSize(size + 4)}>字号＋</button>
          <button type="button" className="btn btn-secondary" onClick={() => dialog.current.close()}>退出讲解</button>
        </header>
        <div style={{ maxWidth: '48em', margin: 'auto', padding: '0 4vw 4vh', fontSize: size, lineHeight: 1.55, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {records.map(record => <article key={record._id} style={{ padding: '0.65em 0', borderBottom: '1px solid #ccdcd3' }}>
            <strong>{[record.checkDate || '日期待核对', record.hospital].filter(Boolean).join(' · ')}</strong>
            {[...new Set([record.note, ...Object.values(record.examMainConclusions || {}), record.examConclusion, record.examDescription].filter(Boolean))].map(line => <div key={line}>{line}</div>)}
            {(record.reportItems || []).map((item, index) => <div key={item.itemId || index} style={{ marginTop: '0.35em' }}>
              <b>{item.name}</b>
              {[...new Set([item.conclusion, item.diagnosis, item.findings, [item.value, item.unit].filter(v => v != null && v !== '').join(' ')].filter(Boolean))].map(line => <div key={line}>{line}</div>)}
              {item.referenceRange && <div>参考范围：{item.referenceRange}</div>}
            </div>)}
          </article>)}
        </div>
      </>}
    </dialog>
  </>
}
