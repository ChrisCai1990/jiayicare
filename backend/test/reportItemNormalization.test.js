const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeDepartmentExamItems, normalizeBreathTestItems, normalizeSingleExamReportItems, realignUpperAbdomenConclusions, upperAbdomenCoverage } = require('../src/utils/reportItemNormalization');

test('碳13标题纠正OCR丢失13和幽门螺杆菌错字', () => {
  const out = normalizeBreathTestItems([{
    name: '碳尿素测定门螺杆菌结果', itemType: 'lab', value: '0.6', referenceRange: '<4.0', diagnosis: '阴性', _page: 1,
  }], { title: '碳13呼气试验' });
  assert.equal(out.length, 1);
  assert.equal(out[0].name, '碳13呼气试验');
  assert.equal(out[0].itemType, 'imaging');
  assert.equal(out[0].findings, '测定值：0.6\n正常值：<4.0');
  assert.equal(out[0].diagnosis, '阴性');
});

test('单项碳13报告删除医生和结论版面标签，只保留一个检查项目', () => {
  const output = normalizeSingleExamReportItems([
    { name: '报告医生', value: '骆菊丽', itemType: 'lab' },
    { name: '开单医生', value: '郑霞', itemType: 'lab' },
    { name: '碳尿素测幽门', value: '0.6', referenceRange: '<4.0', diagnosis: '阴性', itemType: 'lab' },
    { name: '诊断结论', findings: '阴性', itemType: 'imaging' },
  ], { title: '碳13呼气试验' });
  assert.equal(output.length, 1);
  assert.equal(output[0].name, '碳13呼气试验');
  assert.equal(output[0].itemType, 'imaging');
});

test('全科单项报告逐项保留，便于按原报告逐行核对', () => {
  const output = normalizeSingleExamReportItems([
    { name: '是否吸烟', value: '不吸', itemType: 'lab' },
    { name: '是否饮酒', value: '饮酒', itemType: 'data' },
    { name: '甲状腺', value: '甲状腺结节', itemType: 'lab', status: 'abnormal' },
  ], { title: '全科（内外科）' });
  assert.equal(output.length, 3);
  assert.deepEqual(output.map(item => item.name), ['是否吸烟', '是否饮酒', '甲状腺']);
  assert.ok(output.every(item => item.itemType === 'imaging'));
  assert.equal(output[0].findings, '不吸');
  assert.equal(output[2].findings, '甲状腺结节');
});

test('FibroScan仅保留实测中值和医师意见为一项超声检查', () => {
  const output = normalizeSingleExamReportItems([
    { name: 'CAP值与组织病理学分期', value: '238, 259, 292', itemType: 'lab', sourceSection: '对照参考标准' },
    { name: '肝脏硬度值与组织病理学分期', value: '7.3, 9.7, 12.4, 17.5', itemType: 'lab' },
    { name: 'CAP中值', value: '296', unit: 'dB/m', itemType: 'lab' },
    { name: 'E中值', value: '5.3', unit: 'kPa', itemType: 'lab' },
    { name: '医师意见', findings: '提示脂肪变≥67%，肝纤维化 F0F1期，请结合临床。', itemType: 'imaging' },
  ], { title: '肝脏弹性纤维' });
  assert.equal(output.length, 1);
  assert.equal(output[0].name, '肝纤维弹性超声');
  assert.equal(output[0].itemType, 'imaging');
  assert.equal(output[0].findings, 'CAP中值：296 dB/m；肝脏硬度E中值：5.3 kPa');
  assert.equal(output[0].diagnosis, '提示脂肪变≥67%，肝纤维化 F0F1期，请结合临床。');
  assert.equal(output[0].value, '');
});

test('FibroScan仅有参考阈值时不充作患者实测结果', () => {
  const output = normalizeSingleExamReportItems([
    { name: 'CAP值与组织病理学分期', value: '238, 259, 292', itemType: 'lab' },
    { name: '医师意见', findings: '请结合临床。', itemType: 'imaging' },
  ], { title: 'FibroScan' });
  assert.equal(output.length, 1);
  assert.equal(output[0].findings, '');
  assert.equal(output[0].diagnosis, '请结合临床。');
});

test('FibroScan医师意见作为医嘱组名时仍归入结论', () => {
  const output = normalizeSingleExamReportItems([{ name: '肝脏弹性纤维', itemType: 'imaging', orderName: '医师意见',
    findings: '提示脂肪变≥67%，肝纤维化 F0F1期，请结合临床。' }], { title: '肝脏弹性纤维' });
  assert.equal(output.length, 1);
  assert.equal(output[0].findings, '');
  assert.equal(output[0].diagnosis, '提示脂肪变≥67%，肝纤维化 F0F1期，请结合临床。');
});

test('耳鼻喉科保留每个器官细行，不合并成科室摘要', () => {
  const items = ['耳部检查', '鼻部检查', '咽部检查'].map((name, index) => ({
    name, findings: '未见明显异常', sourceSection: '耳鼻喉科体检', itemType: 'imaging', _page: 1, _order: index,
  }));
  const output = normalizeDepartmentExamItems(items);
  assert.equal(output.length, 3);
  assert.deepEqual(output.map(item => item.name), ['耳部检查', '鼻部检查', '咽部检查']);
  assert.ok(output.every(item => item.itemType === 'imaging'));
});

test('单条科室检查保留报告原名', () => {
  const output = normalizeDepartmentExamItems([
    { name: '口腔科', findings: '未见明显异常', sourceSection: '口腔科体检', itemType: 'imaging' },
  ]);
  assert.equal(output[0].name, '口腔科');
});

test('妇科页尾表头与下一页本次结果组成一项，口腔与已保存项目保留', () => {
  const header = { name: '妇科检查', sourcePage: 7 };
  const fields = ['月经史', '手术史(妇科)', '外阴', '宫颈', '阴道', '子宫', '附件区'];
  const rows = fields.map(name => ({ name, sourcePage: 8, findings: name === '宫颈' ? '宫颈囊肿（小，多发）' : '示例结果',
    status: name === '宫颈' ? 'abnormal' : 'normal' }));
  const oral = { name: '牙周', sourceSection: '口腔检查', sourcePage: 8, findings: '牙周炎' };
  for (const items of [[header, ...rows, oral], [...rows.map(it => ({ ...it, sourceSection: '妇科检查' })), oral]]) {
    const result = normalizeDepartmentExamItems(items);
    assert.deepEqual(result.map(it => it.name), ['妇科检查', '牙周']);
    assert.equal(result[0].sourcePage, 8);
    assert.equal(result[0].status, 'abnormal');
    assert.deepEqual(result[0].findings.split('\n'), rows.map(it => it.name + '：' + it.findings));
  }
  const saved = rows.map(it => ({ ...it, sourceSection: '妇科检查', itemId: it.name, manualReviewStatus: 'reviewed' }));
  assert.deepEqual(normalizeDepartmentExamItems(saved).map(it => it.name), fields);
});

test('眼科前房清和双侧周边前房深度逐项保留且不漏字段', () => {
  const output = normalizeDepartmentExamItems([
    { name: '前房清', value: '是', sourceSection: '眼科体检', itemType: 'data' },
    { name: '周边前房深度右', value: '≥1', sourceSection: '眼科体检', itemType: 'data' },
    { name: '周边前房深度左', value: '≥1', sourceSection: '眼科体检', itemType: 'data' },
  ]);
  assert.deepEqual(output.map(item => item.name), ['前房清', '周边前房深度右', '周边前房深度左']);
  assert.deepEqual(output.map(item => item.findings), ['是', '≥1', '≥1']);
  assert.ok(output.every(item => item.itemType === 'imaging'));
});

test('把明确写着胆囊的超声结论从肝脏项搬回胆囊项', () => {
  const output = realignUpperAbdomenConclusions([
    { name: '肝脏彩超', itemType: 'imaging', diagnosis: '胆囊壁毛糙', conclusion: '胆囊壁毛糙', _page: 1 },
    { name: '胆囊彩超', itemType: 'imaging', diagnosis: '', conclusion: '', _page: 1 },
    { name: '脾脏彩超', itemType: 'imaging', diagnosis: '', conclusion: '', _page: 1 },
  ]);
  assert.equal(output[0].diagnosis, '');
  assert.equal(output[1].diagnosis, '胆囊壁毛糙');
  assert.equal(output[1].conclusion, '胆囊壁毛糙');
});

test('同页肝胆脾只有三项时能识别为腹部超声覆盖不完整', () => {
  assert.equal(upperAbdomenCoverage(['肝脏', '胆囊', '脾脏'].map(name => ({ name: `${name}彩超` }))), 3);
});

