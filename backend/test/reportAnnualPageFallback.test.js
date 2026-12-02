const test = require('node:test');
const assert = require('node:assert/strict');
const { parseAnnualPageBands } = require('../src/utils/reportAnnualPageFallback');

test('single lab PDF retries a timeout at 120 seconds before switching to bands', async () => {
  const fs = require('node:fs');
  const vm = require('node:vm');
  const source = fs.readFileSync(require.resolve('../src/routes/staff'), 'utf8').replace(/\r\n/g, '\n');
  const start = source.indexOf('let timeoutMs = FIRST_PASS_TIMEOUT_MS;');
  const end = source.indexOf('\n            }\n          };', start);
  const calls = [];
  const results = [];
  const sandbox = {
    FIRST_PASS_TIMEOUT_MS: 45000, FIRST_PASS_ATTEMPTS: 2, FIRST_PASS_MAX_TOKENS: 4096,
    singleLabPage: true, isComprehensiveCheckup: false, report: { type: 'blood' },
    reportId: 'fixture', reportParsePrompt: 'extract', useShaoyifuTemplate: false, useZheyiTemplate: false,
    VL_MODEL: 'fixture', batchImages: ['page'], i: 0, pageNum: 1, pdfBuf: Buffer.alloc(1),
    batchResults: results, safeParseJSON: JSON.parse, rethrowAiControl() {}, console,
    parseAnnualPageBands, mergeCoverageAuditItems: (left, right) => [...left, ...right],
    renderSinglePageBands: async () => ['a', 'b', 'c', 'd'],
    MedicalReport: { findByIdAndUpdate: async () => {} },
    parseImage: async (image, prompt, options) => {
      calls.push(options.timeoutMs);
      if (image === 'page') throw Object.assign(new Error('timeout'), { code: 'AI_TIMEOUT' });
      return JSON.stringify({ items: [{ name: image }] });
    },
  };
  assert.ok(start >= 0 && end > start);
  await vm.runInNewContext(`(async () => { ${source.slice(start, end)} })()`, sandbox);
  assert.deepEqual(calls, [45000, 120000, 180000, 180000, 180000, 180000]);
  assert.equal(results[0].items.length, 4);
});

test('single lab page preserves readable rows and identifies the failed band', async () => {
  const result = await parseAnnualPageBands({
    allowPartialLab: true, renderBands: async () => ['top', 'upper', 'lower', 'bottom'],
    parseImage: async (image, prompt) => {
      if (image === 'upper') throw new Error('timeout');
      if (image !== 'top') assert.match(prompt, /列名参考/);
      return JSON.stringify({ items: [{ name: image }] });
    },
    parseJSON: JSON.parse, mergeItems: (left, right) => [...left, ...right],
    prompt: 'extract', pageNum: 1, model: 'fixture',
  });
  assert.deepEqual(result.missingLabBands, [2]);
  assert.deepEqual(result.items.map(row => row.name), ['top', 'lower', 'bottom']);
});

test('dense annual page retries each spatial band and retains distinct rows', async () => {
  const calls = [];
  const result = await parseAnnualPageBands({
    renderBands: async () => ['top', 'upper', 'lower', 'bottom'],
    parseImage: async (image, prompt, options) => {
      calls.push({ image, prompt, options });
      return JSON.stringify({ items: [{ name: image, value: '1', itemType: 'lab' }],
        ...(image === 'top' ? { institution: 'synthetic hospital' } : {}) });
    },
    parseJSON: JSON.parse,
    mergeItems: (left, right) => [...left, ...right],
    prompt: 'extract', pageNum: 9, model: 'qwen3-vl-plus',
  });
  assert.deepEqual(result.items.map(item => item.name), ['top', 'upper', 'lower', 'bottom']);
  assert.equal(result.institution, 'synthetic hospital');
  assert.equal(calls.length, 4);
  assert.ok(calls.every((call, index) => call.prompt.includes(`第${index + 1}/4段`)
    && call.options.sourcePage === 9 && call.options.maxTokens === 5000));
});

test('a missing band fails the page instead of claiming partial success', async () => {
  await assert.rejects(parseAnnualPageBands({
    renderBands: async () => ['top', 'upper', 'lower', 'bottom'],
    parseImage: async image => image === 'lower' ? '{' : '{"items":[]}',
    parseJSON: raw => { try { return JSON.parse(raw); } catch { return null; } },
    mergeItems: (left, right) => [...left, ...right],
    prompt: 'extract', pageNum: 10, model: 'qwen3-vl-plus',
  }), /第10页第3段未返回有效项目列表/);
});
