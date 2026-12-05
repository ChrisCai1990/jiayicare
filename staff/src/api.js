import { clearEntryViews } from '../../shared/entryViews.mjs'
// 本地医护端也使用正式 HTTPS 域名：直接访问服务器 IP 会被重定向到 HTTPS，
// 随后因证书不匹配导致浏览器 fetch 失败。
import { resolveApiBase } from './utils/isolatedApiBase.mjs'
export const rehabAPI = {
  get: id => req(`/staff/patients/${id}/rehab`),
  send: (id, action, data) => req(`/staff/patients/${id}/rehab/${action}`, { method:'POST', body:JSON.stringify(data) }),
}
const BASE = resolveApiBase(import.meta.env)
export const API_ORIGIN = BASE.replace(/\/api$/, '')

export const getToken   = ()  => localStorage.getItem('jy_staff_token')
export const getSpecialtyLibrary = () => req('/staff/specialty-library')
export const setToken   = (t) => localStorage.setItem('jy_staff_token', t)
export const clearToken = ()  => {
  const token = getToken()
  const pushToken = localStorage.getItem('jy_staff_push_token')
  if (token && pushToken) {
    fetch(`${BASE}/staff/push-devices`, { method: 'DELETE', keepalive: true,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ token: pushToken }) }).catch(() => {})
  }
  localStorage.removeItem('jy_staff_push_token')
  localStorage.removeItem('jy_staff_push_marker')
  localStorage.removeItem('jy_staff_token')
  clearEntryViews()
  localStorage.removeItem('jy_staff_info')
}

async function waitForReportUpload(jobId) {
  const deadline = Date.now() + 30 * 60 * 1000
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 2000))
    const response = await req(`/staff/upload/report-file/${encodeURIComponent(jobId)}?poll=${Date.now()}`, { cache: 'no-store' })
    if (response.data?.state === 'done') return response.data
  }
  throw new Error('报告存储超时，请检查资料列表后重试')
}

let workbenchRefreshTimer

async function req(path, options = {}) {
  const token = getToken()
  const isFormData = options.body instanceof FormData
  const res = await fetch(`${BASE}${path}`, {
    ...options,
    headers: {
      ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
  })
  const data = await res.json().catch(() => {
    if (res.ok) throw new Error('服务返回内容异常，请稍后重试')
    return ({
    message: res.status === 504
      ? '生成请求等待超时，后台可能仍在处理。请稍后刷新查看结果，勿连续重复提交。'
      : `服务响应异常（${res.status}），请稍后重试`,
    })
  })
  if (res.status === 401) {
    // 仅当失败响应仍属于当前账号时才退出。账号切换期间，旧 token 的迟到响应
    // 不能清掉刚写入的新 token，也不能把新账号踢回登录页。
    if (getToken() === token) {
      clearToken()
      window.location.href = '/login'
    }
    throw new Error(data.message || 'Token 无效或已过期，请重新登录')
  }
  if (!res.ok) {
    const err = new Error(data.message || '请求失败')
    err.status = res.status
    for (const flag of ['needReportAudit', 'needDoctorAnalysis', 'needDietaryReview', 'needCheckupReports', 'generationInProgress']) {
      if (data[flag]) err[flag] = true
    }
    if (data.correctionField) err.correctionField = data.correctionField
    if (data.issueId) err.issueId = data.issueId
    if (data.checkupReadiness) err.checkupReadiness = data.checkupReadiness
    if (data.needConfirm) { err.needConfirm = true; err.approvedBy = data.approvedBy }
    throw err
  }
  if (!['GET', 'HEAD'].includes((options.method || 'GET').toUpperCase()) && getToken() === token) {
    window.clearTimeout(workbenchRefreshTimer)
    workbenchRefreshTimer = window.setTimeout(() => window.dispatchEvent(new Event('notif-refresh')), 250)
  }
  return data
}

const qs = (params) => new URLSearchParams(params).toString()

export const metabolicPilotAPI = {
  get: (include) => req(`/metabolic-pilot/staff${include?`?include=${encodeURIComponent(include)}`:''}`),
  owners: () => req('/metabolic-pilot/staff/owners'),
  assign: (id,data) => req(`/metabolic-pilot/staff/${id}/assign`,{method:'POST',body:JSON.stringify(data)}),
  resolve: (id,data) => req(`/metabolic-pilot/staff/${id}/resolve`,{method:'POST',body:JSON.stringify(data)}),
}
export const careFlowAPI = {
  task: id => req(`/staff/care-flow/task/${id}`),
  start: id => req(`/staff/care-flow/task/${id}/start`, {method:'POST',body:'{}'}),
  get: id => req(`/staff/care-flow/${id}`),
  action: (id,data) => req(`/staff/care-flow/${id}/action`,{method:'POST',body:JSON.stringify(data)}),
  generate: id => req(`/staff/care-flow/${id}/generate`,{method:'POST',body:'{}'}),
  upload: (id,data) => req(`/staff/care-flow/${id}/reports`,{method:'POST',body:data}),
}

export const serviceGroupAPI = {
  get: path => req('/staff/service-groups' + path),
  post: (path, data) => req('/staff/service-groups' + path, { method: 'POST', body: JSON.stringify(data) }),
  patch: (path, data) => req('/staff/service-groups' + path, { method: 'PATCH', body: JSON.stringify(data) }),
  upload: (id, data) => req(`/staff/service-groups/${id}/reports`, { method: 'POST', body: data }),
}

export const inAppServiceGroupAPI = {
  sendVoice:(id,audio,quotedMessageId=null)=>req(`/staff/in-app-service-groups/${encodeURIComponent(id)}/voice`,{method:'POST',timeout:60000,body:JSON.stringify({audio,quotedMessageId})}),
  speech:(id,audio)=>req(`/staff/in-app-service-groups/${encodeURIComponent(id)}/speech`,{method:'POST',timeout:60000,body:JSON.stringify({audio})}),
  transcribe: (id,messageId) => req(`/staff/in-app-service-groups/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}/transcribe`, {method:'POST',timeout:60000,body:JSON.stringify({})}),

  history: (id,query)=>req(`/staff/in-app-service-groups/${encodeURIComponent(id)}/history?${new URLSearchParams(query)}`),
  historyContext: (id,messageId)=>req(`/staff/in-app-service-groups/${encodeURIComponent(id)}/history/${encodeURIComponent(messageId)}/context`),
  lifecycle: () => req('/staff/in-app-service-groups/lifecycle'),
  confirm: data => req('/staff/in-app-service-groups/lifecycle/confirm', {method:'POST',body:JSON.stringify(data)}),
  reminders: () => req('/staff/in-app-service-groups/reminders'),
  presence: id => req(`/staff/in-app-service-groups/${id}/presence`, { method: 'POST' }),
  list: (page = 1, serviceType = '', status = 'active', q = '', groupId = '') => req(`/staff/in-app-service-groups?page=${page}&serviceType=${encodeURIComponent(serviceType)}&status=${status}&q=${encodeURIComponent(q)}&groupId=${encodeURIComponent(groupId)}`),
  configuration: (patientId, serviceType) => req(`/staff/in-app-service-groups/configuration/${encodeURIComponent(patientId)}?serviceType=${encodeURIComponent(serviceType)}`),
  configure: data => req('/staff/in-app-service-groups', { method: 'POST', body: JSON.stringify(data) }),
  messages: (id, before = '') => req(`/staff/in-app-service-groups/${encodeURIComponent(id)}/messages?before=${encodeURIComponent(before)}`),
  recall: (id, messageId) => req(`/staff/in-app-service-groups/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}/recall`, {method:'PATCH'}),
  send: (id, content, mentionIds = [], quotedMessageId = null) => req(`/staff/in-app-service-groups/${encodeURIComponent(id)}/messages`, {
    method: 'POST', body: JSON.stringify({ content, mentionIds, quotedMessageId }),
  }),
  sendFile: (id, file, content = '', quotedMessageId = null) => req(`/staff/in-app-service-groups/${encodeURIComponent(id)}/files`, {
    method: 'POST', timeout: 120000, body: JSON.stringify({ file, content, quotedMessageId }),
  }),
}

export const staffAPI = {
  aiWorkspaceStatus: () => req('/staff/ai-workspace/status'),
  aiWorkspaceDiscussions: () => req('/staff/ai-workspace/discussions'),
  saveAiWorkspaceDiscussion: discussion => req(`/staff/ai-workspace/discussions/${encodeURIComponent(discussion.id)}`, { method: 'PUT', body: JSON.stringify(discussion) }),
  deleteAiWorkspaceDiscussion: id => req(`/staff/ai-workspace/discussions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  aiWorkspaceChat: (mode, messages, webSearch = false, attachment = null) => req('/staff/ai-workspace/chat', { method: 'POST', body: JSON.stringify({ mode, messages, webSearch, attachment }) }),
  getAssignedFeedback: (params = {}) => req('/feedback/assigned?' + new URLSearchParams(params)),
  submitFeedbackResult: (id, data) => req(`/feedback/${id}/result`, { method: 'POST', body: JSON.stringify(data) }),
  expertConsultationCases: (filters = {}) => req('/expert-consultations/staff?' + new URLSearchParams(filters)),
  createExpertConsultation: data => req('/expert-consultations/staff', { method: 'POST', body: JSON.stringify(data) }),
  consultationDictation: (patientId, caseId, audio) => req('/expert-consultations/staff/dictation', { method:'POST', timeout:60000, body:JSON.stringify({patientId, caseId, audio}) }),
  expertConsultationMaterialOptions: patientId => req(`/expert-consultations/staff/material-options/${patientId}`),
  expertConsultationExperts: type => req('/expert-consultations/staff/experts' + (type ? '?type=' + encodeURIComponent(type) : '')),
  expertConsultationCaseExperts: id => req(`/expert-consultations/staff/${id}/experts`),
  expertConsultationSupplementOptions: id => req(`/expert-consultations/staff/${id}/supplement-options`),
  uploadConsultationAttachment: (caseId,file) => {
    const body = new FormData()
    body.append('file',file)
    return req(`/expert-consultations/staff/${caseId}/attachments`, {method:'POST',body})
  },
  async consultationAttachmentBlob(key) {
    const [,caseId,filename] = key.split('/')
    const response = await fetch(`${BASE}/expert-consultations/staff/${encodeURIComponent(caseId)}/attachments/${encodeURIComponent(filename)}`,
      {headers:{Authorization:'Bearer '+getToken()}})
    if (!response.ok) throw new Error('无法读取本次转介附件，请重新打开或刷新页面')
    return response.blob()
  },
  expertConsultationMaterials: id => req(`/expert-consultations/staff/${id}/materials`),
  expertConsultationReferrals: id => req(`/expert-consultations/staff/${id}/referrals`),
  expertConsultationReferralDetail: id => req(`/expert-consultations/staff/${id}/referral-detail`),
  expertConsultationAction: (id, action, data) => req(`/expert-consultations/staff/${id}/${action}`, { method: 'POST', body: JSON.stringify(data) }),
  availability: params => req('/staff/availability?' + qs(params)),
  teamAvailability: params => req('/staff/availability/team?' + qs(params)),
  scheduleBookings: params => req('/staff/availability/bookings?' + qs(params)),
  createScheduleBooking: data => req('/staff/availability/bookings', { method: 'POST', body: JSON.stringify(data) }),
  cancelScheduleBooking: id => req('/staff/availability/bookings/' + encodeURIComponent(id) + '/cancel', { method: 'POST' }),
  createAvailability: data => req('/staff/availability', { method: 'POST', body: JSON.stringify(data) }),
  createAvailabilityBatch: data => req('/staff/availability/batch', { method: 'POST', body: JSON.stringify(data) }),
  createAvailabilityDayPlan: data => req('/staff/availability/day-plan', { method: 'POST', body: JSON.stringify(data) }),
  copyPreviousWeekAvailability: data => req('/staff/availability/copy-week', { method: 'POST', body: JSON.stringify(data) }),
  deleteAvailability: id => req('/staff/availability/' + encodeURIComponent(id), { method: 'DELETE' }),
  inventory: () => req('/staff/inventory'),
  inventoryPeople: () => req('/staff/inventory/people'),
  inventoryUsers: q => req(`/staff/inventory/users?q=${encodeURIComponent(q)}`),
  inventoryUser: id => req("/staff/inventory/users/" + encodeURIComponent(id)),
  inventoryEntry: data => req('/staff/inventory/entries', { method: 'POST', body: JSON.stringify(data) }),
  inventoryDispatches: view => req(`/staff/inventory/dispatches?view=${view}`),
  completeInventoryDispatch: (id, data) => req(`/staff/inventory/dispatches/${id}/complete`, { method: 'POST', body: JSON.stringify(data) }),
  cancelInventoryDispatch: (id, reason) => req(`/staff/inventory/dispatches/${id}/cancel`, { method: 'POST', body: JSON.stringify({ reason }) }),
  correctInventoryEntry: (id, data) => req(`/staff/inventory/entries/${id}/correct`, { method: 'POST', body: JSON.stringify(data) }),
  patientInventoryConsumption: id => req(`/staff/inventory/patients/${id}/consumption`),
  clinicalStandardUpdates: () => req('/staff/clinical-standards'),
  reviewClinicalStandardUpdate: (id, data) => req(`/staff/clinical-standards/${id}/review`, { method: 'POST', body: JSON.stringify(data) }),
  previewAnnualLifestyle: (id,index) => req(`/staff/annual-plans/${id}/lifestyle-interview-preview?index=${index}`),
  getServiceSupervision: (p = {}) => req('/staff/service-supervision?' + qs(p)),
  getSupervisionTask: id => req(`/staff/service-supervision/tasks/${id}`),
  sendServiceSupervision: data => req('/staff/service-supervision/requests', { method: 'POST', body: JSON.stringify(data) }),
  respondServiceSupervision: (id, data) => req(`/staff/service-supervision/requests/${id}/respond`, { method: 'POST', body: JSON.stringify(data) }),
  retryInitialArchive: id => req(`/staff/patients/${id}/initial-archive-review/retry`, {method:'POST',body:'{}'}),
  initialArchiveReviewFields: () => req('/staff/patients/initial-archive-review-fields'),
  saveCoreArchive: (id, section, data) => req(`/staff/patients/${id}/core-health-archive/${section}`, { method: 'PUT', body: JSON.stringify(data) }),
  reviewInitialArchive: (id, section, data) => req(`/staff/patients/${id}/initial-archive-review/${section}`, { method: 'PUT', body: JSON.stringify(data) }),
  importArchiveMedications: id => req(`/staff/patients/${id}/initial-archive-review/medication/import`, { method: 'POST', body: '{}' }),
  reviewChildArchive: (id, responseId, data) => req(`/staff/patients/${id}/child-archive/${responseId}/review`, { method: 'PUT', body: JSON.stringify(data) }),
  updateChildArchive: (id, data) => req(`/staff/patients/${id}/child-archive/manual`, { method: 'PUT', body: JSON.stringify(data) }),
  retryChildArchive: id => req(`/staff/patients/${id}/child-archive/retry`, { method: 'POST', body: '{}' }),
  verifyChildGuardian: (id, linkId, note) => req(`/staff/patients/${id}/child-guardians/${linkId}/verify`, { method: 'POST', body: JSON.stringify({ note }) }),
  linkChildGuardian: (id, data) => req(`/staff/patients/${id}/child-guardians/link`, { method: 'POST', body: JSON.stringify(data) }),
  addChildStandardRecord: (id, data) => req(`/staff/patients/${id}/child-archive/standard-records`, { method: 'POST', body: JSON.stringify(data) }),
  getOrderShipments: (p = {}) => req('/staff/order-shipments?' + qs(p)),
  shipOrder: (id, data) => req(`/staff/order-shipments/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  // Auth
  login: (username, password) => req('/staff/login', { method: 'POST', body: JSON.stringify({ username, password }) }),
  me: () => req('/staff/me'),

  // Patients
  getCardCustody: id => req(`/staff/patients/${id}/card-custody`),
  saveCardCustody: (id, data) => req(`/staff/patients/${id}/card-custody`, { method: 'POST', body: JSON.stringify(data) }),
  getPatients:        (p = {}) => req('/staff/patients?' + qs(p)),
  getWecomKfUnboundContacts: () => req('/staff/wecom-kf/unbound-contacts'),
  bindWecomKfContact: (data) => req('/staff/wecom-kf/contacts', { method: 'POST', body: JSON.stringify(data) }),
  getPatient:         (id)     => req(`/staff/patients/${id}`),
  getWeightProgressPhotos: id => req(`/staff/patients/${id}/weight-progress-photos`),
  addWeightProgressPhoto: (id, fields, photo) => {
    const body = new FormData()
    Object.entries(fields).forEach(([key, value]) => body.append(key, value == null ? '' : String(value)))
    body.append('photo', photo)
    return req(`/staff/patients/${id}/weight-progress-photos`, { method: 'POST', body })
  },
  deleteWeightProgressPhoto: (id, photoId) => req(`/staff/patients/${id}/weight-progress-photos/${photoId}`, { method: 'DELETE' }),
  getMdtPackets:      (id)     => req(`/staff/patients/${id}/mdt-packets`),
  getMdtSourceDraft:  (id, selectedReportIds) => req(`/staff/patients/${id}/mdt-packets/source-draft`, { method: 'POST', body: JSON.stringify({ selectedReportIds }) }),
  createMdtPacket:    (id, data) => req(`/staff/patients/${id}/mdt-packets`, { method: 'POST', body: JSON.stringify(data) }),
  updateMdtPacket:    (id, packetId, data) => req(`/staff/patients/${id}/mdt-packets/${packetId}`, { method: 'PUT', body: JSON.stringify(data) }),
  reviewMdtPacket:    (id, packetId, version) => req(`/staff/patients/${id}/mdt-packets/${packetId}/review`, { method: 'POST', body: JSON.stringify({ version }) }),
  organizeMdtPacket:  (id, packetId, version) => req(`/staff/patients/${id}/mdt-packets/${packetId}/organize`, { method: 'POST', body: JSON.stringify({ version }) }),
  createPatient:      (data)   => req('/staff/patients', { method: 'POST', body: JSON.stringify(data) }),
  updatePatient:      (id, d)  => req(`/staff/patients/${id}`, { method: 'PUT', body: JSON.stringify(d) }),
  updateMedicalRecordSummary: (id, d) => req(`/staff/patients/${id}/medical-record/summary`, { method: 'PUT', body: JSON.stringify(d) }),
  addMedicalCourseEntry: (id, d) => req(`/staff/patients/${id}/medical-record/course-entries`, { method: 'POST', body: JSON.stringify(d) }),
  updateDiseaseRecordSummary: (id, d) => req(`/staff/patients/${id}/disease-records/summary`, { method: 'PUT', body: JSON.stringify(d) }),
  linkDiseaseReport: (id,recordId,data) => req(`/staff/patients/${id}/disease-records/${recordId}/report-links`, { method:'POST', body:JSON.stringify(data) }),
  generateDiseaseStage: (id, recordId, cutoff) => req(`/staff/patients/${id}/disease-records/${recordId}/stage-draft`, { method:'POST', body:JSON.stringify({ cutoff }) }),
  confirmDiseaseStage: (id, recordId, data) => req(`/staff/patients/${id}/disease-records/${recordId}/stages`, { method:'POST', body:JSON.stringify(data) }),
  generateDiseaseSummary: (id, recordId) => req(`/staff/patients/${id}/disease-records/${recordId}/summary-draft`, { method: 'POST' }),
  getDiseaseActivity: id => req(`/staff/patients/${id}/disease-activity`),
  linkDiseaseService: (id, recordId, key, action = 'link') => req(`/staff/patients/${id}/disease-records/${recordId}/service-links`, { method: 'POST', body: JSON.stringify({ key, action }) }),
  addDiseaseCourseEntry: (id, d) => req(`/staff/patients/${id}/disease-records/course-entries`, { method: 'POST', body: JSON.stringify(d) }),
  deleteDiseaseRecord: (id, recordId) => req(`/staff/patients/${id}/disease-records/${recordId}`, { method: 'DELETE' }),
  removeDiseaseGroup: (id, diseaseName) => req(`/staff/patients/${id}/disease-record-by-name`, { method: 'DELETE', body: JSON.stringify({ diseaseName }) }),
  mergeDiseaseCourseEntries: (id, recordId, d) => req('/staff/patients/' + id + '/disease-records/' + recordId + '/course-entries/merge', { method:'POST', body:JSON.stringify(d) }),
  cancelDiseaseCourseEntry: (id, recordId, entryId, d) => req(`/staff/patients/${id}/disease-records/${recordId}/course-entries/${entryId}/cancel`, { method:'POST', body:JSON.stringify(d) }),
  updateDiseaseCourseEntry: (id, recordId, entryId, d) => req(`/staff/patients/${id}/disease-records/${recordId}/course-entries/${entryId}`, { method: 'PUT', body: JSON.stringify(d) }),
  generateHealthRiskTags: id => req(`/staff/patients/${id}/health-risk-tags/generate`, { method: 'POST' }),
  reviewHealthRiskTags: (id, tags) => req(`/staff/patients/${id}/health-risk-tags/review`, { method: 'PUT', body: JSON.stringify({ tags }) }),
  recalculateScore:   (id)     => req(`/staff/patients/${id}/recalculate-score`, { method: 'POST' }),
  confirmStandardAssessment: (id, disease, expected) => req(`/staff/patients/${id}/standard-assessments/confirm`, { method: 'POST', body: JSON.stringify({ disease, expected }) }),
  serviceOptions:     (clientBrand = '') => req('/staff/service-options?' + qs({ clientBrand })),
  memberTypeOptions:  (clientBrand = '') => req('/staff/member-type-options?' + qs({ clientBrand })),
  memberSourceOptions:()       => req('/staff/member-source-options'),  // 会员来源下拉选项（admin配置）
  searchRegistered:   (q)      => req('/staff/patients/search-registered?q=' + encodeURIComponent(q || '')),
  assignPatient:      (data)   => req('/staff/patients/assign', { method: 'POST', body: JSON.stringify(data) }),
  createInsuranceCase:(id, d)  => req(`/staff/patients/${id}/insurance-cases`, { method: 'POST', body: JSON.stringify(d) }),

  // Follow-ups
  getFollowUps:        (p = {}) => req('/staff/followups?' + qs(p)),
  getServiceTasks:     (p = {}) => req('/staff/service-tasks?' + qs(p)),
  assignOutpatientInitialManager: (planId, managerId) => req(`/staff/plans/${planId}/outpatient-initial-assignment`, { method: 'PATCH', body: JSON.stringify({ managerId }) }),
  getNutritionAssessmentConfig: () => req('/staff/nutrition-assessments/config'),
  getNutritionAssessments: (p = {}) => req('/staff/nutrition-assessments?' + qs(p)),
  getNutritionAssessmentEligibleOrders: (patientId) => req('/staff/nutrition-assessments/eligible-orders?' + qs({ patientId })),
  createNutritionAssessment: d => req('/staff/nutrition-assessments', { method: 'POST', body: JSON.stringify(d) }),
  bookNutritionAssessment: (id, d) => req('/staff/nutrition-assessments/' + id + '/booking', { method: 'POST', body: JSON.stringify(d) }),
  completeNutritionAssessment: (id, d) => req('/staff/nutrition-assessments/' + id + '/complete', { method: 'POST', body: JSON.stringify(d) }),
  ensureNutritionAssessmentExecutionTask: id => req(`/staff/nutrition-assessments/${id}/execution-task`, { method: 'POST' }),
  cancelNutritionAssessment: (id, d) => req('/staff/nutrition-assessments/' + id + '/cancel', { method: 'POST', body: JSON.stringify(d) }),
    confirmMedicalAssistClosure: (id, conclusion) => req(`/staff/medical-assist-closures/${id}/confirm`, { method: 'POST', body: JSON.stringify({ conclusion }) }),
  getMedicalAssistProgress: (p = {}) => req('/staff/medical-assist-progress?' + qs(p)),
  getLifestyleInterview: id => req(`/staff/followups/${id}/lifestyle-interview`),
  saveLifestyleInterview: (id, data) => req(`/staff/followups/${id}/lifestyle-interview`, {method:'POST',body:JSON.stringify(data)}),
  getPatientFollowUps: (id, p={})=> req(`/staff/patients/${id}/followups?` + qs(p)),
  getRelatedReportFollowUps: id => req(`/staff/report-followups/${id}/related-followups`),
  getRelatedReportFollowUpDetail: (draftId, taskId) => req(`/staff/report-followups/${draftId}/related-followups/${taskId}`),
  createFollowUp:      (data)   => req('/staff/followups', { method: 'POST', body: JSON.stringify(data) }),
  continueFollowUp:    (id, data) => req(`/staff/followups/${id}/continue`, { method: 'POST', body: JSON.stringify(data) }),
  updateFollowUp:      (id, d)  => req(`/staff/followups/${id}`, { method: 'PUT', body: JSON.stringify(d) }),
  updateNutritionService: (id, data) => req(`/staff/followups/${id}/nutrition-service`, { method: 'POST', body: JSON.stringify(data) }),
  getBodyCompInvitationOptions: id => req(`/staff/followups/${id}/body-composition-options`),
  completeBodyCompInvitation: (id, data) => req(`/staff/followups/${id}/body-composition-complete`, { method: 'POST', body: JSON.stringify(data) }),
  rescheduleBodyCompInvitation: (id, data) => req(`/staff/followups/${id}/body-composition-reschedule`, { method: 'POST', body: JSON.stringify(data) }),
  deferMedicalFollowUp: (id, data) => req(`/staff/followups/${id}/defer-to-next`, { method: 'POST', body: JSON.stringify(data) }),
  completeMonitoringFollowUp: (id, d) => req(`/staff/followups/${id}/monitoring-result`, { method: 'POST', body: JSON.stringify(d) }),
  getDecisionReferralTask: id => req(`/staff/decision-referral/tasks/${id}`),
  getDecisionReferralCoordinators: () => req('/staff/decision-referral/coordinators'),
  advanceDecisionReferral: (id, data) => req(`/staff/decision-referral/tasks/${id}/advance`, { method: 'POST', body: JSON.stringify(data) }),
  requestDecisionReferralRevision: (id, note, referralId) => req(`/staff/decision-referral/tasks/${id}/request-revision`, { method: 'POST', body: JSON.stringify({ note, referralId }) }),
  getDecisionReferralReport: (referralId, reportId) => req(`/staff/decision-referral/referrals/${referralId}/reports/${reportId}`),
  saveDecisionReferralMembers: (referralId, details) => req(`/staff/decision-referral/referrals/${referralId}/members`, { method: 'PATCH', body: JSON.stringify(details) }),
  deferMedicationProxy: (id, note) => req(`/staff/followups/${id}/medication-defer`, { method: 'POST', body: JSON.stringify({ note }) }),
  rescheduleExpertAppointment: (id, data) => req(`/staff/followups/${id}/expert-appointment/reschedule`, { method: 'POST', body: JSON.stringify(data) }),
  saveFollowUpProgress: (id, d) => req(`/staff/followups/${id}/progress`, { method: 'POST', body: JSON.stringify(d) }),
  reviewFollowUpOutcome: (id, d) => req(`/staff/followups/${id}/outcome-review`, { method: 'POST', body: JSON.stringify(d) }),
  getFollowUpOutcomeCandidates: id => req(`/staff/followups/${id}/outcome-candidates`),
  getCheckupOutcomeContext: id => req(`/staff/followups/${id}/checkup-outcome-context`),
  getFollowUpServiceOptions: id => req(`/staff/followups/${id}/service-link-options`),
  confirmAnnualBooking: (id, data) => req(`/staff/followups/${id}/annual-booking`, { method: 'POST', body: JSON.stringify(data) }),
  getAnnualDispatch: id => req(`/staff/followups/${id}/annual-dispatch`),
  annualDispatch: (id, data) => req(`/staff/followups/${id}/annual-dispatch`, { method: 'POST', body: JSON.stringify(data) }),
  annualDispatchResult: (id, data) => req(`/staff/followups/${id}/annual-dispatch-result`, { method: 'POST', body: JSON.stringify(data) }),
  annualDispatchReview: (id, data) => req(`/staff/followups/${id}/annual-dispatch-review`, { method: 'POST', body: JSON.stringify(data) }),
  getOnsiteBookings: id => req(`/staff/followups/${id}/onsite-bookings`),
  saveOnsiteBooking: (id, data) => req(`/staff/followups/${id}/onsite-bookings`, { method: 'POST', body: JSON.stringify(data) }),
  getCheckupPreparation: id => req(`/staff/followups/${id}/checkup-preparation`),
  getCheckupPreparationReadiness: id => req(`/staff/followups/${id}/checkup-preparation/readiness`),
  getCheckupPreparationServices: id => req(`/staff/followups/${id}/checkup-preparation/services`),
  linkCheckupPreparationService: (id, data) => req(`/staff/followups/${id}/checkup-preparation/service-link`, { method: 'POST', body: JSON.stringify(data) }),
  activateCheckupPreparation: id => req(`/staff/followups/${id}/checkup-preparation/activate`, { method: 'POST' }),
  retryCheckupCompletion: id => req(`/staff/followups/${id}/checkup-preparation/completion-retry`, { method: 'POST' }),
  recoverCheckupPreparationActivation: (id, data) => req(`/staff/followups/${id}/checkup-preparation/activation-recover`, { method: 'POST', body: JSON.stringify(data) }),
  getCheckupPreparationAddons: id => req(`/staff/followups/${id}/checkup-preparation/addons`),
  generateCheckupPreparationAddons: (id, data) => req(`/staff/followups/${id}/checkup-preparation/addons`, { method: 'POST', body: JSON.stringify(data) }),
  reviewCheckupPreparationAddons: (id, data) => req(`/staff/followups/${id}/checkup-preparation/addons/review`, { method: 'POST', body: JSON.stringify(data) }),
  recoverCheckupPreparationAddons: (id, data) => req(`/staff/followups/${id}/checkup-preparation/addons/recover`, { method: 'POST', body: JSON.stringify(data) }),
  createCheckupPreparationDraft: (id, data) => req(`/staff/followups/${id}/checkup-preparation/draft`, { method: 'POST', body: JSON.stringify(data) }),
  saveCheckupPreparation: (id, data) => req(`/staff/followups/${id}/checkup-preparation`, { method: 'PUT', body: JSON.stringify(data) }),
  linkFollowUpService: (id, data) => req(`/staff/followups/${id}/service-link`, { method: 'POST', body: JSON.stringify(data) }),
  generateOutpatientFollowUpDraft: (id) => req(`/staff/followups/${id}/outpatient-ai-draft`, { method: 'POST' }),
  generateCheckupAppointmentFollowUpDraft: (id, formData) => req(`/staff/followups/${id}/checkup-appointment-ai-draft`, { method: 'POST', body: JSON.stringify({ formData }) }),
  returnFollowUpToPrevious: (id, reason) => req(`/staff/followups/${id}/return-previous`, { method: 'POST', body: JSON.stringify({ reason }) }),
  deleteFollowUp:      (id, reason) => req(`/staff/followups/${id}`, { method: 'DELETE', body: JSON.stringify({ reason }) }),
  reviewFollowUp:      (id, d)  => req(`/staff/followups/${id}/review`, { method: 'PATCH', body: JSON.stringify(d) }),

  // Health Plans
  getPlans:       (p = {}) => req('/staff/plans?' + qs(p)),
  getPlan:        (id)     => req(`/staff/plans/${id}`),
  hospitalMail: (path, method = 'GET', data) => req('/staff/hospital-mail' + path, {
    method, ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  }),
  searchPlanCatalogItems: (q) => req(`/staff/plan-catalog-items?${qs({ q })}`),
  createPlan:     (data)   => req('/staff/plans', { method: 'POST', body: JSON.stringify(data) }),
  updatePlan:     (id, d)  => req(`/staff/plans/${id}`, { method: 'PUT', body: JSON.stringify(d) }),
  syncCheckupTemplate: (id, templateId) => req(`/staff/plans/${id}/sync-checkup-template`, { method: 'POST', body: JSON.stringify({ templateId }) }),
  regenerateMedicalAssistPurposes: (id) => req(`/staff/plans/${id}/regenerate-medical-assist-purposes`, { method: 'POST' }),
  deletePlan:     (id, reason) => req(`/staff/plans/${id}`, { method: 'DELETE', body: JSON.stringify({ reason }) }),
  sendCheckupNotice: id => req(`/staff/plans/${id}/checkup-preparation-notice`, { method: 'POST' }),
  pushPlan:       (id)     => req(`/staff/plans/${id}/push`, { method: 'PATCH' }),
  decideWorkflowModule: (planId, moduleId, data) => req(`/staff/plans/${planId}/workflow-modules/${moduleId}/decision`, { method: 'PATCH', body: JSON.stringify(data) }),
  getFollowUpPlans: ()     => req('/staff/followup-plans'),
  // AI体检方案讨论区
  addPlanDiscussion:      (id, content, images) => req(`/staff/plans/${id}/discussions`, { method: 'POST', body: JSON.stringify({ content, images }) }),
  deletePlanDiscussion:   (id, index) => req(`/staff/plans/${id}/discussions/${index}`, { method: 'DELETE' }),
  generatePlanDiscussionReply: (id) => req(`/staff/plans/${id}/discussions/ai-reply`, { method: 'POST' }),
  updatePlanItem: (planId, itemId, d) => req(`/staff/plans/${planId}/items/${itemId}`, { method: 'PATCH', body: JSON.stringify(d) }),
  getCheckupScreeningReconciliation: id => req(`/staff/plans/${id}/screening-reconciliation`),
  reconcileCheckupScreening: id => req(`/staff/plans/${id}/screening-reconciliation`, { method: 'POST' }),

  // Medical Reports
  getReports:    (p = {}) => req('/staff/medical-reports?' + qs(p)),
  getReport:     (id)     => req(`/staff/medical-reports/${id}`),
  resolveReportPlanConflict: (id, data) => req(`/staff/medical-reports/${id}/plan-item-conflict/resolve`, { method: 'POST', body: JSON.stringify(data) }),
  reportReviewActivity: (id, data) => req(`/staff/medical-reports/${id}/review-activity`, { method: 'POST', body: JSON.stringify(data) }),
  uploadReport:  (data)   => req('/staff/medical-reports', { method: 'POST', body: JSON.stringify(data) }),
  organizeReport: (data) => req('/staff/medical-reports/organize', { method: 'POST', body: JSON.stringify(data) }),
  classifyClinicalFiles: (id) => req(`/staff/medical-reports/${id}/classify-clinical-files`, { method: 'POST' }),
  completeClinicalSplit: (id, childReportIds) => req(`/staff/medical-reports/${id}/complete-clinical-split`, { method: 'POST', body: JSON.stringify({ childReportIds }) }),
  materializeLegacyDiseaseRecords: (patientId) => req(`/staff/patients/${patientId}/disease-records/materialize-legacy`, { method: 'POST' }),
  // 健康顾问健康档案查看确认（2026-07-28改造，不再逐份审核报告数据本身）
  getPendingDoctorAuditReports: (patientId) => req(`/staff/patients/${patientId}/reports/pending-doctor-audit`),
  confirmArchiveReview: (patientId) => req(`/staff/patients/${patientId}/archive-review`, { method: 'POST' }),
  markReportFamilyDoctorViewed: (reportId) => req(`/staff/medical-reports/${reportId}/family-doctor-view`, { method: 'PATCH' }),
  // 膳食调查问卷营养师复核
  nutritionistReviewResponse: (patientId, responseId) => req(`/staff/patients/${patientId}/questionnaire-responses/${responseId}/nutritionist-review`, { method: 'POST' }),
  // 上传报告后自动识别机构/日期回填表单
  quickMetaFromReportFile: (patientId, url, mimeType) => req('/staff/upload/quick-meta', { method: 'POST', body: JSON.stringify({ patientId, url, mimeType }) }),
  uploadReportFile: (file, onProgress, reportMetadata, onAccepted) => new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `${BASE}/staff/upload/report-file`)
    const token = getToken()
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`)
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round(e.loaded / e.total * 100)) }
    xhr.onload = () => {
      let res
      try { res = JSON.parse(xhr.responseText) } catch {
        reject(new Error(xhr.status === 413 ? '文件超过服务器上传限制（100MB）' : `上传服务响应异常（${xhr.status}）`))
        return
      }
      if (xhr.status === 401) { clearToken(); window.location.href = '/login'; reject(new Error('Token 无效')) }
      else if (xhr.status >= 400) reject(new Error(res.message || '上传失败'))
      else if (res.data?.jobId) {
        onAccepted?.()
        if (reportMetadata) resolve({ state: 'accepted', jobId: res.data.jobId })
        else waitForReportUpload(res.data.jobId).then(resolve, reject)
      }
      else resolve(res.data)
    }
    xhr.onerror = () => reject(new Error('网络错误，上传失败'))
    const fd = new FormData()
    fd.append('file', file)
    if (reportMetadata) fd.append('reportMetadata', JSON.stringify(reportMetadata))
    xhr.send(fd)
  }),
  getReportUploadStatus: (jobId) => req(`/staff/upload/report-file/${encodeURIComponent(jobId)}?poll=${Date.now()}`, { cache: 'no-store' }),
  uploadReportWithProgress: (data, onProgress) => new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `${BASE}/staff/medical-reports`)
    xhr.setRequestHeader('Content-Type', 'application/json')
    const token = getToken()
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`)
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round(e.loaded / e.total * 100)) }
    xhr.onload = () => {
      const res = JSON.parse(xhr.responseText)
      if (xhr.status === 401) { clearToken(); window.location.href = '/login'; reject(new Error('Token 无效或已过期')) }
      else if (xhr.status >= 400) reject(new Error(res.message || '上传失败'))
      else resolve(res)
    }
    xhr.onerror = () => reject(new Error('网络错误，上传失败'))
    xhr.send(JSON.stringify(data))
  }),
  auditReport:   (id, d)  => req(`/staff/medical-reports/${id}/audit`, { method: 'PATCH', body: JSON.stringify(d) }),
  archiveReportOnly: (id, sourceReportId) => req(`/staff/medical-reports/${id}/archive-only`, { method: 'PATCH', body: JSON.stringify({ sourceReportId }) }),
  markDuplicateReport: (id, sourceReportId, reason) => req(`/staff/medical-reports/${id}/duplicate`, { method: 'PATCH', body: JSON.stringify({ sourceReportId, reason }) }),
  returnReportToManager: (id, reason) => req(`/staff/medical-reports/${id}/advisor-return`, { method: 'PATCH', body: JSON.stringify({ reason }) }),
  confirmReportInterpretation: id => req(`/staff/medical-reports/${id}/advisor-confirm`, { method: 'PATCH' }),
  confirmPatientReportInterpretations: (patientId, reportIds) => req(`/staff/patients/${patientId}/reports/advisor-confirm`, { method: 'PATCH', body: JSON.stringify({ reportIds }) }),
  updateReport:  (id, d)  => req(`/staff/medical-reports/${id}`,       { method: 'PATCH', body: JSON.stringify(d) }),
  correctReportCategory: (id, data) => req(`/staff/medical-reports/${id}/category-correction`, { method: 'PATCH', body: JSON.stringify(data) }),
  updateReportPageDate: (id, page, date) => req(`/staff/medical-reports/${id}/page-dates/${page}`, { method: 'PATCH', body: JSON.stringify({ date }) }),
  updateReportItem: (id, itemId, d) => req(`/staff/medical-reports/${id}/items/${itemId}`, { method: 'PATCH', body: JSON.stringify(d) }),
  deleteReport:  (id, reason) => req(`/staff/medical-reports/${id}`, { method: 'DELETE', body: JSON.stringify({ reason }) }),
  parseReportAI: (id, data = {}) => req(`/staff/medical-reports/${id}/parse-ai`, { method: 'POST', body: JSON.stringify(data) }),
  parseReportPageAI: (id, pageNum) => req(`/staff/medical-reports/${id}/parse-page`, { method: 'POST', body: JSON.stringify({ pageNum }) }),
  reclassifyReport: (patientId, reportId) => req(`/staff/patients/${patientId}/reports/${reportId}/reclassify`, { method: 'POST', body: JSON.stringify({ refreshAutomatic: true }) }),
  getScreeningCatalog: () => req('/staff/screening-catalog'),
  generateHealthCourseDraft: (reportId, force = false) => req(`/staff/medical-reports/${reportId}/health-course-draft`, { method:'POST', body:JSON.stringify({ force }) }),
  reviewHealthCourseDraft: (reportId, data) => req(`/staff/medical-reports/${reportId}/health-course-draft`, { method:'PUT', body:JSON.stringify(data) }),
  revokeHealthCourseArchive: (reportId, data) => req(`/staff/medical-reports/${reportId}/health-course-revoke`, { method:'POST', body:JSON.stringify(data) }),

  // Upload
  uploadImage: (file) => {
    const fd = new FormData(); fd.append('image', file);
    return req('/staff/upload/image', { method: 'POST', body: fd });
  },

  // 客户级 AI 辅助研判（供应商可切换，专题与结论保存在本系统）
  getAiCaseReviewProviders: () => req('/staff/ai-case-review/providers'),
  getAiCaseReviewTemplates: () => req('/staff/ai-case-review/templates'),
  getPhaseAssessments: (patientId, assessmentId = '') => req(`/staff/patients/${patientId}/phase-assessments${assessmentId ? `?assessmentId=${encodeURIComponent(assessmentId)}` : ''}`),
  getPhaseMetricReferences: (patientId,period) => req(`/staff/patients/${patientId}/phase-metric-references?period=${period}`),
  getAnnualServicePeriod: planId => req(`/staff/annual-plans/${planId}/service-period`),
  retryAnnualServicePeriod: planId => req(`/staff/annual-plans/${planId}/service-period/retry`, { method: 'POST', body: '{}' }),
  annualServicePeriodCorrection: (planId, action, data) => req(`/staff/annual-plans/${planId}/service-period/corrections${action ? `/${action}` : ''}`, { method: 'POST', body: JSON.stringify(data) }),
  confirmAnnualServicePeriod: (planId, data) => req(`/staff/annual-plans/${planId}/service-period`, { method: 'POST', body: JSON.stringify(data) }),
  generatePhaseAssessment: (patientId, mode = 'routine', domain = 'comprehensive', frequency = 'quarterly') => req(`/staff/patients/${patientId}/phase-assessments/generate`, { method: 'POST', body: JSON.stringify({ mode, domain, frequency }) }),
  reviewPhaseAssessment: (patientId, assessmentId, data) => req(`/staff/patients/${patientId}/phase-assessments/${assessmentId}`, { method: 'PATCH', body: JSON.stringify(data) }),
  getAiCaseReviews: (patientId) => req(`/staff/patients/${patientId}/ai-case-reviews`),
  getAnnualManagementDecisions: (patientId, year) => req(`/staff/patients/${patientId}/annual-management-decisions?year=${year}`),
  draftAnnualManagementDecision: (patientId, data) => req(`/staff/patients/${patientId}/annual-management-decision-draft`, { method: 'POST', body: JSON.stringify(data) }),
  saveAnnualManagementDecision: (patientId, data) => req(`/staff/patients/${patientId}/annual-management-decisions`, { method: 'PUT', body: JSON.stringify(data) }),
  withdrawAnnualManagementDecision: (patientId, decisionId, reason, sourceKey, expectedUpdatedAt) => req(`/staff/patients/${patientId}/annual-management-decisions/${decisionId}/withdraw`, { method: 'POST', body: JSON.stringify({ reason, sourceKey, expectedUpdatedAt }) }),
  getAICheckupReviews: (patientId, year) => req(`/staff/patients/${patientId}/ai-checkup-reviews?year=${year}`),
  saveAICheckupReview: (patientId, data) => req(`/staff/patients/${patientId}/ai-checkup-reviews`, { method: 'PUT', body: JSON.stringify(data) }),
  createSpecialtyReviewFromSource: (patientId, data) => req(`/staff/patients/${patientId}/ai-case-reviews/specialty-from-source`, { method: 'POST', body: JSON.stringify(data) }),
  syncAnnualChronicConcerns: (patientId, topicId) => req(`/staff/patients/${patientId}/ai-case-reviews/${topicId}/sync-chronic-concerns`, { method: 'POST', body: '{}' }),
  importSpecialtyIntoAnnual: (patientId, topicId) => req(`/staff/patients/${patientId}/ai-case-reviews/${topicId}/import-specialty`, { method: 'POST', body: '{}' }),
  addAiCaseReviewConcern: (patientId, topicId, data) => req(`/staff/patients/${patientId}/ai-case-reviews/${topicId}/concerns`, { method: 'POST', body: JSON.stringify(data) }),
  updateAiCaseReviewConcern: (patientId, topicId, concernId, data) => req(`/staff/patients/${patientId}/ai-case-reviews/${topicId}/concerns/${concernId}`, { method: 'PATCH', body: JSON.stringify(data) }),
  createAiCaseReview: (patientId, data) => req(`/staff/patients/${patientId}/ai-case-reviews`, { method: 'POST', body: JSON.stringify(data) }),
  updateAiCaseReview: (patientId, topicId, data) => req(`/staff/patients/${patientId}/ai-case-reviews/${topicId}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteAiCaseReview: (patientId, topicId) => req(`/staff/patients/${patientId}/ai-case-reviews/${topicId}`, { method: 'DELETE' }),
  sendAiCaseReviewMessage: (patientId, topicId, data) => req(`/staff/patients/${patientId}/ai-case-reviews/${topicId}/messages`, { method: 'POST', body: JSON.stringify(data) }),
  updateAiCaseReviewMessage: (patientId, topicId, messageId, data) => req(`/staff/patients/${patientId}/ai-case-reviews/${topicId}/messages/${messageId}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteAiCaseReviewMessage: (patientId, topicId, messageId) => req(`/staff/patients/${patientId}/ai-case-reviews/${topicId}/messages/${messageId}`, { method: 'DELETE' }),
  generateAiCaseReviewConclusion: (patientId, topicId) => req(`/staff/patients/${patientId}/ai-case-reviews/${topicId}/conclusion`, { method: 'POST' }),
  confirmAiCaseReviewConclusion: (patientId, topicId, content, writeToPhaseAssessment = false, managementTargets = [], targetChangeNote = '') => req(`/staff/patients/${patientId}/ai-case-reviews/${topicId}/conclusion`, { method: 'PATCH', body: JSON.stringify({ content, writeToPhaseAssessment, managementTargets, targetChangeNote }) }),
  confirmAiCaseReviewCustomerDiscussion: (patientId, topicId, data) => req(`/staff/patients/${patientId}/ai-case-reviews/${topicId}/customer-discussion`, { method: 'POST', body: JSON.stringify(data) }),
  reviewMedicalAssistPlan: (planId, action, reviewNote = '') => req(`/staff/plans/${planId}/medical-assist-review`, { method: 'PATCH', body: JSON.stringify({ action, reviewNote }) }),

  // Knowledge
  getKnowledge:    (p = {}) => req('/staff/knowledge?' + qs(p)),
  createKnowledge: (data)   => req('/staff/knowledge', { method: 'POST', body: JSON.stringify(data) }),
  deleteKnowledge: (id)     => req(`/staff/knowledge/${id}`, { method: 'DELETE' }),
  pushKnowledge:   (id, patientIds) => req(`/staff/knowledge/${id}/push`, { method: 'POST', body: JSON.stringify({ patientIds }) }),

  // FollowUp Forms (admin-created templates)
  getFollowupForms: () => req('/staff/followup-forms'),
  getFollowupPlans: () => req('/staff/followup-plans'),

  // 健康方案模板（新建方案时选用）
  getPlanTemplates: (type, patientId = '') => req('/staff/plan-templates?' + qs({ type, patientId })),


  // Questionnaires push
  getQuestionnaires:          ()         => req('/staff/questionnaires'),
  pushQuestionnaire:          (id, data) => req(`/staff/questionnaires/${id}/push`, { method: 'POST', body: JSON.stringify(data) }),
  getQuestionnaireResponses:  (id)       => req(`/staff/questionnaires/${id}/responses`),
  getPushRecords:             (p = {})   => req('/staff/push-records?' + qs(p)),

  // Service Records
  getServiceRecords:    (p = {}) => req('/staff/service-records?' + qs(p)),
  createServiceRecord:  (data)   => req('/staff/service-records', { method: 'POST', body: JSON.stringify(data) }),
  updateServiceRecord:  (id, d)  => req(`/staff/service-records/${id}`, { method: 'PUT', body: JSON.stringify(d) }),
  addServiceSupplement:    (id, d)         => req(`/staff/service-records/${id}/supplement`, { method: 'POST', body: JSON.stringify(d) }),
  editServiceSupplement:   (id, suppId, d) => req(`/staff/service-records/${id}/supplement/${suppId}`, { method: 'PUT', body: JSON.stringify(d) }),
  deleteServiceSupplement: (id, suppId)    => req(`/staff/service-records/${id}/supplement/${suppId}`, { method: 'DELETE' }),
  deleteServiceRecord:  (id)     => req(`/staff/service-records/${id}`, { method: 'DELETE' }),
  reviewRoutineDraft:   (id, d)     => req(`/staff/service-records/${id}/ai-review`, { method: 'PATCH', body: JSON.stringify(d) }),

  // Commission
  myEarningsStatement: p=>req('/staff/commission/statement?'+qs(p)),
  getMyCommission:  (p = {}) => req('/staff/commission/me?' + qs(p)),
  getMyPartnerOverview: (month) => req('/staff/commission/my-overview?' + qs({ month })),
  getCooperationWorkbench: () => req('/staff/cooperation/me'),
  getReferralCode:  ()       => req('/staff/commission/code'),
  getCommissionShareProducts: () => req('/staff/commission/share-products'),
  createCommissionProductShare: (productId) => req('/staff/commission/product-share', { method: 'POST', body: JSON.stringify({ productId }) }),
  getTeamCommission:()       => req('/staff/commission/team'),

  // Operations
  getOperationsDashboard: () => req('/staff/operations/dashboard'),

  // Reports & Staff list
  getTodayIssuedTasks: () => req('/staff/today-issued-tasks'),
  getReports2: () => req('/staff/reports'),
  getStaffList: (p = {}) => req('/staff/staff-list?' + qs(p)),

  // P3 — Personal Center
  uploadAvatar: (content) => req('/staff/me/avatar', { method: 'POST', body: JSON.stringify({ content }) }),
  updateMe:     (data)  => req('/staff/me', { method: 'PUT', body: JSON.stringify(data) }),
  changePassword:(data) => req('/staff/me/password', { method: 'PUT', body: JSON.stringify(data) }),

  // P3 — Products
  getProducts:    (p = {}) => req('/staff/products?' + qs(p)),
  createOfflineOrder: (patientId, data) => req(`/staff/patients/${patientId}/offline-orders`, { method: 'POST', body: JSON.stringify(data) }),
  getProductCategories: () => req('/staff/product-categories'),
  pushProduct:    (id, data) => req(`/staff/products/${id}/push`, { method: 'POST', body: JSON.stringify(data) }),
  pushBundle:     (data)     => req('/staff/products/push-bundle', { method: 'POST', body: JSON.stringify(data) }),
  updateProductPushQuantity: (id, quantity) => req(`/staff/products/push-quantity/${id}`, { method: 'PATCH', body: JSON.stringify({ quantity }) }),

  // P3 — Team
  getTeam: () => req('/staff/team'),

  // P3 — Patient sub-resources
  getPatientPlans:          (id) => req(`/staff/patients/${id}/plans`),
  getNutritionAssessmentPrefill: (id) => req(`/staff/patients/${id}/nutrition-assessment-prefill`),
  getPatientReports:        (id) => req(`/staff/patients/${id}/reports`),
  getPatientChatImages:     (id, page = 1, messageId = '') => req(`/staff/patients/${id}/chat-images?page=${page}${messageId ? `&messageId=${encodeURIComponent(messageId)}` : ''}`),
  archiveChatImageReport:   (id, messageId) => req(`/staff/patients/${id}/chat-images/${messageId}/archive-report`, { method: 'POST' }),
  setChatImageDisposition: (id, messageId, action) => req(`/staff/patients/${id}/chat-images/${messageId}/disposition`, { method: 'PATCH', body: JSON.stringify({ action }) }),
  startStaffMedicalProxy: (id, data) => req(`/staff/patients/${id}/medical-proxy/start`, { method: 'POST', body: JSON.stringify(data) }),
  quoteStaffFundOrder: (id, data) => req(`/staff/patients/${id}/fund-orders/quote`, { method: 'POST', body: JSON.stringify(data) }),
  createStaffFundOrder: (id, data) => req(`/staff/patients/${id}/fund-orders`, { method: 'POST', body: JSON.stringify(data) }),
  startAdHocConsultation: (id, data) => req(`/staff/patients/${id}/ad-hoc-consultation/start`, { method: 'POST', body: JSON.stringify(data) }),
  confirmSupplementReceived: (id) => req(`/staff/orders/${id}/supplement-received`, { method: 'POST' }),
  startPostCheckupSupervision: (id, data) => req(`/staff/patients/${id}/post-checkup-supervision/start`, { method: 'POST', body: JSON.stringify(data) }),
  getPatientServiceRecords: (id) => req(`/staff/patients/${id}/service-records`),

  // P4 — Gift Service
  giftToPatient:    (id, data) => req(`/staff/patients/${id}/gift`, { method: 'POST', body: JSON.stringify(data) }),
  getGiftProducts:  (patientId) => req('/staff/gift-products?' + qs({ patientId })),
  getPatientGifts:  (id)       => req(`/staff/patients/${id}/gifts`),
  correctGiftValidity: (patientId, giftId, data) => req(`/staff/patients/${patientId}/gifts/${giftId}/validity`, { method: 'PATCH', body: JSON.stringify(data) }),
  giveCoupon:       (id, data) => req(`/staff/patients/${id}/coupons`, { method: 'POST', body: JSON.stringify(data) }),
  getPatientCoupons:(id)       => req(`/staff/patients/${id}/coupons`),

  // P4 — Direct message to patient
  sendMessageToPatient: (id, data) => req(`/staff/patients/${id}/message`, { method: 'POST', body: JSON.stringify(data) }),
  getChatThread:   (userId, role = 'manager') => req(`/staff/user-messages/${userId}/thread?role=${role}`),
  replyChatMessage: (userId, content, media = {}) => req(`/staff/user-messages/${userId}/reply`, { method: 'POST', body: JSON.stringify({ content, ...media }) }),
  recallChatMessage: (messageId) => req(`/staff/user-messages/${messageId}/recall`, { method: 'PATCH' }),
  setChatHumanActive: (userId, humanActive, role = 'manager', presence = {}) => req(`/staff/user-messages/${userId}/ai-mode`, { method: 'PATCH', body: JSON.stringify({ humanActive, role, ...presence }) }),

  // P4 — Referrals
  createReferral:        (data)      => req('/staff/referrals', { method: 'POST', body: JSON.stringify(data) }),
  getMedicalResources:   ()          => req('/staff/medical-resources'),
  getMedicalResourceKnowledge: (params = {}) => req('/staff/medical-resource-knowledge?' + qs(params)),
  getReferrals:          (p = {})    => req('/staff/referrals?' + qs(p)),
  updateReferral:        (id, data)  => req(`/staff/referrals/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  resubmitReferral:      (id, data)  => req(`/staff/referrals/${id}/resubmit`, { method: 'PATCH', body: JSON.stringify(data) }),
  reviewReferralCourseDraft: (id, action) => req(`/staff/referrals/${id}/course-draft/review`, { method: 'POST', body: JSON.stringify({ action }) }),
  getPatientReferrals:   (patientId) => req(`/staff/referrals?patientId=${patientId}&limit=100`),
  generateAIReferralResponseDraft: (id, summary) => req(`/staff/referrals/${id}/ai-response-draft`, { method: 'POST', body: JSON.stringify({ summary: summary || '' }) }),
  extractReferralMedicalRecord: (id, reportId) => req(`/staff/referrals/${id}/extract-medical-record`, { method: 'POST', body: JSON.stringify({ reportId }) }),
  markSentReferralsRead: ()          => req('/staff/referrals/mark-sent-read', { method: 'PATCH' }),

  // P4 — Notifications
  getNotifications: (metabolicPage) => req(`/staff/notifications${metabolicPage?`?metabolicPage=${encodeURIComponent(metabolicPage)}`:''}`),
  getExpiringPatients: (days = 30) => req(`/staff/patients/expiring?days=${days}`),

  // P4 — Active plan items for report linking
  getActivePlanItems: (patientId) => req(`/staff/patients/${patientId}/active-plan-items`),

  // Annual Plan
  getAnnualHealthPlans: (year, patientName) => req(`/staff/annual-health-plans?` + qs({ year: year || '', patientName: patientName || '' })),
  getAnnualPlan:        (patientId, year) => req(`/staff/patients/${patientId}/annual-plan` + (year ? `?year=${year}` : '')),
  getAnnualWorkflow:    patientId => req(`/staff/patients/${patientId}/annual-workflow`),
  appendCurrentScreeningAction: (patientId, planId, data) => req(`/staff/patients/${patientId}/annual-plan/${planId}/append-screening-action`, { method: 'POST', body: JSON.stringify(data) }),
  getAnnualPlanPreview: (patientId, planId) => req(`/staff/patients/${patientId}/annual-plan/${planId}/preview`),
  getAnnualIssueProgress: (patientId, planId) => req(`/staff/patients/${patientId}/annual-plan/${planId}/issue-progress`),
  updateDentalGift: (planId, data) => req(`/staff/annual-plans/${planId}/dental-gift`, {method:'POST', body:JSON.stringify(data)}),
  getAnnualExecutionReview: (patientId, planId) => req(`/staff/patients/${patientId}/annual-plan-execution-review/${planId}`),
  completeAnnualExecutionReview: (patientId, planId, data) => req(`/staff/patients/${patientId}/annual-plan-execution-review/${planId}`, { method: 'POST', body: JSON.stringify(data) }),
  getAnnualServiceRecommendations: planId => req(`/staff/annual-plans/${planId}/service-recommendations`),
  addAnnualServiceRecommendation: (planId, data) => req(`/staff/annual-plans/${planId}/service-recommendations`, { method: 'POST', body: JSON.stringify(data) }),
  updateAnnualServiceRecommendation: (planId, id, data) => req(`/staff/annual-plans/${planId}/service-recommendations/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  publishAnnualServiceRecommendation: (planId, id) => req(`/staff/annual-plans/${planId}/service-recommendations/${id}/publish`, { method: 'POST', body: '{}' }),
  handleAnnualServiceRecommendation: (planId, id, note) => req(`/staff/annual-plans/${planId}/service-recommendations/${id}/handle`, { method: 'POST', body: JSON.stringify({ note }) }),
  getMonthlyServiceReviews: patientId => req(`/staff/patients/${patientId}/monthly-service-reviews`),
  createMonthlyServiceReview: (patientId, data) => req(`/staff/patients/${patientId}/monthly-service-reviews`, { method: 'POST', body: JSON.stringify(data) }),
  saveMonthlyServiceReview: (reviewId, data) => req(`/staff/monthly-service-reviews/${reviewId}`, { method: 'PATCH', body: JSON.stringify(data) }),
  addMonthlyReviewContribution: (reviewId, data) => req(`/staff/monthly-service-reviews/${reviewId}/contributions`, { method: 'POST', body: JSON.stringify(data) }),
  confirmMonthlyServiceReview: (reviewId, data) => req(`/staff/monthly-service-reviews/${reviewId}/confirm`, { method: 'POST', body: JSON.stringify(data) }),
  addMonthlyReviewCorrection: (reviewId, data) => req(`/staff/monthly-service-reviews/${reviewId}/corrections`, { method: 'POST', body: JSON.stringify(data) }),
  completeMonthlyReviewAction: (reviewId, actionId) => req(`/staff/monthly-service-reviews/${reviewId}/actions/${actionId}/complete`, { method: 'POST' }),
  getMonthlyReviewWorkbench: () => req('/staff/monthly-service-reviews/workbench'),
  getAnnualPlanPreparation: (patientId, year) => req(`/staff/patients/${patientId}/annual-plan-preparation?year=${year}`),
  prepareAnnualComprehensiveReview: (patientId, year) => req(`/staff/patients/${patientId}/annual-comprehensive-review`, { method: 'POST', body: JSON.stringify({ year }) }),
  updateAnnualPlanPreparation: (patientId, data) => req(`/staff/patients/${patientId}/annual-plan-preparation`, { method: 'PUT', body: JSON.stringify(data) }),
  getProfessionalHealthAssessments: (patientId, query = {}) => req(`/staff/patients/${patientId}/professional-health-assessments?${qs(query)}`),
  createProfessionalHealthAssessment: (patientId, data) => req(`/staff/patients/${patientId}/professional-health-assessments`, { method: 'POST', body: JSON.stringify(data) }),
  reviewProfessionalHealthAssessment: (assessmentId, data) => req(`/staff/professional-health-assessments/${assessmentId}/review`, { method: 'PATCH', body: JSON.stringify(data) }),
  confirmProfessionalAssessmentAnnualDomain: (assessmentId, data) => req(`/staff/professional-health-assessments/${assessmentId}/annual-domain`, { method: 'PATCH', body: JSON.stringify(data) }),
  generateAssessmentFollowUpDraft: (assessmentId, data = {}) => req(`/staff/professional-health-assessments/${assessmentId}/ai-followup-draft`, { method: 'POST', body: JSON.stringify(data) }),
  getReportFollowUpDrafts: patientId => req(`/staff/report-followups/patients/${patientId}`),
  getAnnualReportProblems: (patientId, year) => req(`/staff/report-followups/patients/${patientId}/annual-problems/${year}`),
  generateAnnualReportProblems: (patientId, year, revision) => req(`/staff/report-followups/patients/${patientId}/annual-problems/${year}/generate`, { method: 'POST', body: JSON.stringify({ revision }) }),
  reviewAnnualReportProblems: (patientId, year, data) => req(`/staff/report-followups/patients/${patientId}/annual-problems/${year}/review`, { method: 'POST', body: JSON.stringify(data) }),
  generateReportFollowUpDraft: (id, data) => req(`/staff/report-followups/${id}/generate`, { method: 'POST', body: JSON.stringify(data) }),
  reviewReportFollowUpDraft: (id, data) => req(`/staff/report-followups/${id}/review`, { method: 'POST', body: JSON.stringify(data) }),
  saveAnnualPlan:       (patientId, data) => req(`/staff/patients/${patientId}/annual-plan`, { method: 'PUT', body: JSON.stringify(data) }),
  getAnnualManagementTargets: (patientId, year) => req(`/staff/patients/${patientId}/annual-management-targets?year=${encodeURIComponent(year)}`),
  getAnnualGoalCandidates: (patientId, planId) => req(`/staff/patients/${patientId}/annual-plan/${planId}/goal-candidates`),
  draftAnnualGoal: (patientId, planId, issueId) => req(`/staff/patients/${patientId}/annual-plan/${planId}/goal-draft`, { method: 'POST', body: JSON.stringify({ issueId }) }),
  reviseAnnualGoals: (patientId, planId, data) => req(`/staff/patients/${patientId}/annual-plan/${planId}/management-goals`, { method: 'PATCH', body: JSON.stringify(data) }),
  startAnnualConsensusTrial: (patientId, planId, data) => req(`/staff/patients/${patientId}/annual-plan/${planId}/consensus-trial`, { method: 'POST', body: JSON.stringify(data) }),
  getAnnualConsensusTrial: (patientId, planId) => req(`/staff/patients/${patientId}/annual-plan/${planId}/consensus-trial`),
  getAnnualConsensusDraft: (patientId, planId) => req(`/staff/patients/${patientId}/annual-plan/${planId}/consensus-trial/draft`),
  saveAnnualConsensusDraft: (patientId, planId, data) => req(`/staff/patients/${patientId}/annual-plan/${planId}/consensus-trial/draft`, { method: 'PUT', body: JSON.stringify(data) }),
  startManualAnnualMonitoring: (patientId, data) => req(`/staff/patients/${patientId}/annual-monitoring-manual`, { method: 'POST', body: JSON.stringify(data) }),
  getManualAnnualMonitoring: (patientId, planId) => req(`/staff/patients/${patientId}/annual-monitoring-manual?planId=${encodeURIComponent(planId)}`),
  saveAnnualMonitoringCycles: (patientId, planId, data) => req(`/staff/patients/${patientId}/annual-plan/${planId}/monitoring-cycles`, { method: 'PATCH', body: JSON.stringify(data) }),
  reviseAnnualNutritionMetrics: (patientId, data) => req(`/staff/patients/${patientId}/annual-nutrition-metrics`, { method: 'PATCH', body: JSON.stringify(data) }),
  getAnnualNutritionTask: (patientId, planId) => req(`/staff/patients/${patientId}/annual-nutrition-task?planId=${encodeURIComponent(planId)}`),
  cancelAnnualNutritionTask: (patientId, data) => req(`/staff/patients/${patientId}/annual-nutrition-cancel`, { method: 'POST', body: JSON.stringify(data) }),
  reviewPlanChoices: patientId => req(`/staff/patients/${patientId}/review-plan-amendment`),
  reviewPlanAmendment: (patientId, data) => req(`/staff/patients/${patientId}/review-plan-amendment`, { method:'POST', body:JSON.stringify(data) }),
  reviseAnnualPlan: (patientId, data) => req(`/staff/patients/${patientId}/annual-plan-revision`, { method:'PATCH', body:JSON.stringify(data) }),
  deleteAnnualPlan:     (patientId, year, planType, reason, planId) => req(`/staff/patients/${patientId}/annual-plan?year=${year}&planType=${encodeURIComponent(planType)}`, { method: 'DELETE', body: JSON.stringify({ reason, planId }) }),
  getSupplyPlan:        (planId) => req(`/staff/supply-plans/${planId}`),
  submitSupplyIntake:   (planId, data) => req(`/staff/supply-plans/${planId}/intake`, { method: 'PATCH', body: JSON.stringify(data) }),
  generateSupplyRiskDraft: (planId) => req(`/staff/supply-plans/${planId}/ai-risk-draft`, { method: 'POST' }),
  reviewSupplyRisk:     (planId, data) => req(`/staff/supply-plans/${planId}/risk-review`, { method: 'PATCH', body: JSON.stringify(data) }),
  generateSupplyArrangementDraft: (planId) => req(`/staff/supply-plans/${planId}/ai-arrangement-draft`, { method: 'POST' }),
  confirmSupplyArrangement: (planId, data) => req(`/staff/supply-plans/${planId}/arrangement`, { method: 'PATCH', body: JSON.stringify(data) }),
  updateSupplyFulfillment: (planId, data) => req(`/staff/supply-plans/${planId}/fulfillment`, { method: 'PATCH', body: JSON.stringify(data) }),
  confirmSupplyReceipt: (planId, data) => req(`/staff/supply-plans/${planId}/receipt`, { method: 'PATCH', body: JSON.stringify(data) }),
  checkAnnualDraft: (patientId, year, planId) => req(`/staff/patients/${patientId}/annual-plan/preflight?year=${year}`, { method: 'PATCH', body: JSON.stringify({ planId }) }),
  pushAnnualPlan:       (patientId, year, planType, planId) => req(`/staff/patients/${patientId}/annual-plan/push?year=${year}` + (planType ? `&planType=${planType}` : ''), { method: 'PATCH', body: JSON.stringify({ planId }) }),
  releaseAnnualInternalTasks: (patientId, data) => req(`/staff/patients/${patientId}/annual-plan/internal-task-release`, { method: 'PATCH', body: JSON.stringify(data) }),
  // 订单管理
  getOfflineFees: id => req(`/staff/patients/${id}/offline-fees`, { cache: "no-store" }),
  addOfflineFee: (id, data) => req(`/staff/patients/${id}/offline-fees`, { method: "POST", body: JSON.stringify(data) }),
  getPatientOrders:     (patientId)       => req(`/staff/patients/${patientId}/orders`),
  getPackageEntitlements: (patientId)     => req(`/staff/patients/${patientId}/package-entitlements`),
  preparePackageHistoryReview: (patientId) => req(`/staff/patients/${patientId}/package-entitlements/prepare-history-review`, { method: 'POST' }),
  reconcilePackageHistory: (patientId, entitlementId, data) => req(`/staff/patients/${patientId}/package-entitlements/${entitlementId}/reconcile-history`, { method: 'POST', body: JSON.stringify(data) }),
  getPatientPartnerBenefits: (patientId)  => req(`/staff/patients/${patientId}/partner-benefits`),
  usePackageEntitlement: (patientId, entitlementId, data) => req(`/staff/patients/${patientId}/package-entitlements/${entitlementId}/use`, { method: 'POST', body: JSON.stringify(data) }),
  startOrder:           (orderId, data)   => req(`/staff/orders/${orderId}/start`, { method: 'PATCH', body: JSON.stringify(data) }),
  getMedicalReminderDraft: (orderId, messages) => req(`/staff/orders/${orderId}/medical-reminder-draft`, { method: 'POST', body: JSON.stringify({ messages }) }),
  getMedicationProxyDraft: (orderId, data) => req(`/staff/orders/${orderId}/medication-draft`, { method: 'POST', body: JSON.stringify(data) }),
  redeemOrder:          (orderId, note, serviceItemKey = '')   => req(`/staff/orders/${orderId}/redeem`, { method: 'POST', body: JSON.stringify({ note, serviceItemKey }) }),
  recordIbdEscort:      (orderId, data) => req(`/staff/ibd-orders/${orderId}/escort`, { method: 'POST', body: JSON.stringify(data) }),
  closeIbdOrder:        (orderId, summary) => req(`/staff/ibd-orders/${orderId}/close`, { method: 'POST', body: JSON.stringify({ summary }) }),
  setOrderFulfiller:    (orderId, fulfillerId) => req(`/staff/orders/${orderId}/fulfiller`, { method: 'PATCH', body: JSON.stringify({ fulfillerId }) }),

  // Abnormal Reviews
  getAbnormalReviews:    (p = {})   => req('/staff/abnormal-reviews?' + qs(p)),
  createAbnormalReview:  (data)     => req('/staff/abnormal-reviews', { method: 'POST', body: JSON.stringify(data) }),
  updateAbnormalReview:  (id, data) => req(`/staff/abnormal-reviews/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteAbnormalReview:  (id)       => req(`/staff/abnormal-reviews/${id}`, { method: 'DELETE' }),

  // Membership management
  getPatientMembership:    (id)     => req(`/staff/patients/${id}/membership`),
  updatePatientMembership: (id, d)  => req(`/staff/patients/${id}/membership`, { method: 'PATCH', body: JSON.stringify(d) }),

  // 会员营销
  getLevels:         ()     => req('/staff/marketing/levels'),
  createLevel:       (data) => req('/staff/marketing/levels', { method: 'POST', body: JSON.stringify(data) }),
  updateLevel:       (id,d) => req(`/staff/marketing/levels/${id}`, { method: 'PUT', body: JSON.stringify(d) }),
  deleteLevel:       (id)   => req(`/staff/marketing/levels/${id}`, { method: 'DELETE' }),
  getConsultationTodos: () => req('/staff/marketing/visitor-leads/workbench'),
  getVisitorLeads:   (p={}) => req('/staff/marketing/visitor-leads?' + qs(p)),
  updateVisitorLead: (id,d) => req(`/staff/marketing/visitor-leads/${id}`, { method: 'PATCH', body: JSON.stringify(d) }),
  matchVisitorLeadCustomer: id => req(`/staff/marketing/visitor-leads/${id}/customer-match`),
  convertVisitorLead: (id,d) => req(`/staff/marketing/visitor-leads/${id}/convert`, { method: 'POST', body: JSON.stringify(d) }),
  getServiceIntakes: (p={}) => req('/staff/marketing/service-intakes?' + qs(p)),
  getServiceIntakeOptions: id => req(`/staff/marketing/service-intakes/${id}/options`),
  updateServiceIntake: (id,d) => req(`/staff/marketing/service-intakes/${id}`, { method: 'PATCH', body: JSON.stringify(d) }),

  getActivities:     (p={}) => req('/staff/marketing/activities?' + qs(p)),
  createActivity:    (data) => req('/staff/marketing/activities', { method: 'POST', body: JSON.stringify(data) }),
  updateActivity:    (id,d) => req(`/staff/marketing/activities/${id}`, { method: 'PUT', body: JSON.stringify(d) }),
  deleteActivity:    (id)   => req(`/staff/marketing/activities/${id}`, { method: 'DELETE' }),

  getPackages:       ()     => req('/staff/marketing/packages'),
  createPackage:     (data) => req('/staff/marketing/packages', { method: 'POST', body: JSON.stringify(data) }),
  updatePackage:     (id,d) => req(`/staff/marketing/packages/${id}`, { method: 'PUT', body: JSON.stringify(d) }),
  deletePackage:     (id)   => req(`/staff/marketing/packages/${id}`, { method: 'DELETE' }),

  // 会员药物管理
  getPatientMedications:    (id)       => req(`/staff/patients/${id}/medications`),
  getMedicationProxyDefaults: (id, medicationId = '') => req(`/staff/patients/${id}/medication-proxy/defaults${medicationId ? `?medicationId=${encodeURIComponent(medicationId)}` : ''}`),
  createPatientMedication:  (id, data) => req(`/staff/patients/${id}/medications`, { method: 'POST', body: JSON.stringify(data) }),
  updatePatientMedication:  (id, medId, data) => req(`/staff/patients/${id}/medications/${medId}`, { method: 'PATCH', body: JSON.stringify(data) }),
  correctStoppedMedication: (id, medId, data) => req(`/staff/patients/${id}/medications/${medId}/correct-stopped`, { method: 'PATCH', body: JSON.stringify(data) }),
  deletePatientMedication:  (id, medId) => req(`/staff/patients/${id}/medications/${medId}`, { method: 'DELETE' }),
  saveSupplyReminder: (id, kind, recordId, data) => req(`/staff/patients/${id}/supply-reminders/${kind}/${recordId}`, { method: 'PUT', body: JSON.stringify(data) }),
  setSupplementReminder: (id, itemId, data) => req(`/staff/patients/${id}/supplements/${itemId}/reminder`, { method: 'PUT', body: JSON.stringify(data) }),
  setMedicationReminder:    (id, medId, data) => req(`/staff/patients/${id}/medications/${medId}/reminder`, { method: 'PUT', body: JSON.stringify(data) }),

  // 会员营养素管理
  getPatientSupplements:    (id)       => req(`/staff/patients/${id}/supplements`),
  createPatientSupplement:  (id, data) => req(`/staff/patients/${id}/supplements`, { method: 'POST', body: JSON.stringify(data) }),
  updatePatientSupplement:  (id, supId, data) => req(`/staff/patients/${id}/supplements/${supId}`, { method: 'PATCH', body: JSON.stringify(data) }),
  approveEditedPatientSupplement: (id, supId, data) => req(`/staff/patients/${id}/supplements/${supId}/edit-and-approve`, { method: 'PATCH', body: JSON.stringify(data) }),
  deletePatientSupplement:  (id, supId) => req(`/staff/patients/${id}/supplements/${supId}`, { method: 'DELETE' }),

  // 专项筛查三层目录（从管理端套餐动态读取）
  getScreeningTree:         ()         => req('/staff/screening-tree'),

  // 会员专项筛查 & 日常记录（医护端查看）
  getPatientScreening:      (id)       => req(`/staff/patients/${id}/screening`),
  dedupPatientScreening:    (id)       => req(`/staff/patients/${id}/screening/dedup`, { method: 'POST', body: JSON.stringify({}) }),
  deleteAIScreeningItem:    (id, data) => req(`/staff/patients/${id}/screening/ai-item`, { method: 'DELETE', body: JSON.stringify(data) }),
  getMonitoringHistory: (id, dayPage) => req(`/staff/patients/${id}/monitoring-history?` + qs({ dayPage })),
  getPatientHealthRecords:  (id, p={}) => req(`/staff/patients/${id}/health-records?` + qs(p)),
  createPatientHealthRecord: (id, data) => req(`/staff/patients/${id}/health-records`, { method: 'POST', body: JSON.stringify(data) }),
  deletePatientHealthRecord: (patientId, recordId, reason) => req(`/staff/patients/${patientId}/health-records/${recordId}`, { method: 'DELETE', body: JSON.stringify({ reason }) }),
  updatePatientHealthRecord: (patientId, recordId, data) => req(`/staff/patients/${patientId}/health-records/${recordId}`, { method: 'PUT', body: JSON.stringify(data) }),
  resolveHealthRecordAlert: (id, data) => req(`/staff/health-records/${id}/resolve-alert`, { method: 'PATCH', body: JSON.stringify(data) }),
  getHealthRiskEvents: (id) => req(`/staff/patients/${id}/health-risk-events`),
  verifyMonitoringAlert: (kind, id, note, revision) => req(`/staff/monitoring-alerts/${kind}/${id}/verify`, { method: 'PATCH', body: JSON.stringify({ note, revision }) }),
  resolveHealthRiskEvent: (id, data) => req(`/staff/health-risk-events/${id}/resolve`, { method: 'PATCH', body: JSON.stringify(data) }),
  resolveSymptom: (id, data) => req(`/staff/health-records/${id}/resolve-symptom`, { method: 'PATCH', body: JSON.stringify(data) }),
  verifySymptom: (id, data) => req(`/staff/health-records/${id}/verify-symptom`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteSymptom: (id, reason) => req(`/staff/health-records/${id}/symptom`, { method: 'DELETE', body: JSON.stringify({ reason }) }),
  resolveChatTransfer: (id) => req(`/staff/chat-transfers/${id}/resolve`, { method: 'PATCH' }),

  // 家庭成员关联（需求18）
  getPatientFamilyLinks:    (id)            => req(`/staff/patients/${id}/family-links`),
  addFamilyLink:            (id, data)      => req(`/staff/patients/${id}/family-links`, { method: 'POST', body: JSON.stringify(data) }),
  removeFamilyLink:         (id, linkId)    => req(`/staff/patients/${id}/family-links/${linkId}`, { method: 'DELETE' }),

  // AI 待办任务聚合
  getAiTodos: () => req('/staff/ai-todos'),
  getContentReviews: (p = {}) => req('/staff/content-reviews?' + qs(p)),
  reviewContentReview: (id, data) => req(`/staff/content-reviews/${id}/review`, { method: 'PATCH', body: JSON.stringify(data) }),
  reviewServiceProposal: (id, data) => req(`/staff/service-proposals/${id}/review`, { method: 'PATCH', body: JSON.stringify(data) }),

  // 日常健康数据记录总览
  getCheckinOverview: (p = {}) => req('/staff/checkin-overview?' + qs(p)),

  // 体检方案回传进度总览（哪些客户还有体检项目未完成）
  getCheckupProgress: (params = {}) => req('/staff/checkup-progress?' + qs(params)),

  // 用户留言收件箱
  getUserMessages: () => req('/staff/user-messages'),

  // 回复用户留言
  replyToUser: (userId, content, images = [], audio = null, file = null) => req(`/staff/user-messages/${userId}/reply`, { method: 'POST', timeout: file ? 120000 : undefined, body: JSON.stringify({ content, images, audio, file }) }),
  // 获取用户对话线程
  getUserMessageThread: (userId, role = 'manager') => req(`/staff/user-messages/${userId}/thread?role=${role}`),
  transcribeUserVoice: (userId, messageId, role) => req(`/staff/user-messages/${encodeURIComponent(userId)}/messages/${encodeURIComponent(messageId)}/transcribe`, { method: 'POST', timeout: 60000, body: JSON.stringify({ role }) }),
  reviewNutritionAIMessage: (messageId, action, content) => req(`/staff/user-messages/${messageId}/ai-review`, { method: 'PATCH', body: JSON.stringify({ action, content }) }),
  // 标记某用户留言为已读
  markUserMessagesRead: (userId, role = 'manager') => req(`/staff/user-messages/${userId}/read`, { method: 'PATCH', body: JSON.stringify({ role }) }),

  // 我发出的转介
  getSentReferrals: (p = {}) => req('/staff/referrals?direction=sent&' + qs(p)),


  // 4.2 身体成分
  saveBodyComposition: (id, data) => req(`/staff/patients/${id}/body-composition`, { method: 'PATCH', body: JSON.stringify(data) }),
  editBodyCompHistory: (id, index, data) => req(`/staff/patients/${id}/body-composition-history/${index}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteBodyCompHistory: (id, index) => req(`/staff/patients/${id}/body-composition-history/${index}`, { method: 'DELETE' }),

  // 专项筛查静态分类目录（OCR 自动/手动归类下拉用）
  getScreeningCatalog: () => req('/staff/screening-catalog'),

  // 问卷 → 健康档案 自动导入
  getQuestionnaireResponses: (id) => req(`/staff/patients/${id}/questionnaire-responses`),
  generateArchiveDraft:      (id, responseId) => req(`/staff/patients/${id}/archive-draft`, { method: 'POST', body: JSON.stringify({ responseId }) }),
  applyArchiveDraft:         (id, items) => req(`/staff/patients/${id}/archive-draft/apply`, { method: 'POST', body: JSON.stringify({ items }) }),
  dismissArchiveDraft:       (id) => req(`/staff/patients/${id}/archive-draft/dismiss`, { method: 'POST' }),

  // 4.4 AI健康汇总 / 4.5 AI管理方案生成
  generateAIHealthSummary: (id, year, scope, force, recheckFromSources = false) => req(`/staff/patients/${id}/ai-health-summary`, { method: 'POST', body: JSON.stringify({ year, scope, force, recheckFromSources }) }),
  getEchoChamberTrend: (id, year) => req(`/staff/patients/${id}/ai-health-summary/echo-chamber-trend?year=${encodeURIComponent(year)}`),
  getAIHealthSummaryConflicts: (id, year, token) => req(`/staff/patients/${id}/ai-health-summary/review-conflicts?year=${encodeURIComponent(year)}&token=${encodeURIComponent(token)}`),
  getCheckupAnalysisReadiness: (id, year) => req(`/staff/patients/${id}/ai-health-summary/checkup-readiness?year=${encodeURIComponent(year)}`),
  regenerateAIHealthSummaryItem: (id, data) => req(`/staff/patients/${id}/ai-health-summary/regenerate-item`, { method: 'POST', body: JSON.stringify(data) }),
  refreshAIHealthSummaryOverview: (id, data) => req(`/staff/patients/${id}/ai-health-summary/refresh-overview`, { method: 'POST', body: JSON.stringify(data) }),
  updateAIHealthSummary:   (id, data) => req(`/staff/patients/${id}/ai-health-summary`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteAIHealthSummaryRecord:     (id, year, recordIndex, scope) => req(`/staff/patients/${id}/ai-health-summary/records/${recordIndex}?year=${year}&scope=${scope}`, { method: 'DELETE' }),
  addAIHealthSummaryDiscussion:    (id, content, year, images, recordIndex, sectionKey) => req(`/staff/patients/${id}/ai-health-summary/discussions`, { method: 'POST', body: JSON.stringify({ content, year, images, recordIndex, sectionKey }) }),
  deleteAIHealthSummaryDiscussion: (id, index, year, recordIndex) => req(`/staff/patients/${id}/ai-health-summary/discussions/${index}?year=${year || ''}&recordIndex=${recordIndex ?? ''}`, { method: 'DELETE' }),
  generateAIHealthSummaryReply:    (id, year, recordIndex, sectionKey) => req(`/staff/patients/${id}/ai-health-summary/discussions/ai-reply`, { method: 'POST', body: JSON.stringify({ year, recordIndex, sectionKey }) }),
  applyAIHealthSummaryDiscussion:  (id, year, recordIndex, sectionKey) => req(`/staff/patients/${id}/ai-health-summary/discussions/apply`, { method: 'POST', body: JSON.stringify({ year, recordIndex, sectionKey }) }),
  generateAIAnnualPlan:    (id, planType, notes, templateId, year, supplement) => req(`/staff/patients/${id}/ai-annual-plan`, { method: 'POST', body: JSON.stringify({ planType, notes, templateId, year, supplement }) }),
  getAnnualSupplementSources: (id, planId = '') => req(`/staff/patients/${id}/annual-supplement-sources?planId=${encodeURIComponent(planId)}`),
  saveAnnualSupplementRevision: (id, data) => req(`/staff/patients/${id}/annual-supplement-revision`, { method: 'POST', body: JSON.stringify(data) }),
  getWorkflowProducts:     (key) => req(`/staff/workflow-products?key=${encodeURIComponent(key)}`),

  // 场景七：AI 辅助生成文案草稿（kind: followup | service_record | plan_desc）
  generateAIDraft:         (id, kind, context = {}) => req(`/staff/patients/${id}/ai-draft`, { method: 'POST', body: JSON.stringify({ kind, context }) }),

  // 场景八：AI 风险评估与预警
  generateAIRisk:          (id, year) => req(`/staff/patients/${id}/ai-risk-assessment`, { method: 'POST', body: JSON.stringify({ year }) }),
  updateAIRisk:            (id, data) => req(`/staff/patients/${id}/ai-risk-assessment`, { method: 'PATCH', body: JSON.stringify(data) }),
  // AI风险评估·团队讨论区（与AI健康分析讨论区一致）
  addAIRiskDiscussion:     (id, content, year, images) => req(`/staff/patients/${id}/ai-risk-assessment/discussions?year=${year}`, { method: 'POST', body: JSON.stringify({ content, images }) }),
  deleteAIRiskDiscussion:  (id, index, year) => req(`/staff/patients/${id}/ai-risk-assessment/discussions/${index}?year=${year}`, { method: 'DELETE' }),
  generateAIRiskReply:     (id, year) => req(`/staff/patients/${id}/ai-risk-assessment/discussions/ai-reply?year=${year}`, { method: 'POST' }),
  // 10年ASCVD风险评估
  saveAscvdRisk:           (id, inputs) => req(`/staff/patients/${id}/ascvd-risk`, { method: 'POST', body: JSON.stringify(inputs) }),
  deleteAscvdRisk:         (id, year, index) => req(`/staff/patients/${id}/ascvd-risk?year=${year}${index !== undefined ? `&index=${index}` : ''}`, { method: 'DELETE' }),

  // 场景九：AI 用药建议
  generateAIMedicationSuggest: (id) => req(`/staff/patients/${id}/ai-medication-suggest`, { method: 'POST' }),
  reviewAIMedication: (patientId, medId, action) => req(`/staff/patients/${patientId}/medications/${medId}/ai-review`, { method: 'PATCH', body: JSON.stringify({ action }) }),
  // 场景十：AI 营养素建议
  generateAISupplementSuggest: (id) => req(`/staff/patients/${id}/ai-supplement-suggest`, { method: 'POST' }),
  reviewAISupplement: (patientId, supId, action) => req(`/staff/patients/${patientId}/supplements/${supId}/ai-review`, { method: 'PATCH', body: JSON.stringify({ action }) }),
  reviewPatientMedication: (patientId, medId, action) => req(`/staff/patients/${patientId}/medications/${medId}/review`, { method: 'PATCH', body: JSON.stringify({ action }) }),
  // 场景十五：AI 转介草稿
  generateAIReferralDraft: (id, toRole, toName, reason, attachedHealthInfo) => req(`/staff/patients/${id}/ai-referral-draft`, { method: 'POST', body: JSON.stringify({ toRole, toName, reason, attachedHealthInfo }) }),

  // 场景六：AI 智能随访建议
  generateAIFollowupSuggestion: (id) => req(`/staff/patients/${id}/ai-followup-suggestion`, { method: 'POST' }),
  reviewFollowupDraft:          (id, action, notes, edits, draftToken) => req(`/staff/patients/${id}/ai-followup-draft`, { method: 'PATCH', body: JSON.stringify({ action, notes, edits, draftToken }) }),
  // 场景九：AI 健康教练消息
  generateAICoachMessage:       (id) => req(`/staff/patients/${id}/ai-coach-message`, { method: 'POST' }),
  reviewCoachDraft:             (id, action, message, draftToken) => req(`/staff/patients/${id}/ai-coach-draft`, { method: 'PATCH', body: JSON.stringify({ action, ...(message ? { message } : {}), draftToken }) }),
  sendCoachMessage:             (id, message) => req(`/staff/patients/${id}/coach-message/send`, { method: 'POST', body: JSON.stringify({ message }) }),
  // 场景五：AI 个性化内容推荐
  generateAIContentRecommend:   (id) => req(`/staff/patients/${id}/ai-content-recommend`, { method: 'POST' }),
  // 场景11：AI开单建议（从管理方案异常复查生成，返回建议，不创建记录）
  // 场景8：AI营养干预方案（营养师审核）——2026-07-13起必须先选定 templateId 模板，AI只在模板骨架基础上具体化
  generateAINutritionPlan: (id, templateId, assessment) => req(`/staff/patients/${id}/ai-nutrition-plan`, { method: 'POST', body: JSON.stringify({ templateId, assessment }) }),
  // 场景6：AI年度体检方案（健管专员审核）——2026-07-13起必须先选定 templateId 套餐模板，标准项目原样锁定，AI只在加项库里做选择
  generateAIAnnualCheckupPlan: (id, templateId, goal, productId, desiredServiceDate, serviceRequirements) => req(`/staff/patients/${id}/ai-annual-checkup-plan`, { method: 'POST', body: JSON.stringify({ templateId, goal, productId, desiredServiceDate, serviceRequirements }) }),
  // 场景9：AI就医协助方案（健康规划师审核），orderId 可选——从商城订单流转过来时带上，用作生成依据；
  // templateId 可选——手动生成场景传入表示专员已手选模板，严格使用；两者都不传则走订单服务名自动匹配的历史兜底路径
  generateAIMedicalAssistPlan: (id, orderId, templateId, briefNote) => req(`/staff/patients/${id}/ai-medical-assist-plan?${orderId ? `orderId=${orderId}&` : ''}${templateId ? `templateId=${templateId}&` : ''}${briefNote ? `briefNote=${encodeURIComponent(briefNote)}` : ''}`, { method: 'POST' }),

  // 4.3 专项筛查
  getScreeningReports:   (id)   => req(`/staff/patients/${id}/screening-reports`),
  getProjectSubItems:    (type, id) => req(`/staff/requisition-items/${type}/${id}/sub-items`),
  createScreeningRecord: (id, data, files) => {
    const fileList = files && files.length > 0 ? files : null
    if (fileList) {
      const fd = new FormData()
      Object.entries(data).forEach(([k, v]) => {
        fd.append(k, Array.isArray(v) ? JSON.stringify(v) : (v ?? ''))
      })
      fileList.forEach(f => fd.append('files', f))
      return req(`/staff/patients/${id}/screening-records`, { method: 'POST', body: fd })
    }
    return req(`/staff/patients/${id}/screening-records`, { method: 'POST', body: JSON.stringify(data) })
  },
  updateScreeningRecord: (id, rid, data, files) => {
    const fileList = files && files.length > 0 ? files : null
    if (fileList) {
      const fd = new FormData()
      Object.entries(data).forEach(([k, v]) => {
        fd.append(k, Array.isArray(v) ? JSON.stringify(v) : (v ?? ''))
      })
      fileList.forEach(f => fd.append('files', f))
      return req(`/staff/patients/${id}/screening-records/${rid}`, { method: 'PATCH', body: fd })
    }
    return req(`/staff/patients/${id}/screening-records/${rid}`, { method: 'PATCH', body: JSON.stringify(data) })
  },
  deleteScreeningRecord: (id, rid) => req(`/staff/patients/${id}/screening-records/${rid}`, { method: 'DELETE' }),
}

export const managementReviewAPI = {
 goalPreview: (id, period = '') => req(`/staff/patients/${id}/management-reviews/goal-preview${period ? `?period=${encodeURIComponent(period)}` : ''}`),
 prepare: (id,data) => req(`/staff/patients/${id}/management-reviews/prepare`, {method:'POST',body:JSON.stringify(data)}),
 get: id => req(`/staff/patients/${id}/management-reviews`),
 sources: (id, period) => req(`/staff/patients/${id}/management-reviews/sources?period=${encodeURIComponent(period)}`),
 create: (id, data) => req(`/staff/patients/${id}/management-reviews`, {method:'POST',body:JSON.stringify(data)}),
 act: (id, review, action, data) => req(`/staff/patients/${id}/management-reviews/${review}/${action}`, {method:'POST',body:JSON.stringify(data)}),
}
export const psychologyAPI = { get: (path = '') => req('/staff/psychology' + path), post: (path, body) => req('/staff/psychology' + path, { method: 'POST', body: JSON.stringify(body) }) };
