const test = require('node:test');
const assert = require('node:assert/strict');
const Jimp = require('jimp-compact');
const { renderSinglePage, renderSinglePageBands, renderSinglePageColumns, renderSinglePageRegions } = require('../src/utils/pdf');

// The displayed bottom right is black, including after page rotation (the
// two markers are at the corresponding opposite corners of the media box).
function oversizedPdf(rotation) {
  const drawing = '0 g 2970 0 150 150 re f 2970 4010 150 150 re f';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 3120 4160] /Rotate ${rotation} /Resources << >> /Contents 4 0 R >>`,
    `<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((obj, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`; });
  const start = pdf.length;
  pdf += 'xref\n0 5\n0000000000 65535 f \n';
  for (const offset of offsets.slice(1)) pdf += String(offset).padStart(10, '0') + ' 00000 n \n';
  return Buffer.from(pdf + `trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`);
}

for (const rotation of [0, 90]) {
  test(`oversized PDF preserves far edge and orientation in all crop modes, rotation ${rotation}`, async () => {
    const pdf = oversizedPdf(rotation);
    const decode = encoded => Jimp.read(Buffer.from(encoded, 'base64'));
    const page = await decode(await renderSinglePage(pdf, 1, 96));
    assert.equal(Math.max(page.bitmap.width, page.bitmap.height), 1800);
    assert.equal(page.bitmap.width > page.bitmap.height, rotation === 90);
    const labBands = await renderSinglePageBands(pdf, 1, 96, true);
    const finalBand = await decode(labBands[3]);
    assert.ok(finalBand.bitmap.height > page.bitmap.height / 2);
    assert.ok(Jimp.intToRGBA(finalBand.getPixelColor(finalBand.bitmap.width - 8, finalBand.bitmap.height - 8)).r < 30);
    for (const [render, count] of [[renderSinglePageBands, 4], [renderSinglePageRegions, 2], [renderSinglePageColumns, 2]]) {
      const slices = await render(pdf, 1, 96);
      assert.equal(slices.length, count);
      const last = await decode(slices.at(-1));
      const pixel = last.getPixelColor(last.bitmap.width - 8, last.bitmap.height - 8);
      assert.ok(Jimp.intToRGBA(pixel).r < 30);
    }
  });
}
