const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const script = path.join(__dirname, '../../scripts/numberedLabOcr.py');

async function readNumberedLabPage(preview, render, page) {
  const packages = process.env.REPORT_OCR_PACKAGE_DIR || path.join(__dirname, '../../.ocr-runtime/site');
  if (!fs.existsSync(path.join(packages, 'rapidocr'))) return null;
  const image = await require('jimp-compact').read(Buffer.from(preview, 'base64'));
  const { width, height, data } = image.bitmap;
  let previous = -height;
  let plausible = false;
  for (let y = 0; y < height * .48; y++) {
    let dark = 0;
    for (let x = 0; x < width; x += 4) if (data[(width*y+x)*4] < 155) dark++;
    if (dark * 4 <= width * .48) continue;
    const gap = y - previous;
    if (gap > height * .009 && gap < height * .033) { plausible = true; break; }
    previous = y;
  }
  if (!plausible) return null;
  const buffer = Buffer.from(await render(), 'base64');
  const output = await new Promise((resolve, reject) => {
    const proc = execFile(process.env.REPORT_OCR_PYTHON || 'python3', [script], {
      timeout: 90000, maxBuffer: 1024*1024, env: { ...process.env,
        PYTHONPATH: [packages, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter),
        OPENBLAS_NUM_THREADS: '2', OMP_NUM_THREADS: '2' },
    }, (err, stdout) => err ? reject(err) : resolve(stdout));
    proc.stdin.on('error', reject);
    proc.stdin.end(buffer);
  });
  const table = JSON.parse(output);
  if (!table) return null;
  return { ...table, items: table.items.map(row => ({...row, sourcePage: page})),
    message: table.missing.length ? `原件有${table.rowCount}行，第${table.missing.join('、')}行未完整识别，请对照原件核对。`
      : `已按原件编号提取${table.rowCount}行，请核对数值、单位及提示。` };
}
module.exports = { readNumberedLabPage };
