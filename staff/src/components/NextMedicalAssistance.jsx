import React from 'react'

export function medicalAssistanceLaunchUrl(patientId) {
  return `/patients/${encodeURIComponent(patientId)}?tab=membership&medicalLaunch=1`
}

export default function NextMedicalAssistance({ patient, role }) {
  const patientId = patient?._id || patient
  if (!patientId) return null
  if (!['familyDoctor', 'healthPlanner', 'superadmin'].includes(role)) {
    return <small>需要后续就医协助时，可请健康规划师或健康顾问按模板发起。</small>
  }
  return <a className="btn btn-secondary" href={medicalAssistanceLaunchUrl(patientId)}>按模板发起后续就医协助</a>
}
