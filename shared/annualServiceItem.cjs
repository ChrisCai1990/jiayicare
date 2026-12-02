// Stable per-item association; never fall back to the whole annual plan.
const appointmentModules = ['medical_treatment', 'specialist_collab', 'checkup_completion', 'abnormal_followup', 'vaccine', 'functional_medicine', 'annual_checkup'];
function followUpKey(task) {
  const request = task.formData?.serviceRequest;
  const match = /^service-request:([^:]+):\d+:(\d{4}-\d{2}-\d{2})$/.exec(task.sourceScheduleKey || '');
  if (!request || !match || request.moduleKey !== match[1]) return null;
  if (match[1] === 'annual_checkup') return `annual_checkup:${match[2]}`;
  const row = request.itemSnapshot || {};
  if (match[1] === 'personalized_followups') return `personalized:${row.standardPlanId || request.recordIndex}:0:${match[2]}`;
  const fallback = { medical_treatment: '就医安排', specialist_collab: '联合会诊', checkup_completion: '体检完善', abnormal_followup: '异常复查', vaccine: '疫苗接种', functional_medicine: '功能医学检测' };
  const label = String(row.hospital || row.name || row.items || row.standardPlanName || fallback[match[1]] || '').trim();
  return label ? `${match[1]}:${match[2]}:${label}` : null;
}
// Older medical appointments can share the same hospital/date key across departments.
function matchesAppointment(request, parent) {
  const key = followUpKey(request);
  if (!key || key !== parent.sourceScheduleKey) return false;
  if (request.formData.serviceRequest.moduleKey !== 'medical_treatment') return true;
  const department = String(request.formData.serviceRequest.itemSnapshot?.department || '').trim();
  const bookedDepartment = String(parent.formData?.bookingRequest?.department || '').trim();
  return !department || !bookedDepartment || department === bookedDepartment;
}
function isAssistance(task) {
  if (task?.sourceType === 'report_followup' && task.workflowKey === 'report_followup:dynamic_followup')
    return !!task.formData?.bookingRequest?.required;
  return task.sourceType === 'scheduled' && !!task.sourceAnnualPlanId
    && (['single', 'managed'].includes(task.deliveryMode) || task.formData?.bookingRequest?.required === true)
    && appointmentModules.includes(String(task.sourceScheduleKey || '').split(':')[0]);
}
function needsBooking(task) {
  return isAssistance(task) && ['planned', 'in_progress', 'missed'].includes(task.status)
    && !task.serviceTracking?.linkId && !require('./annualBookingPlan.cjs').bookingReady(task.annualBooking);
}
function isBookingRequest(task) {
  if (task?.sourceType === 'report_followup' && task.workflowKey === 'report_followup:service_request')
    return !!task.formData?.linkedFollowUpActionKey && !!task.formData?.serviceRequest?.itemSnapshot;
  return task.sourceType === 'annual_service' && task.workflowKey === 'service_request' && appointmentModules.includes(task.formData?.serviceRequest?.moduleKey);
}
function isManagerRequest(task) { return task?.sourceType === 'annual_service' && task.workflowKey === 'service_request' && task.formData?.serviceRequest?.moduleKey === 'personalized_followups' && task.formData.serviceRequest.itemSnapshot?.managementFollowUpVersion === 1; }
function isNutritionRequest(task) { return isManagerRequest(task) && task.formData.serviceRequest.serviceType === 'nutrition_assessment'; }
module.exports = { matchesAppointment, followUpKey, isAssistance, needsBooking, isBookingRequest, isManagerRequest, isNutritionRequest };
