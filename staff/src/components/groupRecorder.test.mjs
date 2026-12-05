import test from 'node:test'
import assert from 'node:assert/strict'
import { browserRecorder, nativeRecorderAvailable } from './groupRecorder.js'

test('staff Android recording uses native WAV bridge and returns the captured audio', async () => {
  const calls = []
  globalThis.window = {
    __JIAYI_NATIVE_AUDIO_KEY: 'session-key',
    StaffNativeAudio: {
      start(key) { calls.push(['start', key]); return 'ok' },
      stop(key, cancel) {
        calls.push(['stop', key, cancel])
        return JSON.stringify({ data: 'data:audio/wav;base64,UklGRg==', mimeType: 'audio/wav', duration: 1.2 })
      },
    },
  }
  try {
    assert.equal(nativeRecorderAvailable(), true)
    let captured
    const recorder = await browserRecorder(audio => { captured = audio })
    await recorder.stop(false)
    assert.equal(captured.mimeType, 'audio/wav')
    assert.equal(captured.duration, 1.2)
    assert.deepEqual(calls, [['start', 'session-key'], ['stop', 'session-key', false]])
  } finally { delete globalThis.window }
})

test('an Android permission prompt releases its microphone stream before native recording retries',async t=>{
  let attempts=0, released=false
  globalThis.window={__JIAYI_NATIVE_AUDIO_KEY:'key',StaffNativeAudio:{
    start(){attempts++;return released?'ok':'permission_denied'},stop(){return '{}'}
  }}
  t.after(()=>{delete globalThis.window})
  const previous=Object.getOwnPropertyDescriptor(navigator,'mediaDevices')
  Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{
    async getUserMedia(){return {getTracks:()=>[{stop(){released=true}}]}}
  }})
  t.after(()=>{if(previous)Object.defineProperty(navigator,'mediaDevices',previous);else delete navigator.mediaDevices})
  const recording=await browserRecorder(()=>{})
  assert.equal(attempts,2)
  assert.equal(released,true)
  await recording.stop(true)
})
