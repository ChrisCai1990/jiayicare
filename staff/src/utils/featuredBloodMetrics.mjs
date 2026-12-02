const aliases = {
  ggt: ['谷氨酰转移酶', '谷氨酰基转移酶', '谷氨酰转肽酶', '谷氨酸转肽酶', 'GGT', 'γGT'],
  alp: ['碱性磷酸酶', 'ALP', 'AKP'],
  hgb: ['血红蛋白', '血红蛋白浓度', '血色素', 'HGB', 'Hb'],
  rbc: ['红细胞', '红细胞数', '红细胞计数', 'RBC'],
}

function canonicalName(text) {
  return String(text || '').normalize('NFKC').toLowerCase().trim()
    .replace(/^[*★☆]+/, '').replace(/^(?:血清|全血|血浆)/, '')
    .replace(/^γ[-－]?(?=谷)/, '').replace(/[\s-]/g, '')
}

export function isFeaturedMetric(key) {
  return Object.hasOwn(aliases, key)
}

export function matchesBloodMetric(key, item, report) {
  const context = [item.specimen, item.orderName, item.category, item.groupName, item.unit].filter(Boolean).join(' ')
  if (/尿|粪|便潜血|脑脊液|胸水|腹水|HPF/i.test(context) ||
      /^(尿常规|尿液分析|尿沉渣)(?:报告|检查)?$/.test(String(report.title || '').trim())) return false
  const name = canonicalName(item.name)
  const names = aliases[key].map(canonicalName)
  return names.includes(name) || names.some(label => names.some(short =>
    name === label + '(' + short + ')' || name === label + short))
}
