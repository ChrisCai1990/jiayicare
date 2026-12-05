const labels = {
  physical_exam: '体检报告', lab_report: '检验报告', exam_report: '检查报告',
  prescription_order: '处方与医嘱', outpatient_record: '门诊病历', inpatient_record: '住院病历',
  body_composition: '人体成分', functional_medicine: '功能医学', genetic_test: '基因检测',
  questionnaire: '问卷资料', other_customer_material: '其他资料',
}

export const consultationMaterialLabel = category => labels[category] || '会员资料'
