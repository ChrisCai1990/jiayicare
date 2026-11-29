const test = require('node:test');
const assert = require('node:assert/strict');
const { canReadPrintedReport, readPrintedPage, mergePrintedExamAttachments } = require('../src/utils/shawPrintedReport');

test('legacy other reports can probe the printed template without reclassifying explicit clinical documents', () => {
  assert.equal(canReadPrintedReport({type:'other'}), true);
  assert.equal(canReadPrintedReport({type:'other', documentCategory:'outpatient_record'}), false);
  assert.equal(canReadPrintedReport({type:'other', documentCategory:'physical_exam'}), true);
});

test('only folds an exact scan copy into a unique printed bone-density exam', async () => {
  const original = { sourcePage: 6, name: '腰椎骨密度检查', itemType: 'imaging', status: 'unknown',
    findings: '腰椎骨密度总T值：0.6', diagnosis: '腰椎骨量正常' };
  const copy = { ...original, sourcePage: 16, value: '0.6', unit: 'T值', status: 'normal', bodyPart: '腰椎' };
  const unique = { sourcePage: 20, name: '维生素B12', value: '486', unit: 'pg/mL' };
  const merge = (remaining, layout = '', printed = [original]) =>
    mergePrintedExamAttachments(printed, remaining, 12, async () => layout);
  const rows = await merge([copy, unique]);
  assert.deepEqual(rows.map(row => row.sourcePage), [6, 20]);
  assert.equal(rows[0].value, '0.6');
  assert.equal(rows[0].unit, 'T值');
  assert.deepEqual(rows[1], unique);
  for (const change of [{ examDate: '2026-02-28' }, { value: '-0.6' }, { diagnosis: '不同结论' },
    { findings: '腰椎骨密度总T值：0.6\n另一项结果' }, { referenceRange: '-1 至 1' }]) {
    assert.equal((await merge([{ ...copy, ...change }])).length, 2);
  }
  for (const layout of [null, '另一次检查']) assert.equal((await merge([copy], layout)).length, 2);
  assert.equal((await merge([copy], '', [original, { ...original, sourcePage: 7 }])).length, 3);
});

function parse(part, text, boxes = [], previous = '') {
  return readPrintedPage(Buffer.alloc(0), 2, {
    readPdfPageLayout: async (_, page) => page === 1 ? previous : text + '\n邵逸夫医院体检报告[' + part + '] Page2/20',
    readPdfPageTextBoxes: async () => boxes,
  });
}

test('Mingzhou signed continuation keeps pelvic findings and their diagnoses together, apart from urinary findings', async () => {
  const footer = '\n守护健康 美满人生 病案号: 示例';
  const headings = '肝胆胰脾双肾彩超、双侧输尿管膀胱彩超（女）、双侧甲状腺彩超、双侧颈动脉彩超、乳腺超声、子宫附件彩超（女）';
  const pages = ['', '杭州明州医院影像检查报告\n检查项目：'+headings+'\n检查所见：\n'+
    ['双侧甲状腺所见','左侧颈总动脉所见','双乳所见','双肾所见','肝脏所见','胆囊所见','胰腺所见','脾脏所见',
      '双侧输尿管所见','膀胱所见','经阴道扫查：子宫后位','左侧卵巢所见'].join('\n')+
    '\n影像诊断：\n肝脏、胆囊、胰腺、脾脏、左肾未见明显异常\n子宫诊断'+footer,
    '左侧附件区诊断\n报告审核医生：示例'+footer];
  const api = {readPdfPageLayout: async (_,n)=>pages[n] || ''};
  const first = await readPrintedPage(null,1,api), second = await readPrintedPage(null,2,api);
  assert.equal(first.items.length,9);
  assert.equal(first.items.find(x=>x.name==='输尿管膀胱超声').findings,'双侧输尿管所见膀胱所见');
  assert.match(first.items.find(x=>x.name==='胆囊超声').diagnosis,/联合结论：肝脏、胆囊/);
  assert.deepEqual(second.items.map(x=>[x.sourcePage,x.findings,x.diagnosis]),[[2,'经阴道扫查：子宫后位左侧卵巢所见','子宫诊断\n左侧附件区诊断']]);
  pages[2]='另一份独立资料'+footer;
  assert.equal(await readPrintedPage(null,1,api),null);
});

test('Mingzhou lab continuation preserves current value, multiline reference and unit but excludes history', async () => {
  const layout = '检 验 报 告\n守护健康 美满人生 病案号: 示例';
  const boxes = rows => rows.map(([text,x,y,width=20]) => ({text,x,y,width}));
  const previous = boxes([['生化26项',56.88,630],['分析项目',59.64,652],['检查结果',228.48,652],
    ['参考值',329.28,652],['单位',411.96,652],['上次检查结果',463.92,652]]);
  const next = boxes([['检',254,42],['示例项目',59,78],['1.2',235,78],['↑',265,78,8],
    ['范围一',320,72],['范围二',320,84],['IU/L',406,78],['0.5',489,78],['报告者：',406,103],['守护健康',66,799]]);
  const api = {readPdfPageLayout:async()=>layout, readPdfPageTextBoxes:async(_,p)=>p===1?previous:next};
  const page = await readPrintedPage(null,2,api);
  assert.deepEqual(page.items.map(x=>[x.sourceSection,x.name,x.value,x.referenceRange,x.unit,x.status]),
    [['生化26项','示例项目','1.2','范围一 范围二','IU/L','abnormal']]);
  previous.push({text:'报告者：',x:406,y:720,width:40});
  assert.equal(await readPrintedPage(null,2,api),null);
});

test('Mingzhou continuation reads current results only and retains a single ECG conclusion', async () => {
  const footer = '\n守护健康 美满人生  病案号: 示例';
  const pages = ['', '分 检 报 告\n妇科常规检查' + footer,
    '分 检 报 告\n项目名称 检查结果 上次检查结果\n常规心电图' + footer];
  const boxes = [['项目名称',60,70],['检查结果',276,70],['上次检查结果',453,65],
    ['宫颈',63,90],['本次描述',245,90],['旧描述',450,90],['附件区',63,110],['仅旧结果',450,110],
    ['常规心电图',60,150],['检查结论',62,170],['心律描述',140,170],
    ['检查结论',62,195],['心律描述',140,195],['检查者：',450,220]]
    .map(([text,x,y]) => ({text,x,y,width:36}));
  const api = { readPdfPageLayout: async (_,n) => pages[n], readPdfPageTextBoxes: async () => boxes };
  const page = await readPrintedPage(null,2,api);
  assert.deepEqual(page.items.map(x => [x.name,x.findings,x.diagnosis]), [
    ['妇科常规检查','宫颈　本次描述',''],['常规心电图','','心律描述']]);
  pages[1] = '本次检查建议：\n建议：复查' + footer;
  pages[2] = '建议：随诊' + footer;
  assert.deepEqual(await readPrintedPage(null,2,api), {skip:true,items:[]});
});

test('skips explicitly identified summaries and declines other layouts', async () => {
  assert.deepEqual(await parse('二、体检小结内容', '检查建议'), { skip: true, items: [] });
  assert.equal(await parse('未知格式', '体检小结'), null);
});

test('keeps each department together after the original measurements', async () => {
  const result = await parse('三A、体检检查内容', '【一般项目(基础)】\n跌倒评分  1\n【眼科体检】\n右眼裸视力  1.0\n左眼裸视力  1.2\n检查医生：示例\n【全科医学检查】\n心脏  未见异常');
  assert.deepEqual(result.items.map(row => row.name), ['跌倒评分','眼科体检','全科医学检查']);
  assert.match(result.items[1].findings, /右眼裸视力.*1.0\n左眼裸视力.*1.2/);
});

test('retains a blank ECG findings column and the separate breath test result', async () => {
  const result = await parse('三B、体检检查报告内容', '【常规心电图】\n检查所见      诊断结论\n                    正常心电图\n备注：\n【C13呼气试验】\n检查所见      诊断结论\n测定值：8.8       阳性+\n正常值：<+4.0');
  assert.equal(result.items[0].findings, '');
  assert.equal(result.items[0].diagnosis, '正常心电图');
  assert.equal(result.items[1].findings, '测定值：8.8\n正常值：<+4.0');
});

test('retains a complete exam before a trailing title and reads its body once on the next page', async () => {
  const footer = p => '\n邵逸夫医院体检报告[三B、体检检查报告内容] Page' + p + '/3';
  const pages = ['', '【心电图】\n检查所见      诊断结论\n                    窦性心律\n备注：\n【C13呼气试验】\n检查所见      诊断结论' + footer(1),
    '『报告部份』\n测定值：22.3       阳性\n正常值：<+4.0\n备注：\n【颅脑MR平扫】' + footer(2),
    '检查所见      诊断结论\n影像所见      影像结论\n备注：' + footer(3)];
  const read = p => readPrintedPage(null, p, { readPdfPageLayout: async (_, n) => pages[n] });
  assert.deepEqual((await read(1)).items.map(x => x.name), ['心电图']);
  const breath = (await read(2)).items;
  assert.deepEqual(breath.map(x => [x.name, x.findings, x.diagnosis]), [['C13呼气试验','测定值：22.3\n正常值：<+4.0','阳性']]);
  assert.deepEqual((await read(3)).items.map(x => [x.name, x.sourcePage]), [['颅脑MR平扫',3]]);
});

test('splits a four-organ ultrasound in print order with separately numbered conclusions', async () => {
  const report = await parse('三B、体检检查报告内容', [
    '【肝,胆,胰,脾彩超检查】', '检查所见      诊断结论',
    '肝脏外形描述      1.肝内描述      2.胆囊描述',
    '胆囊外形描述', '脾形态描述', '胰腺外形描述',
    '备注：', '【男泌尿系统(输尿管,膀胱,前列腺)彩超检查】', '检查所见      诊断结论',
    '双侧输尿管描述      前列腺结论', '膀胱充盈描述', '前列腺大小描述',
    '备注：', '【甲状腺彩超检查+双侧颈部淋巴结彩超检查】', '检查所见      诊断结论',
    '甲状腺形态描述      甲状腺结论', '双侧颈部描述',
  ].join('\n'));
  assert.deepEqual(report.items.map(x => x.name), ['肝脏超声','胆囊超声','脾脏超声','胰腺超声',
    '输尿管膀胱超声','前列腺超声','甲状腺超声','颈部淋巴结超声']);
  assert.deepEqual(report.items.slice(0, 2).map(x => x.diagnosis), ['1.肝内描述', '2.胆囊描述']);
});

test('keeps dual-column values, wrapped ranges, flags and printed order', async () => {
  const boxes = [
    ['名称',48,20],['结果',162,20],['参考范围',216,20],
    ['钾',24,40],['4',150,40],['3.5-5.3mmol/L',203,40],
    ['钠',294,40],['145',420,40],['137-',473,34],['147mmol/L',473,46],
    ['氯',24,60],['H',136,60],['108',150,60],['99-106mmol/L',203,60],
    ['备注：',24,78],
  ].map(([text,x,y]) => ({text,x,y}));
  const result = await parse('三C、体检检验内容', '『电解质』', boxes);
  assert.deepEqual(result.items.map(row => row.name), ['钾','氯','钠']);
  assert.equal(result.items[1].status,'abnormal');
  assert.deepEqual([result.items[2].value,result.items[2].referenceRange,result.items[2].unit], ['145','137-147','mmol/L']);
  assert.equal(await parse('三C、体检检验内容','『电解质』',boxes.filter(word=>word.text!=='参考范围')),null);
});

test('unnamed modality in a printed abdominal exam and one shared urinary conclusion', async () => {
  const result = await parse('三B、体检检查报告内容', [
    '【腹部(肝、胆、胰、脾、双肾)】','检查所见      诊断结论','肝外形描述      肝内描述',
    '胆囊描述','脾形态描述','胰腺描述','双肾描述','备注：',
    '【男泌尿系统(输尿管,膀胱,前列腺)彩超】','检查所见      诊断结论',
    '输尿管描述      输尿管、膀胱、前列腺超声未见明显异常','膀胱描述','前列腺描述',
  ].join('\n'));
  assert.deepEqual(result.items.map(x => x.name), ['肝脏超声','胆囊超声','脾脏超声','胰腺超声','双肾超声','输尿管膀胱超声','前列腺超声']);
  assert.equal(result.items.filter(x => x.diagnosis.includes('输尿管、膀胱、前列腺超声未见明显异常')).length, 1);
});

test('paired liver measurements in a scan must be fully represented in the printed exam', async () => {
  const original = { sourcePage: 7, itemType: 'imaging', name: '无创肝纤维化及脂肪变性检测（肝病感染科检查）',
    diagnosis: '检测结果：脂肪衰减：230 dB/m 肝脏硬度：5.6 kpa。门诊复诊。' };
  const scan = { ...original, sourcePage: 17, findings: '脂肪衰减：230 dB/m；肝脏硬度：5.6 kPa', diagnosis: '门诊复诊。' };
  for (const [change, count] of [[{}, 1], [{ diagnosis: '另有发现' }, 2], [{ examDate: '2026-02-01' }, 2],
    [{ findings: scan.findings.replace('5.6','6.6') }, 2], [{ status: 'abnormal' }, 2]]) {
    const rows = await mergePrintedExamAttachments([original], [{ ...scan, ...change }], 12, async () => '');
    assert.equal(rows.length, count);
  }
});
