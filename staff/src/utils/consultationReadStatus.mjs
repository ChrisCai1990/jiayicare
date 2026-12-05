const id = value => String(value?._id || value || '')
export function consultationReadStatus(member, referral, correspondence = []) {
  const current = member.viewedAt && id(member.viewedReferralId) === id(referral) && member.viewedVersion === (referral?.contentVersion || 0)
  if (member.viewedAt && !current) return '资料已更新，待再次查看'
  if (member.repliedAt) return '已回复'
  const requests = correspondence.filter(item => member.staffId && id(item.expertStaffId) === id(member.staffId))
  if (requests.some(item => !item.supersededBy && !item.answers?.length)) return '已提出补件要求 · 待顾问补充'
  if (requests.length) return '顾问已回复补件要求 · 待专家反馈'
  if (member.revisions?.length) return '已反馈 · 待修订'
  if (current) return '已查看'
  return member.dispatchedAt ? '已推送 · 未查看' : '暂无查看记录'
}
