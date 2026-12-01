const test = require('node:test');
const assert = require('node:assert/strict');

const {
  classificationCandidates,
  hasConfirmedClassification,
  matchAllWithIndex,
  norm,
  selectAdminMatches,
  selectMatchesForItem,
} = require('../src/utils/screeningMatch');

test('Admin检验项目绑定优先于其他分类同名别名，尿检项目和重复绑定单独处理', () => {
  const name = '视黄醇结合蛋白';
  const entry = (label, raw, bound) => ({
    node: { id: label, label, boundLabNames: new Set(bound) },
    cands: [{ raw, n: norm(raw) }],
  });
  const index = [
    entry('肝功能', name, []),
    entry('组织修复与营养指标', name, [name]),
    entry('尿肾功能检测', '尿' + name, ['尿' + name]),
  ];
  const match = raw => selectMatchesForItem({ name: raw, itemType: 'lab', sourceSection: '糖脂肝肾指标' }, index)
    .map(hit => hit.node.label);
  assert.deepEqual(match(name), ['组织修复与营养指标']);
  assert.deepEqual(match('尿' + name), ['尿肾功能检测']);
  index[0].node.boundLabNames.add(name);
  assert.deepEqual(match(name), []);
});

test('血清前缀作为新增候选，不替换报告原名', () => {
  const cases = [
    ['血清碱性磷酸酶', '碱性磷酸酶'],
    ['血清肌酸激酶', '肌酸激酶'],
    ['血清肌酸激酶同工酶', '肌酸激酶同工酶'],
    ['血清总蛋白', '总蛋白'],
    ['血清白蛋白', '白蛋白'],
    ['血清白球比', '白球比'],
    ['血清天门冬氨酸氨基转移酶', '天门冬氨酸氨基转移酶'],
    ['血清丙氨酸氨基转移酶', '丙氨酸氨基转移酶'],
    ['血清总胆红素', '总胆红素'],
    ['血清直接胆红素', '直接胆红素'],
    ['血清间接胆红素', '间接胆红素'],
    ['血清γ-谷氨酰基转移酶', 'γ-谷氨酰基转移酶'],
  ];

  for (const [raw, stripped] of cases) {
    const candidates = classificationCandidates({ itemType: 'lab', name: raw });
    assert.ok(candidates.includes(raw), `${raw}应保留原名`);
    assert.ok(candidates.includes(stripped), `${raw}应增加${stripped}`);
  }
});

test('去血清前缀候选可以精确命中Admin已有项目名', () => {
  const index = [{
    node: { id: 'liver|肝功能', label: '总蛋白', category: 'liver', parent: '肝功能' },
    cands: [{ raw: '总蛋白', n: '总蛋白' }],
  }];
  const matches = classificationCandidates({ itemType: 'lab', name: '血清总蛋白' })
    .flatMap(name => matchAllWithIndex(name, 'lab', index, 1, []));

  assert.equal(matches.length, 1);
  assert.equal(matches[0].node.label, '总蛋白');
});

test('非血清开头的项目不生成截断候选', () => {
  assert.deepEqual(classificationCandidates({ itemType: 'lab', name: '血小板计数' }), ['血小板计数']);
});

test('关键词包含匹配也只能返回Admin索引里的真实分类', () => {
  const id = 'other|传染病筛查|其他传染病检测';
  const index = [{
    node: { id, label: '其他传染病检测', category: 'other', parent: '传染病筛查' },
    cands: ['其他传染病检测', '人免疫缺陷病毒抗体（ELISA）', '丙型肝炎抗体']
      .map(raw => ({ raw, n: norm(raw) })),
  }];
  assert.equal(selectAdminMatches(['人免疫缺陷病毒抗体'], 'lab', index)[0]?.node.id, id);
  assert.equal(selectAdminMatches(['丙型肝炎抗体'], 'lab', index)[0]?.node.id, id);
});

test('只有真实分类键视为已确认，空键的脏matched状态仍需重新匹配', () => {
  assert.equal(hasConfirmedClassification({ screeningKey: 'a|b|c' }), true);
  assert.equal(hasConfirmedClassification({ screeningKeys: ['a|b|c'] }), true);
  assert.equal(hasConfirmedClassification({ matchStatus: 'matched' }), false);
  assert.equal(hasConfirmedClassification({ matchStatus: 'unclassified', screeningKeys: [] }), false);
});

test('项目名关键词命中优先于所属栏目精确命中', () => {
  const heartId = 'cardio|心血管病早筛|心肌酶谱+利钠肽（BNP）';
  const liverId = 'chronic|脏器功能筛查|肝功能';
  const index = [
    {
      node: { id: heartId, label: '心肌酶谱+利钠肽（BNP）', category: 'cardio', parent: '心血管病早筛' },
      cands: ['心肌酶谱+利钠肽（BNP）', '乳酸脱氢酶（LDH）'].map(raw => ({ raw, n: norm(raw) })),
    },
    {
      node: { id: liverId, label: '肝功能', category: 'chronic', parent: '脏器功能筛查' },
      cands: [{ raw: '肝功能', n: norm('肝功能') }],
    },
  ];

  const matches = selectMatchesForItem({ itemType: 'lab', name: '乳酸脱氢酶', orderName: '酶学检查', sourceSection: '肝功能' }, index);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].node.id, heartId);
});

test('仅当项目名无法命中Admin时才使用栏目兜底', () => {
  const index = [{
    node: { id: 'chronic|脏器功能筛查|肝功能', label: '肝功能', category: 'chronic', parent: '脏器功能筛查' },
    cands: [{ raw: '肝功能', n: norm('肝功能') }],
  }];
  const matches = selectMatchesForItem({ itemType: 'lab', name: '未知指标', sourceSection: '肝功能' }, index);
  assert.equal(matches[0]?.node.label, '肝功能');
});

test('项目名未命中时禁止使用混合套餐名猜分类', () => {
  const index = [{
    node: { id: 'functional|维生素及电解质类|电解质', label: '电解质', category: 'functional', parent: '维生素及电解质类' },
    cands: [{ raw: '电解质', n: norm('电解质') }],
  }];
  const matches = selectMatchesForItem({ itemType: 'lab', name: '胰岛素-0小时', orderName: '胰岛素/电解质测定' }, index);
  assert.deepEqual(matches, []);
});

test('电解质栏目只为电解质单项兜底，保留其他项目在 Admin 的关联', () => {
  const index = [['电解质', '钾', '钠', '氯'], ['血常规', '白细胞计数']].map(([label, ...aliases]) => ({
    node: { id: label, label }, cands: [label, ...aliases].map(raw => ({ raw, n: norm(raw) })),
  }));
  for (const [name, expected] of [
    ['钾', '电解质'], ['钠', '电解质'], ['氯', '电解质'], ['血钙', '电解质'],
    ['白细胞计数', '血常规'], ['血红蛋白', undefined], ['葡萄糖', undefined],
    ['合成未知指标', undefined],
  ]) {
    const matches = selectMatchesForItem({ itemType: 'lab', name, sourceSection: '电解质一' }, index);
    assert.equal(matches[0]?.node.label, expected, name);
  }
});
