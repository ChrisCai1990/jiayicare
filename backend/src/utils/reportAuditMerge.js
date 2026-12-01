const text = value => String(value || '').trim();
const key = value => text(value).toLowerCase().replace(/[\s，,、:：;；()（）\[\]【】\-_/]/g, '');
const missing = value => !text(value) || /^[\-—－–]+$/.test(text(value));
const evidenceFields = ['value', 'findings', 'diagnosis', 'conclusion', 'pathologyFindings', 'pathologyDiagnosis'];
const narrative = value => text(value).normalize('NFKC').replace(/[\s，,。；;：:、()（）\[\]【】]/g, '');
const extendsNarrative = (original, candidate) => !missing(original) && !missing(candidate)
  && narrative(candidate).length > narrative(original).length
  && narrative(candidate).includes(narrative(original));

const decimal = '[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)';
const intervalPattern = new RegExp('^(' + decimal + ')\\s*[-~–—至]\\s*(' + decimal + ')$');
const thresholdPattern = new RegExp('^(<=|>=|≤|≥|<|>)\\s*(' + decimal + ')$');
const decimalPattern = new RegExp('^' + decimal + '$');

function interval(raw) {
  if (decimalPattern.test(raw)) return { lo: +raw, hi: +raw, openLo: false, openHi: false };
  const pair = raw.match(intervalPattern);
  if (pair && +pair[1] <= +pair[2]) return { lo: +pair[1], hi: +pair[2], openLo: false, openHi: false };
  const limit = raw.match(thresholdPattern);
  if (!limit) return null;
  const [, op, bound] = limit;
  return /^(<|≤)/.test(op)
    ? { lo: -Infinity, hi: +bound, openLo: true, openHi: op === '<' }
    : { lo: +bound, hi: Infinity, openLo: op === '>', openHi: true };
}

function printedLabStatus(item) {
  const clean = v => String(v ?? '').normalize('NFKC').trim();
  const value = clean(item.value), reference = clean(item.referenceRange);
  if (!value || !reference) return;
  const v = interval(value), r = interval(reference);
  if (v && r) {
    if (v.hi < r.lo || (v.hi === r.lo && (v.openHi || r.openLo))
      || v.lo > r.hi || (v.lo === r.hi && (v.openLo || r.openHi))) return 'abnormal';
    if ((v.lo > r.lo || (v.lo === r.lo && (!r.openLo || v.openLo)))
      && (v.hi < r.hi || (v.hi === r.hi && (!r.openHi || v.openHi)))) return 'normal';
    return;
  }
  const polarity = s => s.replace(/^阴性\(-\)$/, '阴性').replace(/^阳性\(\+\)$/, '阳性').replace(/^弱阳性\(±\)$/, '弱阳性');
  const result = polarity(value), allowed = reference.split(/或|[-~至](?=弱阳性|阳性)/).map(polarity);
  if ([result, ...allowed].every(s => /^(阴性|弱阳性|阳性)$/.test(s))) return allowed.includes(result) ? 'normal' : 'abnormal';
  if (/^(清|清澈|透明)$/.test(reference) && /浊度|透明度/.test(item.name || '')) {
    if (/^(清|清澈|透明)$/.test(value)) return 'normal';
    if (/^(?:轻微|轻度|中度|重度)?[混浑]浊$/.test(value)) return 'abnormal';
  }
  if (['未检出', '未检到', '未找到', '无'].includes(value)
    && ['未检出', '未检到', '未找到', '无'].includes(reference)) return 'normal';
  if (value === reference && /^(正常|黄|软|清|透明|少量|中量|大量)$/.test(value)) return 'normal';
}

function normalizeExplicitNormalStatus(item) {
  if (item.manualReviewedAt || item.manualReviewedBy || item.manualReviewStatus === 'reviewed' || item.reviewIssues?.length) return item;
  const normal = /^(?:未见(?:明显)?异常|未见异常所见|正常|阴性)[。．.!！]?$/;
  const evidence = evidenceFields.map(field => text(item[field])).filter(value => !missing(value));
  if (item.itemType === 'lab') {
    const inferred = printedLabStatus(item);
    if (inferred === 'abnormal' && [undefined, null, '', 'normal', 'unknown', 'attention'].includes(item.status)) return { ...item, status: inferred };
    if (item.status && item.status !== 'unknown') return item;
    const narratives = evidenceFields.slice(1).map(field => text(item[field])).filter(value => !missing(value));
    if (inferred === 'normal' && narratives.every(value => normal.test(value))) return { ...item, status: inferred };
    if (!missing(item.referenceRange)) return item;
  }
  if (item.status && item.status !== 'unknown') return item;
  return evidence.length && evidence.every(value => normal.test(value)) ? { ...item, status: 'normal' } : item;
}

function mergeCoverageAuditItems(originalItems, auditItems) {
  const result = (originalItems || []).map(item => ({ ...item }));
  for (const candidate of auditItems || []) {
    if (!key(candidate?.name) || !evidenceFields.some(field => !missing(candidate[field]))) continue;
    const matches = result.filter(old => key(old.name) === key(candidate.name)
      && Number(old.sourcePage || 1) === Number(candidate.sourcePage || 1)
      && (!key(old.sourceSection) || !key(candidate.sourceSection) || key(old.sourceSection) === key(candidate.sourceSection))
      && (!text(old.examDate) || !text(candidate.examDate) || text(old.examDate) === text(candidate.examDate)));
    const incomplete = matches.find(old => evidenceFields.every(field => missing(old[field]))
      || (old.itemType === 'imaging' && missing(old.findings) && !missing(candidate.findings))
      || (old.itemType === 'imaging' && missing(old.findings) && !missing(candidate.value))
      || (old.itemType === 'imaging' && old.manualReviewStatus !== 'reviewed'
        && missing(old.diagnosis) && missing(old.conclusion)
        && (!missing(candidate.diagnosis) || !missing(candidate.conclusion))));
    if (incomplete) {
      for (const field of evidenceFields) {
        if (!missing(incomplete[field]) || missing(candidate[field])) continue;
        if (field === 'value' && incomplete.itemType === 'imaging') incomplete.findings = text(candidate.value);
        else incomplete[field] = candidate[field];
      }
      if ((!text(incomplete.status) || incomplete.status === 'unknown') && candidate.status && candidate.status !== 'unknown') incomplete.status = candidate.status;
      continue;
    }
    const narrativeCandidates = result.filter(old => key(old.name) === key(candidate.name)
      && Number(old.sourcePage || 1) === Number(candidate.sourcePage || 1)
      && (!text(old.examDate) || !text(candidate.examDate) || text(old.examDate) === text(candidate.examDate))
      && old.itemType === 'imaging' && old.manualReviewStatus !== 'reviewed'
      && extendsNarrative(old.findings, candidate.findings));
    // The reviewer may label the same result block differently; full-text containment
    // and a unique same-page exam are stronger evidence than a model-supplied section name.
    const narrativeMatch = narrativeCandidates.length === 1 ? narrativeCandidates[0] : null;
    if (narrativeMatch) {
      narrativeMatch.findings = candidate.findings;
      for (const field of ['diagnosis', 'conclusion']) {
        if (missing(narrativeMatch[field]) && !missing(candidate[field])) narrativeMatch[field] = candidate[field];
      }
      continue;
    }
    if (matches.some(old => evidenceFields.every(field => key(old[field]) === key(candidate[field])))) continue;
    if (matches.length && matches.some(old => key(old.value) === key(candidate.value) && key(old.unit) === key(candidate.unit))) continue;
    result.push(candidate);
  }
  return result.map(normalizeExplicitNormalStatus);
}

function coverageAuditHasChanges(originalItems, mergedItems) {
  return JSON.stringify(originalItems || []) !== JSON.stringify(mergedItems || []);
}

module.exports = { mergeCoverageAuditItems, normalizeExplicitNormalStatus, coverageAuditHasChanges, extendsNarrative };
