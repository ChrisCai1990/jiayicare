import { clearEntryViews } from '../../shared/entryViews.mjs'
// 管理端走同域 /api，由 Nginx 转发至后端，避免 HTTPS 页面请求 HTTP 接口被浏览器拦截。
const BASE = import.meta.env.VITE_API_URL ? `${import.meta.env.VITE_API_URL}/admin` : '/api/admin'
// 上传接口返回相对路径(如/api/uploads/xxx.jpg)，admin后台域名(admin.jiaycare.com)跟后端API
// 域名(jiaycare.com)不同，直接用相对路径渲染<img>会按当前页面域名解析导致404——
// 2026-07-07 商城产品图片"上传后不展示"的根因即此。导出API_ORIGIN供页面拼接完整图片URL。
export const API_ORIGIN = BASE.replace(/\/api\/admin$/, '')

let _token = localStorage.getItem('jy_admin_token') || ''

export function setToken(t) {
  _token = t
  localStorage.setItem('jy_admin_token', t)
}
export function clearToken() {
  _token = ''
  localStorage.removeItem('jy_admin_token')
  clearEntryViews()
  localStorage.removeItem('jy_admin_info')
}
export function getToken() { return _token }

async function downloadPrivateFile(path, fileName) {
  const res = await fetch(`${BASE}${path}`, { headers: _token ? { Authorization: `Bearer ${_token}` } : {} })
  if (res.status === 401) { handleUnauthorized(); throw new Error('登录已过期，请重新登录') }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data.message || '下载失败')
  }
  const url = URL.createObjectURL(await res.blob())
  const link = document.createElement('a')
  link.href = url
  link.download = fileName || '服务记录'
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

// 登录态失效（401）：清掉 token 并跳回登录页，避免每个页面卡在"Token 无效或已过期"红框
function handleUnauthorized() {
  clearToken()
  if (!window.location.pathname.startsWith('/login')) {
    window.location.href = '/login'
  }
}

async function req(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json' }
  if (_token) headers['Authorization'] = `Bearer ${_token}`
  const res = await fetch(`${BASE}${path}`, { ...opts, headers })
  if (res.status === 401) { handleUnauthorized(); throw new Error('登录已过期，请重新登录') }
  const data = await res.json()
  if (!res.ok) throw new Error(data.message || `请求失败 (${res.status})`)
  return data
}

// /api 根路径（非 /api/admin 前缀），供跨模块共享接口使用（如运营看板，对内对外共用同一套路由）
const API_ROOT = BASE.replace(/\/admin$/, '')
async function reqRoot(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json' }
  if (_token) headers['Authorization'] = `Bearer ${_token}`
  const res = await fetch(`${API_ROOT}${path}`, { ...opts, headers })
  if (res.status === 401) { handleUnauthorized(); throw new Error('登录已过期，请重新登录') }
  const data = await res.json()
  if (!res.ok) throw new Error(data.message || `请求失败 (${res.status})`)
  return data
}

export const metabolicPilotAPI = {
  get: () => reqRoot('/metabolic-pilot/admin'),
  config: data => reqRoot('/metabolic-pilot/admin/config', {method:'PUT',body:JSON.stringify(data)}),
  invite: data => reqRoot('/metabolic-pilot/admin/invite', {method:'POST',body:JSON.stringify(data)}),
  access: (id,action) => reqRoot(`/metabolic-pilot/admin/${id}`, {method:'PATCH',body:JSON.stringify({action})}),
}
export const adminAPI = {
  accountDeletionList: (params = {}) => req('/account-deletion/requests?' + new URLSearchParams(params).toString()),
  inventory: () => req('/inventory'),
  createInventoryMaterial: data => req('/inventory/materials', { method: 'POST', body: JSON.stringify(data) }),
  inventoryPeople: () => req('/inventory/people'),
  inventoryUsers: q => req(`/inventory/users?q=${encodeURIComponent(q)}`),
  inventoryConsumption: () => req('/inventory/consumption'),
  enableInventoryProduct: (id, data) => req(`/inventory/products/${id}/enable`, { method: 'POST', body: JSON.stringify(data) }),
  updateInventorySettings: (id, data) => req(`/inventory/products/${id}/settings`, { method: 'PATCH', body: JSON.stringify(data) }),
  inventoryEntry: data => req('/inventory/entries', { method: 'POST', body: JSON.stringify(data) }),
  correctInventoryEntry: (id, data) => req(`/inventory/entries/${id}/correct`, { method: 'POST', body: JSON.stringify(data) }),
  inventoryCount: data => req('/inventory/counts', { method: 'POST', body: JSON.stringify(data) }),
  specialtyLibrary: () => req('/specialty-library'),
  specialtyReviewers: () => req('/specialty-library/reviewers'),
  createSpecialtyLibrary: data => req('/specialty-library', { method: 'POST', body: JSON.stringify(data) }),
  updateSpecialtyLibrary: (id, data) => req(`/specialty-library/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  publishSpecialtyLibrary: id => req(`/specialty-library/${id}/publish`, { method: 'PATCH' }),
  archiveSpecialtyLibrary: id => req(`/specialty-library/${id}/archive`, { method: 'PATCH' }),
  reviseSpecialtyLibrary: id => req(`/specialty-library/${id}/revise`, { method: 'POST' }),
  clinicalStandards: (updatePage = 1) => req(`/clinical-standards?updatePage=${updatePage}`),
  delegateClinicalStandards: tenantId => req('/clinical-standards/delegation', { method: 'PUT', body: JSON.stringify({ tenantId, confirmed: true }) }),
  setClinicalStandardReviewer: staffId => req('/clinical-standards/reviewer', { method: 'PUT', body: JSON.stringify({ staffId, confirmed: true }) }),
  checkClinicalStandards: () => req('/clinical-standards/check', { method: 'POST', body: '{}' }),
  saasPlan: (tenantId = '') => req(`/saas-plan${tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`),
  createDraftTenant: data => req('/tenants/draft', { method: 'POST', body: JSON.stringify(data) }),
  saveStandardPlan: (plan, revision) => req('/saas-plan/standard', { method: 'PUT', body: JSON.stringify({ plan, revision }) }),
  saveTenantCommercialTerms: (id, terms, reason) => req(`/tenants/${id}/commercial-terms`, { method: 'PUT', body: JSON.stringify({ terms, reason }) }),
  saveTenantServiceProfile: (id, data) => req(`/tenants/${id}/service-profile`, { method: 'PUT', body: JSON.stringify(data) }),
  setTenantSeats: (id, data) => req(`/tenants/${id}/seats`, { method: 'PUT', body: JSON.stringify(data) }),
  createTenantAdmin: (id, data) => req(`/tenants/${id}/admins`, { method: 'POST', body: JSON.stringify(data) }),
  createOwnTenantAdmin: data => req('/saas-plan/admins', { method: 'POST', body: JSON.stringify(data) }),
  agreement: id => req(`/agreements/${id}`),
  publishAgreement: (id, prices) => req(`/agreements/${id}/publish`, { method: 'POST', body: JSON.stringify({ prices }) }),
  confirmAgreement: (id, documentHash, password) => req(`/agreements/${id}/confirm`, { method: 'POST', body: JSON.stringify({ documentHash, password }) }),
  signedAgreementPdfUrl: id => `${BASE}/agreements/${id}/signed-pdf`,
  uploadSignedAgreement: async (id, file) => {
    const body = new FormData(); body.append('file', file)
    const res = await fetch(`${BASE}/agreements/${id}/signed-pdf`, { method: 'POST', headers: { Authorization: `Bearer ${_token}` }, body })
    const data = await res.json()
    if (!res.ok) throw new Error(data.message || '上传失败')
    return data
  },
  verifySignedAgreement: (id, pdfHash, password) => req(`/agreements/${id}/verify-signed-pdf`, { method: 'POST', body: JSON.stringify({ pdfHash, password }) }),
  importPatientHealthRecords: (id, data) => req(`/patients/${id}/health-records/import`, { method: 'POST', body: JSON.stringify(data) }),
  researchStudySetting: () => req('/research-care-journeys/setting'),
  saveResearchStudySetting: data => req('/research-care-journeys/setting', { method: 'PUT', body: JSON.stringify(data) }),
  researchCandidates: q => req('/research-care-journeys/candidates?' + new URLSearchParams({ q })),
  researchCandidateList: () => req('/research-care-journeys/candidate-list'),
  addResearchCandidate: patientId => req('/research-care-journeys/candidate-list', { method: 'POST', body: JSON.stringify({ patientId }) }),
  removeResearchCandidate: id => req('/research-care-journeys/candidate-list/' + encodeURIComponent(id), { method: 'DELETE' }),
  researchCohort: (id, cohort, previous) => req(`/research-care-journeys/journeys/${id}/cohort`, {method:"PATCH",body:JSON.stringify({cohort,previous})}),
  researchJourneys: (year, cutoff) => req(`/research-care-journeys/journeys?${new URLSearchParams({year,...(cutoff ? {cutoff} : {})})}`),
  enrollResearchJourney: data => req('/research-care-journeys/journeys', { method: 'POST', body: JSON.stringify(data) }),
  getCareQuality: () => req('/care-quality'),
  reviewCareQuality: (id,data) => req(`/care-quality/${id}/review`,{method:'POST',body:JSON.stringify(data)}),
  getAiControl: (params = {}) => req(`/ai-control?${new URLSearchParams(params)}`),
  getAiTenantUsage: () => req('/ai-control/tenant-usage'),
  getAiTenantPolicy: () => req('/ai-control/tenant-policy'),
  getAiTenantPausedReports: () => req('/ai-control/tenant-paused-reports'),
  resumeAiTenantReport: id => req(`/ai-control/tenant-reports/${encodeURIComponent(id)}/resume`, { method: 'POST', body: '{}' }),
  saveAiTenantPolicy: (policy, revision) => req('/ai-control/tenant-policy', { method: 'PUT', body: JSON.stringify({ policy, revision }) }),
  searchAiReports: (q) => req(`/ai-control/reports?${new URLSearchParams({ q })}`),
  getAiUsage: (params = {}) => req(`/ai-control/usage?${new URLSearchParams(params)}`),
  saveAiPolicy: (policy, revision) => req('/ai-control/policy', { method: 'PUT', body: JSON.stringify({ policy, revision }) }),
  resetAiCircuit: key => req('/ai-control/circuits/reset', { method: 'POST', body: JSON.stringify({ key }) }),
  resumeAiReport: id => req(`/ai-control/reports/${id}/resume`, { method: 'POST', body: '{}' }),
  login:            (username, password) => req('/login', { method: 'POST', body: JSON.stringify({ username, password }) }),
  changePassword:   (oldPassword, newPassword) => req('/me/password', { method: 'PUT', body: JSON.stringify({ oldPassword, newPassword }) }),
  dashboard:        ()                   => req('/dashboard'),
  patients:         (params = {})        => req('/patients?' + new URLSearchParams(params).toString()),
  patientDetail:    (id)                 => req(`/patients/${id}`),
  patientDeleteImpact: (id)              => req(`/patients/${id}/delete-impact`),
  deletePatient:    (id, data)           => req(`/patients/${id}`, { method: 'DELETE', body: JSON.stringify(data) }),
  restorePatient:   (id)                 => req(`/patients/${id}/restore`, { method: 'PATCH' }),
  sendMessage:      (id, title, content) => req(`/patients/${id}/message`, { method: 'POST', body: JSON.stringify({ title, content }) }),
  createTask:       (id, data)           => req(`/patients/${id}/task`, { method: 'POST', body: JSON.stringify(data) }),
  orders:           (params = {})        => req('/orders?' + new URLSearchParams(params).toString()),
  updateOrderStatus:(id, status)         => req(`/orders/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  payOrder:         (id, paymentMethod, paidAmount) => req(`/orders/${id}/pay`, { method: 'PATCH', body: JSON.stringify({ paymentMethod, paidAmount }) }),
  refundOrder:      (id, reason, amount) => req(`/orders/${id}/refund`, { method: 'PATCH', body: JSON.stringify({ reason, amount }) }),
  updateFulfillment:(id, data)           => req(`/orders/${id}/fulfillment`, { method: 'PATCH', body: JSON.stringify(data) }),
  verifyOrder:      (id, verifyCode)     => req(`/orders/${id}/verify`, { method: 'PATCH', body: JSON.stringify({ verifyCode }) }),
  startOrderService: (id, evidence) => req(`/orders/${id}/service-start`, { method: 'PATCH', body: JSON.stringify({ evidence }) }),
  setOrderAttribution: (id, referrerId, fulfillerId) => req(`/orders/${id}/attribution`, { method: 'PATCH', body: JSON.stringify({ referrerId, fulfillerId }) }),
  messages:         (params = {})        => req('/messages?' + new URLSearchParams(params).toString()),

  // 佣金审核打款
  commissions:        (params = {})      => req('/commissions?' + new URLSearchParams(params).toString()),
  changeCommissionAttribution: (id, data) => req(`/commissions/${id}/attribution`, { method: 'PATCH', body: JSON.stringify(data) }),
  promotionRecords:   ()                 => req('/promotion-records'),
  confirmCommission:  (id)               => req(`/commissions/${id}/confirm`, { method: 'PATCH' }),
  rejectCommission:   (id, reason)       => req(`/commissions/${id}/reject`, { method: 'PATCH', body: JSON.stringify({ reason }) }),
  payCommission:      (id)               => req(`/commissions/${id}/pay`, { method: 'PATCH' }),
  batchPayCommissions:(ids)              => req('/commissions/batch-pay', { method: 'PATCH', body: JSON.stringify({ ids }) }),

  // 服务商城管理
  services:           ()         => req('/services'),
  createService:      (data)     => req('/services', { method: 'POST', body: JSON.stringify(data) }),
  updateService:      (id, data) => req(`/services/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  toggleService:      (id)       => req(`/services/${id}/toggle`, { method: 'PATCH' }),
  deleteService:      (id)       => req(`/services/${id}`, { method: 'DELETE' }),

  // 复查计划
  getCheckupPlan:     (userId, year) => req(`/patients/${userId}/checkup-plan${year ? '?year=' + year : ''}`),
  saveCheckupPlan:    (data)         => req('/checkup-plans', { method: 'POST', body: JSON.stringify(data) }),
  updateCheckupItem:  (planId, itemId, data) => req(`/checkup-plans/${planId}/items/${itemId}`, { method: 'PATCH', body: JSON.stringify(data) }),

  // 用户信息变更记录
  changeLogs: (params = {}) => req('/change-logs?' + new URLSearchParams(params).toString()),

  // 医护账号管理（旧，保留兼容）
  staffList:   (params = {}) => req('/staff?' + new URLSearchParams(params).toString()),
  createStaff: (data)        => req('/staff', { method: 'POST', body: JSON.stringify(data) }),
  updateStaff: (id, data)    => req(`/staff/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteStaff: (id)          => req(`/staff/${id}`, { method: 'DELETE' }),

  // 机构/租户管理（SaaS，仅平台超管）
  tenants:      ()           => req('/tenants'),
  tenantCustomers: (id, page = 1) => req(`/tenants/${id}/customers?page=${page}`),
  createTenant: (data)       => req('/tenants', { method: 'POST', body: JSON.stringify(data) }),
  updateTenant: (id, data)   => req(`/tenants/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteTenant: (id)         => req(`/tenants/${id}`, { method: 'DELETE' }),

  // 团队管理（导师可查看全团队客户档案）
  teams:       ()            => req('/teams'),
  createTeam:  (data)        => req('/teams', { method: 'POST', body: JSON.stringify(data) }),
  updateTeam:  (id, data)    => req(`/teams/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteTeam:  (id)          => req(`/teams/${id}`, { method: 'DELETE' }),

  // 会员类型管理（旧，保留兼容）
  memberTypes:        ()         => req('/member-types'),
  createMemberType:   (data)     => req('/member-types', { method: 'POST', body: JSON.stringify(data) }),
  toggleMemberType:   (id)       => req(`/member-types/${id}/toggle`, { method: 'PATCH' }),
  deleteMemberType:   (id)       => req(`/member-types/${id}`, { method: 'DELETE' }),

  // 商城产品分类管理
  productCategories:      ()       => req('/product-categories'),
  createProductCategory:  (data)   => req('/product-categories', { method: 'POST', body: JSON.stringify(data) }),
  deleteProductCategory:  (id)     => req(`/product-categories/${id}`, { method: 'DELETE' }),

  // 图片上传（multipart）
  uploadImage: async (file) => {
    const fd = new FormData()
    fd.append('image', file)
    const headers = {}
    const token = _token
    if (token) headers['Authorization'] = `Bearer ${token}`
    const res = await fetch(`${BASE}/upload/image`, { method: 'POST', headers, body: fd })
    if (res.status === 401) { handleUnauthorized(); throw new Error('登录已过期，请重新登录') }
    const data = await res.json()
    if (!res.ok) throw new Error(data.message || '上传失败')
    return data
  },

  // 商城产品管理
  products:           (params = {}) => req('/products?' + new URLSearchParams(params).toString()),
  generateProductAiDraft: (data)   => req('/products/ai-draft', { method: 'POST', body: JSON.stringify(data) }),
  createProduct:      (data)     => req('/products', { method: 'POST', body: JSON.stringify(data) }),
  updateProduct:      (id, data) => req(`/products/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  updateProductHistoricalPaidOrders: (id, data) => req(`/products/${id}/historical-paid-orders`, { method: 'PATCH', body: JSON.stringify(data) }),
  productCostPlan:    id => req(`/products/${id}/cost-plan`),
  saveProductCostPlan: (id, data) => req(`/products/${id}/cost-plan`, { method: 'POST', body: JSON.stringify(data) }),
  updateProductCommissionRules: (id, data) => req(`/products/${id}/commission-rules`, { method: 'PATCH', body: JSON.stringify(data) }),
  updateProductHealthFundDeduction: (id, data) => req(`/products/${id}/health-fund-deduction`, { method: 'PATCH', body: JSON.stringify(data) }),
  updateProductServiceWorkflow: (id, data) => req(`/products/${id}/service-workflow`, { method: 'PATCH', body: JSON.stringify(data) }),
  toggleProduct:      (id)       => req(`/products/${id}/toggle`, { method: 'PATCH' }),
  batchToggleProducts:(ids, status) => req('/products/batch-toggle', { method: 'PATCH', body: JSON.stringify({ ids, status }) }),
  deleteProduct:      (id)       => req(`/products/${id}`, { method: 'DELETE' }),

  // 运营看板（对内，共用后端 /api/ops-dashboard，非 /api/admin 前缀）
  opsDashboardInternal: () => reqRoot('/ops-dashboard/internal'),
  opsDashboardConfig:   () => reqRoot('/ops-dashboard/config'),
  updateOpsDashboardConfig: (data) => reqRoot('/ops-dashboard/config', { method: 'PUT', body: JSON.stringify(data) }),

  // 用户反馈（共用后端 /api/feedback，非 /api/admin 前缀）
  feedbackList:  (params = {}) => reqRoot('/feedback?' + new URLSearchParams(params).toString()),
  feedbackAssignees: () => reqRoot('/feedback/assignees'),
  assignFeedback: (id, data) => reqRoot(`/feedback/${id}/assign`, { method: 'POST', body: JSON.stringify(data) }),
  replyFeedback: (id, reply, version) => reqRoot(`/feedback/${id}`, { method: 'PATCH', body: JSON.stringify({ reply, version }) }),

  // 企业客户管理（B2B2C）
  enterprises:            (params = {}) => req('/enterprises?' + new URLSearchParams(params).toString()),
  createEnterprise:       (data)     => req('/enterprises', { method: 'POST', body: JSON.stringify(data) }),
  updateEnterprise:       (id, data) => req(`/enterprises/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteEnterprise:       (id)       => req(`/enterprises/${id}`, { method: 'DELETE' }),
  saveEnterpriseHrData:   (id, year, data) => req(`/enterprises/${id}/hr-data`, { method: 'PUT', body: JSON.stringify({ year, data }) }),
  enterpriseServiceRecords: (id) => req(`/enterprises/${id}/service-records`),
  uploadEnterpriseServiceRecord: async (id, formData) => {
    const res = await fetch(`${BASE}/enterprises/${id}/service-records`, {
      method: 'POST', headers: _token ? { Authorization: `Bearer ${_token}` } : {}, body: formData,
    })
    if (res.status === 401) { handleUnauthorized(); throw new Error('登录已过期，请重新登录') }
    const data = await res.json()
    if (!res.ok) throw new Error(data.message || '上传失败')
    return data
  },
  publishEnterpriseServiceRecord: (id, recordId, published) => req(`/enterprises/${id}/service-records/${recordId}`, { method: 'PATCH', body: JSON.stringify({ published }) }),
  downloadEnterpriseServiceRecord: (id, recordId, fileName) => downloadPrivateFile(`/enterprises/${id}/service-records/${recordId}/file`, fileName),
  enterpriseSharedFunds: (id) => req(`/enterprises/${id}/shared-funds`),
  saveEnterpriseSharedFund: (id, year, data) => req(`/enterprises/${id}/shared-funds/${year}`, { method: 'PUT', body: JSON.stringify(data) }),
  creditEnterpriseSharedFund: (id, year, data) => req(`/enterprises/${id}/shared-funds/${year}/credits`, { method: 'POST', body: JSON.stringify(data) }),
  reconcileEnterpriseSharedFund: (id, year) => req(`/enterprises/${id}/shared-funds/${year}/reconcile`, { method: 'POST' }),
  enterpriseEmployees:    (id)       => req(`/enterprises/${id}/employees`),
  linkEnterpriseEmployees:(id, userIds, associationType = 'employee', servicePackageId = '') => req(`/enterprises/${id}/employees`, { method: 'PATCH', body: JSON.stringify({ userIds, associationType, servicePackageId }) }),
  grantEnterpriseServicePackage: (id, packageId) => req(`/enterprises/${id}/service-packages/${packageId}/grant-all`, { method: 'POST' }),
  unlinkEnterpriseEmployee:(id, userId) => req(`/enterprises/${id}/employees/${userId}`, { method: 'DELETE' }),
  enterpriseInsurancePolicies: (id) => req(`/enterprises/${id}/insurance-policies`),
  enterpriseInsuranceOperationsSummary: (id) => req(`/enterprises/${id}/insurance-operations-summary`),
  createEnterpriseInsurancePolicy: (id, data) => req(`/enterprises/${id}/insurance-policies`, { method: 'POST', body: JSON.stringify(data) }),
  updateEnterpriseInsurancePolicy: (enterpriseId, policyId, data) => req(`/enterprises/${enterpriseId}/insurance-policies/${policyId}`, { method: 'PUT', body: JSON.stringify(data) }),
  insuranceEnrollments: (enterpriseId, policyId) => req(`/enterprises/${enterpriseId}/insurance-policies/${policyId}/enrollments`),
  saveInsuranceEnrollments: (enterpriseId, policyId, enrollments, replace = true) => req(`/enterprises/${enterpriseId}/insurance-policies/${policyId}/enrollments`, { method: 'PUT', body: JSON.stringify({ enrollments, replace }) }),
  enterpriseHrAccounts:   (id)       => req(`/enterprises/${id}/hr-accounts`),
  createEnterpriseHr:     (id, data) => req(`/enterprises/${id}/hr-accounts`, { method: 'POST', body: JSON.stringify(data) }),
  resetEnterpriseHrPassword: (id, hrId, password) => req(`/enterprises/${id}/hr-accounts/${hrId}/reset-password`, { method: 'PATCH', body: JSON.stringify({ password }) }),
  deleteEnterpriseHr:     (id)       => req(`/hr-accounts/${id}`, { method: 'DELETE' }),

  // 合作伙伴管理
  partners:           (params = {}) => req('/partners?' + new URLSearchParams(params).toString()),
  marketPartners: () => req('/market-partners'),
  marketPartnerLiaisons: (history = false) => req(`/market-partners/liaisons${history ? '?history=true' : ''}`),
  createMarketPartnerLiaison: data => req('/market-partners/liaisons', { method: 'POST', body: JSON.stringify(data) }),
  endMarketPartnerLiaison: (id, reason) => req(`/market-partners/liaisons/${id}/end`, { method: 'POST', body: JSON.stringify({ reason }) }),
  marketPartnerPromotableProducts: id => req(`/market-partners/${id}/promotable-products`),
  marketPartnerTeamMembers: partnerId => req(`/market-partners/team-members?partnerId=${encodeURIComponent(partnerId)}`),
  partnerTeams: () => req('/partner-teams/teams'),
  createPartnerTeam: data => req('/partner-teams/teams', { method: 'POST', body: JSON.stringify(data) }),
  endPartnerTeam: (id) => req(`/partner-teams/teams/${id}/end`, { method: 'POST' }),
  partnerTeamRelations: (history = false) => req(`/partner-teams/relations${history ? '?history=true' : ''}`),
  createPartnerTeamRelation: data => req('/partner-teams/relations', { method: 'POST', body: JSON.stringify(data) }),
  endPartnerTeamRelation: (id, reason) => req(`/partner-teams/relations/${id}/end`, { method: 'POST', body: JSON.stringify({ reason }) }),
  savePartnerTeamRule: (id, data) => req(`/partner-teams/relations/${id}/rules`, { method: 'POST', body: JSON.stringify(data) }),
  partnerTeamEarnings: (params = {}) => req('/partner-teams/earnings?' + new URLSearchParams(params).toString()),
  partnerTeamSummary: (params = {}) => req('/partner-teams/summary?' + new URLSearchParams(params).toString()),
  partnerTeamBusinessVolume: (params = {}) => req('/partner-teams/business-volume?' + new URLSearchParams(params).toString()),
  partnerPeopleVolume: (params = {}) => req('/partner-teams/people-volume?' + new URLSearchParams(params).toString()),
  payPartnerTeamEarning: (id, data) => req(`/partner-teams/earnings/${id}/payment`, { method: 'POST', body: JSON.stringify(data) }),
  recoverPartnerTeamEarning: (id, data) => req(`/partner-teams/earnings/${id}/recovery`, { method: 'POST', body: JSON.stringify(data) }),
  createMarketPartnerTeamMember: data => req('/market-partners/team-members', { method: 'POST', body: JSON.stringify(data) }),
  updateMarketPartnerTeamMember: (id, data) => req(`/market-partners/team-members/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  createMarketPartner: data => req('/market-partners', { method: 'POST', body: JSON.stringify(data) }),
  updateMarketPartner: (id, data) => req(`/market-partners/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  setMarketPartnerStatus: (id, status) => req(`/market-partners/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  marketPartnerRules: () => req('/market-partners/rules'),
  recordNodePayment:body=>req('/earnings-statement/record-payment',{method:'POST',body:JSON.stringify(body)}),
  earningsStatement:p=>req('/earnings-statement?'+new URLSearchParams(p)),
  nodeOptions:id=>req('/person-commission-rules/node-options/'+encodeURIComponent(id)),
  bookNode:body=>req('/person-commission-rules/node-earnings',{ method:'POST',body:JSON.stringify(body) }),
  feeRecipients: () => req('/person-commission-rules/recipients'),
  staffCommissionRules: () => req('/person-commission-rules/staff'),
  staffServiceThresholds: () => req('/person-commission-rules/service-thresholds'),
  staffServiceVolume: staffId => req('/person-commission-rules/service-thresholds/volume?staffId=' + encodeURIComponent(staffId)),
  saveStaffServiceThreshold: data => req('/person-commission-rules/service-thresholds', { method: 'POST', body: JSON.stringify(data) }),
  saveStaffCommissionRule: data => req('/person-commission-rules/staff', { method: 'POST', body: JSON.stringify(data) }),
  removeStaffPromotionRule: (id, productId) => req(`/person-commission-rules/staff/${id}/remove-promotion`, { method: 'POST', body: JSON.stringify({ productId }) }),
  partnerPersonCommissionRules: () => req('/person-commission-rules/partners'),
  savePartnerPersonCommissionRule: data => req('/person-commission-rules/partners', { method: 'POST', body: JSON.stringify(data) }),
  removePartnerPromotionRule: id => req(`/person-commission-rules/partners/${id}/remove-promotion`, { method: 'POST' }),
  marketPartnerEligiblePackages: () => req('/market-partners/eligible-packages'),
  createMarketPartnerRule: data => req('/market-partners/rules', { method: 'POST', body: JSON.stringify(data) }),
  updateMarketPartnerRule: (id, data) => req(`/market-partners/rules/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  previewMarketPartnerRule: data => req('/market-partners/rules/preview', { method: 'POST', body: JSON.stringify(data) }),
  publishMarketPartnerRule: id => req(`/market-partners/rules/${id}/publish`, { method: 'PATCH' }),
  endMarketPartnerRule: (id, effectiveUntil) => req(`/market-partners/rules/${id}/end`, { method: 'PATCH', body: JSON.stringify({ effectiveUntil }) }),
  teamIncentiveRules: () => req('/market-partners/team-rules'),
  createTeamIncentiveRule: data => req('/market-partners/team-rules', { method: 'POST', body: JSON.stringify(data) }),
  updateTeamIncentiveRule: (id, data) => req(`/market-partners/team-rules/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  publishTeamIncentiveRule: id => req(`/market-partners/team-rules/${id}/publish`, { method: 'PATCH' }),
  endTeamIncentiveRule: (id, effectiveUntil) => req(`/market-partners/team-rules/${id}/end`, { method: 'PATCH', body: JSON.stringify({ effectiveUntil }) }),
  teamIncentives: () => req('/market-partners/team-incentives'),
  createTeamIncentive: data => req('/market-partners/team-incentives', { method: 'POST', body: JSON.stringify(data) }),
  confirmTeamIncentive: id => req(`/market-partners/team-incentives/${id}/confirm`, { method: 'PATCH' }),
  payTeamIncentive: (id, paymentReference) => req(`/market-partners/team-incentives/${id}/pay`, { method: 'PATCH', body: JSON.stringify({ paymentReference }) }),
  recoverTeamIncentive: (id, data) => req(`/market-partners/team-incentives/${id}/recover`, { method: 'PATCH', body: JSON.stringify(data) }),
  marketPartnerCommissions: (params = {}) => req('/market-partners/commissions?' + new URLSearchParams(params).toString()),
  recordMarketPartnerPayout: (id, data) => req(`/market-partners/commissions/${id}/pay`, { method: 'PATCH', body: JSON.stringify(data) }),
  recordMarketPartnerRecovery: (id, data) => req(`/market-partners/commissions/${id}/recover`, { method: 'PATCH', body: JSON.stringify(data) }),
  marketPartnerReceipts: () => req('/market-partners/receipts'),
  marketPartnerOfflineOrders: () => req('/market-partners/offline-orders'),
  marketPartnerAttributedOrders: () => req('/market-partners/attributed-orders'),
  marketPartnerOrderAccounting: id => req(`/market-partners/order-accounting/${encodeURIComponent(id)}`),
  marketPartnerTeamRevenue: (params = {}) => req('/market-partners/team-revenue?' + new URLSearchParams(params).toString()),
  marketPartnerBusinessOverview: (params = {}) => req('/market-partners/business-overview?' + new URLSearchParams(params).toString()),
  marketPartnerBusinessOrders: (params = {}) => req('/market-partners/business-orders?' + new URLSearchParams(params).toString()),
  marketPartnerLeadEvents: () => req('/market-partners/lead-events'),
  submitMarketPartnerLeadEvent: data => req('/market-partners/lead-events', { method: 'POST', body: JSON.stringify(data) }),
  reviewMarketPartnerLeadEvent: (id, status) => req(`/market-partners/lead-events/${id}/review`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  marketPartnerCustomerHistories: () => req('/market-partners/customer-histories'),
  submitMarketPartnerCustomerHistory: data => req('/market-partners/customer-histories', { method: 'POST', body: JSON.stringify(data) }),
  reviewMarketPartnerCustomerHistory: (id, status) => req(`/market-partners/customer-histories/${id}/review`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  recalculateMarketPartnerCustomerHistory: id => req(`/market-partners/customer-histories/${id}/recalculate`, { method: 'POST' }),
  createMarketPartnerOfflineOrder: data => req('/market-partners/offline-orders', { method: 'POST', body: JSON.stringify(data) }),
  marketPartnerOfflineRefunds: () => req('/market-partners/offline-refunds'),
  submitMarketPartnerOfflineRefund: (orderId, data) => req(`/market-partners/offline-orders/${orderId}/refunds`, { method: 'POST', body: JSON.stringify(data) }),
  confirmMarketPartnerOfflineRefund: id => req(`/market-partners/offline-refunds/${id}/confirm`, { method: 'PATCH' }),
  marketPartnerLossReviews: () => req('/market-partners/loss-reviews'),
  submitMarketPartnerLossReview: data => req('/market-partners/loss-reviews', { method: 'POST', body: JSON.stringify(data) }),
  reviewMarketPartnerLoss: (id, status) => req(`/market-partners/loss-reviews/${id}/review`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  submitMarketPartnerReceipt: data => req('/market-partners/receipts', { method: 'POST', body: JSON.stringify(data) }),
  reviewMarketPartnerReceipt: (id, data) => req(`/market-partners/receipts/${id}/review`, { method: 'PATCH', body: JSON.stringify(data) }),
  createPartner:      (data)     => req('/partners', { method: 'POST', body: JSON.stringify(data) }),
  updatePartner:      (id, data) => req(`/partners/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  togglePartner:      (id)       => req(`/partners/${id}/toggle`, { method: 'PATCH' }),
  deletePartner:      (id)       => req(`/partners/${id}`, { method: 'DELETE' }),

  // 合作伙伴权益管理
  partnerBenefits:        (params = {}) => req('/partner-benefits?' + new URLSearchParams(params).toString()),
  createPartnerBenefit:   (data)     => req('/partner-benefits', { method: 'POST', body: JSON.stringify(data) }),
  updatePartnerBenefit:   (id, data) => req(`/partner-benefits/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  togglePartnerBenefit:   (id)       => req(`/partner-benefits/${id}/toggle`, { method: 'PATCH' }),
  deletePartnerBenefit:   (id)       => req(`/partner-benefits/${id}`, { method: 'DELETE' }),

  // 年度健康管理方案
  getAnnualPlan:  (patientId, year) => req(`/patients/${patientId}/annual-plan` + (year ? `?year=${year}` : '')),
  saveAnnualPlan: (patientId, data) => req(`/patients/${patientId}/annual-plan`, { method: 'PUT', body: JSON.stringify(data) }),

  // 年度方案模板（无会员绑定）
  createAnnualPlanTemplate: (data) => req('/annual-plan-templates', { method: 'POST', body: JSON.stringify(data) }),
  getAnnualPlanTemplate:    (id)   => req(`/annual-plan-templates/${id}`),
  saveAnnualPlanTemplate:   (id, data) => req(`/annual-plan-templates/${id}`, { method: 'PUT', body: JSON.stringify(data) }),

  // 年度管理方案列表（方案模板页专用）
  listAnnualPlans:    (name)     => req('/annual-plans' + (name ? '?name=' + encodeURIComponent(name) : '')),

  // 健康方案模板管理
  planTemplates:      (type, name) => req('/plan-templates?' + new URLSearchParams({ ...(type ? { type } : {}), ...(name ? { name } : {}) }).toString()),
  createPlanTemplate: (data)     => req('/plan-templates', { method: 'POST', body: JSON.stringify(data) }),
  updatePlanTemplate: (id, data) => req(`/plan-templates/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  copyPlanTemplate:   (id)       => req(`/plan-templates/${id}/copy`, { method: 'POST' }),
  togglePlanTemplate: (id)       => req(`/plan-templates/${id}/toggle`, { method: 'PATCH' }),
  deletePlanTemplate: (id)       => req(`/plan-templates/${id}`, { method: 'DELETE' }),

  // 随访方案列表（供模板选用）
  followUpPlans: () => req('/followup-plans'),
  getNutritionAssessmentConfig: () => req('/nutrition-assessment-config'),
  updateNutritionAssessmentConfig: data => req('/nutrition-assessment-config', { method: 'PUT', body: JSON.stringify(data) }),
  getServiceWorkflowReverseModel: () => req('/service-workflow-reverse-model'),
  linkServiceWorkflowReverseModel: (templateId, data) => req(`/service-workflow-reverse-model/${templateId}/link`, { method: 'PATCH', body: JSON.stringify(data) }),

  // 动态问卷管理
  questionnaires:            ()         => req('/questionnaires'),
  getArchiveFields:          ()         => req('/archive-fields'),
  createQuestionnaire:       (data)     => req('/questionnaires', { method: 'POST', body: JSON.stringify(data) }),
  updateQuestionnaire:       (id, data) => req(`/questionnaires/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  setQuestionnaireStatus:    (id, status) => req(`/questionnaires/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  deleteQuestionnaire:       (id)       => req(`/questionnaires/${id}`, { method: 'DELETE' }),
  questionnaireResponses:    (id)       => req(`/questionnaires/${id}/responses`),
  copyQuestionnaire:         (id)       => req(`/questionnaires/${id}/copy`, { method: 'POST' }),
  reorderQuestionnaires:     (items)    => req('/questionnaires/reorder', { method: 'PATCH', body: JSON.stringify({ items }) }),

  // ── 基本设置 ────────────────────────────────────────────────

  // 企业信息
  getCompanyInfo:    ()       => req('/company-info'),
  saveCompanyInfo:   (data)   => req('/company-info', { method: 'PUT', body: JSON.stringify(data) }),

  // 部门管理
  departments:       ()         => req('/departments'),
  createDept:        (data)     => req('/departments', { method: 'POST', body: JSON.stringify(data) }),
  updateDept:        (id, data) => req(`/departments/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  toggleDept:        (id)       => req(`/departments/${id}/toggle`, { method: 'PATCH' }),
  deleteDept:        (id)       => req(`/departments/${id}`, { method: 'DELETE' }),

  // 角色管理
  roles:             ()         => req('/roles'),
  createRole:        (data)     => req('/roles', { method: 'POST', body: JSON.stringify(data) }),
  updateRole:        (id, data) => req(`/roles/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteRole:        (id)       => req(`/roles/${id}`, { method: 'DELETE' }),

  // 员工管理
  employees:         (params = {}) => req('/employees?' + new URLSearchParams(params).toString()),
  createEmployee:    (data)     => req('/employees', { method: 'POST', body: JSON.stringify(data) }),
  updateEmployee:    (id, data) => req(`/employees/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  toggleEmployee:    (id)       => req(`/employees/${id}/toggle`, { method: 'PATCH' }),
  resetEmpPassword:  (id, password) => req(`/employees/${id}/reset-password`, { method: 'PATCH', body: JSON.stringify({ password }) }),
  deleteEmployee:    (id)       => req(`/employees/${id}`, { method: 'DELETE' }),
  unbindEmployeeWecom: (id, userId) => req(`/employees/${id}/wecom-unbind`, { method: 'POST', body: JSON.stringify({ userId }) }),

  medicalResources:  ()         => req('/medical-resources'),
  expertRecruitments: () => reqRoot('/expert-recruitment/admin'),
  createExpertSupplementLink: id => reqRoot(`/expert-recruitment/admin/${id}/supplement-link`, { method: 'POST' }),
  updateExpertRecruitmentContactPhone: (id, contactPhone, previousPhone) => reqRoot(`/expert-recruitment/admin/${id}/contact-phone`, { method: 'PATCH', body: JSON.stringify({ contactPhone, previousPhone }) }),
  updateExpertRecruitmentAvailability: (id, weeklyAvailability, previousAvailability) => reqRoot(`/expert-recruitment/admin/${id}/availability`, { method: 'PATCH', body: JSON.stringify({ weeklyAvailability, previousAvailability }) }),
  updateExpertRecruitmentEducation: (id, education) => reqRoot(`/expert-recruitment/admin/${id}/education`, { method: 'PATCH', body: JSON.stringify({ education }) }),
  expertRecruitmentLinks: () => reqRoot('/expert-recruitment/admin/links'),
  createExpertRecruitmentLink: data => reqRoot('/expert-recruitment/admin/links', { method: 'POST', body: JSON.stringify(data) }),
  revokeExpertRecruitmentLink: id => reqRoot(`/expert-recruitment/admin/links/${id}/revoke`, { method: 'POST', body: '{}' }),
  createExpertRecruitment: data => reqRoot('/expert-recruitment/admin', { method: 'POST', body: JSON.stringify(data) }),
  screenExpertRecruitment: (id, data) => reqRoot(`/expert-recruitment/admin/${id}/screening`, { method: 'PATCH', body: JSON.stringify(data) }),
  syncExpertRecruitmentProfile: id => reqRoot(`/expert-recruitment/admin/${id}/sync-profile`, { method: 'POST' }),
  approveExpertRecruitment: (id, data) => reqRoot(`/expert-recruitment/admin/${id}/approve`, { method: 'POST', body: JSON.stringify(data) }),
  rejectExpertRecruitment: (id, reason) => reqRoot(`/expert-recruitment/admin/${id}/reject`, { method: 'POST', body: JSON.stringify({ reason }) }),
  createMedicalInstitution: (data) => req('/medical-institutions', { method: 'POST', body: JSON.stringify(data) }),
  updateMedicalInstitution: (id, data) => req(`/medical-institutions/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  toggleMedicalInstitution: (id) => req(`/medical-institutions/${id}/toggle`, { method: 'PATCH' }),
  createMedicalDepartment: (data) => req('/medical-departments', { method: 'POST', body: JSON.stringify(data) }),
  updateMedicalDepartment: (id, data) => req(`/medical-departments/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  toggleMedicalDepartment: (id) => req(`/medical-departments/${id}/toggle`, { method: 'PATCH' }),
  createMedicalExpert: (data) => req('/medical-experts', { method: 'POST', body: JSON.stringify(data) }),
  updateMedicalExpert: (id, data) => req(`/medical-experts/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  toggleMedicalExpert: (id) => req(`/medical-experts/${id}/toggle`, { method: 'PATCH' }),
  medicalResourceKnowledge: (params = {}) => req('/medical-resource-knowledge?' + new URLSearchParams(params)),
  createMedicalResourceKnowledge: (data) => req('/medical-resource-knowledge', { method: 'POST', body: JSON.stringify(data) }),
  updateMedicalResourceKnowledge: (id, data) => req(`/medical-resource-knowledge/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  submitMedicalResourceKnowledge: (id, note = '') => req(`/medical-resource-knowledge/${id}/submit`, { method: 'PATCH', body: JSON.stringify({ note }) }),
  reviewMedicalResourceKnowledge: (id, action, note = '') => req(`/medical-resource-knowledge/${id}/review`, { method: 'PATCH', body: JSON.stringify({ action, note }) }),
  archiveMedicalResourceKnowledge: (id, note = '') => req(`/medical-resource-knowledge/${id}/archive`, { method: 'PATCH', body: JSON.stringify({ note }) }),
  reviseMedicalResourceKnowledge: (id) => req(`/medical-resource-knowledge/${id}/revise`, { method: 'POST' }),
  medicalDeliveryResources: (params = {}) => req('/medical-delivery-resources?' + new URLSearchParams(params)),
  createMedicalDeliveryResource: (data) => req('/medical-delivery-resources', { method: 'POST', body: JSON.stringify(data) }),
  updateMedicalDeliveryResource: (id, data) => req(`/medical-delivery-resources/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  toggleMedicalDeliveryResource: (id) => req(`/medical-delivery-resources/${id}/toggle`, { method: 'PATCH' }),

  // 会员标签
  memberTags:        ()         => req('/member-tags'),
  createMemberTag:   (data)     => req('/member-tags', { method: 'POST', body: JSON.stringify(data) }),
  updateMemberTag:   (id, data) => req(`/member-tags/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  toggleMemberTag:   (id)       => req(`/member-tags/${id}/toggle`, { method: 'PATCH' }),
  deleteMemberTag:   (id)       => req(`/member-tags/${id}`, { method: 'DELETE' }),

  // 会员来源
  memberSources:      ()         => req('/member-sources'),
  createMemberSource: (data)     => req('/member-sources', { method: 'POST', body: JSON.stringify(data) }),
  updateMemberSource: (id, data) => req(`/member-sources/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  toggleMemberSource: (id)       => req(`/member-sources/${id}/toggle`, { method: 'PATCH' }),
  deleteMemberSource: (id)       => req(`/member-sources/${id}`, { method: 'DELETE' }),

  // 会员类型（树形）
  memberTypesTree:       (clientBrand = '') => req('/member-types-tree?' + new URLSearchParams({ clientBrand })),
  createMemberTypeTree:  (data)     => req('/member-types-tree', { method: 'POST', body: JSON.stringify(data) }),
  updateMemberTypeTree:  (id, data) => req(`/member-types-tree/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  toggleMemberTypeTree:  (id)       => req(`/member-types-tree/${id}/toggle`, { method: 'PATCH' }),
  deleteMemberTypeTree:  (id)       => req(`/member-types-tree/${id}`, { method: 'DELETE' }),
  servicePackages:       ()         => req('/service-packages'),
  createServicePackage:  (data)     => req('/service-packages', { method: 'POST', body: JSON.stringify(data) }),
  updateServicePackage:  (id, data) => req(`/service-packages/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  toggleServicePackage:  (id)       => req(`/service-packages/${id}/toggle`, { method: 'PATCH' }),
  deleteServicePackage:  (id)       => req(`/service-packages/${id}`, { method: 'DELETE' }),

  // ── 项目设置 ────────────────────────────────────────────────

  // 分类管理
  reportClassification: (page = 1, name = '') => req('/report-classification?page=' + page + '&name=' + encodeURIComponent(name)),
  confirmReportClassification: data => req('/report-classification/confirm', { method: 'POST', body: JSON.stringify(data) }),
  removeClassificationRule: (id, ruleId) => req(`/categories/${id}/confirmed-rules/${ruleId}`, { method: 'DELETE' }),
  categories:        ()         => req('/categories'),
  createCategory:    (data)     => req('/categories', { method: 'POST', body: JSON.stringify(data) }),
  updateCategory:    (id, data) => req(`/categories/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteCategory:    (id)       => req(`/categories/${id}`, { method: 'DELETE' }),

  // 疾病名称库
  diseases:          (params = {}) => req('/diseases?' + new URLSearchParams(params).toString()),
  createDisease:     (data)     => req('/diseases', { method: 'POST', body: JSON.stringify(data) }),
  updateDisease:     (id, data) => req(`/diseases/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteDisease:     (id)       => req(`/diseases/${id}`, { method: 'DELETE' }),
  importDiseases:    (items)    => req('/diseases/import', { method: 'POST', body: JSON.stringify({ items }) }),

  // 检验项目
  labTestItems:      (params = {}) => req('/lab-test-items?' + new URLSearchParams(params).toString()),
  createLabTestItem: (data)     => req('/lab-test-items', { method: 'POST', body: JSON.stringify(data) }),
  updateLabTestItem: (id, data) => req(`/lab-test-items/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  toggleLabTestItem: (id)       => req(`/lab-test-items/${id}/toggle`, { method: 'PATCH' }),
  deleteLabTestItem: (id)       => req(`/lab-test-items/${id}`, { method: 'DELETE' }),

  // 检验医嘱
  labTestOrders:      (params = {}) => req('/lab-test-orders?' + new URLSearchParams(params).toString()),
  createLabTestOrder: (data)     => req('/lab-test-orders', { method: 'POST', body: JSON.stringify(data) }),
  updateLabTestOrder: (id, data) => req(`/lab-test-orders/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  toggleLabTestOrder: (id)       => req(`/lab-test-orders/${id}/toggle`, { method: 'PATCH' }),
  deleteLabTestOrder: (id)       => req(`/lab-test-orders/${id}`, { method: 'DELETE' }),

  // 检验套餐
  labTestPackages:      (params = {}) => req('/lab-test-packages?' + new URLSearchParams(params).toString()),
  createLabTestPackage: (data)     => req('/lab-test-packages', { method: 'POST', body: JSON.stringify(data) }),
  updateLabTestPackage: (id, data) => req(`/lab-test-packages/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  toggleLabTestPackage: (id)       => req(`/lab-test-packages/${id}/toggle`, { method: 'PATCH' }),
  deleteLabTestPackage: (id)       => req(`/lab-test-packages/${id}`, { method: 'DELETE' }),

  // 特殊检查项目
  specialExams:      (params = {}) => req('/special-exams?' + new URLSearchParams(params).toString()),
  createSpecialExam: (data)     => req('/special-exams', { method: 'POST', body: JSON.stringify(data) }),
  updateSpecialExam: (id, data) => req(`/special-exams/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  toggleSpecialExam: (id)       => req(`/special-exams/${id}/toggle`, { method: 'PATCH' }),
  deleteSpecialExam: (id)       => req(`/special-exams/${id}`, { method: 'DELETE' }),

  // 功能医学检测
  functionalMedicineTests:      (params = {}) => req('/functional-medicine-tests?' + new URLSearchParams(params).toString()),
  createFunctionalMedicineTest: (data)     => req('/functional-medicine-tests', { method: 'POST', body: JSON.stringify(data) }),
  updateFunctionalMedicineTest: (id, data) => req(`/functional-medicine-tests/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  toggleFunctionalMedicineTest: (id)       => req(`/functional-medicine-tests/${id}/toggle`, { method: 'PATCH' }),
  deleteFunctionalMedicineTest: (id)       => req(`/functional-medicine-tests/${id}`, { method: 'DELETE' }),

  // 服务项目
  serviceItems:      (params = {}) => req('/service-items?' + new URLSearchParams(params).toString()),
  createServiceItem: (data)     => req('/service-items', { method: 'POST', body: JSON.stringify(data) }),
  updateServiceItem: (id, data) => req(`/service-items/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  toggleServiceItem: (id)       => req(`/service-items/${id}/toggle`, { method: 'PATCH' }),
  deleteServiceItem: (id)       => req(`/service-items/${id}`, { method: 'DELETE' }),

  // 其他收费
  otherCharges:      (params = {}) => req('/other-charges?' + new URLSearchParams(params).toString()),
  createOtherCharge: (data)     => req('/other-charges', { method: 'POST', body: JSON.stringify(data) }),
  updateOtherCharge: (id, data) => req(`/other-charges/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  toggleOtherCharge: (id)       => req(`/other-charges/${id}/toggle`, { method: 'PATCH' }),
  deleteOtherCharge: (id)       => req(`/other-charges/${id}`, { method: 'DELETE' }),

  // 项目模板
  projectTemplates:      ()         => req('/project-templates'),
  createProjectTemplate: (data)     => req('/project-templates', { method: 'POST', body: JSON.stringify(data) }),
  updateProjectTemplate: (id, data) => req(`/project-templates/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteProjectTemplate: (id)       => req(`/project-templates/${id}`, { method: 'DELETE' }),

  // 随访表单
  followupForms:      ()         => req('/followup-forms'),
  createFollowupForm: (data)     => req('/followup-forms', { method: 'POST', body: JSON.stringify(data) }),
  updateFollowupForm: (id, data) => req(`/followup-forms/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  toggleFollowupForm: (id)       => req(`/followup-forms/${id}/toggle`, { method: 'PATCH' }),
  deleteFollowupForm: (id)       => req(`/followup-forms/${id}`, { method: 'DELETE' }),

  // 随访方案
  followupPlans:      ()         => req('/followup-plans'),
  createFollowupPlan: (data)     => req('/followup-plans', { method: 'POST', body: JSON.stringify(data) }),
  updateFollowupPlan: (id, data) => req(`/followup-plans/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  toggleFollowupPlan: (id)       => req(`/followup-plans/${id}/toggle`, { method: 'PATCH' }),
  reviewFollowupPlan: (id, reviewStatus) => req(`/followup-plans/${id}/review`, { method: 'PATCH', body: JSON.stringify({ reviewStatus }) }),
  deleteFollowupPlan: (id)       => req(`/followup-plans/${id}`, { method: 'DELETE' }),

  // 健康评分配置
  getScoringConfig:    ()     => req('/system-config/scoring'),
  updateScoringConfig: (data) => req('/system-config/scoring', { method: 'PUT', body: JSON.stringify(data) }),

  // AI 每日健康关怀开关
  getDailyCareConfig:    ()        => req('/system-config/daily-care'),
  updateDailyCareConfig: (enabled) => req('/system-config/daily-care', { method: 'PUT', body: JSON.stringify({ enabled }) }),
  getHealthAssistantConfig: () => req('/system-config/health-assistant'),
  updateHealthAssistantConfig: (data) => req('/system-config/health-assistant', { method: 'PUT', body: JSON.stringify(data) }),
  getSupplyWorkflowConfig: () => req('/system-config/supply-workflow'),
  updateSupplyWorkflowConfig: (data) => req('/system-config/supply-workflow', { method: 'PUT', body: JSON.stringify(data) }),
  getReviewExperienceConfig: () => req('/system-config/review-experience'),
  updateReviewExperienceConfig: (enabled) => req('/system-config/review-experience', { method: 'PUT', body: JSON.stringify({ enabled }) }),
  getHealthFundConfig:   ()        => req('/system-config/health-fund'),
  updateHealthFundConfig:(data)    => req('/system-config/health-fund', { method: 'PUT', body: JSON.stringify(data) }),
  getHealthFundReferrals:()        => req('/system-config/health-fund/referrals'),

  // 365 会员管理（需求20）
}
