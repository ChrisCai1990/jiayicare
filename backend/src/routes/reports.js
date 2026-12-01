const { isManualOnlyReport } = require('../utils/reportManualReview');
const express = require('express');
const multer = require('multer');
const jwt = require('jsonwebtoken');
const auth = require('../middleware/auth');
const MedicalReport = require('../models/MedicalReport');
const { sha256, validDigest, reportDigest, unusedUploadKeys } = require('../utils/reportUploadIdentity');
const { normalizeReportDate } = require('../utils/reportExtractionPolicy');
const HealthRecord = require('../models/HealthRecord');
const { reportOwner, canAccessReport, canManageReport } = require('../utils/reportArchiveAccess');
const { uploadBase64, deleteFile, urlToKey, signStoredUrl, getObjectStream } = require('../utils/oss');
const { parseImage } = require('../utils/ai');
const { sourceForTranslation, sourceHash, validateTranslation } = require('../utils/reportTranslation');
const { normalizeExplicitNormalStatus } = require('../utils/reportAuditMerge');
const { normalizeDepartmentExamItems, normalizeBreathTestItems, normalizeSingleExamReportItems, realignUpperAbdomenConclusions } = require('../utils/reportItemNormalization');
const router = express.Router();

function withSignedReportFiles(report) {
  const obj = report.toObject ? report.toObject() : { ...report };
  if (obj.translationEn && obj.translationEn.sourceHash !== sourceHash(sourceForTranslation(obj))) delete obj.translationEn;
  delete obj.duplicateOriginal;
  if (obj.advisorCorrection?.status === 'returned') {
    delete obj.translationEn;
    // 顾问指出结果错误后，客户仍可查看原件，但暂不展示有争议的结构化结论。
    obj.reportItems = [];
    obj.aiSummary = '';
    obj.keyFindings = [];
    obj.examDescription = '';
    obj.examConclusion = '';
    obj.examMainConclusions = {};
  }
  if (obj.advisorCorrection) obj.advisorCorrection = { status: obj.advisorCorrection.status };
  const urls = obj.fileUrls?.length ? obj.fileUrls : (obj.fileUrl ? [obj.fileUrl] : []);
  const keys = obj.ossKeys?.length ? obj.ossKeys : (obj.ossKey ? [obj.ossKey] : []);
  const signedUrls = urls.map((url, index) => signStoredUrl(url, keys[index] || ''));
  obj.fileUrls = signedUrls;
  obj.fileUrl = signedUrls[0] || '';
  obj.previewUrls = urls.map((url, index) => {
    const key = keys[index] || urlToKey(url || '');
    if (!key || !obj._id || !process.env.JWT_SECRET) return '';
    const token = jwt.sign({ scope: 'user-report-preview', reportId: String(obj._id), fileIndex: index }, process.env.JWT_SECRET, { expiresIn: '30m' });
    return `/api/reports/${obj._id}/preview/${index}?token=${encodeURIComponent(token)}`;
  });
  obj.previewUrl = obj.previewUrls[0] || '';
  return obj;
}
const reportUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    // WeChat uploadFile commonly sends selected images as application/octet-stream.
    // Validate the actual bytes after receiving the file instead of rejecting a
    // legitimate phone image based only on this unreliable multipart header.
    if (!/^image\/(jpeg|png|webp|heic|heif)$/i.test(file.mimetype || '') && file.mimetype !== 'application/octet-stream') {
      return cb(new Error('仅支持 JPG、PNG、WEBP 或 HEIC 图片'));
    }
    cb(null, true);
  },
});

const detectImageMime = (buffer) => {
  if (!buffer || buffer.length < 12) return '';
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  const brand = buffer.toString('ascii', 8, 12).toLowerCase();
  if (buffer.toString('ascii', 4, 8) === 'ftyp' && ['heic', 'heix', 'hevc', 'hevx', 'mif1'].includes(brand)) return 'image/heic';
  return '';
};

const detectReportMime = (buffer) => {
  const imageMime = detectImageMime(buffer);
  if (imageMime) return imageMime;
  return buffer?.subarray(0, 5).toString('ascii') === '%PDF-' ? 'application/pdf' : '';
};

function createUploadToken(userId, file) {
  return jwt.sign({
    scope: 'report-upload',
    userId: String(userId),
    key: file.ossKey,
    url: file.fileUrl,
    mimeType: file.mimeType,
    sha256: file.sha256,
  }, process.env.JWT_SECRET, { expiresIn: '30m' });
}

function verifyUploadTokens(tokens, userId) {
  if (!Array.isArray(tokens) || !tokens.length) return [];
  if (!process.env.JWT_SECRET) throw new Error('上传凭证服务暂不可用');
  return tokens.map((token) => {
    const claim = jwt.verify(String(token), process.env.JWT_SECRET);
    if (claim.scope !== 'report-upload' || claim.userId !== String(userId) || !claim.key || !claim.url) {
      throw new Error('上传凭证无效，请重新上传文件');
    }
    return { fileUrl: claim.url, ossKey: claim.key, mimeType: claim.mimeType || '', sha256: validDigest(claim.sha256) ? claim.sha256 : '' };
  });
}

async function discardUnusedUploads(existing, verifiedFiles, contentUploadedKeys) {
  const unused = unusedUploadKeys(existing, verifiedFiles, contentUploadedKeys);
  await Promise.all(unused.map(key => deleteFile(key).catch(() => {})));
}
router.post('/upload', auth, (req, res, next) => {
  reportUpload.single('file')(req, res, async (err) => {
    if (err) {
      const tooLarge = err.code === 'LIMIT_FILE_SIZE';
      return res.status(tooLarge ? 413 : 400).json({ success: false, message: tooLarge ? '单张图片不能超过15MB' : err.message });
    }
    try {
      if (!req.file) return res.status(400).json({ success: false, message: '未收到上传文件' });
      const detectedMime = detectImageMime(req.file.buffer);
      if (!detectedMime) return res.status(400).json({ success: false, message: '图片格式无法识别，请选择 JPG、PNG、WEBP 或 HEIC 图片' });
      if (!process.env.OSS_ACCESS_KEY_ID) return res.status(503).json({ success: false, message: '文件存储服务暂不可用，请稍后重试' });
      const dataUrl = `data:${detectedMime};base64,${req.file.buffer.toString('base64')}`;
      const result = await uploadBase64(dataUrl, detectedMime);
      console.info('[report-upload]', { userId: String(req.user._id), size: req.file.size, mimeType: detectedMime, key: result.key });
      res.status(201).json({ success: true, data: { fileUrl: result.url, ossKey: result.key, mimeType: result.mimeType || detectedMime, fileSize: req.file.size, sha256: sha256(req.file.buffer) } });
    } catch (uploadErr) {
      console.error('[report-upload] failed', { userId: String(req.user._id), message: uploadErr.message });
      next(uploadErr);
    }
  });
});

// 微信小程序的 uploadFile 域名需要单独配置。提供普通 JSON 请求的逐图上传通道，
// 避免域名配置未同步时请求在客户端直接失败。
router.post('/upload-base64', auth, async (req, res, next) => {
  try {
    const content = String(req.body?.content || '');
    const declaredMime = String(req.body?.mimeType || '').toLowerCase();
    if (!content || !/^data:[^;]+;base64,/.test(content)) {
      return res.status(400).json({ success: false, message: '未收到有效文件内容' });
    }
    const raw = content.replace(/^data:[^;]+;base64,/, '');
    const buffer = Buffer.from(raw, 'base64');
    if (!buffer.length) return res.status(400).json({ success: false, message: '文件内容为空' });
    if (buffer.length > 15 * 1024 * 1024) return res.status(413).json({ success: false, message: '单个文件不能超过15MB' });
    const detectedMime = detectReportMime(buffer);
    if (!detectedMime) return res.status(400).json({ success: false, message: '文件格式无法识别，请选择 PDF、JPG、PNG、WEBP 或 HEIC 文件' });
    if (!process.env.OSS_ACCESS_KEY_ID) return res.status(503).json({ success: false, message: '文件存储服务暂不可用，请稍后重试' });
    if (!process.env.JWT_SECRET) return res.status(503).json({ success: false, message: '上传凭证服务暂不可用，请稍后重试' });
    const result = await uploadBase64(`data:${detectedMime};base64,${raw}`, detectedMime);
    console.info('[report-upload-base64]', { userId: String(req.user._id), size: buffer.length, declaredMime, mimeType: detectedMime, key: result.key });
    const file = { fileUrl: result.url, ossKey: result.key, mimeType: result.mimeType || detectedMime, fileSize: buffer.length, sha256: sha256(buffer) };
    res.status(201).json({ success: true, data: { ...file, uploadToken: createUploadToken(req.user._id, file) } });
  } catch (uploadErr) {
    console.error('[report-upload-base64] failed', { userId: String(req.user?._id || ''), message: uploadErr.message });
    next(uploadErr);
  }
});

// 客户端在“文件已上传、报告创建失败”时清理本次上传的临时对象。
// 仅接受由当前用户上传接口签发、且 30 分钟内有效的凭证，避免删除任意 OSS 对象。
router.post('/upload-cleanup', auth, async (req, res, next) => {
  try {
    const files = verifyUploadTokens(req.body?.uploadTokens, req.user._id);
    await Promise.all(files.map(({ ossKey }) => deleteFile(ossKey)));
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message || '上传清理失败' });
  }
});

// 类目中文映射
const CATEGORY_LABEL = {
  tumor:          '常见肿瘤筛查',
  cardiovascular: '心血管筛查',
  brain_vessel:   '脑血管病筛查',
  chronic:        '慢性病筛查',
  other_routine:  '其他常规筛查',
  health_promote: '健康促进筛查',
};
const ALL_CATEGORIES = Object.keys(CATEGORY_LABEL);

// ── 按年份/类目分组获取报告（需求23）──────────────────────────────
router.get('/by-category', auth, async (req, res) => {
  try {
    const owner = await reportOwner(req.user, req.query.patientId);
    if (!owner) return res.status(403).json({ success: false, message: '没有这份档案的监护权限' });
    const reports = await MedicalReport.find({ user: owner })
      .sort({ reportYear: -1, checkDate: -1, createdAt: -1 });

    // 按年份分组
    const yearMap = {};
    reports.forEach(r => {
      const dateValue = r.checkDate || r.date;
      const dateYear = dateValue ? new Date(dateValue).getFullYear() : NaN;
      // 上传时间不是检查年份。旧 reportYear 仅用于兼容历史记录。
      const year = !Number.isNaN(dateYear)
        ? dateYear
        : (r.reportYear || 'unknown');
      if (!yearMap[year]) yearMap[year] = {};
      const cat = r.screeningCategory || 'other_routine';
      if (!yearMap[year][cat]) yearMap[year][cat] = [];
      const obj = withSignedReportFiles(r);
      obj.hasContent = !!obj.content;
      delete obj.content;
      yearMap[year][cat].push(obj);
    });

    // 转成数组，年份倒序
    const result = Object.keys(yearMap).sort((a, b) => a === 'unknown' ? 1 : b === 'unknown' ? -1 : Number(b) - Number(a)).map(year => ({
      year: year === 'unknown' ? null : Number(year),
      categories: ALL_CATEGORIES
        .filter(cat => yearMap[year][cat]?.length > 0)
        .map(cat => ({
          key: cat,
          label: CATEGORY_LABEL[cat],
          reports: yearMap[year][cat],
        })),
    }));

    res.json({ success: true, data: result });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ── AI 解析报告（通义千问视觉模型）────────────────────────────────
router.post('/:id/parse-ai', auth, async (req, res) => {
  try {
    const report = await MedicalReport.findById(req.params.id);
    if (report && !(await canManageReport(req.user, report))) return res.status(403).json({ success: false, message: '没有这份报告的管理权限' });
    if (!report) return res.status(404).json({ success: false, message: '报告不存在' });

    const hasOssUrl = !!report.fileUrl;
    const hasBase64 = !!report.content;
    const isImage = report.mimeType?.startsWith('image/');

    if (!hasOssUrl && !hasBase64) {
      return res.status(400).json({ success: false, message: '报告无文件内容，无法解析' });
    }

    // 居家监测与功能医学资料仅人工审核/录入，不能从用户端绕过医护端限制。
    if (isManualOnlyReport(report)) {
      const message = report.type === 'home_monitor'
        ? '该类型报告不支持AI自动解析，已加入待人工审核队列'
        : '功能医学报告不支持AI自动解析，请人工审核录入';
      await MedicalReport.findByIdAndUpdate(report._id, {
        $set: { aiStatus: 'pending', parseJob: { status: 'skipped', skippedAt: new Date(), message } },
      });
      return res.json({ success: true, message, skipAi: true });
    }

    if (!process.env.QWEN_API_KEY) {
      await MedicalReport.findByIdAndUpdate(report._id, { aiStatus: 'pending' });
      return res.json({ success: true, message: '已进入 AI 解析队列，请等待健管专员审核录入' });
    }

    if (report.parseJob?.status === 'paused') return res.status(409).json({ success: false, message: '识别已暂停，请联系管理员恢复' });
    if (report.aiStatus === 'processing') return res.json({ success: true, processing: true, message: '正在识别中' });

    // PDF 必须复用医护端的逐页渲染队列。轻量接口直接把 PDF URL 交给视觉模型会被当作图片而失败，
    // 且会阻塞请求；功能医学等多页 PDF 也应走同一条可恢复、待人工审核的正式链路。
    const { isPdfReport } = require('../utils/pdf');
    if (isPdfReport(report)) {
      const staffRouter = require('./staff');
      if (typeof staffRouter.scheduleReportParse !== 'function') {
        throw new Error('报告解析队列不可用');
      }
      const claimed = await MedicalReport.findOneAndUpdate({ _id: report._id, aiStatus: { $ne: 'processing' }, 'parseJob.status': { $ne: 'paused' }, 'pageParseStatus.status': { $ne: 'processing' } }, require('../utils/reportParseJobUpdate').reportParseJobUpdate({
        status: 'processing', queuedAt: new Date(), startedAt: new Date(), attemptId: require('crypto').randomUUID(), actorId: String(req.user?._id || ''), message: '正在识别',
      }, { aiStatus: 'processing' }));
      if (!claimed) return res.status(409).json({ success: false, message: '报告正在识别、补提或已暂停，请刷新' });
      staffRouter.scheduleReportParse(report._id);
      return res.json({
        success: true,
        processing: true,
        message: 'PDF识别已开始，完成后将进入人工审核',
      });
    }

    // PDF 必须有 OSS URL 才能发给通义千问；无 OSS URL 则走人工审核
    if (!isImage && !hasOssUrl) {
      await MedicalReport.findByIdAndUpdate(report._id, { aiStatus: 'pending' });
      return res.json({ success: true, message: 'PDF 需上传至 OSS 后才能 AI 解析，当前已加入待人工审核队列' });
    }

    const prompt = `你是一名医疗数据提取助手。请分析这份体检报告，严格按以下规则提取数据，禁止对任何检查结果做解读、评估或建议。

══════════════════════════════════════════
【最高优先级规则 — 防止幻觉，必须先读】
══════════════════════════════════════════

【规则零：只提取图片中真实存在的内容，绝对禁止推断和补全】
→ 图片中没有出现的检查项目，一律不得生成。
→ 你只能提取报告图片上实际印刷的文字和数字，禁止根据"通常会做"或"同类报告一般包含"来推断添加。
→ 特别禁止：
  ✗ 报告中没有"粪便隐血"但你凭空生成了一条
  ✗ 报告中只有"总胆固醇"的数值，但你把它填入了"LDL-C"/"脂蛋白a"字段
  ✗ 报告中有"空腹胰岛素"，但你补全了"30分钟胰岛素"/"1小时胰岛素C肽"等不存在的时间点
  ✗ 报告中有"心电图"，但你同时生成了"动态心电图"（两者是完全不同的检查）
  ✗ 报告中有"脂蛋白a"，但你把它填入了"脂蛋白磷脂酶A2"字段（完全不同的指标）
→ 对于每一条提取结果，你必须能在报告图片中找到对应的原文。找不到原文 = 不提取。

【规则A：绝对禁止提取会员基本信息字段及行政字段】
以下字段是会员个人信息或行政信息，一律跳过，不生成任何条目：
→ 姓名、性别、年龄、出生日期、身份证号、手机号/电话、单位/工作单位、体检日期、体检编号/报告编号、科别/部门
→ 病历号、床号、申请科室、送检科室、送检医生、检验者、审核者、报告者、操作者、检查医生姓名
→ 这些字段可能出现在报告表头、化验单抬头、影像报告落款处，必须完全忽略，不得作为 name 或 conclusion 提取。

【规则B：必须跳过的页面类型 — 这是最高优先级，违反即为严重错误】
以下类型的页面，一条数据都不能提取，完全跳过：
① 报告封面页
   → 包含机构Logo/名称/报告标题/"体检报告"/"健康体检报告"等封面信息，整页跳过
② 前言 / 致受检者信 / 医院简介页
   → 通常以"尊敬的XX先生/女士，您好"或"感谢您选择"开头，或介绍医院、科室的文字页，整页跳过
③ "异常结果汇总" / "异常结果及建议" / "体检结果汇总" / "综合小结" / "主要阳性结果" 页及其之前的所有汇总类页面
   → 这类页面标题通常含"汇总"/"小结"/"总结"/"阳性"/"异常"/"建议"，内容是对各科室结果的文字摘要和建议
   → 即使其中提到了具体数值（如"BMI 25.61"），也不能从这里提取，因为详细报告单里有原始数据
   → 特别注意：单独的"建议"页（如"健康建议"/"医生建议"/"复查建议"）也完全跳过
   → 【关键规则】：遇到"异常结果及建议"页后，该页及其之前出现的所有汇总/摘要页全部跳过；
     只提取各科室原始详细报告单（即有具体检查数据的页面）
④ 报告目录 / 检查部位清单页（只罗列项目名称，无具体结果）
⑤ 会员基本信息栏（姓名/年龄/性别/电话/单位/体检日期等表头行）

→ 判断依据：以下任意一条成立即整页跳过：
  - 页面是封面（有机构名+体检报告标题，无具体检查数据）
  - 页面以"尊敬的"/"感谢您"开头（前言/致受检者信）
  - 页面标题含"汇总"/"小结"/"总结"/"阳性结果"/"异常结果"/"建议"
  - 页面内容是对其他报告单结果的再次列举/摘要，而非原始检查数据
→ 同一项目只提取一次，详细报告单中的数据优先。
→ 提取顺序从身高/体重/血压/脉搏等一般检查开始，向后逐页提取原始报告单。

【规则D：name 字段必须干净，不包含任何符号前缀】
→ name 只填检查项目的名称文字，不包含报告中的任何标点符号、括号、序号前缀
✗ 错误："【内科】"/"内科】"/"1、内科"/"(内科)"
✓ 正确："内科"
→ 报告中的【】《》①②等符号全部去掉，只保留名称本身

【规则E：名称必须完整准确，不得混淆相似名称】
使用报告单上印刷的完整名称，禁止自行简化、推断或用相似名称替换。
✓ 正确："双肾输尿管膀胱前列腺彩超"
✗ 错误："双肾彩超"
✓ 正确："颈动脉超声"
✗ 错误："颈部淋巴结彩超"
→ 易混淆名称对（必须严格区分，不可互换）：
  - "碳13呼气试验" ≠ "碳14呼气试验"（报告上写哪个就用哪个，不得改名）
  - "常规心电图" ≠ "动态心电图"（动态心电图=Holter=24小时佩戴，普通心电图不是）
  - "脂蛋白a" / "Lp(a)" ≠ "脂蛋白磷脂酶A2" / "Lp-PLA2"（完全不同的两个指标）
  - "空腹胰岛素" ≠ "30分钟胰岛素C肽" / "1小时胰岛素C肽"（后者只在OGTT+胰岛素释放试验时才有）
  - "前列腺特异性抗原(总PSA)" ≠ "游离PSA"（分别为独立检测项目，按报告实际提取）

【规则F：检验数值必须与项目严格对应，禁止串值】
→ 每个检验子项的 value 只能填该项自己的数值，严禁把A项的数值填入B项。
→ 例：总胆固醇=5.2, 甘油三酯=1.8, LDL-C=3.1, HDL-C=1.4，必须各填各自数值，不得混填。
→ 若某项目在报告上有名称但数值模糊看不清，value 填空字符串，不要猜测。

【规则G：禁止任何解析或解读】
findings、diagnosis、conclusion 字段只放报告原文，绝对禁止写入任何解读、评估、风险提示或建议。
✓ 正确 findings："右肺上叶见一磨玻璃结节，直径约5mm，边缘清晰。"
✗ 错误 findings："结节可能为良性" / "该结节可能为早期肺癌，需重视"

【规则H：diagnosis/conclusion 严禁把中文原文自行替换/翻译成英文】
部分检查（如宫颈液基细胞学/TCT病理）的诊断结论，报告原文印刷的其实是中文（如"未见上皮内
病变或恶性病变"），但你可能凭自己知道的TBS分类法英文术语，把它替换/联想成了英文短语
（如"Negative for intraepithelial lesion or malignancy"）填进 diagnosis——这是严重的幻觉
错误，属于规则零"禁止推断和补全"的违反：报告上写的是什么文字，就原样提取什么文字，绝对
不能用你自己知道的专业术语（无论中译英还是英译中）替换报告原文。
✓ 正确：报告印刷"（宫颈液基）未见上皮内病变或恶性病变" → diagnosis 原样填
  "未见上皮内病变或恶性病变"
✗ 错误：diagnosis 填 "Negative for intraepithelial lesion or malignancy"（报告原文明明是
  中文，却擅自替换成了英文专业术语）
→ 若报告原文本身确实印刷的是英文（少数境外机构报告），才允许翻译成中文标准表述后填入；
  但绝大多数国内体检报告的诊断结论都是中文原文，遇到中文原文时严禁擅自替换成英文。
→ name（项目名称）、value（数值）、unit（单位）、findings 中的英文缩写指标名（如 DOB、
  CRP、IgG 等专业代号）不受此规则约束，仍按报告原文提取。

══════════════════════════════════════════
【分类提取规则】
══════════════════════════════════════════

【1. 一般检查（身高/体重/BMI/脉搏）】
→ itemType="data"
→ 每个测量项目单独一条：身高、体重、BMI（体质指数）、脉搏 各一条
→ 提取：name（报告原文名称）/ value（测量值）/ unit（单位）/ referenceRange（参考范围，无则留空）/ status
→ conclusion = 该项目所在一般检查的小结/医生意见原文（每项都填同一段小结，作为主要结论展示）

【2. 血压】
→ itemType="data"，name="血压"
→ value = 收缩压/舒张压（如"120/80"）/ unit="mmHg"/ referenceRange 从报告提取
→ findings = 血压测量的描述（如有）
→ diagnosis = 血压检查的小结原文
→ conclusion = 同 diagnosis 原文

【3. 内科/外科/全科/耳鼻喉/牙科或口腔科/妇科/听力/视力/眼压/眼科及其他一般体格检查项目】
→ 【重要】这类项目是体格检查，不是检验项目。itemType="imaging"；报告中每个印刷明细项目都单独输出一条，严禁把整个科室合并成一条大段文字。
→ name = 明细项目名称，与报告原文完全一致；sourceSection = 科室名称。
→ findings = 该明细项目同行的完整结果原文，包括正常结果，不得省略、压缩、摘要。
→ 眼科逐行核对左右栏，原图出现“前房清”“周边前房深度右”“周边前房深度左”时必须分别输出三条，不得遗漏。
  ✓ 正确示例（眼科）：分别输出 name="前房清" findings="是"、name="周边前房深度右" findings="≥1"、name="周边前房深度左" findings="≥1"
  ✓ 正确示例（耳鼻喉）：分别输出 name="耳部检查"、name="鼻部检查"、name="咽部检查"，各自 findings 只写同行结果
  ✓ 正确示例（全科）：家族史、疾病史、手术史、心脏、胸部、腹部等分别输出独立条目
  ✓ 正确示例（妇科/口腔科）：外阴、阴道、宫颈、子宫、附件或龋齿、牙周、牙龈等原图项目分别输出
  ✗ 禁止：只写"未见异常" / 只写有异常的项目 / 合并压缩成一句话
  ✗ 禁止：把体格检查明细误标成 lab；明细仍须独立输出，但 itemType 必须是 imaging
→ diagnosis = 该项医生小结/诊断意见原文（完整原文，无则留空字符串）
→ conclusion = 同 diagnosis 原文（禁止填写检查者/检查医生姓名，留空）

【5. 所有血液/体液数值型检验项目】
适用范围：凡是有检测数值的化验项目，无论叫什么名称，一律按此规则提取。包括但不限于：肝功能、肾功能、血常规、血糖、血脂、甲状腺功能、肿瘤标志物、电解质、凝血功能、性激素、维生素D、同型半胱氨酸、免疫球蛋白、尿微量白蛋白、胱抑素C、炎症指标、微量元素等所有数值型检验项目。
→ itemType="lab"
→ 【核心规则】每一个检验子项单独一条，不得合并。一张化验单有10个子项就提取10条。
→ 提取字段：name（报告原文名称）/ value（数值）/ unit（单位）/ referenceRange（报告上印刷的参考范围，无则留空，禁止填默认值）/ status（normal/abnormal/attention/unknown）
→ 【重要】diagnosis 和 conclusion 字段一律留空字符串。数值型检验项只提取数值与参考范围，异常与否由 status 表达，绝对禁止给检验项编写"未见异常""肌酐水平升高提示肾功能异常"之类的诊断意见文字——诊断意见只属于影像/检查类(imaging)项目。
→ conclusion 字段留空字符串，不填检查者/检验者/审核者姓名，不填任何人名。
→ 【orderName 必填，填写该子项所属的检验单大标题】：

  肝功能类：丙氨酸氨基转移酶(ALT)/天门冬氨酸氨基转移酶(AST)/碱性磷酸酶(ALP)/γ-谷氨酰转肽酶(GGT)/总蛋白/白蛋白/球蛋白/前白蛋白/总胆红素/直接胆红素/间接胆红素/总胆汁酸 → "肝功能"
  【项目名称优先】乳酸脱氢酶(LDH)不得因报告大标题或组合医嘱含“肝功能”而归到肝功能；保留报告原始项目名，由后台分类管理中该项目绑定的分类决定。

  肾功能类：肌酐/血肌酐/血清肌酐(Scr)/尿素/尿素氮(BUN)/尿酸/肾小球滤过率/eGFR/胱抑素C（报告标题无论写"肾功能"/"肾功能四项"/"肾功能+尿酸"等任何变体，一律 orderName="肾功能"）→ "肾功能"
  【严禁血尿混淆】"肌酐"必须按标本来源严格区分：血液/血清标本的肌酐(血肌酐/血清肌酐/Scr，参考范围通常 40-110 μmol/L)归"肾功能"；尿液标本的肌酐(尿肌酐/U-Cr，数值通常成千上万 μmol/L、参考范围完全不同)归"尿微量白蛋白"，绝对不能把尿肌酐的数值当作血肌酐提取。判断依据：项目名是否带"尿"字、报告分组标题(血液检验 vs 尿液检验)、参考范围量级。同理，血肌酐也不能被写进尿相关分组。

  尿微量白蛋白类：尿微量白蛋白/尿肌酐(U-Cr)/白蛋白肌酐比值(ACR)/尿N-乙酰-β-D-葡萄糖苷酶(NAG)/尿转铁蛋白/尿免疫球蛋白 等尿液标本项目 → "尿微量白蛋白"或"尿肾功能"（按报告实际分组）

  血脂类：总胆固醇/甘油三酯/LDL-C/HDL-C/载脂蛋白A1/载脂蛋白B/脂蛋白a/非高密度脂蛋白胆固醇 → "血脂"

  血糖类：葡萄糖/空腹血糖 → "血糖"；糖化血红蛋白(HbA1c) → 与葡萄糖同单时填"血糖"，单独检测时填"糖化血红蛋白"

  甲状腺功能类：TSH/FT3/FT4/T3/T4/TPOAb/TgAb/TRAb → "甲状腺功能"

  血常规类：白细胞/红细胞/血红蛋白/血小板/中性粒细胞/淋巴细胞/单核细胞/嗜酸性粒细胞/血细胞比容/平均红细胞体积等全血细胞计数项目 → "血常规"

  肿瘤标志物类：AFP/CEA/CA19-9/CA125/CA724/SCC/NSE/CYFRA21-1/ProGRP/TSGF/HCG/铁蛋白 → "肿瘤标志物"

  电解质类：血钾/血钠/血氯/血钙/血磷/血镁 → "电解质"

  凝血功能类：凝血酶原时间(PT)/活化部分凝血活酶时间(APTT)/国际标准化比值(INR)/纤维蛋白原/凝血酶时间/D-二聚体 → "凝血功能"

  性激素类：FSH/LH/雌二醇(E2)/孕酮/睾酮/催乳素(PRL)/DHEA-S → "性激素"

  维生素类：25-羟基维生素D/维生素B12/叶酸 → "维生素"（单独检测时按报告标题填）

  炎症/免疫类：超敏C反应蛋白(hsCRP)/C反应蛋白(CRP)/红细胞沉降率(ESR)/降钙素原(PCT)/免疫球蛋白IgG/IgM/IgA/类风湿因子(RF)/抗核抗体(ANA)/补体C3/C4 → 按报告标题填（如"免疫全套"/"炎症指标"/"风湿指标"等）

  其他：同型半胱氨酸(Hcy)/脂蛋白磷脂酶A2(Lp-PLA2)/空腹胰岛素/C肽/OGTT各时间点/胃蛋白酶原/胃泌素17/EB病毒抗体/乙肝五项/丙肝抗体/HIV/梅毒等 → 按报告标题填对应 orderName

  → 上表未覆盖的项目：orderName 直接填报告单上印刷的检验单标题原文

【6. 尿常规 / 粪便常规】
→ 按检验单整体提取，不拆成检验子项；每张尿常规、粪便常规各输出一条。
→ itemType="lab"
→ name = 检查名称（"尿常规"/"粪便常规"）
→ findings = 该检查所有子项结果的完整逐行原文，包括正常项目，不得省略压缩：
  ✓ 正确示例（尿常规）："颜色：淡黄色；透明度：清晰；pH：6.0；比重：1.020；蛋白质：阴性；葡萄糖：阴性；酮体：阴性；胆红素：阴性；亚硝酸盐：阴性；白细胞：阴性；红细胞：阴性；尿胆原：正常"
  ✗ 禁止：把各子项拆成独立 lab 条目 / 只写异常项 / 合并成一句话
→ value/unit/referenceRange固定留空，不提取各子项参考范围
→ diagnosis/conclusion留空；status按全部子项综合填写

【7. 碳13/碳14呼气试验】
该检查既有具体测定数值（DOB值）又有阳性/阴性结论文字，跟心电图/肺功能一样需提取两类条目，不能只写一条imaging把数值丢在文字里：

① 测量数值（itemType="lab"，一条）：
   → name="碳13尿素呼气试验"或"碳14尿素呼气试验"（严格区分碳13/碳14，不得改名）
   → value=DOB测定值；unit=单位（通常‰或DOB）；referenceRange=报告印刷的阳性判断阈值/参考范围（如"<4.0为阴性"，无则留空）；status=normal/abnormal
   → orderName="幽门螺杆菌检测"
   → diagnosis/conclusion 留空字符串（数值型条目不写结论，规则同【5】）

② 检查结论（itemType="imaging"，一条）：
   → name=同①的报告原文名称
   → findings = 检测结果完整原文（含①已提取的数值，允许重复出现）
   → diagnosis = 结论原文（如"幽门螺杆菌阳性"/"阴性"及完整原文）
   → conclusion = 同 diagnosis 原文

【8. 超声检查】
→ itemType="imaging"
→ 【核心规则】按脏器/部位拆分，每个脏器单独一条，findings 和 diagnosis 只写该脏器相关内容
→ 禁止把多个脏器合并成一条；禁止把"超声提示"整段作为单独一条

按以下7类项目提取（name 与报告原文一致）：

① 肝脏
  name = 报告原文（如"肝脏彩超"/"肝脏超声"）
  findings = 肝脏"超声所见"/"检查所见"原文（完整原文，禁止截断）
  diagnosis = 肝脏"超声提示"原文
  conclusion = 同 diagnosis

② 胆胰脾（同一张报告单时按脏器拆分为独立条目）
  胆囊：name="胆囊超声"（或报告原文），findings=胆囊所见，diagnosis=胆囊提示
  胰腺：name="胰腺超声"（或报告原文），findings=胰腺所见，diagnosis=胰腺提示
  脾脏：name="脾脏超声"（或报告原文），findings=脾脏所见，diagnosis=脾脏提示
  → 若报告将胆胰脾写在同一张单上（如"肝胆胰脾超声"），仍需按脏器拆为独立条目
  → 拆分时 findings/diagnosis 只写该脏器的内容，不要把其他脏器描述混入

③ 双肾输尿管膀胱
  name = 报告原文（如"双肾输尿管膀胱超声"/"泌尿系超声"）
  findings = 双肾+输尿管+膀胱所见完整原文（整体作为一条，不再拆分）
  diagnosis = 双肾输尿管膀胱超声提示完整原文
  conclusion = 同 diagnosis

④ 前列腺（男）
  name = 报告原文（如"前列腺超声"/"前列腺彩超"）
  findings = 前列腺所见完整原文
  diagnosis = 前列腺超声提示完整原文
  conclusion = 同 diagnosis

⑤ 甲状腺（及周围淋巴结）
  name = 报告原文（如"甲状腺及周围淋巴结超声"/"甲状腺彩超"）
  findings = 甲状腺及淋巴结所见完整原文（禁止截断）
  diagnosis = 甲状腺超声提示完整原文
  conclusion = 同 diagnosis

⑥ 颈动脉
  name = 报告原文（如"颈动脉超声"/"双侧颈动脉彩超"）
  findings = 颈动脉所见完整原文（含内中膜厚度/斑块描述等）
  diagnosis = 颈动脉超声提示完整原文
  conclusion = 同 diagnosis

⑦ 心脏超声
  name = 报告原文（如"心脏彩超"/"超声心动图"）
  findings = 从EF值/M型超声/二维超声/多普勒检查开始，提取检查所见完整原文
  diagnosis = 心脏超声提示/诊断结论完整原文
  conclusion = 同 diagnosis

其他超声（乳腺/子宫附件/阴道超声等）：
  → 同上逻辑，每个独立部位单独一条，findings=所见原文，diagnosis=提示原文，conclusion=同diagnosis

【9. 肺CT / 胸部CT】
→ itemType="imaging"，name="胸部CT"（统一用此名，不论报告写"低剂量螺旋CT"/"肺部CT"/"胸部平扫CT"等）
→ bodyPart="肺部"
→ findings = 检查所见完整原文（禁止截断）
→ diagnosis = 诊断意见/印象完整原文
→ conclusion = 同 diagnosis 原文

【10. 胃镜 / 胃镜病理 / 肠镜 / 肠镜病理】
→ itemType="imaging"
→ 胃镜：name="胃镜检查"（统一用此名，不论报告写"电子胃镜"/"无痛胃镜"等）
   findings=检查所见/镜下所见原文；diagnosis=镜下诊断/X线诊断/诊断原文；conclusion=同diagnosis
→ 肠镜：name="肠镜检查"（统一用此名，不论报告写"结肠镜"/"电子肠镜"/"无痛肠镜"等）
   findings=检查所见/镜下所见原文；diagnosis=镜下诊断/X线诊断/诊断原文；conclusion=同diagnosis
→ 胃镜病理：name="胃镜病理"（统一用此名，不论报告写"胃黏膜活检病理"/"病理组织诊断"等）
   findings=大体所见原文；diagnosis=病理诊断原文；conclusion=同diagnosis
→ 肠镜病理：name="肠镜病理"（统一用此名，不论报告写"肠镜活检病理"/"结肠镜病理"等）
   findings=大体所见原文；diagnosis=病理诊断原文；conclusion=同diagnosis

【11. 常规心电图】
心电图报告需提取两类条目：

① 测量参数（itemType="lab"，每项单独一条）：
   心率、P-R间期、QRS间期、QT间期、QTc间期 各自独立一条
   → name=参数名称原文（如"心率"/"P-R间期"/"QRS"/"QT/QTc"）
   → value=数值；unit=单位；referenceRange=参考范围；abnormal=是否异常
   → orderName="心电图参数"

② 检查描述与诊断（itemType="imaging"，一条）：
   → name="常规心电图"（统一用此名，不论报告写"心电图"/"ECG"/"12导联心电图"等；常规心电图≠动态心电图，不得混淆）
   → findings = 检查描述/波形分析完整原文
   → diagnosis = 诊断结论完整原文
   → conclusion = 同 diagnosis 原文

【12. 肺功能检查】
肺功能报告需提取两类条目：

① 测量参数（itemType="lab"，每项单独一条）：
   FVC、FEV1、FEV1/FVC（或FEV1%）、MVV、DLCO 等数值型指标各自独立一条
   → name=参数名称原文（如"FVC"/"FEV1"/"FEV1/FVC%"/"MVV"/"DLCO"）
   → value=数值；unit=单位；referenceRange=参考范围；abnormal=是否异常
   → orderName="肺功能"

② 检查描述与诊断（itemType="imaging"，一条）：
   → name="肺功能"（统一用此名，不论报告写"肺通气功能"/"肺弥散功能"等）
   → findings = 检查描述/肺功能分析完整原文
   → diagnosis = 诊断结论完整原文
   → conclusion = 同 diagnosis 原文

【13. 睡眠呼吸监测】
→ itemType="imaging"，name=完整名称
→ findings = 所有检测数据完整原文（AHI指数/血氧/呼吸暂停次数等）
→ diagnosis = 结论/诊断原文
→ conclusion = 同 diagnosis 原文

【14. 人体成分分析】
人体成分报告需提取两类条目：

① 测量参数（itemType="lab"，每项单独一条）：
   体脂率、体脂肪量、骨骼肌量、内脏脂肪面积、基础代谢率、去脂体重 等数值型指标各自独立一条
   → name=参数名称原文（如"体脂率"/"骨骼肌量"/"内脏脂肪面积"/"BMR"等）
   → value=数值；unit=单位；referenceRange=参考范围；abnormal=是否异常
   → orderName="人体成分"

② 综合描述与结论（itemType="imaging"，一条）：
   → name="人体成分分析"（统一用此名，不论报告写"InBody检测"/"体成分分析"等）
   → findings = 所有检测数据及描述完整原文
   → diagnosis = 综合评估/结论原文（完整原文，禁止加解读）
   → conclusion = 同 diagnosis 原文

【15. 无创性动脉硬化检测 / PWV / ABI / 动脉弹性检测】
→ itemType="imaging"，name=检测完整名称
→ findings = 测量数值描述完整原文（如有）
→ diagnosis = 诊断结论完整原文（含比较语句务必完整保留）
→ conclusion = 同 diagnosis 原文

【16. 其他 CT/MRI/放射检查/骨密度】
→ itemType="imaging"，每个部位单独一条
→ name=完整检查名称；bodyPart=检查部位
→ findings=检查所见完整原文（禁止截断）；diagnosis=诊断意见/印象完整原文
→ conclusion = 同 diagnosis 原文

【跳过不提取】
→ 报告开头的检查项目汇总清单/目录页
→ 简短总结页（有详细报告单时完全跳过）

══════════════════════════════════════════
【输出格式】
══════════════════════════════════════════

以 JSON 格式返回，只输出 JSON，不要额外文字：
{
  "institution": "体检机构名称",
  "checkDate": "YYYY-MM-DD",
  "items": [
    {
      "name": "项目名称（完整准确，与报告原文一致）",
      "value": "检测值（data/lab类填写，严禁串值）",
      "unit": "单位（data/lab类填写）",
      "referenceRange": "从报告提取的参考范围（非默认值，无则留空）",
      "status": "normal/abnormal/attention/unknown",
      "itemType": "lab 或 imaging 或 data",
      "orderName": "所属检验医嘱组（lab类填写）",
      "bodyPart": "检查部位（imaging类可选）",
      "findings": "检查所见/超声所见/测量数据原文（完整原文禁止截断，禁止加入任何解读）",
      "diagnosis": "诊断意见/超声提示/诊断结论原文（完整原文禁止截断，禁止加入任何解读）",
      "conclusion": "主要结论（imaging/data类填写，内容与 diagnosis 相同；lab类留空）"
    }
  ]
}`;

    // 优先用 OSS URL（通义千问可直接读取公开 URL，PDF/图片均支持）；fileUrls 存在多张图片时
    // （一份报告拍成多张照片，如"结论页"+"数据页"），一次性把全部图片传给AI合并识别成一份结果
    const storedOssUrls = report.fileUrls && report.fileUrls.length ? report.fileUrls : (report.fileUrl ? [report.fileUrl] : []);
    const storedOssKeys = report.ossKeys?.length ? report.ossKeys : (report.ossKey ? [report.ossKey] : []);
    const ossUrls = storedOssUrls.map((url, index) => signStoredUrl(url, storedOssKeys[index] || ''));
    const text = hasOssUrl
      ? await parseImage(ossUrls.length > 1 ? ossUrls : ossUrls[0], prompt, { isUrl: true, maxTokens: 8000, reportId: String(report._id), sourcePage: ossUrls.length <= 1 ? 1 : undefined })
      : await parseImage(report.content, prompt, { isUrl: false, maxTokens: 8000, reportId: String(report._id), sourcePage: 1 });

    let parsed = null;
    try {
      parsed = JSON.parse(text.trim().replace(/^```json\n?|\n?```$/g, ''));
    } catch {
      await MedicalReport.findByIdAndUpdate(report._id, { aiStatus: 'pending' });
      return res.json({ success: true, message: 'AI 解析结果格式异常，已加入待人工审核队列' });
    }

    // 后处理：过滤掉会员基本信息字段和无意义条目
    const PATIENT_INFO_NAMES = new Set([
      '姓名', '性别', '年龄', '出生日期', '身份证号', '手机号', '电话', '联系电话',
      '单位', '工作单位', '体检日期', '体检编号', '报告编号', '科别', '部门',
      '一般情况', '主要阳性体征', '阳性体征', '体检结果汇总', '异常结果汇总',
    ]);
    const filteredItems = (parsed.items || []).filter(item => {
      const name = (item.name || '').trim();
      // 过滤会员信息字段
      if (PATIENT_INFO_NAMES.has(name)) return false;
      // 过滤空name
      if (!name) return false;
      // 过滤纯数字或纯符号name（序号类）
      if (/^[\d、。，,.\s]+$/.test(name)) return false;
      return true;
    });

    // 清理 name 字段：去除首尾的【】[]《》及序号前缀
    filteredItems.forEach(item => {
      item.name = (item.name || '').replace(/^[【\[《〔\s\d、.、]+|[】\]》〕\s]+$/g, '').trim();
    });

    // 用户端与医护端共用同一套确定性结构规则，避免同一报告因上传入口不同再次出现不同结果。
    const normalizedItems = realignUpperAbdomenConclusions(normalizeSingleExamReportItems(normalizeDepartmentExamItems(
      normalizeBreathTestItems(filteredItems, report)
    ), report)).map(normalizeExplicitNormalStatus);

    const parsedDate = normalizeReportDate(parsed.checkDate) || report.checkDate || '';
    await MedicalReport.findByIdAndUpdate(report._id, {
      reportItems: normalizedItems,
      aiSummary:   parsed.summary || '',
      aiStatus:    'pending',
      institution: parsed.institution || report.institution,
      checkDate:   parsedDate,
      reportYear: parsedDate ? Number(parsedDate.slice(0, 4)) : null,
    });

    res.json({ success: true, message: 'AI 解析完成，已提交健管专员审核', items: parsed.items?.length || 0 });
  } catch (err) {
    res.status(500).json({ success: false, message: 'AI 解析失败：' + err.message });
  }
});

// ── 获取用户体检报告列表（列表不返回 content，避免传输过大；用 hasContent 标记是否有 base64 原件可查看）
router.get('/', auth, async (req, res) => {
  try {
    const owner = await reportOwner(req.user, req.query.patientId);
    if (!owner) return res.status(403).json({ success: false, message: '没有这份档案的监护权限' });
    const reports = await MedicalReport.find({ user: owner })
      .sort({ createdAt: -1 });
    const data = reports.map(r => {
      const obj = withSignedReportFiles(r);
      obj.hasContent = !!obj.content;
      delete obj.content;
      return obj;
    });
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, message: '获取报告列表失败', error: err.message });
  }
});

// 用户报告原件预览：短时 token 绑定报告与文件序号，由后端以内联方式转发私有 OSS 文件。
router.get('/:id/preview/:index', async (req, res) => {
  try {
    const payload = jwt.verify(req.query.token || '', process.env.JWT_SECRET);
    const index = Number(req.params.index);
    if (payload.scope !== 'user-report-preview' || payload.reportId !== String(req.params.id)
      || payload.fileIndex !== index || !Number.isInteger(index) || index < 0) throw new Error('invalid token');
    const report = await MedicalReport.findById(req.params.id).select('fileUrl fileUrls ossKey ossKeys mimeType title');
    if (!report) return res.status(404).end();
    const urls = report.fileUrls?.length ? report.fileUrls : (report.fileUrl ? [report.fileUrl] : []);
    const keys = report.ossKeys?.length ? report.ossKeys : (report.ossKey ? [report.ossKey] : []);
    const key = keys[index] || urlToKey(urls[index] || '');
    if (!key) return res.status(404).end();
    const range = req.headers.range;
    const object = await getObjectStream(key, range ? { Range: range } : {});
    const headers = object.res?.headers || {};
    res.status(range && headers['content-range'] ? 206 : 200);
    res.set('Content-Type', headers['content-type'] || report.mimeType || 'application/octet-stream');
    res.set('Content-Disposition', `inline; filename="report-${report._id}"`);
    res.set('Accept-Ranges', 'bytes');
    if (headers['content-length']) res.set('Content-Length', headers['content-length']);
    if (headers['content-range']) res.set('Content-Range', headers['content-range']);
    object.stream.on('error', () => { if (!res.headersSent) res.status(502).end(); else res.destroy(); });
    object.stream.pipe(res);
  } catch {
    return res.status(403).json({ success: false, message: '预览链接无效或已失效' });
  }
});

// 小程序报告原件下载：使用当前登录态校验报告归属，避免短时预览 token、
// 私有 OSS 签名地址及微信临时文件无后缀造成的兼容问题。
router.get('/:id/file/:index', auth, async (req, res) => {
  try {
    const index = Number(req.params.index);
    if (!Number.isInteger(index) || index < 0) return res.status(400).json({ success: false, message: '文件序号无效' });
    const report = await MedicalReport.findById(req.params.id)
      .select('user fileUrl fileUrls ossKey ossKeys mimeType title');
    if (report && !(await canAccessReport(req.user, report))) return res.status(403).json({ success: false, message: '没有这份档案的访问权限' });
    if (!report) return res.status(404).json({ success: false, message: '报告不存在' });
    const urls = report.fileUrls?.length ? report.fileUrls : (report.fileUrl ? [report.fileUrl] : []);
    const keys = report.ossKeys?.length ? report.ossKeys : (report.ossKey ? [report.ossKey] : []);
    const key = keys[index] || urlToKey(urls[index] || '');
    if (!key) return res.status(404).json({ success: false, message: '报告原件不存在' });
    const object = await getObjectStream(key);
    const headers = object.res?.headers || {};
    const contentType = headers['content-type'] || report.mimeType || 'application/octet-stream';
    const extension = contentType === 'application/pdf' ? 'pdf'
      : contentType.includes('png') ? 'png'
      : contentType.includes('webp') ? 'webp' : 'jpg';
    res.set('Content-Type', contentType);
    res.set('Content-Disposition', `attachment; filename="report-${report._id}-${index}.${extension}"`);
    if (headers['content-length']) res.set('Content-Length', headers['content-length']);
    object.stream.on('error', () => { if (!res.headersSent) res.status(502).end(); else res.destroy(); });
    object.stream.pipe(res);
  } catch (err) {
    console.error('[report-file-download]', err.message);
    if (!res.headersSent) res.status(502).json({ success: false, message: '报告原件读取失败' });
  }
});

// 获取单个报告（含 content，用于预览）
router.get('/:id', auth, async (req, res) => {
  try {
    const report = await MedicalReport.findById(req.params.id);
    if (report && !(await canAccessReport(req.user, report))) return res.status(403).json({ success: false, message: '没有这份档案的访问权限' });
    if (!report) return res.status(404).json({ success: false, message: '报告不存在' });
    res.json({ success: true, data: withSignedReportFiles(report) });
  } catch (err) {
    res.status(500).json({ success: false, message: '获取报告失败', error: err.message });
  }
});

// 英文仅作阅读参考，保留中文原文。只发送已提取的文字，不发送报告图片、数值或参考范围。
router.post('/:id/translate-en', auth, async (req, res) => {
  try {
    const report = await MedicalReport.findById(req.params.id);
    if (!report) return res.status(404).json({ success: false, message: '报告不存在' });
    if (!(await canAccessReport(req.user, report))) return res.status(403).json({ success: false, message: '没有这份报告的访问权限' });
    if (String(report.user) !== String(req.user._id)) return res.status(403).json({ success: false, message: '仅资料本人可申请自动翻译' });
    if (report.advisorCorrection?.status === 'returned') return res.status(409).json({ success: false, message: '报告内容正在核对，暂不能翻译' });
    if (report.audit_status !== 'audited') return res.status(409).json({ success: false, message: '报告尚未核对完成，暂不能翻译' });
    const source = sourceForTranslation(report);
    const hash = sourceHash(source);
    if (report.translationEn?.sourceHash === hash) return res.json({ success: true, data: report.translationEn });
    if (JSON.stringify(source).length > 24000) return res.status(413).json({ success: false, message: '报告文字较长，请查看原件或联系服务团队' });
    if (!process.env.QWEN_API_KEY) return res.status(503).json({ success: false, message: '翻译服务暂不可用' });
    await require('../utils/aiDataConsent').assertPermission(report.user, 'report_translation', 'qwen');
    const raw = await require('../utils/aiDataConsent').withPersonalData(report.user, 'report_translation', () =>
      require('../utils/ai').chat([{ role: 'user', content: JSON.stringify(source) }], {
        provider: 'qwen', jsonMode: true, temperature: 0, maxTokens: 7000, timeoutMs: 60000,
        systemPrompt: 'Translate this medical report text from Chinese to English for reading reference only. Return JSON with exactly {"title":"","items":[{"name":"","bodyPart":"","findings":"","diagnosis":""}]}. Keep item order and count. Translate only supplied nonempty text fields; empty fields remain empty. Preserve negations, uncertainty, measurements, dates, abbreviations and clinical meaning exactly. Do not infer, explain, diagnose, recommend, add or omit content. Values, units and reference ranges are not supplied and must not be generated.',
      }));
    let parsed;
    try { parsed = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, '').trim()); } catch { parsed = null; }
    const translation = validateTranslation(parsed, source);
    if (!translation) return res.status(502).json({ success: false, message: '译文格式未通过校验，请稍后重试' });
    const latest = await MedicalReport.findById(report._id).select('title reportItems reviewRevision advisorCorrection audit_status');
    if (!latest || latest.audit_status !== 'audited' || latest.advisorCorrection?.status === 'returned' || sourceHash(sourceForTranslation(latest)) !== hash) {
      return res.status(409).json({ success: false, message: '报告内容已更新，请重试翻译' });
    }
    const data = { language: 'en-US', sourceHash: hash, ...translation, status: 'machine', generatedAt: new Date() };
    const saved = await MedicalReport.updateOne({ _id: report._id, reviewRevision: latest.reviewRevision }, { $set: { translationEn: data } });
    if (!saved.matchedCount) return res.status(409).json({ success: false, message: '报告内容已更新，请重试翻译' });
    res.json({ success: true, data });
  } catch (error) {
    if (error.code === 'AI_DATA_CONSENT_REQUIRED') return res.status(403).json({ success: false, code: error.code, message: error.message });
    res.status(error.status || 500).json({ success: false, message: error.status ? error.message : '翻译暂时失败，请稍后重试' });
  }
});

// 创建体检报告记录（若携带 base64 content 则自动上传 OSS）
router.post('/', auth, async (req, res) => {
  try {
    const owner = await reportOwner(req.user, req.body?.patientId);
    if (!owner) return res.status(403).json({ success: false, message: '没有这份档案的监护权限' });
    const { title, type, hospital, date, pages, fileSize, keyFindings, note, content, mimeType,
            screeningCategory, reportYear, checkDate, institution, reportItems, contents,
            fileUrls: suppliedFileUrls, ossKeys: suppliedOssKeys, uploadTokens } = req.body;
    let { fileUrl } = req.body;
    if (!title) return res.status(400).json({ success: false, message: '报告标题不能为空' });
    const isAppUpload = ['jiayicare-app-h5', 'jiayicare-app'].includes(req.body?.clientSource);
    if (isAppUpload && (req.body?.reportConsent !== true || req.body?.reportConsentVersion !== 'report-upload-20261012')) {
      return res.status(400).json({ success: false, message: '请先确认本次报告上传与敏感健康信息处理说明' });
    }
    const actualDate = String(checkDate || date || '').trim();
    if (actualDate && (!/^\d{4}-\d{2}-\d{2}$/.test(actualDate) || Number.isNaN(Date.parse(actualDate)) || new Date(actualDate).toISOString().slice(0, 10) !== actualDate)) {
      return res.status(400).json({ success: false, message: '报告日期无效，请按原件填写完整日期' });
    }

    // contents：多图上传时的 base64 数组（同一份报告的多页，如"结论页"+"数据页"）；content 仍保留
    // 兼容单图上传的旧调用方。两者互斥，contents 存在时优先。
    const contentList = Array.isArray(contents) && contents.length ? contents : (content ? [content] : []);

    // 有 base64 内容且 OSS 已配置 → 逐张上传到 OSS，不存 MongoDB
    let ossKey = '';
    let verifiedUploadedFiles = [];
    try {
      verifiedUploadedFiles = verifyUploadTokens(uploadTokens, req.user._id);
    } catch (tokenError) {
      return res.status(400).json({ success: false, message: tokenError.message || '上传凭证无效，请重新上传文件' });
    }
    const sourceSha256 = contentList.length
      ? reportDigest(contentList.map(content => ({ sha256: sha256(Buffer.from(String(content).split(',').pop(), 'base64')) })))
      : reportDigest(verifiedUploadedFiles);
    if (sourceSha256) {
      const existing = await MedicalReport.findOne({ user: owner, sourceSha256 });
      if (existing) {
        await discardUnusedUploads(existing, verifiedUploadedFiles, []);
        const { content: _, duplicateOriginal: _snapshot, ...original } = existing.toObject();
        return res.status(200).json({ success: true, duplicate: true, data: original });
      }
    }
    let ossKeys = verifiedUploadedFiles.length
      ? verifiedUploadedFiles.map(file => file.ossKey)
      : (Array.isArray(suppliedOssKeys) ? suppliedOssKeys.filter(Boolean) : []);
    let fileUrls = verifiedUploadedFiles.length
      ? verifiedUploadedFiles.map(file => file.fileUrl)
      : (Array.isArray(suppliedFileUrls) ? suppliedFileUrls.filter(Boolean) : []);
    if (verifiedUploadedFiles.length) fileUrl = fileUrls[0];
    else if (!fileUrl && fileUrls.length) fileUrl = fileUrls[0];
    if (ossKeys.length) ossKey = ossKeys[0];
    let storedContent = '';
    const contentUploadedKeys = [];
    let effectiveMimeType = verifiedUploadedFiles[0]?.mimeType || mimeType || '';
    if (contentList.length) {
      if (!process.env.OSS_ACCESS_KEY_ID) {
        return res.status(503).json({ success: false, message: '文件存储服务暂不可用，请稍后重试' });
      }
      const uploadedKeys = [];
      try {
        for (const c of contentList) {
          const result = await uploadBase64(c, mimeType || 'image/jpeg');
          fileUrls.push(result.url);
          ossKeys.push(result.key);
          uploadedKeys.push(result.key);
          contentUploadedKeys.push(result.key);
          effectiveMimeType = result.mimeType || effectiveMimeType; // HEIC等会被转成JPEG，字段需跟实际文件保持一致
        }
        fileUrl = fileUrls[0];
        ossKey = ossKeys[0];
      } catch (ossErr) {
        await Promise.all(uploadedKeys.map(key => deleteFile(key)));
        return res.status(503).json({ success: false, message: '报告存储失败，请稍后重试' });
      }
    }

    // A missing source date is unknown, not the day the customer uploaded it.
    const year = actualDate ? Number(actualDate.slice(0, 4)) : null;

    let report;
    try { report = await MedicalReport.create({
      user: owner,
      ...(isAppUpload ? { uploadConsent: {
        version: 'report-upload-20261012', confirmedAt: new Date(), accountId: req.user._id, source: req.body.clientSource,
      } } : {}),
      title,
      type:               type               || 'annual',
      hospital:           hospital           || '',
      date:               actualDate,
      pages:              pages              || contentList.length || 1,
      fileSize:           fileSize           || '',
      fileUrl:            fileUrl            || '',
      fileUrls:           fileUrls,
      ossKey:             ossKey,
      ossKeys:            ossKeys,
      keyFindings:        keyFindings        || [],
      note:               note               || '',
      content:            storedContent,
      mimeType:           effectiveMimeType,
      screeningCategory:  screeningCategory  || '',
      reportYear:         year,
      checkDate:          actualDate,
      ...(sourceSha256 ? { sourceSha256 } : {}),
      institution:        institution        || hospital || '',
      reportItems:        reportItems        || [],
      sourceType:         'customer_upload',
      uploadedByRole:     'customer',
      submittedByUser:   req.user._id,
    }); } catch (error) {
      if (error.code !== 11000 || !sourceSha256) throw error;
      const existing = await MedicalReport.findOne({ user: owner, sourceSha256 });
      if (!existing) throw error;
      await discardUnusedUploads(existing, verifiedUploadedFiles, contentUploadedKeys);
      const { content: _, duplicateOriginal: _snapshot, ...original } = existing.toObject();
      return res.status(200).json({ success: true, duplicate: true, data: original });
    }

    const { content: _, ...reportObj } = report.toObject();
    res.status(201).json({ success: true, data: reportObj });
  } catch (err) {
    res.status(500).json({ success: false, message: '上传报告失败', error: err.message });
  }
});

// 删除体检报告（已审核报告不允许删除）
router.delete('/:id', auth, async (req, res) => {
  try {
    const report = await MedicalReport.findById(req.params.id);
    if (report && !(await canManageReport(req.user, report))) return res.status(403).json({ success: false, message: '没有这份报告的管理权限' });
    if (!report) return res.status(404).json({ success: false, message: '报告不存在' });
    if (report.audit_status === 'audited') {
      return res.status(403).json({ success: false, message: '已审核报告不可删除，如需处理请联系健康管理师' });
    }
    // 删除 OSS 文件（多图上传时逐个清理，避免只删 ossKeys[0] 留下孤儿文件）
    const keysToDelete = report.ossKeys && report.ossKeys.length ? report.ossKeys : (report.ossKey ? [report.ossKey] : []);
    for (const k of keysToDelete) await deleteFile(k);
    // 级联删除从该报告提取的关联健康记录（如有）
    await HealthRecord.deleteMany({ user: report.user, reportId: report._id });
    await report.deleteOne();
    res.json({ success: true, message: '报告已删除' });
  } catch (err) {
    res.status(500).json({ success: false, message: '删除报告失败', error: err.message });
  }
});

module.exports = router;
