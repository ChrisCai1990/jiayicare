// Normalize wording, never create a classification. All targets still come from Admin.
const clean = value => String(value || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
function modality(value) {
  const text = clean(value);
  if (/超声|彩超|b超|彩色多普勒/.test(text)) return 'ultrasound';
  if (/磁共振|mri/.test(text)) return 'mri';
  if (/(?:^|[^a-z])ct(?:$|[^a-z])|计算机断层/.test(text)) return 'ct';
  return '';
}
function organs(value) {
  const text = clean(value);
  const found = ['肝', '胆囊', '胰', '脾', '肾', '甲状腺', '乳腺', '前列腺', '膀胱', '输尿管', '心脏', '颈动脉', '子宫', '附件']
    .filter(word => text.includes(word));
  if (!found.includes('胆囊') && /肝胆|胆[胰脾肾]|^胆$/.test(text)) found.push('胆囊');
  return found;
}
function compatibleNode(item, node) {
  const sourceMode = modality(`${item.modality || ''} ${item.name || ''} ${item.orderName || ''} ${item.sourceSection || ''}`);
  const targetText = `${node.label || ''} ${node.parent || ''}`;
  const targetMode = modality(targetText);
  if (sourceMode && sourceMode !== targetMode) return false;
  if (sourceMode || targetMode) {
    const nameOrgans = organs(item.name);
    const bodyOrgans = organs(item.bodyPart);
    // A corrected specific project name can refine a broad inherited body-part heading.
    // Still reject an explicitly different organ, and keep combined names combined.
    if (nameOrgans.length && bodyOrgans.length && !nameOrgans.every(part => bodyOrgans.includes(part))) return false;
    const sourceOrgans = nameOrgans.length ? nameOrgans : bodyOrgans;
    const targetOrgans = organs(node.label);
    // The catalog groups these urinary ultrasound exams under a single screening
    // leaf. The report item keeps the narrower name printed in the original.
    if (sourceMode === 'ultrasound' && node.label === '双肾输尿管膀胱超声'
        && /^(?:双肾|输尿管[、,，]?膀胱)(?:彩超|超声)(?:检查)?$/.test(item.name)) return true;
    if (sourceOrgans.length && targetOrgans.length
        && (!sourceOrgans.every(part => targetOrgans.includes(part)) || !targetOrgans.every(part => sourceOrgans.includes(part)))) return false;
  }
  return true;
}
function confirmedRuleMatches(item, rule) {
  return ['name', 'orderName', 'sourceSection', 'specimen', 'modality', 'bodyPart', 'unit']
    .every(field => clean(rule[field]) === clean(item[field]));
}
function contextualNames(item) {
  const name = String(item.name || '').trim();
  const sourceMode = modality(`${item.modality || ''} ${item.orderName || ''} ${item.sourceSection || ''}`);
  const bodyPart = String(item.bodyPart || '').trim();
  if (sourceMode === 'ultrasound' || modality(name) === 'ultrasound') {
    if (/^(?:彩超|超声|B超|检查)$/i.test(name) && bodyPart && bodyPart.length <= 30) return [`${bodyPart}超声`, `${bodyPart}彩超`];
    if (name && !modality(name)) return [`${name}超声`, `${name}彩超`];
  }
  return [];
}
function plateletActivationPanelName(item) {
  const context = `${String(item?.orderName || '')} ${String(item?.sourceSection || '')}`;
  const marker = String(item?.name || '').replace(/\s/g, '').replace(/（/g, '(').replace(/）/g, ')').toUpperCase();
  return /血小板活化(?:四项|4项|检测|功能检测)?/.test(context)
    && /^(?:CD61|CD62P|CD61抗体\(PAC-?1\)|PAC-?1|CD45)$/.test(marker)
    ? '血小板活化四项' : '';
}
module.exports = { compatibleNode, confirmedRuleMatches, contextualNames, plateletActivationPanelName };
