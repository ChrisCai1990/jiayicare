import React, { useEffect, useRef, useState } from 'react'
import { API_ORIGIN, staffAPI } from '../api'
import { isPdfReportFile } from '../utils/reportFileType'

export function PdfPages({ src, onError }) {
  const canvas = useRef(null)
  const [doc, setDoc] = useState(null)
  const [page, setPage] = useState(1)
  useEffect(() => {
    let active = true, task
    async function open() {
      const pdf = await import('pdfjs-dist/build/pdf.mjs')
      if (!active) return
      pdf.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString()
      task = pdf.getDocument({ url:src, isEvalSupported:false })
      const loaded = await task.promise
      if (active) setDoc(loaded)
    }
    open().catch(() => { if (active) onError() })
    return () => { active = false; task?.destroy() }
  }, [src])
  useEffect(() => {
    if (!doc) return
    let active = true, render
    doc.getPage(page).then(item => {
      if (!active) return
      const base = item.getViewport({ scale:1 })
      const viewport = item.getViewport({ scale:Math.min(2, 1800 / Math.max(base.width, base.height)) })
      canvas.current.width = viewport.width
      canvas.current.height = viewport.height
      render = item.render({ canvasContext:canvas.current.getContext('2d'), viewport })
      return render.promise
    }).catch(() => { if (active) onError() })
    return () => { active = false; render?.cancel() }
  }, [doc, page])
  return <>{doc ? <nav aria-label="PDF 翻页"><button disabled={page === 1} onClick={() => setPage(page - 1)}>上一页</button> 第 {page} / {doc.numPages} 页 <button disabled={page === doc.numPages} onClick={() => setPage(page + 1)}>下一页</button></nav> : <p>正在读取 PDF…</p>}<canvas ref={canvas} aria-label={`PDF 第 ${page} 页`} /></>
}

function OriginalDialog({ caseId, report, index, close }) {
  const dialog = useRef(null)
  const [file, setFile] = useState(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => { dialog.current.showModal() }, [])
  useEffect(() => {
    let active = true
    setFile(null); setError('')
    staffAPI.expertConsultationMaterials(caseId).then(result => {
      const current = result.data?.find(item => item.shared && item._id === report._id)
      const original = current?.files?.[index]
      if (!original) throw new Error('这份原件已不在本次共享资料中')
      const url = current.previewUrls?.[index] || original
      const pdf = isPdfReportFile({}, original) || (!/\.(png|jpe?g|webp|gif|bmp)(?:$|[?#])/i.test(original) && isPdfReportFile(current, original))
      if (active) setFile({ src:url.startsWith('/') ? API_ORIGIN + url : url, pdf })
    }).catch(err => { if (active) setError(err.message || '读取原件失败') })
    return () => { active = false }
  }, [caseId, report._id, index, attempt])
  const failed = () => setError('原件暂时无法显示，请刷新预览重试。')
  const title = `${report.title || '报告'} · 原件 ${index + 1}`
  return <dialog className="consultation-original" ref={dialog} aria-label={title} onClose={close}>
    <header><strong>{title}</strong><button type="button" className="btn btn-secondary btn-sm" onClick={() => dialog.current.close()}>关闭</button></header>
    <div className="consultation-original-body">{error ? <p role="alert">{error} <button onClick={() => setAttempt(value => value + 1)}>刷新预览</button></p>
      : !file ? <p>正在读取原件…</p> : file.pdf ? <PdfPages src={file.src} onError={failed} />
      : <img src={file.src} alt={title} onError={failed} />}</div>
  </dialog>
}

export default function ConsultationOriginals({ caseId, report }) {
  const [index, setIndex] = useState(null)
  return <>{report.files?.map((_, i) => <button className="btn btn-secondary btn-sm" type="button" key={i} onClick={() => setIndex(i)}>查看原件{report.files.length > 1 ? i + 1 : ''}</button>)}
    {index !== null && <OriginalDialog caseId={caseId} report={report} index={index} close={() => setIndex(null)} />}</>
}
