// ── OCR 提取项 → 专项筛查分类 自动匹配引擎 ──────────────────────────────
// 输入项目名（可含 itemType），输出命中的所有分类节点；命中不到返回空数组。
// 匹配策略：归一化精确/别名(1.0) > 归一化包含/被包含(0.7-0.85)，阈值 0.6。
// 一条检查项可同时归属多个类目（如「腹部超声」→ 肝癌早筛 + 胰腺-胆囊癌早筛）。
//
// 2026-07-01起：分类源改为 admin 后台「分类管理」（ProjectCategory 自引用树），
// 不再用写死的 backend/src/config/screeningTree.js（该文件仅作 admin 数据异常时的兜底）。
// key 格式统一为 `<L1的_id>|<L2名字>|<叶子节点名字>`，与医护端"录入筛查结果"手工录入时
// screeningL1 用的 _id 格式一致，两条入口（AI自动 / 人工录入）产出的 key 可以互认、去重。

const ProjectCategory = require('../models/ProjectCategory');
const LabTestOrder = require('../models/LabTestOrder');
const LabTestItem = require('../models/LabTestItem');
const SpecialExam = require('../models/SpecialExam');
const { compatibleNode, confirmedRuleMatches, contextualNames, plateletActivationPanelName } = require('./reportMatchContext');

// 归一化：转小写、全角转半角、去标点空格、去常见检查后缀词
function norm(s) {
  let t = String(s || '').trim().toLowerCase();
  // 全角转半角
  t = t.replace(/[！-～]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0)).replace(/　/g, '');
  // 去括号，但括号内是较短的字母/数字/符号代码（如「脂蛋白(a)」的"a"、「维生素D(25-羟)」的"25-羟"、
  // 「细胞(CD3+)」的"CD3+"）时，只去括号本身、保留内容——这类代码往往是区分不同检验项目的关键标识，
  // 整体删掉会导致退化成过短的通用词（如"脂蛋白""细胞"），进而被其他所有含相同通用词的项目误配。
  // 2026-07-03：原规则只保留纯1-3位字母数字，"CD3+"因为带"+"号仍被整体删除，导致"细胞(CD3+)"退化成
  // "细胞"这个2字通用别名，误配所有含"细胞"字样的项目（白细胞/淋巴细胞/细胞角蛋白...）。
  // 放宽为允许字母数字加常见符号(+-/)，长度放宽到6位，覆盖CD3+/CD4+/25-羟等免疫学、生化常见简写。
  // 括号内是较长中文说明文字（如「葡萄糖(空腹)」的"空腹"）时仍整体删除，不影响原有效果。
  t = t.replace(/[（(【\[]([^）)】\]]*?)[）)】\]]/g, (m, inner) => /^[a-z0-9+\-/]{1,6}$/i.test(inner) ? inner : '');
  // 去「·数值单位」模式（OCR有时把数值拼入名称，如「癌胚抗原·1.6ng/ml」→「癌胚抗原」）
  t = t.replace(/[·•]\s*[\d.]+\s*[a-z%μ\/℃°]+[\w\/]*\s*$/i, '');
  // 去标点空格（含中点·）
  t = t.replace(/[\s,，。.、:：;；\/\\\-_·•]+/g, '');
  // 去常见无意义后缀（仅当去掉后仍≥2字时）
  const strip = t.replace(/(测定|检测|定量|半定量|分析|测量|检查|报告|结果|项目)$/g, '');
  if (strip.length >= 2) t = strip;
  return t;
}

// 单节点匹配，返回该节点的最高置信度（0=不命中）
function scoreNode(q, itemType, cands, node) {
  // 呼气试验类项目常因OCR把"碳13/碳14"识别丢字符（如"碳尿素呼气试验"），
  // 但仍必须只匹配"呼气"类节点，禁止被"尿素"等通用别名误配到肾功能等无关节点
  if (q.includes('呼气') && !cands.some(c => c.n.includes('呼气'))) return 0;
  let best = 0;
  for (const c of cands) {
    let conf = 0;
    if (c.n === q) {
      conf = 1.0;
    } else if (q.includes(c.n) && c.n.length >= 2) {
      // 短别名(≤3位纯字母数字，如"Cr""IgA")必须在字母/数字边界处独立出现，不能是别的英文缩写词
      // 中间/结尾的一部分——如"Cr"(肌酐缩写)本身合法，但"P-LCR"(大血小板比率)归一化后是"plcr"，
      // "cr"只是它结尾两个字母，并非独立缩写词，之前被误配到"肾功能"节点
      const isShortAlnumAlias = c.n.length <= 3 && /^[a-z0-9]+$/i.test(c.n);
      if (isShortAlnumAlias) {
        const idx = q.indexOf(c.n);
        const before = idx > 0 ? q[idx - 1] : '';
        const after = idx + c.n.length < q.length ? q[idx + c.n.length] : '';
        if (/[a-z0-9]/i.test(before) || /[a-z0-9]/i.test(after)) continue; // 不是独立边界，跳过这个候选词
      }
      // 候选词"脂蛋白a"是"载脂蛋白A1"的子串，但"载脂蛋白"是完全不同的检验项目——"载"这个前缀降权；
      // 2026-07-02补充："糖化血红蛋白测定"包含候选词"血红蛋白"，剩余"糖化测定"里的"糖化"同样是
      // 独立限定词，说明整个词是完全不同的检验项目(糖化血红蛋白≠血红蛋白)，复用跟branch2一致的
      // 限定词判断标准，而不是只针对"载"这一个前缀，避免同类误配的其他变体继续漏网。
      const qSurplus = q.replace(c.n, '');
      // 2026-07-03补充"免疫"：候选词"球蛋白"(肝功能)是"免疫球蛋白A/M/G"(免疫5项)的子串，
      // 但"免疫球蛋白"是完全不同的检验项目，多出来的"免疫"前缀同样需要降权排除；
      // 补充"^eb病毒"：EB病毒抗体检测本身就用IgA/IgG分型命名(如"EB病毒IgA抗体""EB病毒Rta-IgG")，
      // 跟"免疫5项"的免疫球蛋白定量(IgA/IgG)完全是两回事，字面撞了短别名导致误配
      const qHasQualifier = /^载|糖化|免疫|耐量|尿微量|微量|肌酐|^eb病毒/.test(qSurplus);
      conf = qHasQualifier ? 0.45 : 0.78 + Math.min(0.12, c.n.length * 0.01);
    } else if (c.n.includes(q) && q.length >= 3) {
      // 候选词比查询词长很多（含独立修饰词）时降低置信度，防止"葡萄糖"误命中"葡萄糖耐量试验"，
      // 也防止"球蛋白"误命中"甲状腺球蛋白"、"血红蛋白"误命中"糖化血红蛋白(组套)"、
      // "白蛋白"误命中"尿微量白蛋白/肌酐"这类短词是长词子串、但实际是完全不同检验项目的情况
      const surplus = c.n.replace(q, '');
      const hasQualifier = /耐量|试验|负荷|载量|综合|全套|联合|系列|组合|组套|甲状腺|糖化|尿微量|微量|肌酐/.test(surplus);
      conf = hasQualifier ? 0.45 : 0.7 + Math.min(0.1, q.length * 0.01);
    }
    if (conf > 0) {
      if (itemType && node.itemType === itemType) conf += 0.03;
      conf = Math.min(conf, 1);
      if (conf > best) best = conf;
    }
  }
  return best;
}

// 把 {node, aliases} 列表编译成可匹配的 INDEX（node 需含 label/aliases/category/parent/id/itemType）
function buildIndex(nodes) {
  return nodes.map(n => ({
    node: n,
    cands: [n.label, ...(n.aliases || [])].map(c => ({ raw: c, n: norm(c) })).filter(c => c.n),
  }));
}

// 通用匹配：给定任意 index，返回所有置信度 >= 阈值的节点，按置信度降序排列
function matchAllWithIndex(rawName, itemType, index, threshold = 0.6, excludeCategories = []) {
  const q = norm(rawName);
  // 2026-07-13修复：原门槛 q.length < 2 把电解质"钾/钠/氯/钙/镁"这类单字检验项目名全部短路掉，
  // 连精确匹配(c.n === q，置信度1.0)都不会走到，导致这几项永远归类失败（screeningTree.js里
  // "电解质"节点的钾/钠/氯别名配置本身没问题，是这里的长度门槛把它们拦在了匹配循环之外）。
  // 只拦截空字符串即可——精确匹配分支本身已经足够严格，不会因为放行单字符而引入误配风险。
  if (!q) return [];
  const results = [];
  for (const { node, cands } of index) {
    if (excludeCategories.includes(node.category)) continue;
    const conf = scoreNode(q, itemType, cands, node);
    if (conf >= threshold) results.push({ node, confidence: Math.round(conf * 100) / 100 });
  }
  results.sort((a, b) => b.confidence - a.confidence);
  return results;
}

// 正常生产归类只允许读取 Admin 分类管理。旧同步接口不再使用静态分类表。
function matchAll() { return []; }

// ── 新版：admin「分类管理」(ProjectCategory) 索引 ──────────────────────
// 叶子节点（没有子分类的节点）才是可匹配的"项目"，非叶子节点是纯分类分组，不参与匹配。
// 功能医学报告是否整份进入AI解析由 isFunctionalMedicineL1 单独控制；已经从其他报告中提取出的
// 项目仍应按Admin目录自动归类。不能把“跳过超长报告解析”扩大成“分类节点不可匹配”，否则
// Admin已绑定的食物IgG4等项目既不能自动归类，也无法在人工下拉中选择。
let adminIndexCache = null;
let functionalMedicineL1Ids = new Set(); // 「功能医学检测」类L1的 _id 集合，供 isFunctionalMedicineL1 判断
let adminIndexCacheAt = 0;
const ADMIN_INDEX_TTL_MS = 30 * 1000; // 30秒缓存，避免每条item都查一次库，同时保证admin改分类后很快生效

// 只有父级链路断裂的节点不可参与归类。所属一级分类是否跳过整份AI解析是另一项策略，
// 不能在这里排除，否则已提取项目和人工归类目录都会失去Admin真实节点。
function shouldExcludeClassificationNode({ brokenChain = false } = {}) {
  return Boolean(brokenChain);
}

async function buildAdminIndex({ fresh = false } = {}) {
  const now = Date.now();
  if (!fresh && adminIndexCache && (now - adminIndexCacheAt) < ADMIN_INDEX_TTL_MS) return adminIndexCache;

  const [cats, catalogItems] = await Promise.all([
    ProjectCategory.find({ status: 'active' }).lean(),
    Promise.all([
      LabTestOrder.find({ status: 'active', categoryId: { $ne: null } }).select('name categoryId').lean(),
      LabTestItem.find({ status: 'active', categoryId: { $ne: null } }).select('name categoryId').lean(),
      SpecialExam.find({ status: 'active', deleted: { $ne: true }, categoryId: { $ne: null } }).select('name categoryId').lean(),
    ]),
  ]);
  const byId = new Map(cats.map(c => [String(c._id), c]));
  const catalogAliasesByCategory = new Map();
  const labItemNamesByCategory = new Map();
  for (const item of catalogItems[1]) {
    const id = String(item.categoryId);
    if (!labItemNamesByCategory.has(id)) labItemNamesByCategory.set(id, new Set());
    labItemNamesByCategory.get(id).add(catalogName(item.name));
  }
  catalogItems.flat().forEach(item => {
    const categoryId = String(item.categoryId || '');
    const name = String(item.name || '').trim();
    if (!categoryId || !name) return;
    if (!catalogAliasesByCategory.has(categoryId)) catalogAliasesByCategory.set(categoryId, []);
    catalogAliasesByCategory.get(categoryId).push(name);
  });
  const childCount = new Map();
  cats.forEach(c => {
    if (c.parent) childCount.set(String(c.parent), (childCount.get(String(c.parent)) || 0) + 1);
  });

  // 找每个节点的 L1 祖先 + 直接父级名字（供 key 格式 <L1id>|<L2name>|<叶子name> 使用）
  // 2026-07-02：加入断链检测——若 cat.parent 存在但指向的节点不在 byId 里(通常是父级被误停用/删除)，
  // while 循环会直接跳过、把这个节点自己误判成 L1，导致它被当成顶层分类、脱离原本的分组结构。
  // 曾经发生过真实事故：拆分"身高/体重/BMI/脉搏"节点时误把新节点挂到了被停用的旧节点下，
  // 这几个节点因此从"一般检查"分组里"消失"，AI归类和人工搜索都找不到。
  // 现在遇到断链一律标记 brokenChain=true，调用方应将其视为 excluded（不参与归类，需人工修复父级）。
  function resolveAncestry(cat) {
    let l1 = cat, parentLabel = '';
    const chain = [];
    let cur = cat;
    let brokenChain = false;
    while (cur.parent) {
      if (!byId.has(String(cur.parent))) { brokenChain = true; break; }
      const p = byId.get(String(cur.parent));
      chain.unshift(p);
      cur = p;
    }
    l1 = chain.length ? chain[0] : cat;
    parentLabel = chain.length ? (chain[chain.length - 1].name) : (cat.parent ? '' : '');
    // 如果该节点自己就是 L1（没有父级），parentLabel 用自己名字兜底
    if (cat._id === l1._id) parentLabel = cat.name;
    else if (!parentLabel) parentLabel = cat.name;
    return { l1, parentLabel, brokenChain };
  }

  const excludeL1Names = new Set();
  cats.filter(c => !c.parent).forEach(l1 => {
    if (/功能检测|功能医学/.test(l1.name)) excludeL1Names.add(String(l1._id));
  });

  const nodes = cats
    .filter(c => !(childCount.get(String(c._id)) > 0)) // 叶子节点
    .map(c => {
      const { l1, parentLabel, brokenChain } = resolveAncestry(c);
      if (brokenChain) {
        console.error(`[screeningMatch] 分类"${c.name}"(${c._id})的父级链路断裂(父级被停用或删除)，已排除出归类索引，需要在admin后台把它重新挂到正确的分类下`);
      }
      return {
        id: `${String(l1._id)}|${parentLabel}|${c.name}`,
        categoryId: String(c._id),
        label: c.name,
        boundLabNames: labItemNamesByCategory.get(String(c._id)),
        confirmedRules: c.confirmedRules || [],
        // 生产归类优先使用后台分类树；补充已确认的机构栏目别名，不能只改静态兜底树。
        aliases: [
          ...(c.aliases || []),
          ...(catalogAliasesByCategory.get(String(c._id)) || []),
          ...(/腰臀围/.test(c.name) ? ['腰围', '臀围', '腰臀比', '腰围臀围'] : []),
          ...(/生活方式评估/.test(c.name) ? ['跌倒评估', '跌倒风险评估', '老年人跌倒风险评估', '跌倒风险筛查'] : []),
        ],
        category: String(l1._id),
        categoryKey: String(l1._id),
        parent: parentLabel,
        itemType: null,
        gender: null,
        excluded: shouldExcludeClassificationNode({ brokenChain }),
      };
    });

  adminIndexCache = buildIndex(nodes.filter(n => !n.excluded));
  functionalMedicineL1Ids = excludeL1Names;
  adminIndexCacheAt = now;
  return adminIndexCache;
}

// 判断某个 screeningL1 (_id字符串) 是否属于「功能医学检测」大类——这类报告整体不做AI解析，
// 只保存原始文件供人工阅读（如基因检测动辄上千页，OCR/VL逐页解析耗时过长且无实际意义）。
async function isFunctionalMedicineL1(screeningL1) {
  if (!screeningL1) return false;
  await buildAdminIndex(); // 确保 functionalMedicineL1Ids 已按最新30秒缓存计算
  return functionalMedicineL1Ids.has(String(screeningL1));
}

// admin分类管理增删改后调用，立即让下一次归类生效，不用等30秒缓存过期
function invalidateAdminIndexCache() {
  adminIndexCache = null;
}

async function matchAllAdmin(rawName, itemType, threshold = 1) {
  const index = await buildAdminIndex();
  if (!index.length) return [];
  return matchAllWithIndex(rawName, itemType, index, threshold, []);
}

// 给一条 reportItem 填充归类字段（支持多类目，screeningKeys 为数组）
function classifyItemWithMatches(item, matches) {
  if (hasConfirmedClassification(item)) return { ...item };
  if (!matches.length) {
    return {
      ...item,
      screeningKeys: [],
      screeningKey: '',
      screeningCategory: '',
      screeningParent: '',
      matchStatus: 'unclassified',
      matchConfidence: 0,
    };
  }
  const best = matches[0];
  return {
    ...item,
    screeningKeys: matches.map(m => m.node.id),
    screeningKey: best.node.id,
    screeningCategory: best.node.category,
    screeningParent: best.node.parent,
    matchStatus: 'matched',
    matchConfidence: best.confidence,
  };
}

const { filterUnsupportedCtProtocol } = require('./reportCtProtocol');

async function classifyItemAsync(item) {
  // 已归类结果（包括人工审核确认）是权威数据，不再重新匹配。
  if (hasConfirmedClassification(item)) return { ...item };
  const index = await buildAdminIndex();
  const matches = filterUnsupportedCtProtocol(item, selectMatchesForItem(item, index));
  return classifyItemWithMatches(item, matches);
}

// 归类候选只取报告原文，不在代码中解释医学含义。Admin可把项目原名、检验单名或栏目名
// 配成叶子分类名称/别名；未配置时保持待归类。
function classificationCandidates(item) {
  return [...new Set([item?.name, item?.orderName, item?.sourceSection]
    .flatMap(reportNameCandidates).filter(Boolean))];
}

// 项目名是归类的第一事实来源；检验单名/栏目名只在项目名完全无法命中Admin时兜底。
// 避免“乳酸脱氢酶”因所属栏目写着“肝功能”，让栏目精确命中压过项目名对心肌酶谱的关键词命中。
function selectMatchesForItem(item, index, inferredPanel = '') {
  index = index.filter(entry => compatibleNode(item, entry.node));
  const learned = index.filter(entry => (entry.node.confirmedRules || []).some(rule => confirmedRuleMatches(item, rule)));
  if (learned.length) return learned.length === 1 ? [{ node: learned[0].node, confidence: 1 }] : [];
  const namedProject = specificReportCategory(item?.name);
  if (namedProject) {
    const exact = matchAllWithIndex(item.name, item.itemType, index, 1, []);
    if (exact.length) return exact.length === 1 ? exact : [];
    return selectAdminMatches([namedProject], item.itemType, index);
  }
  const authoritativePanel = inferredPanel || authoritativePanelClassificationName(item);
  if (authoritativePanel) {
    const panelMatches = selectAdminMatches([authoritativePanel], item?.itemType, index);
    return panelMatches;
  }
  const primary = [...reportNameCandidates(item?.name), ...contextualNames(item)];
  // LabTestItem.categoryId is an explicit Admin binding. An identical free-text
  // alias on another leaf must not cancel it. Preserve specimen names and codes.
  if (item?.itemType === 'lab') {
    const raw = catalogName(item.name);
    const bound = index.filter(entry => raw && entry.node.boundLabNames?.has(raw));
    if (bound.length) return bound.length === 1 ? [{ node: bound[0].node, confidence: 1 }] : [];
  }
  const primaryMatches = selectAdminMatches(primary, item?.itemType, index);
  if (primaryMatches.length) return primaryMatches;
  // 组合医嘱/混合套餐不能作为兜底分类依据。例如“胰岛素/电解质测定”中的胰岛素若
  // 尚未在Admin绑定分类，拿整段套餐名兜底会被电解质关键词错误吸走。此时宁可待归类。
  const safeContextValues = [item?.orderName, item?.sourceSection]
    .map(value => String(value || '').trim())
    .filter(value => value && !/[\/＋+、,，;；]/.test(value));
  const context = [...new Set(safeContextValues.flatMap(reportNameCandidates).filter(Boolean))];
  // 电解质栏目有时包含其他检验。仅在项目本身是电解质名称时才借用该栏目。
  // Admin 已绑定的别名和逐项确认规则已在上方优先处理。
  const electrolyteAnalyte = primary.some(value =>
    /^(?:血清|血浆|血)?(?:总|游离)?[钾钠氯钙镁磷](?:离子)?(?:测定|浓度)?$/.test(String(value).trim()));
  return selectAdminMatches(context, item?.itemType, index)
    .filter(match => match.node.label !== '电解质' || electrolyteAnalyte);
}

function catalogName(name) {
  return String(name || '').normalize('NFKC').trim().toLowerCase();
}

// 无明确检验单标题的单页截图，只有同时出现多条粪便特有证据时才借用整页上下文。
// 通用的「颜色/红细胞/白细胞」不能单独决定标本；混合检验页也不能整页推断。
function inferStoolPanelPages(items) {
  const pages = new Map();
  for (const item of items || []) {
    if (item?.itemType !== 'lab') continue;
    const page = Number(item.sourcePage || item._page || 0);
    if (!page) continue;
    if (!pages.has(page)) pages.set(page, []);
    pages.get(page).push(item);
  }
  const inferred = new Set();
  for (const [page, rows] of pages) {
    const headings = rows.map(row => `${row.orderName || ''} ${row.sourceSection || ''}`).join(' ');
    if (/尿常规|尿液(?:综合|干化学|有形成分|沉渣)?分析|尿干化学|尿沉渣|血常规|血细胞分析|粪便常规|大便常规|便常规|粪便检查/.test(headings)) continue;
    const names = rows.map(row => String(row.name || '').replace(/\s+/g, ''));
    if (names.some(name => /尿蛋白|尿糖|尿酮体|尿比重|尿潜血|血红蛋白|血小板|中性粒细胞|淋巴细胞/.test(name))) continue;
    const parasite = names.some(name => /寄生虫|虫卵/.test(name));
    const occult = names.some(name => /(?:便|粪)?(?:隐血|潜血)(?:试验|检测)?/.test(name));
    const stoolTexture = rows.some(row => /^(?:性状|形状)$/.test(String(row.name || '').trim())
      && /软便|稀便|水样便|糊状便|成形便|硬便/.test(String(row.value || '')));
    if ((parasite && (occult || stoolTexture)) || (occult && stoolTexture)) inferred.add(page);
  }
  return inferred;
}

function isStoolRoutineRow(item) {
  return item?.itemType === 'lab' && /^(?:颜色|性状|形状|红细胞|白细胞|寄生虫|虫卵|隐血(?:试验|检测)?|潜血(?:试验|检测)?|黏液|粘液|脓细胞|脂肪球|食物残渣|霉菌|淀粉颗粒)$/.test(String(item.name || '').trim());
}

// 仅对报告中明确标出的检验单类型使用上下文，解决同名单项跨体系误归类。
// 普通生化项目不走这里，所以“乳酸脱氢酶 + 肝功能栏目”仍严格按项目名称优先。
function specificReportCategory(value) {
  const name = String(value || '').trim();
  if (/^(?:HbA1c|糖化血红蛋白)(?:\s*[（(](?:HbA1c|糖化血红蛋白)[）)])?$/i.test(name)) return '糖化血红蛋白组套';
  if (/^超声骨(?:密度|质量)(?:检测|测定|检查)?(?:[（(]体检专用[）)])?$/.test(name)) return '超声骨密度';
  if (/^(?:双肾|输尿管[、,，]?膀胱)(?:彩超|超声)(?:检查)?$/.test(name)) return '双肾输尿管膀胱超声';
  if (/^(?:双侧)?颈部淋巴结(?:彩超|超声)(?:检查)?$/.test(name)) return '淋巴结超声';
  return '';
}

function authoritativePanelClassificationName(item) {
  const name = String(item?.name || '').trim();
  const context = `${String(item?.orderName || '')} ${String(item?.sourceSection || '')}`.trim();
  const all = `${name} ${context}`;
  // CD45 is also used by other flow-cytometry panels. Only these four markers
  // under the printed platelet panel can select the matching Admin leaf.
  const plateletPanel = plateletActivationPanelName(item);
  if (plateletPanel) return plateletPanel;
  if (/(?:碳|C)\s*1[34].{0,8}呼气|尿素.{0,8}呼气|呼气.{0,8}试验/i.test(all)) {
    return /(?:碳|C)\s*14/i.test(all) ? '碳14呼气试验' : '碳13呼气试验';
  }
  if (/^(钾|钠|氯)$/.test(name) && /钾[／/]钠[／/]氯/.test(context)) return '电解质';
  if (/尿微量白蛋白|微量尿蛋白|尿肌酐|尿白蛋白.*肌酐|尿生化|尿肾功能/i.test(context)) return '';
  // The same enzyme and cell names can appear in urine and vaginal-discharge
  // panels. A printed vaginal panel is authoritative for these generic rows.
  if (/白带(?:常规|生化|检查|分析)|阴道分泌物(?:常规|检查|分析)/i.test(context)) return '白带常规';
  if (/尿常规|尿液(?:干化学)?分析|尿干化学|尿沉渣/i.test(context) || /^(?:尿常规|尿液分析)$/.test(name)) return '尿常规';
  if (/粪便常规|大便常规|便常规|粪便检查/i.test(context) || /^(?:粪便常规|大便常规|便常规)$/.test(name)) return '粪便常规';
  if (/血常规|全血细胞计数|血细胞分析/i.test(context)) return '血常规';
  return '';
}

function hasConfirmedClassification(item) {
  return Boolean(
    item?.screeningKey
    || (Array.isArray(item?.screeningKeys) && item.screeningKeys.length)
  );
}

function findUnclassifiedNamedItems(items) {
  return (Array.isArray(items) ? items : []).filter(item =>
    item && String(item.name || '').trim() && !hasConfirmedClassification(item)
  );
}

const { findUnconfirmedMultiClassifiedItems } = require('./reportClassificationReview');

// “血清”描述的是标本类型，不是检验项目本身。既保留报告原名，也增加去掉该前缀后的候选，
// 让“血清总蛋白”能够精确命中Admin已有的“总蛋白”，且不影响任何既有精确匹配。
function reportNameCandidates(value) {
  const raw = String(value || '').trim();
  if (!raw) return [];
  const withoutSerumPrefix = raw.replace(/^血清\s*/, '').trim();
  const values = withoutSerumPrefix && withoutSerumPrefix !== raw ? [raw, withoutSerumPrefix] : [raw];
  // 各医院常在标准项目名后附院内代码、检测方法或仪器说明。保留原文候选，
  // 同时增加逐层去掉末尾括注的候选；括注本身绝不单独参与归类。
  values.slice().forEach(value => {
    let base = value;
    while (/[（(【\[][^）)】\]]+[）)】\]]\s*$/.test(base)) {
      base = base.replace(/[（(【\[][^）)】\]]+[）)】\]]\s*$/, '').trim();
      if (base.length >= 2) values.push(base);
    }
  });
  return [...new Set(values)];
}

// 兼容旧调用方：不再在代码里把项目名翻译成硬编码分类名，分类只能来自Admin索引。
function classificationName(item) {
  return String(item?.name || '').trim();
}

function mergeMatches(matches) {
  const byKey = new Map();
  matches.forEach(match => {
    const previous = byKey.get(match.node.id);
    if (!previous || match.confidence > previous.confidence) byKey.set(match.node.id, match);
  });
  return [...byKey.values()].sort((a, b) => b.confidence - a.confidence);
}

// 唯一数据源是Admin：先精确匹配Admin分类名/别名/已归类项目名，再做关键词包含匹配。
// 若最高分同时指向多个Admin分类，则保持待归类，禁止按数据库顺序随意选择。
function selectAdminMatches(candidates, itemType, index) {
  const exact = mergeMatches(candidates.flatMap(value => matchAllWithIndex(value, itemType, index, 1, [])));
  if (exact.length === 1) return exact;
  if (exact.length > 1) return [];

  const fuzzy = mergeMatches(candidates.flatMap(value => matchAllWithIndex(value, itemType, index, 0.75, [])));
  if (!fuzzy.length) return [];
  if (fuzzy.length > 1 && fuzzy[0].confidence === fuzzy[1].confidence) return [];
  return [fuzzy[0]];
}

async function classifyItemsAsync(items) {
  const index = await buildAdminIndex();
  const list = items || [];
  const stoolPages = inferStoolPanelPages(list);
  return list.map(item => {
    // 增量归类：已归类项原样返回，只处理待归类项。既避免重复计算，也防止新规则覆盖审核结果。
    if (hasConfirmedClassification(item)) return { ...item };
    const page = Number(item.sourcePage || item._page || 0);
    const inferredPanel = page && stoolPages.has(page) && isStoolRoutineRow(item) ? '粪便常规' : '';
    const matches = filterUnsupportedCtProtocol(item, selectMatchesForItem(item, index, inferredPanel));
    return classifyItemWithMatches(item, matches);
  });
}

// 旧同步接口无法访问Admin数据库，不再尝试自动归类。
function classifyItem(item) {
  return classifyItemWithMatches(item, []);
}
function classifyItems(items) {
  return (items || []).map(classifyItem);
}

module.exports = {
  matchAll, matchOne: (n, t) => { const r = matchAll(n, t); return r[0] || null; },
  classifyItem, classifyItems, norm,
  classifyItemAsync, classifyItemsAsync, matchAllAdmin, buildAdminIndex, invalidateAdminIndexCache,
  matchAllWithIndex, isFunctionalMedicineL1, classificationName, classificationCandidates, reportNameCandidates,
  hasConfirmedClassification, selectAdminMatches, selectMatchesForItem, authoritativePanelClassificationName,
  findUnclassifiedNamedItems, findUnconfirmedMultiClassifiedItems, shouldExcludeClassificationNode,
  inferStoolPanelPages,
};
