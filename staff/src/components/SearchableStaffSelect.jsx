import React, { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

const roleNames = { specialist: '专科专家', familyDoctor: '健康顾问', healthManager: '健管专员', healthPlanner: '健康规划师',
  nutritionist: '营养师', rehabSpecialist: '运动复健师', psychologist: '心理咨询师', tcmDoctor: '中医师', medicalAssistant: '就医专员',
  finance: '财务', superadmin: '管理员', manager: '管理员' }

export const personLabel = person => [person.name, roleNames[person.role] || person.role].filter(Boolean).join(' · ')

export default function SearchableStaffSelect({ people = [], value = '', onChange, excludeId, label = '选择人员', required = false, getLabel = personLabel, placeholder = '输入姓名或岗位，选择人员', emptyMessage = '未找到匹配人员', disabled = false, inputId }) {
  const rootRef = useRef(null)
  const inputRef = useRef(null)
  const listRef = useRef(null)
  const listId = useId()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [popup, setPopup] = useState(null)
  const candidates = people.filter(person => String(person._id) !== String(excludeId || ''))
  const selected = candidates.find(person => String(person._id) === String(value))
  const keyword = query.trim().toLocaleLowerCase()
  const matches = candidates.filter(person => !keyword || getLabel(person).toLocaleLowerCase().includes(keyword))

  useEffect(() => {
    const closeOutside = event => {
      if (rootRef.current && !rootRef.current.contains(event.target) && !listRef.current?.contains(event.target)) { setOpen(false); setQuery('') }
    }
    document.addEventListener('mousedown', closeOutside)
    return () => document.removeEventListener('mousedown', closeOutside)
  }, [])

  useEffect(() => {
    if (!open) { setPopup(null); return }
    const position = () => {
      const rect = inputRef.current?.getBoundingClientRect()
      if (!rect) return
      const below = window.innerHeight - rect.bottom - 8
      const above = rect.top - 8
      const flip = below < 180 && above > below
      const maxHeight = Math.min(260, Math.max(80, flip ? above : below))
      setPopup({ left: rect.left, top: flip ? rect.top - maxHeight - 4 : rect.bottom + 4, width: rect.width, maxHeight })
    }
    position()
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    return () => { window.removeEventListener('resize', position); window.removeEventListener('scroll', position, true) }
  }, [open])

  function choose(person) {
    onChange(String(person._id))
    setOpen(false)
    setQuery('')
    setActive(0)
  }

  function handleKeyDown(event) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (event.key === 'Escape') { event.stopPropagation(); setOpen(false); setQuery(''); return }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setOpen(true)
      setActive(index => Math.max(0, Math.min(matches.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1))))
    }
    if (event.key === 'Enter' && open) {
      event.preventDefault()
      if (matches[active]) choose(matches[active])
    }
  }

  return <div ref={rootRef} style={{ minWidth: 0, position: 'relative' }}>
    <label style={{ display: 'block' }}>{label}
      <input ref={inputRef} id={inputId} disabled={disabled} className="form-input" type="text" role="combobox" autoComplete="off" required={required}
        aria-label={label} aria-autocomplete="list" aria-expanded={open} aria-controls={open ? listId : undefined}
        value={open ? query : selected ? getLabel(selected) : ''}
        onFocus={() => { setQuery(''); setOpen(true); setActive(0) }}
        onChange={event => { setQuery(event.target.value); setOpen(true); setActive(0); if (value) onChange('') }}
        onKeyDown={handleKeyDown} placeholder={placeholder}
        style={{ display: 'block', width: '100%', marginTop: 8 }} />
    </label>
    {open && popup && createPortal(<div ref={listRef} id={listId} role="listbox" style={{ position: 'fixed', zIndex: 99999, ...popup,
      overflowY: 'auto', background: '#fff', border: '1px solid #DCE8E1', borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,.12)' }}>
      {matches.length ? matches.map((person, index) => <button key={person._id} type="button" role="option"
        disabled={disabled} aria-selected={String(person._id) === String(value)} onMouseDown={event => event.preventDefault()} onClick={() => choose(person)}
        style={{ display: 'block', width: '100%', padding: '10px 12px', textAlign: 'left', border: 0,
          background: index === active ? '#E8F5EF' : '#fff', cursor: 'pointer', color: '#183C2B' }}>{getLabel(person)}</button>)
        : <div style={{ padding: '12px', color: '#60776C' }}>{emptyMessage}</div>}
    </div>, document.body)}
  </div>
}
