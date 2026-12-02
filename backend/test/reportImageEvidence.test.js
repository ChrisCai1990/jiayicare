const test = require('node:test');
const assert = require('node:assert/strict');
const { guardImageEvidence, createReportImageParser, IMAGE_EVIDENCE_PROMPT, recordPageEvidence,
  findUncoveredExamSections, applyExamSectionCoverage } = require('../src/utils/reportImageEvidence');

const imageOnly = { hasMedicalImages: true, readability: 'clear', clinicalText: '' };
const narrative = { name: '乳腺', itemType: 'imaging', findings: '左侧乳腺内见低回声结节，大小约0.482cm×0.282cm。', diagnosis: '' };

test('pure images reject invented findings and caliper values regardless of candidate type or skip flag', () => {
  const candidates = [narrative, { itemType: 'imaging', name: '泌尿系统', findings: '双肾形态正常。' },
    { itemType: 'lab', name: '距离', value: '0.482', unit: 'cm' }];
  const result = guardImageEvidence({ pageType: 'detail', skipPage: false, summary: '全部正常', items: candidates }, imageOnly);
  assert.deepEqual(result.items, []);
  assert.equal(result.pageType, 'image_only');
  assert.equal(result.skipPage, true);
  assert.equal(result.summary, '');
  assert.equal(result.imageEvidence.blockedCount, 3);
  assert.equal(candidates.length, 3); // Never mutate existing/raw arrays.
});

test('annual report checks independently transcribed exam sections even when first pass found no items', async () => {
  let calls = 0;
  const parse = createReportImageParser(async (_, prompt) => {
    calls++;
    return JSON.stringify(prompt === IMAGE_EVIDENCE_PROMPT
      ? { hasMedicalImages: false, readability: 'clear', sections: [{ title: '心脏彩超', clinicalText: '左心室大小正常。' }] }
      : { items: [] });
  }, { report: { type: 'annual' } });
  await parse('annual-page', 'extract', { sourcePage: 12 });
  assert.equal(calls, 2);
});

test('whole missing exam section is reported; overlapping bands do not create false gaps', () => {
  const sections = [
    { title: '心脏彩超', clinicalText: '左心室大小正常。' },
    { title: '心脏彩超', clinicalText: '左心室大小正常。\n二尖瓣轻度反流。' },
    { title: '前列腺超声', clinicalText: '前列腺形态正常，回声均匀。' },
    { title: '检查所见', clinicalText: '页内字段标题，不是独立检查。' },
    { title: '影像结果', clinicalText: '上一页表格的续行，不是独立检查。' },
  ];
  const items = [{ name: '心脏彩超', sourceSection: '心脏彩超', itemType: 'imaging', findings: '左心室大小正常。' }];
  assert.deepEqual(findUncoveredExamSections(sections, items), { total: 2, titles: ['前列腺超声'] });
  const result = applyExamSectionCoverage({ status: 'verified', blockedReasons: {} }, sections, items);
  assert.equal(result.status, 'needs_review');
  assert.deepEqual(result.uncoveredSections, ['前列腺超声']);
  assert.equal(result.blockedReasons.uncovered_sections, 1);
  const wrongSection = [{ name: '心脏彩超', sourceSection: '前列腺超声',
    itemType: 'imaging', findings: '左心室大小正常。' }];
  assert.deepEqual(findUncoveredExamSections(sections, wrongSection).titles,
    ['心脏彩超', '前列腺超声']);
});

test('mixed image/text pages keep printed findings and reject added interpretation, wrong side or changed measurement', () => {
  const findings = '左侧乳腺内见低回声结节，大小约0.5*0.3cm。';
  const good = { ...narrative, findings, diagnosis: '双乳多发结节 BI-RADS 3类', conclusion: '双乳多发结节 BI-RADS 3类' };
  const evidence = { ...imageOnly, clinicalText: `${findings}\n双乳多发结节 BI-RADS 3类\n血糖 5.1 mmol/L` };
  const lab = { name: '血糖', itemType: 'lab', value: '5.1', unit: 'mmol/L' };
  const result = guardImageEvidence({ items: [good, narrative, { ...good, findings: findings.replace('左侧', '右侧') },
    { ...good, diagnosis: '考虑恶性' }, lab] }, evidence);
  assert.deepEqual(result.items, [good, lab]);
  assert.equal(result.imageEvidence.status, 'needs_review');
});

test('unreadable text is never called image-only or normal; invalid verifier response fails closed', () => {
  const result = guardImageEvidence({ items: [narrative] }, { ...imageOnly, readability: 'unreadable' });
  assert.equal(result.imageEvidence.status, 'needs_review');
  assert.deepEqual(result.items, []);
  assert.throws(() => guardImageEvidence({ items: [narrative] }, {}), /校验/);
});

test('dropping a negation or laterality cannot pass by matching a substring of the source', () => {
  const result = guardImageEvidence({ items: [
    { ...narrative, findings: '见明显异常。' },
    { ...narrative, findings: '乳腺内见低回声结节。' },
  ] }, { ...imageOnly, clinicalText: '未见明显异常。左侧乳腺内见低回声结节。' });
  assert.deepEqual(result.items, []);
});

test('printed line wraps do not discard an otherwise exact ultrasound finding', () => {
  const finding = '脾脏形态大小正常，回声细小均匀，其内未见明显异常。';
  const guarded = guardImageEvidence({ items: [{ name: '脾脏超声', itemType: 'imaging', findings: finding }] },
    { ...imageOnly, clinicalText: '脾脏形态大小正常，回声细小均匀，\n其内未见明显异常。' });
  assert.equal(guarded.items.length, 1);
  const wrong = guardImageEvidence({ items: [{ name: '脾脏超声', itemType: 'imaging',
    findings: finding.replace('未见', '可见') }] },
  { ...imageOnly, clinicalText: '脾脏形态大小正常，回声细小均匀，\n其内未见明显异常。' });
  assert.deepEqual(wrong.items, []);
});

test('annual examination findings must be anchored to their own printed section', async () => {
  const pelvic = { name: '子宫、附件彩超', sourceSection: '子宫、附件彩超', itemType: 'imaging',
    findings: '左右肝内胆管未见明显扩张。', diagnosis: '子宫多发肌瘤。' };
  const evidence = { hasMedicalImages: false, readability: 'clear', sections: [
    { title: '肝胆脾胰彩超', clinicalText: '左右肝内胆管未见明显扩张。' },
    { title: '子宫、附件彩超', clinicalText: '子宫肌层回声不均。\n子宫多发肌瘤。' },
  ] };
  const guarded = guardImageEvidence({ items: [pelvic, { ...pelvic, findings: '子宫肌层回声不均。' }] }, evidence,
    { requireSectionEvidence: true });
  assert.deepEqual(guarded.items, [{ ...pelvic, findings: '子宫肌层回声不均。' }]);
  assert.equal(guarded.imageEvidence.status, 'needs_review');
  assert.equal(guarded.imageEvidence.blockedReasons.unverified_text, 1);
  const wrongSection = guardImageEvidence({ items: [{ ...pelvic, sourceSection: '肝胆脾胰彩超', diagnosis: '' }] },
    evidence, { requireSectionEvidence: true });
  assert.equal(wrongSection.imageEvidence.blockedReasons.section_mismatch, 1);

  let calls = 0;
  const parse = createReportImageParser(async (_, prompt) => {
    calls++;
    return JSON.stringify(prompt === IMAGE_EVIDENCE_PROMPT ? evidence : { items: [pelvic] });
  }, { report: { type: 'annual' } });
  assert.deepEqual(JSON.parse(await parse('page', 'extract', { sourcePage: 6 })).items, []);
  assert.equal(calls, 2);
});

test('standalone ultrasound accepts printed findings and diagnosis under field headings', async () => {
  const evidence = { hasMedicalImages: true, readability: 'clear', sections: [
    { title: '检查所见', clinicalText: '右乳腺内见低回声结节。\n左乳腺内见低回声结节。' },
    { title: '检查提示', clinicalText: '双乳腺低回声结节，考虑BI-RADS 3类。' },
  ] };
  const candidate = { name: '乳腺超声', sourceSection: '双侧乳腺超声', itemType: 'imaging',
    findings: '右乳腺内见低回声结节。左乳腺内见低回声结节。',
    diagnosis: '双乳腺低回声结节，考虑BI-RADS 3类。' };
  const guarded = guardImageEvidence({ items: [candidate] }, evidence,
    { requireSectionEvidence: true, allowStandaloneExamHeadings: true });
  assert.deepEqual(guarded.items, [candidate]);
  assert.equal(guarded.imageEvidence.status, 'verified');
  const parser = createReportImageParser(async (_, prompt) => JSON.stringify(
    prompt === IMAGE_EVIDENCE_PROMPT ? evidence : { items: [candidate] }),
  { report: { type: 'ultrasound', documentCategory: 'exam_report' } });
  assert.deepEqual(JSON.parse(await parser('breast-ultrasound', 'extract', { sourcePage: 1 })).items, [candidate]);
  const legacyParser = createReportImageParser(async (_, prompt) => JSON.stringify(
    prompt === IMAGE_EVIDENCE_PROMPT ? evidence : { items: [candidate] }),
  { report: { type: 'ultrasound' } });
  assert.deepEqual(JSON.parse(await legacyParser('legacy-breast-ultrasound', 'extract', { sourcePage: 1 })).items, [candidate]);
  const partial = guardImageEvidence({ items: [{ ...candidate,
    findings: '右乳腺内见低回声结节。', diagnosis: '' }] }, evidence,
  { requireSectionEvidence: true, allowStandaloneExamHeadings: true });
  assert.equal(partial.items.length, 1);
  assert.equal(partial.imageEvidence.status, 'needs_review');
  assert.equal(partial.imageEvidence.blockedReasons.uncovered_narrative, 3);
});

test('standalone fallback cannot turn named multi-exam sections into shared evidence', () => {
  const evidence = { hasMedicalImages: true, readability: 'clear', sections: [
    { title: '乳腺超声', clinicalText: '右乳腺内见低回声结节。' },
    { title: '甲状腺超声', clinicalText: '甲状腺内见低回声结节。' },
  ] };
  const wrong = { name: '乳腺超声', itemType: 'imaging', findings: '甲状腺内见低回声结节。' };
  const guarded = guardImageEvidence({ items: [wrong] }, evidence,
    { requireSectionEvidence: true, allowStandaloneExamHeadings: true });
  assert.deepEqual(guarded.items, []);
  assert.equal(guarded.imageEvidence.blockedReasons.unverified_text, 1);
});

test('annual imaging without section evidence waits for manual verification', () => {
  const candidate = { ...narrative, sourceSection: '乳腺超声' };
  const evidence = { hasMedicalImages: false, readability: 'clear', clinicalText: candidate.findings };
  const guarded = guardImageEvidence({ items: [candidate] }, evidence, { requireSectionEvidence: true });
  assert.deepEqual(guarded.items, []);
  assert.equal(guarded.imageEvidence.blockedReasons.section_mismatch, 1);
  assert.equal(guarded.imageEvidence.status, 'needs_review');
  const emptyTranscript = guardImageEvidence({ items: [candidate] }, { ...evidence, clinicalText: '' },
    { requireSectionEvidence: true });
  assert.equal(emptyTranscript.imageEvidence.status, 'needs_review');
});

test('supplemented lab result must share a printed table row with its name and unit', async () => {
  const sugar = { itemType: 'lab', name: '葡萄糖', value: '6.5', unit: 'mmol/L', sourceSection: '血糖' };
  const wrong = { ...sugar, value: '4.3' };
  const partialNumber = { ...sugar, value: '5' };
  const evidence = { hasMedicalImages: false, readability: 'clear', sections: [
    { title: '血糖', clinicalText: '葡萄糖 6.5 mmol/L 3.9-6.1\n胰岛素 4.3 mIU/L 2-25' },
  ] };
  const guarded = guardImageEvidence({ items: [sugar, wrong, partialNumber] }, evidence, { verifyTableRows: true });
  assert.deepEqual(guarded.items, [sugar]);
  assert.equal(guarded.imageEvidence.blockedReasons.row_mismatch, 2);

  const parse = createReportImageParser(async (_, prompt) => JSON.stringify(prompt === IMAGE_EVIDENCE_PROMPT
    ? evidence : { items: [sugar, wrong] }), { verifyTableRows: true });
  assert.deepEqual(JSON.parse(await parse('lab-page', 'supplement', { sourcePage: 1 })).items, [sugar]);
  const ambiguousSection = guardImageEvidence({ items: [{ ...sugar, sourceSection: '未匹配栏目' }] },
    { ...evidence, sections: [...evidence.sections, { title: '其他栏目', clinicalText: '葡萄糖 6.5 mmol/L' }] },
    { verifyTableRows: true });
  assert.equal(ambiguousSection.imageEvidence.blockedReasons.row_mismatch, 1);
});

test('generic section rows validate different PDF layouts without hospital templates', () => {
  const candidate = { name: '葡萄糖', itemType: 'lab', value: '6.5', unit: 'mmol/L', sourceSection: '生化检验' };
  const layouts = [
    { hasMedicalImages: false, readability: 'clear', sections: [
      { title: '生化检验', clinicalText: '', rows: [{ name: '葡萄糖', value: '6.5', unit: 'mmol/L', referenceRange: '3.9-6.1' }] },
    ] },
    { hasMedicalImages: false, readability: 'clear', sections: [
      { title: '尿液检查', clinicalText: '', rows: [{ name: '葡萄糖', value: '阴性', unit: '', referenceRange: '阴性' }] },
      { title: '生化检验', clinicalText: '', rows: [{ name: '葡萄糖', value: 6.5, unit: 'mmol/L', referenceRange: '3.9-6.1' }] },
    ] },
  ];
  for (const [index, evidence] of layouts.entries()) {
    const existingItems = index ? [{ name: '葡萄糖', itemType: 'lab', value: '阴性', sourceSection: '尿液检查' }] : [];
    const guarded = guardImageEvidence({ items: [candidate] }, evidence, { verifyTableRows: true, existingItems });
    assert.deepEqual(guarded.items, [candidate]);
    assert.equal(guarded.imageEvidence.status, 'verified');
  }
  const missing = guardImageEvidence({ items: [candidate] }, layouts[1], { verifyTableRows: true });
  assert.equal(missing.imageEvidence.blockedReasons.uncovered_rows, 1);
  assert.equal(missing.imageEvidence.status, 'needs_review');
  const wrongPanel = guardImageEvidence({ items: [{ ...candidate, sourceSection: '尿液检查' }] }, layouts[1],
    { verifyTableRows: true });
  assert.deepEqual(wrongPanel.items, []);
  assert.equal(wrongPanel.imageEvidence.blockedReasons.row_mismatch, 1);
  const zero = guardImageEvidence({ items: [{ ...candidate, value: '0' }] }, {
    hasMedicalImages: false, readability: 'clear', sections: [{ title: '生化检验', clinicalText: '',
      rows: [{ name: '葡萄糖', value: 0, unit: 'mmol/L', referenceRange: '' }] }],
  }, { verifyTableRows: true });
  assert.equal(zero.items.length, 1);
});

test('lab rows with a printed star and generic column heading retain same-row verification', () => {
  const evidence = { hasMedicalImages: false, readability: 'clear', sections: [
    { title: '肿瘤标志物', clinicalText: '', rows: [
      { name: '糖类抗原CA19–9', value: '<1.2', unit: 'U/mL', referenceRange: '0.0–37.0' },
      { name: '糖类抗原CA125', value: '30.3', unit: 'U/mL', referenceRange: '<47.0' },
    ] },
  ] };
  const existing = { itemType: 'lab', name: '*糖类抗原CA19-9', value: '<1.2', unit: 'U/mL',
    sourceSection: '检验项目' };
  const missing = { itemType: 'lab', name: '*糖类抗原CA125', value: '30.3', unit: 'U/mL',
    sourceSection: '检验项目' };
  const guarded = guardImageEvidence({ items: [missing] }, evidence,
    { verifyTableRows: true, existingItems: [existing] });
  assert.deepEqual(guarded.items, [missing]);
  assert.equal(guarded.imageEvidence.blockedReasons.row_mismatch, 0);
  assert.equal(guarded.imageEvidence.blockedReasons.uncovered_rows, 0);
  const wrongValue = guardImageEvidence({ items: [{ ...missing, value: '3.03' }] }, evidence,
    { verifyTableRows: true, existingItems: [existing] });
  assert.deepEqual(wrongValue.items, []);
  assert.equal(wrongValue.imageEvidence.blockedReasons.row_mismatch, 1);
});

test('empty supplement candidates still transcribe printed rows for a focused retry', async () => {
  let calls = 0;
  const parse = createReportImageParser(async (_, prompt) => {
    calls++;
    return JSON.stringify(prompt === IMAGE_EVIDENCE_PROMPT
      ? { hasMedicalImages: false, readability: 'clear', sections: [{ title: '血常规', clinicalText: '',
        rows: [{ name: '白细胞', value: '5.7', unit: '10^9/L', referenceRange: '3.5-9.5' }] }] }
      : { items: [], skipPage: true });
  }, { verifyTableRows: true });
  const result = JSON.parse(await parse('printed-lab-page', 'supplement', { sourcePage: 6 }));
  assert.equal(calls, 2);
  assert.equal(result.imageEvidence.blockedReasons.uncovered_rows, 1);
  assert.deepEqual(result.items, []);
  assert.equal(result.skipPage, false);
});

test('metadata, footer and machine measurements do not count as clinical findings', () => {
  const result = guardImageEvidence({ items: [narrative] }, { ...imageOnly,
    clinicalText: '检查项目：乳腺超声\n此报告仅供临床医生参考，签名有效\n距离 0.482 cm\nMI 0.6\n仅用于软件测试，不对应真实患者' });
  assert.equal(result.imageEvidence.status, 'image_only');
  const findings = '左侧乳腺未见明显异常。';
  const mixed = guardImageEvidence({ items: [{ ...narrative, findings }] }, { ...imageOnly,
    clinicalText: `检查项目：${findings}` });
  assert.equal(mixed.items.length, 1);
});

test('pure text reports and ordinary lab pages keep existing extraction behavior', async () => {
  const parsed = { items: [narrative] };
  assert.equal(guardImageEvidence(parsed, { ...imageOnly, hasMedicalImages: false, clinicalText: narrative.findings }), parsed);
  let calls = 0;
  const lab = { items: [{ itemType: 'lab', name: '血糖', value: '5.1' }] };
  const parse = createReportImageParser(async () => {
    calls++;
    return JSON.stringify({ ...lab, imageEvidence: { status: 'verified', message: 'untrusted model flag' } });
  });
  assert.deepEqual(JSON.parse(await parse('lab-page', 'extract')), lab);
  assert.equal(calls, 1);
});

test('full extraction and repeated supplement candidates use one independent transcript per source', async () => {
  let reads = 0;
  const statuses = [];
  const parse = createReportImageParser(async (source, prompt, options) => {
    assert.equal(options.sourcePage, source === 'page-1' ? 1 : 2);
    if (prompt === IMAGE_EVIDENCE_PROMPT) {
      reads++;
      assert.ok(!prompt.includes(narrative.findings));
      return JSON.stringify(imageOnly);
    }
    return JSON.stringify({ items: [narrative] });
  }, { onEvidence: (page, evidence) => statuses.push([page, evidence.status]) });
  for (const prompt of ['full', 'supplement', 'coverage retry']) {
    assert.deepEqual(JSON.parse(await parse('page-1', prompt, { sourcePage: 1 })).items, []);
  }
  assert.equal(reads, 1);
  assert.deepEqual(statuses, [[1, 'image_only'], [1, 'image_only'], [1, 'image_only']]);
  await parse('page-2', 'full', { sourcePage: 2 });
  assert.equal(reads, 2);
});

test('verifier failure cannot return unchecked candidates and is retriable', async () => {
  let attempts = 0;
  const statuses = [];
  const parse = createReportImageParser(async (_, prompt) => {
    if (prompt === IMAGE_EVIDENCE_PROMPT) {
      if (++attempts === 1) throw new Error('timeout');
      return JSON.stringify(imageOnly);
    }
    return JSON.stringify({ items: [narrative] });
  }, { onEvidence: (_, evidence) => statuses.push(evidence.status) });
  await assert.rejects(parse('p', 'full', { sourcePage: 1 }), /timeout/);
  assert.deepEqual(JSON.parse(await parse('p', 'retry', { sourcePage: 1 })).items, []);
  assert.deepEqual(statuses, ['needs_review', 'image_only']);
});

test('image-only top crop does not suppress a different crop on the same page', async () => {
  let candidates = 0;
  const parse = createReportImageParser(async (source, prompt) => {
    if (prompt === IMAGE_EVIDENCE_PROMPT) return JSON.stringify(source === 'top' ? imageOnly : { hasMedicalImages: false, readability: 'clear', clinicalText: '血糖 5.1 mmol/L' });
    candidates++;
    return JSON.stringify({ items: source === 'top' ? [narrative] : [{ name: '血糖', itemType: 'lab', value: '5.1', unit: 'mmol/L' }] });
  });
  assert.deepEqual(JSON.parse(await parse('top', 'extract', { sourcePage: 9 })).items, []);
  assert.equal(JSON.parse(await parse('bottom', 'extract', { sourcePage: 9 })).items.length, 1);
  assert.equal(candidates, 2);
});

test('later coverage cannot erase an evidence rejection warning', () => {
  const pages = {};
  recordPageEvidence(pages, 1, { status: 'needs_review', blockedCount: 2 });
  recordPageEvidence(pages, 1, { status: 'verified', blockedCount: 0 });
  assert.equal(pages[1].status, 'needs_review');
  recordPageEvidence(pages, 2, { status: 'image_only', blockedCount: 0 });
  assert.equal(pages[2].status, 'image_only');
});

test('single-page route stops before coverage/classification and preserves existing records on image-only pages', async () => {
  const fs = require('fs');
  const vm = require('vm');
  const source = fs.readFileSync(require.resolve('../src/routes/staff'), 'utf8');
  const start = source.indexOf('async function runReportPageParse(');
  const end = source.indexOf('// POST /api/staff/medical-reports/:id/parse-ai', start);
  const oldItem = { ...narrative, sourcePage: 1, manualReviewStatus: 'reviewed' };
  const report = { _id: 'fixture', user: 'synthetic', type: 'ultrasound', title: '测试超声', reportItems: [oldItem] };
  const writes = [];
  let calls = 0;
  const db = { findById: async () => report,
    findByIdAndUpdate: async (_, update) => writes.push(update),
    findOneAndUpdate: async (_, update) => { writes.push(update); return report; } };
  const modules = {
    '../utils/shawPrintedReport': require('../src/utils/shawPrintedReport'),
    '../utils/aiBudget': { assertSupplementCallCapacity: async () => {} },
    '../utils/ai': { parseImage: async (_, prompt) => { calls++; return JSON.stringify(prompt === IMAGE_EVIDENCE_PROMPT ? imageOnly : { items: [narrative] }); } },
    '../utils/reportImageEvidence': require('../src/utils/reportImageEvidence'),
    '../utils/reportAnnualPageFallback': require('../src/utils/reportAnnualPageFallback'),
    '../utils/reportPageSupplement': require('../src/utils/reportPageSupplement'),
    '../models/MedicalReport': db,
    '../utils/pdf': { isPdfReport: () => true, fetchReportBuffer: async () => Buffer.from('fixture'), renderSinglePage: async () => 'synthetic-image' },
    '../utils/screeningMatch': { classifyItemsAsync: () => { throw new Error('Must not reclassify existing records'); } },
    '../utils/shaoyifuReportTemplate': { isShaoyifuReport: () => false },
    '../utils/zheyiReportTemplate': { isZheyiReport: () => false },
  };
  const run = vm.runInNewContext(`${source.slice(start, end)};runReportPageParse`, {
    withAiContext: require('../src/utils/aiBudget').withAiContext,
    isManualOnlyReport: require('../src/utils/reportManualReview').isManualOnlyReport,
    ...require('../src/utils/aiBudgetPolicy'),
    require: name => { assert.ok(modules[name], name); return modules[name]; },
    User: { findById: () => ({ select: () => ({ lean: async () => ({ age: 30 }) }) }) },
    isPediatricAge: () => false, UPLOADS_DIR: '', REPORT_PARSE_PROMPT: 'extract', reportParsePromptForCategory: () => 'extract',
    isManualOnlyReport: () => false,
    safeParseJSON: JSON.parse, shouldSkipParsedReportPage: parsed => parsed.skipPage === true, console,
  });
  await run('fixture', 1);
  assert.equal(calls, 2); // Initial extraction plus independent transcription; no coverage retry.
  assert.equal(writes.length, 1);
  assert.equal(writes[0].$set.pageParseStatus.status, 'image_only');
  assert.equal(writes[0].$set.reportItems, undefined);
  assert.equal(writes[0].$set.aiStatus, undefined);
  assert.equal(report.reportItems[0], oldItem);
});

for (const imageSize of [250000, 520000, 648096]) test(`annual PDF supplement uses four bands for ${imageSize}-character page and checks eight calls`, async () => {
  const fs = require('fs');
  const vm = require('vm');
  const source = fs.readFileSync(require.resolve('../src/routes/staff'), 'utf8');
  const start = source.indexOf('async function runReportPageParse(');
  const end = source.indexOf('// POST /api/staff/medical-reports/:id/parse-ai', start);
  const report = { _id: 'fixture', user: 'synthetic', type: 'annual', title: '测试体检', reportItems: [] };
  let bands = 0, requiredCalls = 0, modelCalls = 0;
  const modules = {
    '../utils/shawPrintedReport': require('../src/utils/shawPrintedReport'),
    '../utils/aiBudget': { assertSupplementCallCapacity: async (_, __, calls) => { requiredCalls = calls; } },
    '../utils/ai': { parseImage: async (_, prompt) => {
      modelCalls++;
      assert.match(prompt, /第1\/4分区/);
      throw new (require('../src/utils/aiBudgetPolicy').AiControlError)('stopped', 'AI_CIRCUIT_PAUSED');
    } },
    '../utils/reportImageEvidence': require('../src/utils/reportImageEvidence'),
    '../utils/reportPageSupplement': require('../src/utils/reportPageSupplement'),
    '../models/MedicalReport': { findById: async () => report },
    '../utils/pdf': {
      isPdfReport: () => true, fetchReportBuffer: async () => Buffer.from('fixture'),
      renderSinglePageBands: async () => { bands++; return ['top', 'upper', 'lower', 'bottom']; },
    },
    '../utils/screeningMatch': { classifyItemsAsync: () => { throw new Error('No model result'); } },
    '../utils/shaoyifuReportTemplate': { isShaoyifuReport: () => false },
    '../utils/zheyiReportTemplate': { isZheyiReport: () => false },
  };
  const run = vm.runInNewContext(`${source.slice(start, end)};runReportPageParse`, {
    withAiContext: require('../src/utils/aiBudget').withAiContext,
    ...require('../src/utils/aiBudgetPolicy'),
    require: name => { assert.ok(modules[name], name); return modules[name]; },
    User: { findById: () => ({ select: () => ({ lean: async () => ({ age: 30 }) }) }) },
    isPediatricAge: () => false, UPLOADS_DIR: '', REPORT_PARSE_PROMPT: 'extract', reportParsePromptForCategory: () => 'extract',
    isManualOnlyReport: () => false, console,
  });
  await assert.rejects(run('fixture', 9), /stopped/);
  assert.equal(bands, 1);
  assert.equal(requiredCalls, 8);
  assert.equal(modelCalls, 1);
});

test('exceptionally large annual page uses four bands without hospital template and checks eight calls', async () => {
  const fs = require('fs');
  const vm = require('vm');
  const source = fs.readFileSync(require.resolve('../src/routes/staff'), 'utf8');
  const start = source.indexOf('async function runReportPageParse(');
  const end = source.indexOf('// POST /api/staff/medical-reports/:id/parse-ai', start);
  let bands = 0, requiredCalls = 0, modelCalls = 0;
  const modules = {
    '../utils/shawPrintedReport': require('../src/utils/shawPrintedReport'),
    '../utils/aiBudget': { assertSupplementCallCapacity: async (_, __, calls) => { requiredCalls = calls; } },
    '../utils/ai': { parseImage: async (_, prompt) => {
      modelCalls++;
      assert.match(prompt, /第1\/4分区/);
      throw new (require('../src/utils/aiBudgetPolicy').AiControlError)('stopped', 'AI_CIRCUIT_PAUSED');
    } },
    '../utils/reportImageEvidence': require('../src/utils/reportImageEvidence'),
    '../utils/reportPageSupplement': require('../src/utils/reportPageSupplement'),
    '../models/MedicalReport': { findById: async () => ({ _id: 'fixture', user: 'synthetic', type: 'annual', title: '测试体检', reportItems: [] }) },
    '../utils/pdf': {
      isPdfReport: () => true, fetchReportBuffer: async () => Buffer.from('fixture'),
      renderSinglePage: async () => 'x'.repeat(1000001),
      renderSinglePageBands: async () => { bands++; return ['a', 'b', 'c', 'd']; },
    },
    '../utils/screeningMatch': { classifyItemsAsync: () => { throw new Error('No model result'); } },
    '../utils/shaoyifuReportTemplate': { isShaoyifuReport: () => false },
    '../utils/zheyiReportTemplate': { isZheyiReport: () => false },
  };
  const run = vm.runInNewContext(`${source.slice(start, end)};runReportPageParse`, {
    withAiContext: require('../src/utils/aiBudget').withAiContext,
    ...require('../src/utils/aiBudgetPolicy'),
    require: name => { assert.ok(modules[name], name); return modules[name]; },
    User: { findById: () => ({ select: () => ({ lean: async () => ({ age: 30 }) }) }) },
    isPediatricAge: () => false, UPLOADS_DIR: '', REPORT_PARSE_PROMPT: 'extract', reportParsePromptForCategory: () => 'extract',
    isManualOnlyReport: () => false, console,
  });
  await assert.rejects(run('fixture', 10), /stopped/);
  assert.equal(bands, 1);
  assert.equal(requiredCalls, 8);
  assert.equal(modelCalls, 1);
});

test('annual supplement targets only rows missed by the first pass and keeps later-region capacity', async () => {
  const fs = require('fs');
  const vm = require('vm');
  const source = fs.readFileSync(require.resolve('../src/routes/staff'), 'utf8');
  const start = source.indexOf('async function runReportPageParse(');
  const end = source.indexOf('// POST /api/staff/medical-reports/:id/parse-ai', start);
  const first = { name: '葡萄糖', itemType: 'lab', value: '5.1', unit: 'mmol/L', sourceSection: '生化' };
  const missing = { name: '尿素', itemType: 'lab', value: '4.2', unit: 'mmol/L', sourceSection: '生化' };
  const calls = [];
  const modules = {
    '../utils/shawPrintedReport': require('../src/utils/shawPrintedReport'),
    '../utils/aiBudget': { assertSupplementCallCapacity: async (_, __, count) => { calls.push(count); } },
    '../utils/ai': { parseImage: async (image, prompt) => {
      if (prompt === IMAGE_EVIDENCE_PROMPT) return JSON.stringify({ hasMedicalImages: false, readability: 'clear', sections: image === 'top'
        ? [{ title: '生化', clinicalText: '', rows: [
          { name: '葡萄糖', value: '5.1', unit: 'mmol/L', referenceRange: '' },
          { name: '尿素', value: '4.2', unit: 'mmol/L', referenceRange: '' },
        ] }] : [] });
      if (prompt.includes('遗漏检验行定向补提')) { assert.match(prompt, /生化：尿素/); assert.doesNotMatch(prompt, /生化：葡萄糖/); return JSON.stringify({ items: [missing] }); }
      return JSON.stringify({ items: image === 'top' ? [first] : [] });
    } },
    '../utils/reportImageEvidence': require('../src/utils/reportImageEvidence'),
    '../utils/reportPageSupplement': require('../src/utils/reportPageSupplement'),
    '../models/MedicalReport': { findById: async () => ({ _id: 'fixture', user: 'synthetic', type: 'annual', reportItems: [] }) },
    '../utils/pdf': { isPdfReport: () => true, fetchReportBuffer: async () => Buffer.from('fixture'),
      renderSinglePageBands: async () => ['top', 'upper', 'lower', 'bottom'] },
    '../utils/screeningMatch': { classifyItemsAsync: () => { throw new Error('Not reached'); } },
    '../utils/shaoyifuReportTemplate': { isShaoyifuReport: () => false },
    '../utils/zheyiReportTemplate': { isZheyiReport: () => false },
  };
  const run = vm.runInNewContext(`${source.slice(start, end)};runReportPageParse`, {
    withAiContext: require('../src/utils/aiBudget').withAiContext,
    ...require('../src/utils/aiBudgetPolicy'),
    require: name => { assert.ok(modules[name], name); return modules[name]; },
    User: { findById: () => ({ select: () => ({ lean: async () => ({ age: 30 }) }) }) },
    isPediatricAge: () => false, UPLOADS_DIR: '', REPORT_PARSE_PROMPT: 'extract', reportParsePromptForCategory: () => 'extract',
    isManualOnlyReport: () => false, safeParseJSON: JSON.parse, shouldSkipParsedReportPage: () => false,
    mergeCoverageAuditItems: require('../src/utils/reportAuditMerge').mergeCoverageAuditItems,
    tagReportPageItems: items => { assert.deepEqual(JSON.parse(JSON.stringify(items)), [first, missing]); throw new Error('focused-rows-retained'); },
    resequenceSupplementSourceOrder: items => items, console,
  });
  await assert.rejects(run('fixture', 5), /focused-rows-retained/);
  assert.deepEqual(calls, [8, 7]);
});

test('image-only upper crop does not discard lower crop lab results', async () => {
  const fs = require('fs');
  const vm = require('vm');
  const source = fs.readFileSync(require.resolve('../src/routes/staff'), 'utf8');
  const start = source.indexOf('async function runReportPageParse(');
  const end = source.indexOf('// POST /api/staff/medical-reports/:id/parse-ai', start);
  const lab = { name: '血糖', itemType: 'lab', value: '5.1', unit: 'mmol/L' };
  const modules = {
    '../utils/shawPrintedReport': require('../src/utils/shawPrintedReport'),
    '../utils/aiBudget': { assertSupplementCallCapacity: async () => {} },
    '../utils/ai': { parseImage: async (image, prompt) => {
      if (prompt === IMAGE_EVIDENCE_PROMPT) return JSON.stringify(image === 'top' ? imageOnly
        : { hasMedicalImages: false, readability: 'clear', sections: [{ title: '血糖', clinicalText: '血糖 5.1 mmol/L' }] });
      if (prompt.startsWith('coverage')) return JSON.stringify({ items: [] });
      return JSON.stringify({ items: image === 'top' ? [{ name: '影像', itemType: 'imaging', findings: '无证据' }] : [lab] });
    } },
    '../utils/reportImageEvidence': require('../src/utils/reportImageEvidence'),
    '../utils/reportPageSupplement': {
      alignSupplementCandidate: (_, item) => item, describeExistingReportItems: () => '',
      filterMissingReportItems: (_, items) => items, hasReportItemEvidence: () => true,
      hasBroadLocalLabScan: () => false,
      inferMissingUltrasoundOrgans: () => [], mergeSupplementItems: () => { throw new Error('Not reached'); },
      supplementMatches: () => [],
    },
    '../models/MedicalReport': { findById: async () => ({ _id: 'fixture', user: 'synthetic', type: 'annual', title: '测试体检', reportItems: [] }) },
    '../utils/pdf': {
      isPdfReport: () => true, fetchReportBuffer: async () => Buffer.from('fixture'),
      renderSinglePageBands: async () => ['top', 'upper', 'lower', 'bottom'],
    },
    '../utils/screeningMatch': { classifyItemsAsync: () => { throw new Error('Not reached'); } },
    '../utils/shaoyifuReportTemplate': { isShaoyifuReport: () => false },
    '../utils/zheyiReportTemplate': { isZheyiReport: () => false },
  };
  const run = vm.runInNewContext(`${source.slice(start, end)};runReportPageParse`, {
    withAiContext: require('../src/utils/aiBudget').withAiContext,
    ...require('../src/utils/aiBudgetPolicy'),
    require: name => { assert.ok(modules[name], name); return modules[name]; },
    User: { findById: () => ({ select: () => ({ lean: async () => ({ age: 30 }) }) }) },
    isPediatricAge: () => false, UPLOADS_DIR: '', REPORT_PARSE_PROMPT: 'extract', reportParsePromptForCategory: () => 'extract', PAGE_COVERAGE_AUDIT_PROMPT: 'coverage',
    isManualOnlyReport: () => false, safeParseJSON: JSON.parse, shouldSkipParsedReportPage: parsed => parsed.skipPage === true,
    mergeCoverageAuditItems: require('../src/utils/reportAuditMerge').mergeCoverageAuditItems,
    resequenceSupplementSourceOrder: items => items, str: String, console,
    tagReportPageItems: items => { assert.equal(JSON.stringify(items), JSON.stringify([lab])); throw new Error('lower-crop-retained'); },
  });
  await assert.rejects(run('fixture', 9), /lower-crop-retained/);
});

for (const mode of ['normal', 'legacy', 'budget-pause', 'page-budget', 'page-circuit', 'checkpoint']) for (const pdf of [true, false]) test(`full ${pdf ? 'PDF' : 'photo'} OCR ${mode} preserves evidence and progress`, async () => {
  const fs = require('fs');
  const vm = require('vm');
  const source = fs.readFileSync(require.resolve('../src/routes/staff'), 'utf8');
  const start = source.indexOf('async function runReportParse(');
  const end = source.indexOf('// 只补提指定PDF页', start);
  const report = { _id: 'fixture', user: 'synthetic', type: 'ultrasound', title: '测试超声', reportItems: [], reviewRevision: 0 };
  if (mode === 'legacy') delete report.reviewRevision;
  if (mode === 'budget-pause') report.parseJob = { progress: { version: 2, nextPage: 1, allItems: [] } };
  if (mode === 'checkpoint') report.parseJob = pdf
    ? { firstPassPages: { 1: { items: [], skipPage: true, imageEvidence: { status: 'image_only', message: '影像资料页' } } }, progress: { version: 2, nextPage: 1, imagePageEvidence: { 1: { status: 'image_only', message: '影像资料页' } } } }
    : { imagePages: { 1: { items: [], evidence: { status: 'image_only', message: '影像资料页' } } } };
  if (mode === 'page-circuit' && pdf) report.parseJob = { firstPassPages: { 2: { items: [], skipPage: true, imageEvidence: { status: 'image_only', message: '影像资料页' } } } };
  const writes = [];
  const errors = [];
  let calls = 0;
  const db = {
    findById: () => ({ then: resolve => resolve(report), select: () => ({ lean: async () => report }) }),
    findByIdAndUpdate: async (_, update) => writes.push(update),
    findOneAndUpdate: async (filter, update) => {
      assert.deepEqual(JSON.parse(JSON.stringify(filter.reviewRevision)), { $in: [0, null] });
      writes.push(update); return report;
    },
  };
  const modules = {
    '../utils/shawPrintedReport': require('../src/utils/shawPrintedReport'),
    '../utils/ai': { parseImage: async (_, prompt) => { calls++; if (mode === 'budget-pause') throw new (require('../src/utils/aiBudgetPolicy').AiControlError)('预算不足'); if (mode === 'page-budget') throw new (require('../src/utils/aiBudgetPolicy').AiControlError)('第1页调用次数不足', 'AI_PAGE_BUDGET_PAUSED'); if (mode === 'page-circuit') throw new (require('../src/utils/aiBudgetPolicy').AiControlError)('本报告第 1 页连续调用异常', 'AI_PAGE_CIRCUIT_PAUSED'); return JSON.stringify(prompt === IMAGE_EVIDENCE_PROMPT ? imageOnly : { items: [narrative] }); } },
    '../utils/reportImageEvidence': require('../src/utils/reportImageEvidence'),
    '../utils/reportPageSupplement': require('../src/utils/reportPageSupplement'),
    '../utils/reportAnnualPageFallback': require('../src/utils/reportAnnualPageFallback'),
    '../utils/reportReviewRevision': require('../src/utils/reportReviewRevision'),
    '../utils/aiDataConsent': { withReportStaffService: (_report, run) => run() },
    '../models/MedicalReport': db,
    '../utils/pdf': { isPdfReport: () => pdf, fetchReportBuffer: async () => Buffer.from('synthetic-image'),
      getPdfPageCountFromBuffer: async () => mode === 'page-circuit' && pdf ? 2 : 1,
      pdfBufferToImages: async (_, options) => options.onBatch(mode === 'page-circuit' && pdf ? ['synthetic-image', 'synthetic-image'] : ['synthetic-image'], 0),
      renderSinglePage: () => { throw new Error('Pure image page must not enter a coverage retry'); } },
    '../utils/screeningMatch': { classifyItemsAsync: async items => items },
    '../utils/shaoyifuReportTemplate': { isShaoyifuReport: () => false },
    '../utils/zheyiReportTemplate': { isZheyiReport: () => false },
  };
  const sandbox = {
    withAiContext: require('../src/utils/aiBudget').withAiContext,
    ...require('../src/utils/aiBudgetPolicy'),
    require: name => { assert.ok(modules[name], name); return modules[name]; },
    User: { findById: () => ({ select: () => ({ lean: async () => ({ age: 30 }) }) }) },
    isManualOnlyReport: () => false, isPediatricAge: () => false, UPLOADS_DIR: '',
    REPORT_PARSE_PROMPT: 'extract', reportParsePromptForCategory: () => 'extract', BODY_COMPOSITION_RETRY_PROMPT: 'body composition',
    safeParseJSON: JSON.parse, shouldSkipParsedReportPage: parsed => parsed.skipPage === true,
    findUnderExtractedPages: () => ({ pagesToRetry: [], underOrders: [] }),
    findUnderExtractedCBC: () => ({ pagesToRetry: [], missingGroups: [] }),
    str: value => String(value || ''), sanitizeInstitution: value => value || '',
    normalizeReportDate: value => value || '',
    reportRotationCandidates: async () => [],
    console: { log: () => {}, error: (...args) => errors.push(args.join(' ')) },
  };
  // Post-processing is out of scope here; the integration contract is that no candidate reaches it.
  for (const name of ['sanitizeBodyCompositionItems', 'sortReportItemsBySource', 'dropAdvisoryEcho', 'filterPatientInfoItems',
    'collapseBreathTestItems', 'dropDepartmentSummaryEcho', 'cleanupExtractedItems', 'splitEndoscopyPathology',
    'dropNonResultAndSummaryItems', 'dropNumberedSummaryEcho', 'normalizeSingleExamReportItems', 'normalizeDepartmentExamItems',
    'mergeInternalMedicineSubparts', 'fillEmptyDiagnosisFromFindings', 'realignUpperAbdomenConclusions', 'cleanupUltrasoundOverlap',
    'forceBodyCompositionClassification', 'stripReportSourceOrder', 'dropGenericLabelEcho', 'dropResultCommentEcho',
    'dropDiagnosisPhraseEcho', 'dropExerciseGuideEcho', 'dropUnclassifiedNameEcho', 'normalizeBreathTestItems']) {
    sandbox[name] = items => { assert.equal(items.length, 0); return items; };
  }
  const run = vm.runInNewContext(`${source.slice(start, end)};runReportParse`, sandbox);
  await run('fixture');
  assert.deepEqual(errors, []);
  const final = writes.at(-1).$set || writes.at(-1);
  if (mode === 'budget-pause') {
    assert.equal(final.aiStatus, 'failed');
    assert.equal(final['parseJob.status'], 'paused');
    assert.equal(final.parseJob, undefined); // Do not replace saved checkpoints.
    assert.equal(calls, 1); // Must escape all inner retry/fallback catches.
    assert.equal(final.reportItems, undefined);
    return;
  }
  if (mode === 'page-budget') {
    assert.equal(final.aiStatus, 'failed');
    assert.equal(final.parseJob.status, 'failed');
    if (!pdf) assert.match(final.parseJob.message, /调用次数不足/);
    assert.equal(calls, 1);
    return;
  }
  if (mode === 'page-circuit') {
    assert.equal(final.aiStatus, pdf ? 'pending' : 'failed');
    assert.equal(final.parseJob.status, pdf ? 'completed' : 'failed');
    if (pdf) assert.match(final.parseJob.message, /识别失败1页/);
    assert.equal(calls, 1); // A paused page is not retried or allowed to stop other pages.
    return;
  }
  assert.equal(final.aiStatus, pdf ? 'pending' : 'failed');
  assert.equal(final.parseJob.status, pdf ? 'completed' : 'failed');
  assert.equal(final.imagePageEvidence[1].status, 'image_only');
  assert.match(final.aiSummary, /影像资料页/);
  assert.equal(calls, mode === 'checkpoint' ? 0 : 2);
  assert.equal((final.reportItems || []).length, 0);
});

test('page-header thyroid continuation requires its own ultrasound evidence and clinical clauses', () => {
  const thyroid = { name: '甲状腺超声检查', itemType: 'imaging',
    findings: '甲状腺形态大小正常，左叶见低回声结节。', diagnosis: '甲状腺双侧叶结节，C-TIRADS 3' };
  const breast = { title: '双侧乳房彩超检查', clinicalText: '双乳腺体增厚。' };
  const guard = (title, clinicalText, candidates) => guardImageEvidence({ items: candidates }, {
    hasMedicalImages: false, readability: 'clear', sections: [{ title, clinicalText }, breast],
  }).items;
  const text = thyroid.findings + '\n' + thyroid.diagnosis;
  for (const title of ['', '【报告部份】', '报告部分']) {
    assert.deepEqual(guard(title, text, [thyroid, { ...thyroid, diagnosis: breast.clinicalText }]), [thyroid]);
  }
  assert.deepEqual(guard('报告部分', thyroid.findings, [{ ...thyroid, diagnosis: '' }]), []);
  assert.deepEqual(guard('报告部分', text + '。双侧颈动脉正常。', [thyroid]), []);
});

test('two-column breath test, conclusion-only cytology and echo continuation stay with their own sections', () => {
  const findings = '测定值：0.4\n正常值：<+4.0';
  const conclusion = '（宫颈液基）未见上皮内病变或恶性病变';
  const diagnosis = '左室收缩功能正常。';
  const sections = [
    { title: '报告部份', clinicalText: '二尖瓣瓣口血流正常。' + diagnosis },
    { title: 'C13呼气试验(仅供体检套餐)', clinicalText: findings + '\n阴性-' },
    { title: '宫颈液基细胞学检查', clinicalText: conclusion },
  ];
  const items = [
    { name: '心脏彩超', itemType: 'imaging', diagnosis },
    { name: '碳13呼气试验', itemType: 'imaging', findings, diagnosis: '阴性-' },
    { name: '宫颈液基细胞学检查', itemType: 'pathology', pathologyDiagnosis: conclusion },
  ];
  const check = input => guardImageEvidence({ items: input }, { hasMedicalImages: false, readability: 'clear', sections }).items;
  assert.deepEqual(check(items), items);
  assert.deepEqual(check([{ ...items[0], diagnosis: '窦性心律' }, { ...items[1], findings: '测定值：4.0' },
    { ...items[2], pathologyDiagnosis: '见上皮内病变或恶性病变' }]), []);
});

test('page supplement recovers the left column when extraction omitted an existing diagnosis-only row', async () => {
  const { mergeSupplementItems } = require('../src/utils/reportPageSupplement');
  const row = { name: '甲状腺超声检查', itemType: 'imaging', sourcePage: 7, findings: '', sourceSection: '心脏彩超', orderName: '【心脏彩色多普勒超声检查】',
    diagnosis: '甲状腺双侧叶结节，C-TIRADS 3', reviewIssues: ['检查所见与诊断结论栏均为空白，仅保留标题及引号内重复标题文字', '另一项核对提示'] };
  const printedFindings = '甲状腺形态大小正常，双侧叶见低回声结节。';
  async function run(existing, diagnosis = row.diagnosis) {
    const evidence = { readability: 'clear', hasMedicalImages: false, sections: [
      { title: '报告部份', clinicalText: printedFindings + '\n' + diagnosis, printedFindings, printedDiagnosis: diagnosis },
    ] };
    const parse = createReportImageParser(async (_, prompt) =>
      JSON.stringify(prompt === IMAGE_EVIDENCE_PROMPT ? evidence : { items: [] }),
      { report: { type: 'annual', reportItems: [existing] }, verifyTableRows: true });
    return JSON.parse(await parse('image', 'supplement', { sourcePage: 7, regionIndex: 0 })).items;
  }
  const merged = mergeSupplementItems([row], await run(row));
  assert.equal(merged.enriched.length, 1);
  assert.equal(merged.items.length, 1);
  assert.equal(merged.items[0].sourceSection, '甲状腺超声检查');
  assert.equal(merged.items[0].findings, printedFindings);
  assert.deepEqual(merged.items[0].reviewIssues, ['另一项核对提示']);
  assert.deepEqual(await run(row, '甲状腺双侧叶结节，C-TIRADS 4'), []);
  assert.deepEqual(await run({ ...row, manualReviewStatus: 'reviewed' }), []);
});

test('first-pass thyroid item never retains an unrelated cardiac heading from another crop', () => {
  const item = { name: '甲状腺超声检查', sourceSection: '心脏彩超', orderName: '心超', itemType: 'imaging', diagnosis: '甲状腺双侧叶结节，C-TIRADS 3' };
  const evidence = { hasMedicalImages: false, readability: 'clear', sections: [
    { title: item.name, clinicalText: item.diagnosis },
  ] };
  assert.deepEqual(guardImageEvidence({ items: [item] }, evidence).items,
    [{ ...item, orderName: item.name, sourceSection: item.name }]);
  assert.deepEqual(guardImageEvidence({ items: [item] }, { ...evidence, sections: [
    { title: '心脏彩超', clinicalText: item.diagnosis },
  ] }).items, []);
});

test('separate an attached RDW result without overwriting a conflicting reading', async () => {
  const name = '红细胞分布宽度SD(RDW-SD)';
  const items = ['', '40.3', '42'].map(value => ({ name: name + '40.30', value, itemType: 'lab' }));
  const parse = createReportImageParser(async () => JSON.stringify({ items }));
  const result = JSON.parse(await parse('source', 'prompt'));
  assert.deepEqual(result.items.map(row => [row.name, row.value]), [
    [name, '40.30'], [name, '40.30'], [name + '40.30', '42'],
  ]);
});
