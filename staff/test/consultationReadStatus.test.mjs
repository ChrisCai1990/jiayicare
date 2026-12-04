import test from 'node:test'
import assert from 'node:assert/strict'
import { consultationReadStatus as status } from '../src/utils/consultationReadStatus.mjs'
test('receipt distinguishes dispatch, historical unknown, revisions and per-expert reads', () => {
  const referral = { _id: 'r', contentVersion: 31 }
  assert.equal(status({}, referral), '暂无查看记录')
  assert.equal(status({ dispatchedAt: 'now' }, referral), '已推送 · 未查看')
  const requests = [{ expertStaffId: 'expert1', answers: [] }]
  assert.equal(status({ staffId: 'expert1' }, referral, requests), '已提出补件要求 · 待顾问补充')
  assert.equal(status({ staffId: 'expert2', dispatchedAt: 'now' }, referral, requests), '已推送 · 未查看')
  requests[0].answers.push({ content: '补充' })
  assert.equal(status({ staffId: 'expert1' }, referral, requests), '顾问已回复补件要求 · 待专家反馈')
  const read = { viewedAt: 'now', viewedReferralId: 'r', viewedVersion: 31 }
  assert.equal(status(read, referral), '已查看')
  assert.equal(status({ ...read, repliedAt: 'now' }, referral), '已回复')
  assert.equal(status(read, { ...referral, contentVersion: 32 }), '资料已更新，待再次查看')
  assert.equal(status({ ...read, repliedAt: 'now' }, { ...referral, _id: 'other' }), '资料已更新，待再次查看')
  assert.equal(status({ dispatchedAt: 'now' }, referral), '已推送 · 未查看')
})
