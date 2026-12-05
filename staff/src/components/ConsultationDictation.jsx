import React, { useEffect, useRef, useState } from 'react'
import { staffAPI } from '../api'
import { browserRecorder } from './groupRecorder'

export default function ConsultationDictation({ patientId, caseId, fields, disabled }) {
  const [phase, setPhase] = useState('')
  const [draft, setDraft] = useState('')
  const [target, setTarget] = useState('')
  const [error, setError] = useState('')
  const session = useRef(null)
  useEffect(() => () => {
    const current = session.current
    session.current = null
    current?.recorder?.stop(true).catch(() => {})
  }, [patientId, caseId])
  const field = fields.find(item => item[0] === target) || fields[0]
  async function start(cloud = false) {
    if (session.current || !patientId) return
    const current = {}
    session.current = current
    setError('')
    setPhase('starting')
    try {
      if (!cloud) {
        const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition
        const local = Recognition && new Recognition()
        if (!local || !('processLocally' in local)) {
          session.current = null; setPhase('cloudChoice'); return
        }
        local.processLocally = true
        local.lang = 'zh-CN'
        local.continuous = true
        let transcript = ''
        let timer
        local.onresult = event => {
          transcript = Array.from(event.results).map(result => result[0].transcript).join('')
        }
        local.onstart = () => {
          if (session.current !== current) return
          setPhase('localRecording')
          timer = setTimeout(() => local.stop(), 60000)
        }
        local.onend = () => {
          clearTimeout(timer)
          if (session.current !== current) return
          session.current = null
          setPhase('')
          if (transcript.trim()) setDraft(transcript.trim())
          else setError('未识别到文字，请重新口述。')
        }
        local.onerror = event => {
          clearTimeout(timer)
          if (session.current !== current) return
          session.current = null
          if (event.error === 'not-allowed' || event.error === 'audio-capture') {
            setPhase(''); setError('请检查手机麦克风权限，再点开始口述。')
          } else if (event.error === 'no-speech') {
            setPhase(''); setError('未识别到语音，请重新口述。')
          } else { setPhase('cloudChoice') }
        }
        current.recorder = { async stop(cancel) { clearTimeout(timer); if (cancel) local.abort(); else local.stop() } }
        try { local.start() } catch { session.current = null; setPhase('cloudChoice') }
        return
      }
      current.recorder = await browserRecorder(async audio => {
        if (session.current !== current) return
        setPhase('recognizing')
        try {
          const result = await staffAPI.consultationDictation(patientId, caseId, audio)
          if (session.current === current) setDraft(result.data.text)
        } catch (e) {
          if (session.current === current) setError(e.message === '客户尚未授权语音转文字' ? '请客户在小程序「我的 → AI与语音授权 → 语音转写与朗读」开启授权后重新口述。' : e.message)
        } finally {
          if (session.current === current) { session.current = null; setPhase('') }
        }
      })
      if (session.current !== current) await current.recorder.stop(true)
      else setPhase('recording')
    } catch (e) {
      if (session.current === current) { session.current = null; setPhase(''); setError(e.message || '无法开启麦克风') }
    }
  }
  async function stop(cancel) {
    const current = session.current
    if (!current?.recorder) return
    if (cancel) session.current = null
    setPhase(cancel ? '' : 'recognizing')
    try { await current.recorder.stop(cancel) }
    catch { if (session.current === current) { session.current = null; setPhase(''); setError('录音结束失败，请重试') } }
  }
  return <fieldset disabled={disabled}><legend>语音输入</legend>
    {!phase && !draft && <button type="button" className="btn btn-secondary btn-sm" disabled={!patientId} onClick={()=>start()}>开始口述</button>}
    {!patientId && <small>请先选择会员，再开始口述。</small>}
    {phase === 'cloudChoice' && <div><p>当前无法使用本机中文转写。云端转写会将录音发送至阿里云，需该会员已开启语音授权。</p><button type="button" className="btn btn-secondary" onClick={()=>start(true)}>使用云端转写</button> <button type="button" onClick={()=>setPhase('')}>返回填写</button></div>}
    {['recording','localRecording'].includes(phase) && <><button type="button" className="btn btn-primary btn-sm" onClick={() => stop(false)}>结束并转文字</button> <button type="button" onClick={() => stop(true)}>取消录音</button></>}
    {phase && <span role="status">{({starting:'正在申请麦克风。请在手机提示中选择允许；若没有弹窗，请检查应用的麦克风权限。',localRecording:'正在本机转写，最长 60 秒',recording:'正在录音，最长 60 秒',recognizing:'正在转文字…'})[phase]}</span>}
    {draft && <><label>核对识别文字<textarea className="form-input" value={draft} onChange={e => setDraft(e.target.value)} /></label>
      <label>填入栏目<select className="form-input" value={field[0]} onChange={e => setTarget(e.target.value)}>{fields.map(([key,label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      <button type="button" className="btn btn-secondary" onClick={() => {
        const value = [field[2], draft.trim()].filter(Boolean).join('\n')
        if (value.length > field[4]) { setError('超出该栏字数限制，请精简后填入'); return }
        field[3](value); setDraft(''); setError('')
      }}>确认填入</button> <button type="button" onClick={() => { setDraft(''); setError('') }}>舍弃</button></>}
    {error && <p role="alert">{error}</p>}
  </fieldset>
}
