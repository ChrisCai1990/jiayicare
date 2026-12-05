import React, { useEffect, useRef, useState } from 'react'
import { staffAPI } from '../api'
import { PdfPages } from './ConsultationOriginals'

const types = ['application/pdf','image/jpeg','image/png','image/webp','image/gif']
const uploaded = new WeakMap()
export async function saveAttachments(caseId, items = []) {
  const saved = []
  for (const item of items) {
    if (item.key) { saved.push({key:item.key,name:item.name}); continue }
    if (uploaded.get(item.file)?.caseId !== caseId) {
      const result = await staffAPI.uploadConsultationAttachment(caseId,item.file)
      uploaded.set(item.file,{caseId,key:result.data.key})
    }
    saved.push({name:item.name,key:uploaded.get(item.file).key})
  }
  return saved
}
function Preview({ item, close }) {
  const ref = useRef(null)
  const [src,setSrc] = useState('')
  const [error,setError] = useState('')
  useEffect(() => { ref.current.showModal() }, [])
  useEffect(() => {
    let active = true, url
    Promise.resolve(item.file || staffAPI.consultationAttachmentBlob(item.key)).then(blob => {
      if (active) { url = URL.createObjectURL(blob); setSrc(url) }
    }).catch(e => { if (active) setError(e.message) })
    return () => { active = false; if (url) URL.revokeObjectURL(url) }
  }, [item])
  const pdf = item.file ? item.file.type === 'application/pdf' || /\.pdf$/i.test(item.name) : item.key.endsWith('.pdf')
  return <dialog ref={ref} className="consultation-original" onClose={close} aria-label={item.name}><header><b>{item.name}</b>
    <button type="button" className="btn btn-secondary" onClick={() => ref.current.close()}>关闭</button></header>
    <div className="consultation-original-body">{error ? <p role="alert">{error}</p> : !src ? '正在读取附件…' : pdf
      ? <PdfPages src={src} onError={() => setError('无法显示此 PDF')} /> : <img src={src} alt={item.name} onError={() => setError('无法显示此图片')} />}</div></dialog>
}
export default function ConsultationAttachments({ items = [], onChange, disabled = false }) {
  const [open,setOpen] = useState(null)
  const [error,setError] = useState('')
  function add(files, pasted = false) {
    const list = Array.from(files)
    if (!list.length) return
    if (list.length + items.length > 10) { setError('每次最多添加10个附件'); return }
    if (list.some(f => !types.includes(f.type) || !f.size || f.size > 10*1024*1024)) { setError('请选择10 MB以内的 PDF、PNG、JPEG、GIF 或 WebP 文件'); return }
    onChange([...items, ...list.map((file,i) => ({file,name:pasted ? `截图-${items.length+i+1}.${file.type.split('/')[1]}` : file.name.slice(0,200)}))])
    setError('')
  }
  if (!onChange && !items.length) return null
  return <div className="consultation-attachments">
    {onChange && <fieldset disabled={disabled}><legend>添加附件</legend>
      <div tabIndex={0} role="group" aria-label="粘贴截图" className="consultation-paste" onPaste={e => {
        if (disabled) return
        const images = Array.from(e.clipboardData.items).filter(item => item.kind === 'file' && item.type.startsWith('image/')).map(item => item.getAsFile()).filter(Boolean)
        if (images.length) { e.preventDefault(); add(images,true) }
      }}>点这里，按 Ctrl+V 或 ⌘V 粘贴截图</div>
      <label>选择 PDF 或图片 <input type="file" multiple accept={types.join(',')} onChange={e => { add(e.target.files); e.target.value='' }} /></label>
      <small>每个文件最多 10 MB，最多 10 个。</small>
    </fieldset>}
    {error && <p role="alert">{error}</p>}
    {items.map((item,i) => <div key={item.key || i}><button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpen(item)}>查看 · {item.name}</button>
      {onChange && <button type="button" disabled={disabled} className="btn btn-secondary btn-sm" onClick={() => onChange(items.filter((_,j) => i !== j))}>移除</button>}</div>)}
    {open && <Preview item={open} close={() => setOpen(null)} />}
  </div>
}
