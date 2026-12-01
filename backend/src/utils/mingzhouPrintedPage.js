// This layout has separate columns for today's result and the previous visit.
// The printed footer and three column anchors constrain the coordinate reader.
const footer = /守护健康\s*美满人生\s*病案号\s*[:：]/;
const detail = /分\s*检\s*报\s*告/;
const department = /^(?:一般普通检查|内科普通检查|外科普通检查(?:[（(].*[）)])?|眼科普通检查|(?:普通|精英)耳鼻喉科|妇科(?:常规)?检查|口腔(?:普通)?检查|常规心电图)$/;
const stripFooter = text => text.split(footer)[0].trimEnd();

const imageHeader = /^杭州明州医院影像检查报告\s*$/m;
const signature = /^\s*报告审核医生\s*[:：]/m;
const organs = [
  ['甲状腺超声', /^(?:双侧|左侧|右侧)?甲状腺/],
  ['颈动脉超声', /^(?:左侧|右侧|双侧)颈(?:总)?动脉/],
  ['乳腺超声', /^(?:双乳|左乳|右乳)/],
  ['双肾超声', /^(?:双肾|右肾|左肾)/],
  ['肝脏超声', /^肝脏/], ['胆囊超声', /^胆囊/], ['胰腺超声', /^胰腺/], ['脾脏超声', /^脾脏/],
  ['输尿管膀胱超声', /^(?:双侧输尿管|膀胱)/],
  ['子宫附件超声', /^(?:(?:经阴道扫查[:：])?子宫|左侧附件|右侧附件|左侧卵巢|右侧卵巢)/],
];

function imageSections(layout) {
  if (!footer.test(layout) || !imageHeader.test(layout.trim())) return null;
  return stripFooter(layout).trim().match(/^杭州明州医院影像检查报告\s+检查项目[:：]([\s\S]+?)检查所见[:：]([\s\S]+?)影像诊断[:：]([\s\S]+)$/);
}

function readImageSections(sections, page, tail = '') {
  const section = sections[1].replace(/\s+/g,'');
  const findings = sections[2].trim();
  const diagnosis = sections[3].split(signature)[0].trim();
  const base = {itemType:'imaging', status:'unknown', sourceSection:section, orderName:section};
  if (/^胸部低剂量CT平扫(?:[（(]一[)）])?$/.test(section) && !tail) {
    return [{...base,name:section,findings,diagnosis,sourcePage:page,sourceSectionOrder:1,sourceRowOrder:1}];
  }
  if (section !== '肝胆胰脾双肾彩超、双侧输尿管膀胱彩超（女）、双侧甲状腺彩超、双侧颈动脉彩超、乳腺超声、子宫附件彩超（女）') return null;
  const rows = new Map();
  let active;
  for (const raw of findings.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const organ = organs.find(([,pattern])=>pattern.test(line));
    if (organ) active=organ[0];
    if (!active) return null;
    if (!rows.has(active)) rows.set(active,{...base,name:active,findings:'',diagnosis:'',sourcePage:page,
      sourceSectionOrder:1,sourceRowOrder:rows.size+1});
    rows.get(active).findings += line;
  }
  if (rows.size !== organs.length) return null;
  for (const [offset,block] of [diagnosis,tail].entries()) {
    for (const line of block.split(/\r?\n/).map(s=>s.trim()).filter(Boolean)) {
      const organ = organs.find(([,pattern])=>pattern.test(line));
      if (!organ) return null;
      const joint=line.match(/^((?:(?:肝脏|胆囊|胰腺|脾脏|左肾|右肾)、)+(?:肝脏|胆囊|胰腺|脾脏|左肾|右肾))(未见明显异常)[。]?$/);
      if (joint) {
        for (const label of joint[1].split('、')) {
          const target=rows.get(organs.find(([,pattern])=>pattern.test(label))[0]);
          target.diagnosis+=(target.diagnosis?'\n':'')+'联合结论：'+line;
        }
        continue;
      }
      const row = rows.get(organ[0]);
      row.diagnosis += (row.diagnosis ? '\n' : '') + line;
      if (offset) {
        row.sourcePage=page+1;
        row.sourceSection=section+'（第'+page+'–'+(page+1)+'页）';
      }
    }
  }
  return [...rows.values()];
}

async function readImagingPage(pdf,page,api,layout) {
  const content=stripFooter(layout).trim();
  let main=layout, first=page, tail='';
  if (!imageHeader.test(content)) {
    if (page<2 || !signature.test(content)) return null;
    main=await api.readPdfPageLayout(pdf,page-1);
    first=page-1;
  }
  const sections=imageSections(main);
  if (!sections) return null;
  if (!signature.test(stripFooter(main))) {
    const next=first===page ? await api.readPdfPageLayout(pdf,page+1) : layout;
    if (!next || !footer.test(next) || imageHeader.test(next.trim()) || !signature.test(next)) return null;
    tail=stripFooter(next).split(signature)[0].trim();
    if (!tail) return null;
  } else if (first!==page) return null;
  const items=readImageSections(sections,first,tail)?.filter(row=>row.sourcePage===page);
  return items?.length ? {items} : null;
}

const labHeading = /检\s*验\s*报\s*告/;
const near = (a,b) => Math.abs(a-b)<1;
function labTables(words) {
  return words.filter(w => near(w.x,56.88)).map(title => {
    const header = words.find(w => w.text === '分析项目' && w.y > title.y && w.y < title.y+40);
    const valid = header && [['检查结果',228],['参考值',329],['单位',412],['上次检查结果',464]].every(
      ([text,x]) => words.some(w => w.text === text && near(w.x,x) && near(w.y,header.y)));
    return {name:title.text, top:title.y, after:valid ? header.y : null};
  });
}

async function readLabPage(pdf,page,api,words) {
  const tables = labTables(words);
  if (tables.some(t => t.after === null)) return null;
  const pageEnd = words.find(w => w.text === '守护健康')?.y;
  if (!pageEnd) return null;
  const dataTop = words.find(w => /^(?:检|检验报告)$/.test(w.text))?.y;
  if (dataTop == null) return null;
  const firstTop = tables[0]?.top ?? pageEnd;
  if (words.some(w => near(w.x,59) && w.y > dataTop+10 && w.y < firstTop)) {
    const previous = page>1 && await api.readPdfPageLayout(pdf,page-1);
    if (!previous || !footer.test(previous) || !labHeading.test(previous)) return null;
    const priorWords = await api.readPdfPageTextBoxes(pdf,page-1);
    const prior = labTables(priorWords).at(-1);
    if (!prior?.after || priorWords.some(w => /^报告者[:：]/.test(w.text) && w.y > prior.after)) return null;
    tables.unshift({name:prior.name,top:dataTop,after:dataTop+8});
  }
  const items = [];
  for (const [index,table] of tables.entries()) {
    const bottom = tables[index+1]?.top ?? pageEnd;
    const sign = words.find(w => w.y>table.after && w.y<bottom && /^报告者[:：]/.test(w.text));
    const cells = words.filter(w => w.y>table.after+2 && w.y<(sign?.y ?? bottom)-2);
    let lastY = -Infinity;
    const rows = [];
    for (const word of cells) {
      // Wrapped reference intervals have a 12.6 pt baseline step. Printed rows
      // have at least 18 pt between their closest lines in this template.
      if (word.y-lastY>15) rows.push([]);
      rows.at(-1).push(word);
      lastY=word.y;
    }
    for (const row of rows) {
      const cols = [[],[],[],[],[]];
      for (const w of row) {
        const center=w.x+w.width/2;
        const col=near(w.x,59) ? 0 : center<290 ? 1 : center<387 ? 2 : center<459 ? 3 : 4;
        if (col===1 && center<185) return null;
        cols[col].push(w);
      }
      const [names,values,refs,units] = cols;
      // If two label anchors fall into one vertical band, leave the page for
      // review instead of combining distinct results into a single item.
      if (names.length !== 1 || !values.length) return null;
      const printed = group => group.map(w=>w.text).join(' ');
      const flags = values.filter(w => /^[↑↓]$/.test(w.text));
      const result = printed(values.filter(w=>!flags.includes(w)));
      if (!result) return null;
      items.push({name:names.map(w=>w.text).join(''), value:result, referenceRange:printed(refs),
        unit:printed(units), status:flags.length?'abnormal':'unknown', itemType:'lab',
        sourcePage:page,sourceSection:table.name,orderName:table.name,sourceSectionOrder:index+1,sourceRowOrder:items.length+1});
    }
  }
  return items.length ? {items} : null;
}

async function readMingzhouPage(pdf, page, api, layout) {
  if (!footer.test(layout)) return null;
  const content = stripFooter(layout);
  if (imageHeader.test(content.trim()) || signature.test(content)) return readImagingPage(pdf,page,api,layout);
  if (labHeading.test(content)) {
    const words = (await api.readPdfPageTextBoxes(pdf,page)).slice().sort((a,b)=>a.y-b.y || a.x-b.x);
    return readLabPage(pdf,page,api,words);
  }
  if (!detail.test(content)) {
    if (/检\s*验\s*报\s*告|项目名称\s+检查结果/.test(content)) return null;
    if (/^\s*本次检查异常结果[:：]|^\s*本次检查建议[:：]/m.test(content)) return { skip: true, items: [] };
    if (/建议[:：]/.test(content) && page > 1) {
      const previous = await api.readPdfPageLayout(pdf, page - 1);
      if (footer.test(previous) && /本次检查建议[:：]/.test(previous)) return { skip: true, items: [] };
    }
    return null;
  }
  const words = (await api.readPdfPageTextBoxes(pdf, page)).slice().sort((a,b) => a.y-b.y || a.x-b.x);
  const markers = words.filter(w => w.x < 90 && (department.test(w.text) || w.text.startsWith('外科普通检查(')))
    .map(w => w.text.startsWith('外科普通检查(') ? { ...w, text: '外科普通检查' } : w);
  const topHeader = words.find(w => w.text === '项目名称');
  if (topHeader && topHeader.y < (markers[0]?.y ?? Infinity)) {
    const previous = page > 1 && await api.readPdfPageLayout(pdf, page - 1);
    if (!previous || !footer.test(previous) || !detail.test(previous)) return null;
    const last = stripFooter(previous).split(/\r?\n/).at(-1).trim();
    if (!department.test(last)) return null;
    markers.unshift({ text: last, y: topHeader.y - 1 });
  }
  if (!markers.length) return null;
  if (words.filter(w => w.text === '项目名称').length !== markers.filter((marker,i) =>
    marker.text !== '常规心电图' && words.some(w => w.text === '项目名称' && w.y > marker.y &&
      w.y < (markers[i+1]?.y ?? Infinity))).length) return null;
  const items = [];
  for (const [index, marker] of markers.entries()) {
    const name = marker.text;
    const section = words.filter(w => w.y > marker.y + 0.1 && w.y < (markers[index+1]?.y ?? Infinity));
    const end = section.find(w => /检查者[:：]|守护健康|病案号[:：]/.test(w.text));
    const body = section.filter(w => w.y < (end?.y ?? Infinity) - 2);
    if (!body.length && content.endsWith(name)) continue;
    const add = row => items.push({ sourceSection: name, orderName: name, sourcePage: page,
      sourceSectionOrder: index+1, sourceRowOrder: items.length+1, status: 'unknown', ...row });
    if (name === '常规心电图') {
      const labels = body.filter(w => w.text === '检查结论');
      if (!labels.length) return null;
      const conclusions = labels.map((label,i) => body.filter(w => w.x > 120 &&
        w.y >= label.y-2 && w.y < (labels[i+1]?.y ?? Infinity)-2).map(w => w.text).join('\n'));
      if (conclusions.some(s => !s)) return null;
      add({ name, itemType:'imaging', findings:'', diagnosis:[...new Set(conclusions)].join('\n') });
      continue;
    }
    const header = body.find(w => w.text === '项目名称');
    if (!header || ![['检查结果',276],['上次检查结果',453]].every(([label,x]) =>
      words.some(w => w.text === label && Math.abs(w.x-x)<3 && Math.abs(w.y-header.y)<7))) return null;
    const rows = body.filter(w => w.y > header.y + 3);
    const anchors = rows.filter(w => Math.abs(w.x-63)<3);
    if (!anchors.length && !rows.length && index === markers.length - 1) continue;
    if (!anchors.length) return null;
    const lines = [];
    for (const [i,anchor] of anchors.entries()) {
      const row = rows.filter(w => w.y >= anchor.y-2 && w.y < (anchors[i+1]?.y ?? Infinity)-2);
      const value = row.filter(w => w.x >= 180 && w.x+w.width <= 414).map(w => w.text).join(' ');
      if (row.some(w => w.x >= 180 && w.x < 414 && w.x+w.width > 414)) return null;
      if (!value) continue;
      if (name === '一般普通检查') {
        const fields = value.match(/^([+-]?\d+(?:\.\d+)?)\s*(.*)$/);
        if (!fields) return null;
        add({ name:anchor.text, itemType:'data', value:fields[1], unit:fields[2] });
      } else lines.push(anchor.text + '　' + value);
    }
    if (lines.length) add({ name, itemType:'imaging', findings:lines.join('\n'), diagnosis:'' });
  }
  return items.length ? { items } : null;
}
module.exports = { readMingzhouPage };
