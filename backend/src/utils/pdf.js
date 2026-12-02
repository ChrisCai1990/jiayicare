const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const http = require('http');
const { signStoredUrl } = require('./oss');

// 下载远程文件为 Buffer（跟随一次重定向）
function downloadBuffer(url, redirects = 3) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https') ? https : http;
    mod.get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        if (redirects <= 0) return reject(new Error('重定向次数过多'));
        return resolve(downloadBuffer(res.headers.location, redirects - 1));
      }
      if (res.statusCode !== 200) return reject(new Error('下载失败 HTTP ' + res.statusCode));
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    }).on('error', reject);
  });
}

// 从报告记录里取出 PDF 二进制（优先 content base64，其次 fileUrl）
async function fetchReportBuffer(report, uploadsDir) {
  if (report.content) {
    const b64 = report.content.replace(/^data:[^;]+;base64,/, '');
    return Buffer.from(b64, 'base64');
  }
  if (report.fileUrl) {
    if (report.fileUrl.startsWith('http')) {
      return await downloadBuffer(signStoredUrl(report.fileUrl, report.ossKey || ''));
    }
    // 本地路径，如 /api/uploads/reports/xxx.pdf → 取 /uploads/ 之后的相对路径（含子目录）
    let rel = report.fileUrl;
    const marker = '/uploads/';
    const i = rel.indexOf(marker);
    rel = i >= 0 ? rel.slice(i + marker.length) : rel.split('/').pop();
    const fpath = path.join(uploadsDir, rel);
    if (fs.existsSync(fpath)) return fs.readFileSync(fpath);
    throw new Error('文件不存在：' + fpath);
  }
  throw new Error('无法获取报告文件内容（content 与 fileUrl 均为空）');
}

// 取一份报告关联的全部文件二进制（支持 fileUrls 数组——一份报告被拍成多张照片场景，如"结论页"+
// "数据页"，需要把每张图都读出来传给AI合并识别）。content/单fileUrl场景直接复用 fetchReportBuffer，
// 不改动其行为，保证PDF等原有调用路径完全不受影响。
async function fetchReportBuffers(report, uploadsDir) {
  const urls = (report.fileUrls && report.fileUrls.length) ? report.fileUrls : [];
  if (!urls.length) return [await fetchReportBuffer(report, uploadsDir)];
  const buffers = [];
  for (let index = 0; index < urls.length; index++) {
    const url = urls[index];
    if (url.startsWith('http')) {
      const key = report.ossKeys?.[index] || (index === 0 ? report.ossKey : '');
      buffers.push(await downloadBuffer(signStoredUrl(url, key)));
      continue;
    }
    let rel = url;
    const marker = '/uploads/';
    const i = rel.indexOf(marker);
    rel = i >= 0 ? rel.slice(i + marker.length) : rel.split('/').pop();
    const fpath = path.join(uploadsDir, rel);
    if (fs.existsSync(fpath)) buffers.push(fs.readFileSync(fpath));
    else throw new Error('文件不存在：' + fpath);
  }
  return buffers;
}

// 用 pdftoppm 获取 PDF 总页数
function getPdfPageCount(pdfPath) {
  return new Promise((resolve) => {
    execFile('pdfinfo', [pdfPath], { timeout: 10000 }, (err, stdout) => {
      if (err) { resolve(null); return; }
      const m = stdout.match(/Pages:\s*(\d+)/);
      resolve(m ? parseInt(m[1], 10) : null);
    });
  });
}

// 预览/审核需以原件真实页数为准；历史记录的 pages 字段可能仍是上传时默认的 1。
async function getPdfPageCountFromBuffer(pdfBuffer) {
  const tmpPdf = path.join(os.tmpdir(), `pdf-page-count-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`);
  fs.writeFileSync(tmpPdf, pdfBuffer);
  try { return await getPdfPageCount(tmpPdf); }
  finally { try { fs.unlinkSync(tmpPdf); } catch {} }
}

// 转换 PDF 指定页范围为 JPEG base64 数组（单批，转完即清理临时文件）。
// 扫描版 PDF 渲染为 PNG 的 CPU/磁盘开销很高：生产实测同一页 JPEG 约 0.9 秒、
// PNG 约 17 秒。质量 90 的 JPEG 对印刷文字足够，能避免大报告首批转图超时。
async function convertPdfRange(pdfPath, firstPage, lastPage, dpi) {
  // Camera PDFs sometimes store image pixels as PDF points. Keep ordinary
  // paper at requested DPI and bound oversized pages before rasterization.
  const maxEdge = Math.max(1800, Math.ceil(12 * dpi));
  const sizes = await new Promise(resolve => execFile('pdfinfo',
    ['-f', String(firstPage), '-l', String(lastPage), pdfPath], { timeout: 10000 },
    (error, output) => resolve(error ? [] : [...output.matchAll(/^Page\s+(\d+) size:\s*([\d.]+) x ([\d.]+) pts/gm)])));
  const bounded = new Map(sizes.map(([, page, w, h]) =>
    [Number(page), Math.max(Number(w), Number(h)) * dpi / 72 > maxEdge]));
  const images = [];
  for (let start = firstPage; start <= lastPage;) {
    const scale = bounded.get(start) ?? true;
    let end = start;
    while (end < lastPage && (bounded.get(end + 1) ?? true) === scale) end++;
    const batch = await renderPdfRange(pdfPath, start, end, dpi, scale ? maxEdge : null);
    images.push(...batch);
    if (batch.length < end - start + 1) break;
    start = end + 1;
  }
  return images;
}

function renderPdfRange(pdfPath, firstPage, lastPage, dpi, maxEdge) {
  return new Promise((resolve, reject) => {
    let tmpDir;
    try {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfbatch-'));
    } catch (e) { return reject(e); }
    const outPrefix = path.join(tmpDir, 'page');
    const cleanup = () => { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {} };

    execFile('pdftoppm', [
      '-jpeg', '-jpegopt', 'quality=90', '-r', String(dpi),
      ...(maxEdge ? ['-scale-to', String(maxEdge)] : []),
      '-f', String(firstPage), '-l', String(lastPage),
      pdfPath, outPrefix,
    ], { timeout: 60000 }, (err, _stdout, stderr) => {
      if (err) {
        cleanup();
        // pdftoppm 的 stderr 通常包含超时、损坏页或资源不足等实际原因；保留有限长度，
        // 方便排查，同时避免把大量原件相关内容写进日志或状态摘要。
        const detail = String(stderr || '').trim().replace(/\s+/g, ' ').slice(0, 300);
        return reject(new Error(`PDF转图片失败：${err.message}${detail ? `（${detail}）` : ''}`));
      }
      try {
        const files = fs.readdirSync(tmpDir)
          .filter(f => f.startsWith('page') && /\.(?:jpe?g)$/i.test(f))
          .sort((a, b) => {
            const na = parseInt((a.match(/(\d+)\.(?:jpe?g)$/i) || [])[1] || '0', 10);
            const nb = parseInt((b.match(/(\d+)\.(?:jpe?g)$/i) || [])[1] || '0', 10);
            return na - nb;
          });
        const images = files.map(f => fs.readFileSync(path.join(tmpDir, f)).toString('base64'));
        cleanup();
        resolve(images);
      } catch (e) { cleanup(); reject(e); }
    });
  });
}

// 高分辨率批量渲染会同时占用多页位图内存。失败后不要直接放弃整份报告：
// 改为逐页、较低分辨率重试，优先保证能进入 OCR 和人工审核链路。
async function convertPdfRangeWithFallback(pdfPath, firstPage, lastPage, dpi) {
  try {
    return await convertPdfRange(pdfPath, firstPage, lastPage, dpi);
  } catch (batchError) {
    if (firstPage === lastPage) throw batchError;

    const retryDpis = [...new Set([Math.min(dpi, 120), 96])];
    const images = [];
    console.warn(`[pdf] 批量渲染第${firstPage}-${lastPage}页失败，改为逐页降分辨率重试：${batchError.message}`);
    for (let page = firstPage; page <= lastPage; page++) {
      let pageError = null;
      for (const retryDpi of retryDpis) {
        try {
          const rendered = await convertPdfRange(pdfPath, page, page, retryDpi);
          if (rendered[0]) {
            images.push(rendered[0]);
            pageError = null;
            break;
          }
          pageError = new Error(`第${page}页未生成图片`);
        } catch (error) {
          pageError = error;
        }
      }
      if (pageError) {
        throw new Error(`PDF批量转图失败后，第${page}页逐页重试仍失败：${pageError.message}`);
      }
    }
    return images;
  }
}

/**
 * 把 PDF Buffer 按批次转成 JPEG base64 数组，每批处理完后立即释放内存。
 * callback(batchImages, batchIndex) 在每批转换完成后被调用；
 * 若不传 callback，则收集所有图片一次返回（仅适合小文件）。
 *
 * @param {Buffer} pdfBuffer
 * @param {object} opts
 * @param {number} opts.dpi        默认 96
 * @param {number} opts.batchSize  每批页数，默认 8（内存可控）
 * @param {Function} [opts.onBatch]  async (images: string[], batchIndex: number) => void
 * @param {number} [opts.startPage]  从该页开始转图（断点续跑时跳过已完成批次）
 * @returns {Promise<string[]>}  若有 onBatch 则返回空数组；否则返回全部图片
 */
async function pdfBufferToImages(pdfBuffer, { dpi = 96, batchSize = 8, onBatch, startPage = 1 } = {}) {
  // 先把 PDF 写到临时文件（保留整个解析过程，批次共用）
  const tmpPdf = path.join(os.tmpdir(), `pdf-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`);
  fs.writeFileSync(tmpPdf, pdfBuffer);
  const cleanupPdf = () => { try { fs.unlinkSync(tmpPdf); } catch {} };

  try {
    // 获取总页数
    const totalPages = await getPdfPageCount(tmpPdf);
    // pdfinfo 不一定有，fallback：用 pdftoppm 转一大批，看实际产出了几页
    const knownTotal = totalPages || 999;

    const allImages = [];
    // startPage 只应落在批次边界；调用方每批落库一次进度，因此恢复时不会跳过半批。
    const firstPage = Math.max(1, Number(startPage) || 1);
    let batchIndex = Math.floor((firstPage - 1) / batchSize);

    for (let first = firstPage; first <= knownTotal; first += batchSize) {
      const last = Math.min(first + batchSize - 1, knownTotal);
      const images = await convertPdfRangeWithFallback(tmpPdf, first, last, dpi);
      if (images.length === 0) break; // pdftoppm 返回空说明已超出实际页数

      if (onBatch) {
        await onBatch(images, batchIndex);
      } else {
        allImages.push(...images);
      }
      batchIndex++;

      // 如果实际转出的页数少于请求的，说明已到最后一批
      if (images.length < last - first + 1) break;
    }

    if (!onBatch && allImages.length === 0) {
      throw new Error('PDF未生成任何页面图片');
    }
    return allImages;
  } finally {
    cleanupPdf();
  }
}

// 只把 PDF 里某一页重新转成一张 PNG base64（用于"某检验单提取条数不全，只重试这一页"场景，不用整份报告重新跑）
async function renderSinglePage(pdfBuffer, pageNum, dpi = 96) {
  const tmpPdf = path.join(os.tmpdir(), `pdf-single-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`);
  fs.writeFileSync(tmpPdf, pdfBuffer);
  try {
    const images = await convertPdfRange(tmpPdf, pageNum, pageNum, dpi);
    return images[0] || null;
  } finally {
    try { fs.unlinkSync(tmpPdf); } catch {}
  }
}

// Derive every crop from the rendered bitmap, including rotated and non-A4 pages.
async function renderPageSlices(pdfBuffer, pageNum, dpi, count, horizontal, splitRatio, includeTop = false) {
  const Jimp = require('jimp-compact');
  const page = await renderSinglePage(pdfBuffer, pageNum, dpi);
  if (!page) throw new Error(`第${pageNum}页未生成图像`);
  const image = await Jimp.read(Buffer.from(page, 'base64'));
  const { width, height } = image.bitmap;
  const length = horizontal ? height : width;
  const overlap = Math.round(length * (count === 4 ? 0.025 : 0.08));
  const edges = Array.from({ length: count + 1 }, (_, i) =>
    Math.round(length * (count === 2 && i === 1 ? splitRatio : i / count)));
  const slices = [];
  for (let i = 0; i < count; i++) {
    const start = Math.max(0, edges[i] - (i ? overlap : 0));
    const end = Math.min(length, edges[i + 1] + (count === 4 && i < count - 1 ? overlap : 0));
    let crop = horizontal ? image.clone().crop(0, start, width, end - start)
      : image.clone().crop(start, 0, end - start, height);
    if (includeTop && i > 0) {
      const headerHeight = edges[1];
      const header = image.clone().crop(0, 0, width, headerHeight);
      crop = new Jimp(width, headerHeight + 12 + crop.bitmap.height, 0xffffffff)
        .blit(header, 0, 0).blit(crop, 0, headerHeight + 12);
    }
    const buffer = await new Promise((resolve, reject) => crop.quality(90).getBuffer(Jimp.MIME_JPEG, (error, data) => error ? reject(error) : resolve(data)));
    slices.push(buffer.toString('base64'));
  }
  return slices;
}

function renderSinglePageRegions(pdfBuffer, pageNum, dpi = 160) {
  return renderPageSlices(pdfBuffer, pageNum, dpi, 2, true, 0.55);
}

function renderSinglePageBands(pdfBuffer, pageNum, dpi = 160, includeTop = false) {
  return renderPageSlices(pdfBuffer, pageNum, dpi, 4, true, undefined, includeTop);
}

function renderSinglePageColumns(pdfBuffer, pageNum, dpi = 180) {
  return renderPageSlices(pdfBuffer, pageNum, dpi, 2, false, 0.52);
}

async function splitImageColumns(imageBuffer) {
  const Jimp = require('jimp-compact');
  const image = await Jimp.read(imageBuffer);
  const width = image.bitmap.width;
  const height = image.bitmap.height;
  const overlap = Math.round(width * 0.08);
  const split = Math.round(width * 0.52);
  const crops = [image.clone().crop(0, 0, split, height), image.clone().crop(split - overlap, 0, width - split + overlap, height)];
  return Promise.all(crops.map(crop => new Promise((resolve, reject) => {
    crop.getBase64(Jimp.MIME_PNG, (error, value) => error ? reject(error) : resolve(String(value).split(',')[1]));
  })));
}

// Retry only the dense crop that exceeded the model output limit. The small
// overlap keeps a printed result row on at least one of the two images.
async function splitImageHorizontal(imageBuffer) {
  const Jimp = require('jimp-compact');
  const image = await Jimp.read(imageBuffer);
  const width = image.bitmap.width;
  const height = image.bitmap.height;
  if (width < 100 || height < 100) throw new Error('报告分区图像过小，无法继续拆分');
  const midpoint = Math.floor(height / 2);
  const overlap = Math.max(8, Math.round(height * 0.04));
  const crops = [
    image.clone().crop(0, 0, width, midpoint + overlap),
    image.clone().crop(0, midpoint - overlap, width, height - midpoint + overlap),
  ];
  return Promise.all(crops.map(crop => new Promise((resolve, reject) => {
    crop.getBase64(Jimp.MIME_JPEG, (error, value) => error ? reject(error) : resolve(String(value).split(',')[1]));
  })));
}

// 判断报告是否为 PDF
function isPdfReport(report) {
  return report.mimeType === 'application/pdf'
    || (report.fileUrl || '').toLowerCase().includes('.pdf')
    || (report.content || '').startsWith('data:application/pdf');
}

module.exports = { fetchReportBuffer, fetchReportBuffers, pdfBufferToImages, isPdfReport, getPdfPageCountFromBuffer, renderSinglePage, renderSinglePageRegions, renderSinglePageBands, renderSinglePageColumns, splitImageColumns, splitImageHorizontal };
