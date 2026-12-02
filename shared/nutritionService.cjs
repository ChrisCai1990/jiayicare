const unavailableMessage = '营养服务尚未开通或已停用，请联系健管专员。'

function followsAnnual(service) {
  return service?.followAnnual ?? !(service?.start || service?.end)
}

function period(user) {
  const service = user?.nutritionService
  if (followsAnnual(service)) return { start: user?.serviceStartDate || '', end: user?.serviceExpiry || '' }
  return { start: service.start || '', end: service.end || '' }
}

function status(user, now = new Date()) {
  const service = user?.nutritionService
  if (service?.enabled === false) return '已停用'
  if (!service?.enabled && !user?.assignedNutritionist) return '未开通'
  const { start, end } = period(user)
  const today = new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10)
  if (start && today < start) return '未开始'
  if (end && today > end) return '已到期'
  return '已开通'
}

function normalize(value) {
  if (typeof value?.enabled !== 'boolean') throw new Error('请选择营养服务状态')
  if (value.followAnnual !== undefined && typeof value.followAnnual !== 'boolean') throw new Error('请选择营养服务日期来源')
  const followAnnual = followsAnnual(value)
  if (followAnnual) return { enabled: value.enabled, followAnnual, start: '', end: '' }
  const { enabled, start = '', end = '' } = value
  for (const day of [start, end]) {
    if (day === '') continue
    const date = new Date(day)
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(date.getTime()) || !date.toISOString().startsWith(day)) throw new Error('营养服务日期无效')
  }
  if (start && end && start > end) throw new Error('营养服务结束日期不能早于开始日期')
  return { enabled, followAnnual, start, end }
}

function conversationNotice(user, role) {
  if (user?.membershipTier === 'consumer365' && !['manager', 'planner'].includes(role)) {
    return '365会员仅开通健管专员和健康规划师对话。'
  }
  if (role === 'doctor' && user?.membershipTier !== 'annual') return '健康顾问对话仅对年度会员开放。'
  if (role === 'doctor' && !user.assignedFamilyDoctor) return '尚未分配健康顾问，请联系健管专员。'
  return role === 'nutritionist' && status(user) !== '已开通' ? unavailableMessage : ''
}

function denyIfClosed(user, res, role = 'nutritionist') {
  const message = conversationNotice(user, role)
  if (!message) return false
  res.status(403).json({ success: false, code: 'CONVERSATION_SERVICE_CLOSED', message })
  return true
}

module.exports = { period, followsAnnual, status, normalize, conversationNotice, denyIfClosed }
